// "There's a new version" for the Android app (decided with the user: Android only, since the
// web app always runs the newest deploy). Every time the app is opened (decided with the user:
// started, or brought back from the background) it asks GitHub for the latest release, a few
// seconds in; moving between pages reuses that answer. It compares the release's tag (v2.<N>) with the installed version
// (WatchlogBackgroundPlugin.getAppInfo), and if it's newer shows a dialog with the version, the
// start of the release notes, and Update (opens the release page, whose notes say how to
// install it) / Later (asks again the next day). State is device-wide in localStorage
// UPDATE_STATE_KEY: { checkedAt, latest: { tag, url, notes }, snoozedUntil }.

const UPDATE_RELEASES_URL = 'https://api.github.com/repos/EasyBuster200/Watchlog-Movie-and-Show-tracker/releases/latest';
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

// Resolves { status, release?, installed? }: 'not-native', 'snoozed', 'no-version',
// 'up-to-date', 'available' or 'error'. GitHub is asked when `opened` (the app was just opened,
// unless it was asked in the last UPDATE_OPEN_GAP_MS), else at most once per
// UPDATE_CHECK_EVERY_MS (the answer is kept); `force` skips every wait, Later's included.
async function checkForAppUpdate({ now = Date.now(), force = false, opened = false, fetchImpl = fetch } = {}) {
  if (!isNativeApp()) return { status: 'not-native' };
  const state = readUpdateState();
  if (!force && state.snoozedUntil && state.snoozedUntil > now) return { status: 'snoozed' };
  const installed = await installedAppVersion();
  if (!parseAppVersion(installed)) return { status: 'no-version' };

  let latest = state.latest;
  const age = state.checkedAt ? now - state.checkedAt : Infinity;
  if (force || !latest || age >= UPDATE_CHECK_EVERY_MS || (opened && age >= UPDATE_OPEN_GAP_MS)) {
    try {
      const response = await fetchImpl(UPDATE_RELEASES_URL, { headers: { Accept: 'application/vnd.github+json' } });
      if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
      const release = await response.json();
      latest = { tag: release.tag_name, url: release.html_url, notes: releaseNotesExcerpt(release.body) };
      writeUpdateState({ checkedAt: now, latest });
    } catch (error) {
      // Offline or GitHub busy: try again on a later page load, not for another day.
      return { status: 'error', error: error.message };
    }
  }
  if (!latest || !isNewerVersion(latest.tag, installed)) return { status: 'up-to-date', installed };
  return { status: 'available', release: latest, installed };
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

function showAppUpdateDialog(release, installed) {
  const version = String(release.tag).replace(/^v/, '');
  const { overlay, modal } = openDialog();
  modal.appendChild(el('h2', null, 'Update available'));
  modal.appendChild(el('p', null, `Watchlog ${version} is out. You have ${installed}.`));
  if (release.notes && release.notes.length) {
    const list = el('ul', 'update-notes');
    release.notes.forEach(line => list.appendChild(el('li', null, line)));
    modal.appendChild(list);
  }
  modal.appendChild(el('p', 'update-hint', 'Update opens the release page. Download Watchlog.apk there and install it over this one: your data is kept.'));
  const actions = el('div', 'confirm-actions');
  // Either way it asks again tomorrow, until the new version is installed.
  const close = () => { writeUpdateState({ snoozedUntil: Date.now() + UPDATE_SNOOZE_MS }); overlay.remove(); };
  const later = dialogButton('Later', 'secondary');
  later.addEventListener('click', close);
  const update = dialogButton('Update', 'primary');
  update.addEventListener('click', () => { close(); openReleasePage(release.url); });
  actions.append(later, update);
  modal.appendChild(actions);
  overlay.addEventListener('click', event => { if (event.target === overlay) close(); });
}

async function runAppUpdateCheck({ opened = false } = {}) {
  const result = await checkForAppUpdate({ opened });
  if (result.status !== 'available' || typeof openDialog !== 'function') return result;
  // Another dialog (a catch-up prompt, say) is open: leave it, and ask on a later page.
  if (document.querySelector('.confirm-overlay')) return result;
  showAppUpdateDialog(result.release, result.installed);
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
  window.addEventListener('load', () => {
    if (!isNativeApp()) return;
    const opened = isFirstPageSinceStart();
    setTimeout(() => runAppUpdateCheck({ opened }).catch(() => {}), UPDATE_CHECK_DELAY_MS);
  });
  // Back from the background (another app, the home screen, the phone locked): an "open" too.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !isNativeApp()) return;
    setTimeout(() => runAppUpdateCheck({ opened: true }).catch(() => {}), UPDATE_CHECK_DELAY_MS);
  });
}
