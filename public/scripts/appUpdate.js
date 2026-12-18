// "There's a new version" for the Android app (decided with the user: Android only, since the
// web app always runs the newest deploy). Every time the app is opened (decided with the user:
// started, or brought back from the background) it asks GitHub for the latest release, a few
// seconds in; moving between pages reuses that answer. It compares the release's tag (v3.<N>) with the installed version
// (WatchlogBackgroundPlugin.getAppInfo), and if it's newer shows a dialog with the version, the
// start of the release notes, and Update / Later (asks again the next day). Update downloads the APK
// into the app's private storage with progress in the dialog and opens Android's installer on it
// (AppUpdater.java), so nothing piles up in Downloads; every app start deletes the file. When that
// can't be done it offers the release page instead.
//
// Release notes (decided with the user) start with a short part the pop-up shows as it is:
//   Importance: optional | recommended | important | required
//   ## New features   (bullets)
//   ## Fixes          (bullets)
// and anything after that (other headings, "How to update") is for the release page and What's
// new only. No Importance line = optional; notes without the lists fall back to their first lines.
// - Later: an optional update isn't asked about again until a newer version (snoozedTag); a
//   recommended or important one a day later (snoozedUntil).
// - Required: the dialog can't be closed (Update, or the release page if that fails), and it's
//   shown at once on every page, except while the phone is offline, so nobody is locked out of
//   their library without internet. Skipping versions, the strongest label among every release
//   newer than the installed one counts (so GitHub's last UPDATE_RELEASES_COUNT releases are read).
// State is device-wide in localStorage UPDATE_STATE_KEY: { checkedAt, latest: { tag, url, notes,
// summary: { features, fixes }, apk, importance }, releases: [{ tag, importance }], snoozedUntil,
// snoozedTag }.

const UPDATE_RELEASES_COUNT = 20;
const UPDATE_RELEASES_URL = `https://api.github.com/repos/EasyBuster200/Watchlog-Movie-and-Show-tracker/releases?per_page=${UPDATE_RELEASES_COUNT}`;
// Weakest first; a release without an Importance line is optional.
const UPDATE_IMPORTANCE = ['optional', 'recommended', 'important', 'required'];
const UPDATE_IMPORTANCE_LABELS = { optional: 'Optional', recommended: 'Recommended', important: 'Important', required: 'Required' };
const UPDATE_STATE_KEY = 'watchlog_app_update';
// Without an "open" (a session left on screen), GitHub is still asked once a day.
const UPDATE_CHECK_EVERY_MS = 24 * 60 * 60 * 1000;
// Opening the app twice within this asks GitHub only once (switching apps back and forth).
const UPDATE_OPEN_GAP_MS = 60 * 1000;
// sessionStorage: set on the first page after the app starts, so later pages aren't an "open".
const UPDATE_SESSION_KEY = 'watchlog_app_update_session';
const UPDATE_SNOOZE_MS = 24 * 60 * 60 * 1000;
const UPDATE_CHECK_DELAY_MS = 4000;
const UPDATE_NOTES_LINES = 5;
const UPDATE_APK_NAME = 'Watchlog.apk';

function readUpdateState() {
  try {
    return JSON.parse(localStorage.getItem(UPDATE_STATE_KEY)) || {};
  } catch (error) {
    return {};
  }
}

function writeUpdateState(updates) {
  localStorage.setItem(UPDATE_STATE_KEY, JSON.stringify({ ...readUpdateState(), ...updates }));
}

// "v2.98" or "2.98" → [2, 98]; anything else → null.
function parseAppVersion(text) {
  const match = /^v?(\d+)\.(\d+)$/.exec(String(text || '').trim());
  return match ? [Number(match[1]), Number(match[2])] : null;
}

function isNewerVersion(candidate, installed) {
  const a = parseAppVersion(candidate);
  const b = parseAppVersion(installed);
  if (!a || !b) return false;
  return a[0] !== b[0] ? a[0] > b[0] : a[1] > b[1];
}

// The first few lines of a release's Markdown notes as plain text: emphasis, code and links
// reduced to their words; headings, the "How to update" section and the generated-by line left
// out.
function releaseNotesExcerpt(body, maxLines = UPDATE_NOTES_LINES) {
  const lines = [];
  for (const raw of String(body || '').split(/\r?\n/)) {
    if (/^#+\s*how to update/i.test(raw.trim())) break;
    if (/generated with \[?claude code/i.test(raw)) continue;
    if (/^\s*#/.test(raw)) continue;
    const text = raw
      .replace(/^\s*#+\s*/, '')
      .replace(/^\s*[-*]\s+/, '')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/[*_`]/g, '')
      .trim();
    if (!text) continue;
    lines.push(text.length > 160 ? `${text.slice(0, 157).trimEnd()}…` : text);
    if (lines.length >= maxLines) break;
  }
  return lines;
}

// The notes' text before "How to update" (and without the generated-by line), as lines.
function releaseNoteLines(body) {
  const lines = [];
  for (const raw of String(body || '').split(/\r?\n/)) {
    if (/^#+\s*how to update/i.test(raw.trim())) break;
    if (/generated with \[?claude code/i.test(raw)) continue;
    lines.push(raw);
  }
  return lines;
}

// "Importance: important" in the notes, else 'optional'.
function releaseImportance(body) {
  for (const line of releaseNoteLines(body)) {
    const match = /^\s*\**importance\**\s*:\s*\**\s*([a-z]+)/i.exec(line);
    if (match && UPDATE_IMPORTANCE.includes(match[1].toLowerCase())) return match[1].toLowerCase();
  }
  return 'optional';
}

// The pop-up's lists: the bullets under "## New features" and "## Fixes", as plain text.
function releaseSummary(body) {
  const summary = { features: [], fixes: [] };
  let section = null;
  for (const raw of releaseNoteLines(body)) {
    const heading = /^\s*#+\s*(.*?)\s*$/.exec(raw);
    if (heading) {
      const name = heading[1].toLowerCase();
      section = /^new features?$/.test(name) ? 'features' : /^(bug )?fix(es)?$/.test(name) ? 'fixes' : null;
      continue;
    }
    const bullet = /^[-*]\s+(.*)$/.exec(raw);
    if (!section || !bullet) continue;
    const text = bullet[1].replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*_`]/g, '').trim();
    if (text) summary[section].push(text);
  }
  return summary;
}

function strongerImportance(a, b) {
  return UPDATE_IMPORTANCE.indexOf(a) >= UPDATE_IMPORTANCE.indexOf(b) ? a : b;
}

// The strongest label among the releases newer than the installed version.
function updateImportance(releases, installed) {
  return (releases || [])
    .filter(r => isNewerVersion(r.tag, installed))
    .reduce((strongest, r) => strongerImportance(r.importance || 'optional', strongest), 'optional');
}

// The release's APK: where to download it, and the SHA-256 GitHub lists for it ('' if it doesn't).
function releaseApk(release) {
  const asset = (release.assets || []).find(a => a.name === UPDATE_APK_NAME);
  if (!asset || !asset.browser_download_url) return null;
  const digest = /^sha256:([0-9a-f]{64})$/i.exec(asset.digest || '');
  return { url: asset.browser_download_url, sha256: digest ? digest[1] : '' };
}

async function installedAppVersion() {
  const plugin = typeof backgroundPlugin === 'function' ? backgroundPlugin() : null;
  if (!plugin || !plugin.getAppInfo) return null;
  try {
    const info = await plugin.getAppInfo();
    return info && info.versionName ? info.versionName : null;
  } catch (error) {
    return null;
  }
}

// Resolves { status, release?, installed?, importance? }: 'not-native', 'snoozed', 'no-version',
// 'up-to-date', 'available' or 'error'. GitHub is asked when `opened` (the app was just opened,
// unless it was asked in the last UPDATE_OPEN_GAP_MS), else at most once per
// UPDATE_CHECK_EVERY_MS (the answer is kept); `force` skips every wait, Later's included. Later
// is checked after GitHub, so a required release that came out meanwhile is never put off.
async function checkForAppUpdate({ now = Date.now(), force = false, opened = false, fetchImpl = fetch } = {}) {
  if (!isNativeApp()) return { status: 'not-native' };
  const state = readUpdateState();
  const installed = await installedAppVersion();
  if (!parseAppVersion(installed)) return { status: 'no-version' };

  let latest = state.latest;
  let releases = state.releases;
  const age = state.checkedAt ? now - state.checkedAt : Infinity;
  // An answer saved by an app version that didn't keep the APK's address or the labels is asked for again.
  if (force || !latest || latest.apk === undefined || !Array.isArray(releases) || age >= UPDATE_CHECK_EVERY_MS || (opened && age >= UPDATE_OPEN_GAP_MS)) {
    try {
      const response = await fetchImpl(UPDATE_RELEASES_URL, { headers: { Accept: 'application/vnd.github+json' } });
      if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
      const answer = await response.json();
      const published = (Array.isArray(answer) ? answer : [answer]).filter(r => r && r.tag_name && !r.draft && !r.prerelease);
      const newest = published.reduce((best, r) => (!best || isNewerVersion(r.tag_name, best.tag_name) ? r : best), null);
      latest = newest ? {
        tag: newest.tag_name,
        url: newest.html_url,
        notes: releaseNotesExcerpt(newest.body),
        summary: releaseSummary(newest.body),
        importance: releaseImportance(newest.body),
        apk: releaseApk(newest),
      } : null;
      releases = published.map(r => ({ tag: r.tag_name, importance: releaseImportance(r.body) }));
      writeUpdateState({ checkedAt: now, latest, releases });
    } catch (error) {
      // Offline or GitHub busy: try again on a later page load, not for another day. A kept
      // answer still counts (a required update stays required).
      if (!latest || !Array.isArray(releases)) return { status: 'error', error: error.message };
    }
  }
  if (!latest || !isNewerVersion(latest.tag, installed)) return { status: 'up-to-date', installed };
  const importance = updateImportance(releases, installed);
  if (!force && importance !== 'required') {
    if (importance === 'optional' && state.snoozedTag === latest.tag) return { status: 'snoozed', importance };
    if (state.snoozedUntil && state.snoozedUntil > now) return { status: 'snoozed', importance };
  }
  return { status: 'available', release: latest, installed, importance };
}

// A required update this device already knows about (shown at once on each page, not after the
// usual few seconds).
function knownRequiredUpdate(installed) {
  const state = readUpdateState();
  return Boolean(state.latest && isNewerVersion(state.latest.tag, installed) && updateImportance(state.releases, installed) === 'required');
}

function deviceOffline() {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function openReleasePage(url) {
  // As the detail page's Trailer link: the Android app opens other sites in the browser.
  const link = document.createElement('a');
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

// Downloads the release's APK and opens Android's installer on it. Resolves 'installing',
// 'needs-permission' (Watchlog isn't allowed to install apps yet; nothing was downloaded),
// 'cancelled', or 'failed' (no APK, an old Android, no network, a bad file: use the release page).
async function installAppUpdate(release, { onProgress = () => {}, isCancelled = () => false } = {}) {
  const plugin = backgroundPlugin();
  if (!plugin || !release.apk) return 'failed';
  let listener = null;
  try {
    const support = await plugin.getUpdateSupport();
    if (!support.supported) return 'failed';
    // Asked before downloading: Android may restart the app when the switch is turned on.
    if (!support.allowed) return 'needs-permission';
    listener = await plugin.addListener('updateProgress', ({ received, total }) => onProgress(received, total));
    if (isCancelled()) return 'cancelled';
    await plugin.downloadUpdate({ ...release.apk, version: String(release.tag).replace(/^v/, '') });
    if (isCancelled()) return 'cancelled';
    await plugin.installUpdate();
    return 'installing';
  } catch (error) {
    return isCancelled() || (error && error.code === 'cancelled') ? 'cancelled' : 'failed';
  } finally {
    if (listener) listener.remove();
  }
}

function formatUpdateProgress(received, total) {
  const mb = bytes => (bytes / (1024 * 1024)).toFixed(1);
  return total > 0 ? `${mb(received)} of ${mb(total)} MB` : `${mb(received)} MB`;
}

// The open dialog's dismiss(), so going offline can let go of a required one.
let openUpdateDialog = null;

function showAppUpdateDialog(release, installed, importance = 'optional') {
  const version = String(release.tag).replace(/^v/, '');
  const required = importance === 'required';
  const { overlay, modal } = openDialog();
  overlay.classList.add('update-overlay');
  let cancelled = false;
  let downloading = false;
  let waitingForPermission = false;

  const dismiss = () => {
    document.removeEventListener('visibilitychange', onReturn);
    overlay.remove();
    if (openUpdateDialog && openUpdateDialog.overlay === overlay) openUpdateDialog = null;
  };
  // Later: an optional update until a newer version, the others for a day. A required one can't
  // be put off, so its dialog has no Later.
  const close = () => {
    if (required) return;
    writeUpdateState(importance === 'optional' ? { snoozedTag: release.tag } : { snoozedUntil: Date.now() + UPDATE_SNOOZE_MS });
    dismiss();
  };
  const later = required ? [] : [['Later', 'secondary', close]];
  const draw = (title, parts, buttons) => {
    const actions = el('div', 'confirm-actions');
    buttons.forEach(([label, variant, onClick]) => {
      const button = dialogButton(label, variant);
      button.addEventListener('click', onClick);
      actions.appendChild(button);
    });
    modal.replaceChildren(el('h2', null, title), ...parts, actions);
  };

  const showFailed = () => draw("Couldn't update here", [
    el('p', null, `Watchlog ${version} couldn't be downloaded and installed from the app. You can get Watchlog.apk from the release page and install it over this one: your data is kept.`),
  ], [
    ...later,
    ...(required ? [['Try again', 'secondary', () => start()]] : []),
    ['Open release page', 'primary', () => { close(); openReleasePage(release.url); }],
  ]);

  const showPermission = () => {
    waitingForPermission = true;
    draw('Allow Watchlog to update itself', [
      el('p', null, 'Android needs your permission first, just this once. On the next screen, turn on "Allow from this source" for Watchlog, then come back here.'),
    ], [
      ...later,
      // Not a "Later": if Android restarts the app when it's allowed, this asks again right away.
      ['Open settings', 'primary', () => { backgroundPlugin().openInstallSettings().catch(showFailed); }],
    ]);
  };

  // Each Update tap is its own attempt, so a cancelled download can't carry on behind a new one.
  let attempts = 0;
  const start = async () => {
    if (downloading) return;
    downloading = true;
    waitingForPermission = false;
    cancelled = false;
    const attempt = ++attempts;
    const stale = () => cancelled || attempt !== attempts;
    const bar = buildProgressBar(0, 1, 'Download progress');
    const amount = el('p', 'update-hint', 'Starting…');
    draw(`Downloading Watchlog ${version}`, [bar, amount], [
      ['Cancel', 'secondary', () => {
        cancelled = true;
        backgroundPlugin().cancelUpdate().catch(() => {});
        if (required) {
          // A required update goes back to its offer instead of closing.
          downloading = false;
          showOffer();
        } else {
          close();
        }
      }],
    ]);
    const result = await installAppUpdate(release, {
      isCancelled: stale,
      onProgress: (received, total) => {
        bar.setProgress(received, total);
        amount.textContent = formatUpdateProgress(received, total);
      },
    });
    if (stale()) return;
    downloading = false;
    if (result === 'installing') close();
    else if (result === 'needs-permission') showPermission();
    else showFailed();
  };

  // Back from the "Install unknown apps" screen: carry on if it was allowed.
  const onReturn = async () => {
    if (document.visibilityState !== 'visible' || !waitingForPermission) return;
    const support = await backgroundPlugin().getUpdateSupport().catch(() => null);
    if (support && support.allowed && waitingForPermission && overlay.isConnected) start();
  };
  document.addEventListener('visibilitychange', onReturn);

  // The offer (decided with the user): "Update available", "Watchlog 2.120 · Important update",
  // then the New features and Fixes lists; a required one says it's needed and only has Update.
  const showOffer = () => {
    const parts = [el('p', 'update-version', required
      ? `Watchlog ${version} is needed to keep using Watchlog. You have ${installed}.`
      : `Watchlog ${version} · ${UPDATE_IMPORTANCE_LABELS[importance]} update`)];
    const summary = release.summary || { features: [], fixes: [] };
    const lists = [['New features', summary.features], ['Fixes', summary.fixes]].filter(([, items]) => items && items.length);
    lists.forEach(([title, items]) => {
      parts.push(el('h3', 'update-notes__title', title));
      const list = el('ul', 'update-notes');
      items.forEach(line => list.appendChild(el('li', null, line)));
      parts.push(list);
    });
    // Notes written before the lists existed: their first lines.
    if (!lists.length && release.notes && release.notes.length) {
      const list = el('ul', 'update-notes');
      release.notes.forEach(line => list.appendChild(el('li', null, line)));
      parts.push(list);
    }
    draw(required ? 'Update required' : 'Update available', parts, [...later, ['Update', 'primary', start]]);
  };
  showOffer();
  openUpdateDialog = { overlay, required, dismiss, isBusy: () => downloading || waitingForPermission };
  // A stray tap outside doesn't stop a download (or close a required update).
  overlay.addEventListener('click', event => { if (event.target === overlay && !downloading) close(); });
}

async function runAppUpdateCheck({ opened = false } = {}) {
  const result = await checkForAppUpdate({ opened });
  if (result.status !== 'available') return result;
  const required = result.importance === 'required';
  // Offline, a required update waits until the phone is back online (decided with the user).
  if (required && deviceOffline()) return { ...result, status: 'offline' };
  if (typeof openDialog !== 'function' || document.querySelector('.update-overlay')) return result;
  // Another dialog (a catch-up prompt, say) is open: leave it, and ask on a later page. A
  // required update goes on top.
  if (!required && document.querySelector('.confirm-overlay')) return result;
  showAppUpdateDialog(result.release, result.installed, result.importance);
  return result;
}

// True once per app start: the first page of the WebView's session.
function isFirstPageSinceStart() {
  try {
    if (sessionStorage.getItem(UPDATE_SESSION_KEY)) return false;
    sessionStorage.setItem(UPDATE_SESSION_KEY, '1');
    return true;
  } catch (error) {
    return false;
  }
}

if (typeof document !== 'undefined' && document.addEventListener) {
  window.addEventListener('load', async () => {
    if (!isNativeApp()) return;
    const opened = isFirstPageSinceStart();
    // A required update already known blocks at once; otherwise a few seconds in.
    const delay = knownRequiredUpdate(await installedAppVersion()) ? 0 : UPDATE_CHECK_DELAY_MS;
    setTimeout(() => runAppUpdateCheck({ opened }).catch(() => {}), delay);
  });
  // Lost the connection: a required update lets go until it's back.
  window.addEventListener('offline', () => {
    if (openUpdateDialog && openUpdateDialog.required && !openUpdateDialog.isBusy()) openUpdateDialog.dismiss();
  });
  window.addEventListener('online', () => {
    if (isNativeApp()) runAppUpdateCheck().catch(() => {});
  });
  // Back from the background (another app, the home screen, the phone locked): an "open" too.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !isNativeApp()) return;
    setTimeout(() => runAppUpdateCheck({ opened: true }).catch(() => {}), UPDATE_CHECK_DELAY_MS);
  });
}
