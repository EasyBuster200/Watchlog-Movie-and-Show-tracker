// Settings (opened from the ⋯ on Profile). Everything here is per profile (profiles.js's
// getProfilePrefs/setProfilePrefs) except the account actions:
//   - the profile card: edit the name and TMDB token
//   - Appearance: theme (dark / light / match device) and accent colour (theme.js applies them)
//   - Notifications: new episodes, release reminders, weekly recap (notifications.js)
//   - Library: region and language (used for TMDB requests - localApi.js, profiles.js)
//   - Data & backup: auto-backup on/off, back up now, export, import (autoBackup.js, backup.js)
//   - Account (decided with the user: one section for both kinds of profile).
//     Online (serverApi.js): sync status and Sync now (sync.js), email (signing in is a code sent
//     to it), the TMDB token when the owner made it use its own, add a device, the device list, switch
//     profile, sign out (removes it from the device), reset, turn into an offline profile, delete
//     the account. Offline: make it an online account, TMDB token, switch profile, reset, delete.
//   - Privacy (online accounts): friends, username, what friends see
//   - About: about, what's new, feedback, licences, and the installed version
//   - Admin (the owner only): the admin page

const THEME_OPTIONS = [['dark', 'Dark'], ['light', 'Light'], ['system', 'Match device']];
const ACCENT_NAMES = { burgundy: 'Burgundy', indigo: 'Indigo', ocean: 'Ocean', teal: 'Teal', coral: 'Coral', magenta: 'Magenta', amber: 'Amber' };

let user = null;

function prefs() {
  return getProfilePrefs(user.id);
}

function savePrefs(updates) {
  setProfilePrefs(user.id, updates);
  user = getActiveProfile();
  // Theme, accent, region and language go to the account's other devices (sync.js).
  recordPrefsChange(updates).catch(error => console.warn('Could not record the change for sync:', error));
}

// ---------- Profile card / token ----------

// Two copies of the card: the phone's (one tappable card) and the laptop's (a wider card with an
// "Edit name and TMDB token" button, the design's WebSettings). Online profiles use Watchlog's
// token and can't add their own (decided with the user), so theirs say just "Edit name".
function renderProfileCard() {
  const editLabel = user.account ? 'Edit name' : 'Edit name and TMDB token';
  document.getElementById('settings-web-edit').textContent = editLabel;
  const initial = user.displayName.trim().charAt(0).toUpperCase();
  const kind = user.account ? 'Online account' : 'Offline profile';
  document.getElementById('settings-name').textContent = user.displayName;
  document.getElementById('settings-avatar').textContent = initial;
  document.getElementById('settings-profile-sub').textContent = `${kind} · ${editLabel}`;
  document.getElementById('settings-web-name').textContent = user.displayName;
  document.getElementById('settings-web-avatar').textContent = initial;
  document.getElementById('settings-web-sub').textContent = user.account
    ? (user.account.email ? `${kind} · ${user.account.email}` : kind)
    : `${kind} · this device only`;
}

// Name and TMDB token, as on the profile picker's Edit. A changed token is checked with TMDB
// before it's saved. Online profiles get the name only: they can't add a token.
function openProfileDialog({ focusToken = false } = {}) {
  const online = Boolean(user.account);
  const { overlay, modal } = openDialog();
  const form = el('form', 'dialog-form');
  form.appendChild(el('h2', null, online ? 'Edit name' : 'Edit profile'));

  const nameField = buildTextField({ label: 'Display name', icon: 'user', value: user.displayName, required: true, maxLength: 40 });
  const nameInput = nameField.input;
  const tokenField = online ? null : buildTextField({
    label: 'TMDB API Read Access Token', type: 'password', icon: 'lock', value: user.tmdbApiKey || '', required: true,
    autocomplete: 'off',
    helper: 'The long token on themoviedb.org → Settings → API',
  });
  const tokenInput = tokenField && tokenField.input;
  if (tokenInput) tokenInput.spellcheck = false;

  const error = el('p', 'auth-error');
  error.hidden = true;
  const actions = el('div', 'confirm-actions');
  const cancel = dialogButton('Cancel', 'secondary');
  cancel.addEventListener('click', () => overlay.remove());
  const save = dialogButton('Save', 'primary');
  save.type = 'submit';
  actions.appendChild(cancel);
  actions.appendChild(save);

  [nameField, tokenField, error, actions].filter(Boolean).forEach(node => form.appendChild(node));
  modal.appendChild(form);
  (focusToken && tokenInput ? tokenInput : nameInput).focus();

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const displayName = nameInput.value.trim();
    if (online) {
      if (!displayName) return;
      updateProfile(user.id, { displayName });
      user = getActiveProfile();
      renderProfileCard();
      renderSections();
      overlay.remove();
      return;
    }
    const tmdbApiKey = tokenInput.value.trim();
    if (!displayName || !tmdbApiKey) return;
    error.hidden = true;
    save.disabled = true;
    if (tmdbApiKey && tmdbApiKey !== user.tmdbApiKey) {
      save.textContent = 'Checking token…';
      const check = await validateTmdbApiKey(tmdbApiKey);
      if (!check.ok) {
        error.textContent = check.message;
        error.hidden = false;
        save.disabled = false;
        save.textContent = 'Save';
        return;
      }
    }
    updateProfile(user.id, { displayName, tmdbApiKey: tmdbApiKey || null });
    user = getActiveProfile();
    renderProfileCard();
    renderSections();
    overlay.remove();
  });
}

// ---------- Appearance ----------

function renderAppearance() {
  const current = prefs();
  const chips = document.getElementById('theme-chips');
  chips.innerHTML = '';
  const pickTheme = id => {
    savePrefs({ theme: id });
    window.applyProfileTheme();
    renderAppearance();
  };
  // Chips on the phone, a segmented control on laptops (the design's Settings and WebSettings).
  if (isLaptopLayout()) {
    chips.className = 'tt-seg tt-seg--inline settings-seg';
    THEME_OPTIONS.forEach(([id, label]) => {
      const btn = el('button', `tt-seg__item${current.theme === id ? ' tt-seg__item--on' : ''}`, label);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', current.theme === id ? 'true' : 'false');
      btn.addEventListener('click', () => pickTheme(id));
      chips.appendChild(btn);
    });
  } else {
    THEME_OPTIONS.forEach(([id, label]) => chips.appendChild(buildChip(label, { selected: current.theme === id, onClick: () => pickTheme(id) })));
  }

  document.getElementById('accent-name').textContent = ACCENT_NAMES[current.accent] || '';
  const swatches = document.getElementById('accent-swatches');
  swatches.innerHTML = '';
  ACCENT_COLOURS.forEach(id => {
    const on = current.accent === id;
    const btn = el('button', 'swatch');
    btn.type = 'button';
    btn.setAttribute('aria-label', `${ACCENT_NAMES[id]} accent`);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    const dot = el('span', 'swatch__dot');
    dot.style.background = `var(--${id}-mark)`;
    if (on) dot.innerHTML = ttIcon('check', { size: 16, strokeWidth: 2.6 });
    btn.appendChild(dot);
    btn.addEventListener('click', () => {
      savePrefs({ accent: id });
      window.applyProfileTheme();
      renderAppearance();
    });
    swatches.appendChild(btn);
  });
}

// ---------- Rows ----------

// The design's SettingsRow kinds:
//   - switch (`switchOn` + `onSwitch`)
//   - action: a small pill button labelled `action` that runs `onClick` ("Export", "Sync now");
//     with `danger` the label and pill are red ("Delete", "Reset")
//   - link: the whole row opens something, with an optional `value` and a chevron
//   - plain text (no onClick)
// `badge` (a count) sits before the control when something is waiting. An action row is a div,
// so `row.disabled` is passed through to its pill (backUpNow/exportData set it).
function settingsRow({ label, sub = null, value = null, action = null, badge = null, switchOn = null, onSwitch, onClick, danger = false, disabled = false }) {
  const isLink = Boolean(onClick) && !action;
  const row = el(isLink ? 'button' : 'div', `settings-row${danger ? ' settings-row--danger' : ''}${disabled ? ' settings-row--disabled' : ''}`);
  if (isLink) {
    row.type = 'button';
    row.disabled = disabled;
    row.addEventListener('click', onClick);
  }
  const text = el('span', 'settings-row__text');
  text.appendChild(el('span', 'settings-row__label', label));
  if (sub) text.appendChild(el('span', 'settings-row__sub', sub));
  row.appendChild(text);
  if (badge) row.appendChild(el('span', 'tt-badge', String(badge)));

  if (switchOn !== null) {
    const sw = buildSwitch(label, switchOn, onSwitch);
    sw.disabled = disabled;
    row.appendChild(sw);
  } else if (action && onClick) {
    const pill = el('button', 'settings-row__btn', action);
    pill.type = 'button';
    pill.disabled = disabled;
    pill.addEventListener('click', onClick);
    row.appendChild(pill);
    Object.defineProperty(row, 'disabled', {
      get: () => pill.disabled,
      set: on => { pill.disabled = on; row.classList.toggle('settings-row--disabled', Boolean(on)); },
    });
  } else if (isLink) {
    const valueEl = el('span', 'settings-row__value', value || '');
    valueEl.insertAdjacentHTML('beforeend', ttIcon('chevron', { size: 18 }));
    row.appendChild(valueEl);
  }
  return row;
}

// `id` is the anchor the laptop layout's section list links to.
function settingsSection(title, rows, id = null) {
  const section = el('section', 'settings-section');
  if (id) section.id = id;
  section.appendChild(el('h2', 'tt-filter-label settings-section__title', title));
  const card = el('div', 'settings-card');
  rows.filter(Boolean).forEach(row => card.appendChild(row));
  section.appendChild(card);
  return section;
}

// Notifications: the Android app schedules its own (notifications.js; changing one reschedules
// everything). In the web app the server sends them, to online accounts only: each switch
// turns that kind on for this device (serverApi.js's setDevicePush).
const NOTIFICATION_KINDS = [
  { pref: 'notifyEpisodes', kind: 'episodes', label: 'New episodes', sub: 'When a show you track airs a new episode' },
  { pref: 'releaseReminders', kind: 'releases', label: 'Release reminders', sub: 'Movies on your Watchlist, on release day' },
  { pref: 'weeklyRecap', kind: 'recap', label: 'Weekly recap', sub: 'What you watched and what is coming up, Sundays at 19:00' },
];
// Web only (the server sends them); the Android app shows the in-app banner instead.
const WEB_ONLY_NOTIFICATION_KINDS = [
  { kind: 'friends', label: 'Friend requests', sub: 'When someone wants to be your friend' },
];

// Why the web app can't turn notifications on here, or null when it can.
function webNotificationsBlocker(profile) {
  if (!webPushSupported()) return "This browser can't show notifications.";
  if (onIphoneBrowserTab()) return 'Add Watchlog to your Home Screen (Share → Add to Home Screen) and open it from there.';
  if (!profile.account) return 'In the web app, notifications need an online account. The Android app has them for every profile.';
  if (!isSignedIn(profile)) return 'Sign in to your online account again to get them.';
  if (Notification.permission === 'denied') return 'Notifications are blocked for this site. Allow them in the browser or phone settings.';
  return null;
}

function webNotificationRows(profile) {
  const blocker = webNotificationsBlocker(profile);
  const kinds = devicePushKinds(profile);
  const granted = typeof Notification !== 'undefined' && Notification.permission === 'granted';
  const rows = [...NOTIFICATION_KINDS, ...WEB_ONLY_NOTIFICATION_KINDS].map(({ kind, label, sub }) => {
    const row = settingsRow({
      label,
      sub,
      switchOn: !blocker && granted && kinds[kind],
      disabled: Boolean(blocker),
      onSwitch: async on => {
        try {
          await setDevicePush(profile, { [kind]: on });
        } catch (error) {
          row.querySelector('.tt-switch').setOn(!on);
          await confirmDialog({ title: "Couldn't change notifications", message: error.message || 'Try again.', confirmLabel: 'OK', cancelLabel: 'Close' });
        }
      },
    });
    return row;
  });
  return blocker ? [settingsRow({ label: 'Not available here', sub: blocker }), ...rows] : rows;
}

function notificationRows(current) {
  if (!isNativeAppPlatform()) return webNotificationRows(user);
  const supported = notificationsSupported();
  const note = text => (supported ? text : 'Available in the Android app');
  const toggle = key => async on => {
    savePrefs({ [key]: on });
    const result = await refreshEpisodeNotifications({ force: true });
    if (result.status === 'denied') {
      await confirmDialog({
        title: 'Notifications are blocked',
        message: 'Allow them in Android Settings > Apps > Watchlog > Notifications.',
        confirmLabel: 'OK',
        cancelLabel: 'Close',
      });
    }
  };
  return [
    settingsRow({ label: 'New episodes', sub: note('When a show you track airs a new episode'), switchOn: current.notifyEpisodes, onSwitch: toggle('notifyEpisodes'), disabled: !supported }),
    settingsRow({ label: 'Release reminders', sub: note('Movies on your Watchlist, on release day'), switchOn: current.releaseReminders, onSwitch: toggle('releaseReminders'), disabled: !supported }),
    settingsRow({ label: 'Weekly recap', sub: note('What you watched and what is coming up, Sundays at 19:00'), switchOn: current.weeklyRecap, onSwitch: toggle('weeklyRecap'), disabled: !supported }),
  ];
}

// ---------- Region and language pickers ----------

function displayName(type, code) {
  try {
    return new Intl.DisplayNames(['en'], { type, languageDisplay: 'standard' }).of(code) || code;
  } catch (error) {
    return code;
  }
}

function languageName(tag) {
  return displayName('language', tag);
}

let countriesPromise = null;
function loadCountries() {
  if (!countriesPromise) {
    countriesPromise = fetchJson('/api/tmdb/configuration/countries')
      .then(list => list.map(c => ({ value: c.iso_3166_1, label: c.english_name })).sort((a, b) => a.label.localeCompare(b.label)))
      .catch(error => { countriesPromise = null; throw error; });
  }
  return countriesPromise;
}

let languagesPromise = null;
function loadLanguages() {
  if (!languagesPromise) {
    languagesPromise = fetchJson('/api/tmdb/configuration/primary_translations')
      .then(tags => tags.map(tag => ({ value: tag, label: languageName(tag) })).sort((a, b) => a.label.localeCompare(b.label)))
      .catch(error => { languagesPromise = null; throw error; });
  }
  return languagesPromise;
}

// A searchable single-choice list. Resolves to the picked value, or undefined when closed.
function pickFromList({ title, placeholder, load, current, extra = [] }) {
  return new Promise(resolve => {
    const { overlay, modal } = openDialog();
    const close = value => { overlay.remove(); resolve(value); };
    modal.appendChild(el('h2', null, title));
    const search = el('label', 'tt-search');
    search.innerHTML = ttIcon('search', { size: 20 });
    const input = el('input');
    input.type = 'search';
    input.placeholder = placeholder;
    search.appendChild(input);
    modal.appendChild(search);
    const list = el('div', 'select-list');
    list.setAttribute('role', 'listbox');
    renderSkeletonLines(list, 6);
    modal.appendChild(list);
    const cancel = dialogButton('Cancel', 'secondary');
    cancel.addEventListener('click', () => close(undefined));
    modal.appendChild(cancel);
    overlay.addEventListener('click', event => { if (event.target === overlay) close(undefined); });

    let options = [];
    const render = () => {
      const q = input.value.trim().toLowerCase();
      list.innerHTML = '';
      const shown = [...extra, ...options].filter(o => !q || o.label.toLowerCase().includes(q) || String(o.value || '').toLowerCase().includes(q));
      if (!shown.length) list.appendChild(el('p', 'muted-note', 'No matches.'));
      shown.forEach(o => {
        const item = el('button', 'select-list__item');
        item.type = 'button';
        item.setAttribute('role', 'option');
        item.setAttribute('aria-selected', o.value === current ? 'true' : 'false');
        item.appendChild(el('span', null, o.label));
        if (o.value === current) item.insertAdjacentHTML('beforeend', ttIcon('check', { size: 18, strokeWidth: 2.2 }));
        item.addEventListener('click', () => close(o.value));
        list.appendChild(item);
      });
    };
    input.addEventListener('input', render);
    load()
      .then(loaded => { options = loaded; render(); })
      .catch(() => { list.innerHTML = ''; list.appendChild(el('p', 'muted-note', "Couldn't load the list. Check your connection.")); });
  });
}

async function chooseRegion() {
  const auto = profileRegion({ ...user, prefs: { ...(user.prefs || {}), region: null } });
  const value = await pickFromList({
    title: 'Region',
    placeholder: 'Search countries…',
    load: loadCountries,
    current: prefs().region,
    extra: [{ value: null, label: `Automatic (${displayName('region', auto)})` }],
  });
  if (value === undefined) return;
  savePrefs({ region: value });
  renderSections();
  refreshEpisodeNotifications({ force: true }).catch(() => {});
  refreshDevicePush(user).catch(() => {});
}

async function chooseLanguage() {
  const value = await pickFromList({ title: 'Language', placeholder: 'Search languages…', load: loadLanguages, current: prefs().language });
  if (value === undefined) return;
  savePrefs({ language: value });
  renderSections();
}

// ---------- Data & backup ----------

function formatBackupDate(iso) {
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

function autoBackupSub(current) {
  if (user.account) return 'Not needed: your library is saved to your online account';
  if (!isNativeApp()) return 'Available in the Android app';
  if (!current.autoBackup) return 'Off';
  const info = getAutoBackupInfo(user.id);
  if (info && info.lastError) return `Last attempt failed: ${info.lastError}`;
  if (info && info.savedAt) return `Last saved ${formatBackupDate(info.savedAt)} · Documents/Watchlog`;
  return 'Weekly, to Documents/Watchlog';
}

async function backUpNow(row) {
  row.disabled = true;
  await runAutoBackups({ force: true, profileIds: [user.id] });
  renderSections();
}

// The web app has no automatic backup, so the row says when this profile last exported one.
function exportSub() {
  const last = getLastBackupExport(user.id);
  if (isNativeApp() || !last) return 'Save your library as a JSON file';
  return `Last exported ${formatBackupDate(last)}`;
}

async function exportData(row) {
  row.disabled = true;
  try {
    if (await exportBackup(user)) renderSections();
  } catch (error) {
    console.error('Backup export failed:', error);
    await confirmDialog({ title: 'Export failed', message: 'Something went wrong creating the backup file.', confirmLabel: 'OK', cancelLabel: 'Close' });
  }
  row.disabled = false;
}

// How to load a backup (decided with the user): merge it into this profile (the more recent
// wins where both have a title), replace this profile's library with it, or make a new profile.
// Resolves 'merge' | 'replace' | 'new', or null when cancelled.
function importChoiceDialog(payload) {
  return new Promise(resolve => {
    const { overlay, modal } = openDialog();
    const close = choice => { overlay.remove(); resolve(choice); };
    modal.appendChild(el('h2', null, 'How should we load it?'));
    const counts = backupSummary(payload);
    modal.appendChild(el('p', null, `"${payload.profile.displayName}": ${counts}.`));
    const options = el('div', 'import-choices');
    [
      { choice: 'merge', label: `Merge into "${user.displayName}"`, sub: 'Adds everything from the backup. Where both have the same title, the most recent wins. Nothing is removed.' },
      { choice: 'replace', label: `Replace "${user.displayName}"`, sub: user.account ? 'Empties this profile on every signed-in device, then loads the backup.' : 'Empties this profile, then loads the backup.', danger: true },
      { choice: 'new', label: 'Import as a new profile', sub: 'Keeps this profile as it is.' },
    ].forEach(({ choice, label, sub, danger }) => {
      const option = el('button', `import-choice${danger ? ' import-choice--danger' : ''}`);
      option.type = 'button';
      option.appendChild(el('span', 'import-choice__label', label));
      option.appendChild(el('span', 'import-choice__sub', sub));
      option.addEventListener('click', () => close(choice));
      options.appendChild(option);
    });
    modal.appendChild(options);
    const actions = el('div', 'confirm-actions');
    const cancel = dialogButton('Cancel', 'secondary');
    cancel.addEventListener('click', () => close(null));
    actions.appendChild(cancel);
    modal.appendChild(actions);
    overlay.addEventListener('click', event => { if (event.target === overlay) close(null); });
  });
}

function backupSummary(payload) {
  const shows = new Set(payload.data.watched_episodes.map(e => e.showId)).size;
  const movies = payload.data.watched_movies.length;
  const lists = payload.data.lists.filter(l => !l.isDefault).length;
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  return [plural(shows, 'show'), plural(movies, 'watched movie'), plural(lists, 'list')].join(', ');
}

async function importIntoThisProfile(payload, mode) {
  if (mode === 'replace') {
    const ok = await confirmDialog({
      title: `Replace "${user.displayName}"?`,
      message: user.account
        ? 'Everything in this profile is deleted on every device signed in to the account, then the backup is loaded. This cannot be undone.'
        : 'Everything in this profile is deleted, then the backup is loaded. This cannot be undone.',
      confirmLabel: 'Replace',
      danger: true,
    });
    if (!ok) return;
    // Online: fetch what the account has first, so the replace covers it too.
    if (user.account && typeof syncNow === 'function') await syncNow().catch(() => {});
  }
  const result = await importBackupIntoProfile(user, payload, { mode });
  if (user.account && typeof syncNow === 'function') await syncNow().catch(() => {});
  await confirmDialog({
    title: 'Backup loaded',
    message: result.added || result.updated
      ? `${result.added} added${result.updated ? `, ${result.updated} updated to the backup's more recent version` : ''}.`
      : 'Everything in the backup was already here.',
    confirmLabel: 'OK',
    cancelLabel: 'Close',
  });
  window.location.href = 'profile.html';
}

// Loads a backup: into this profile (merge or replace) or as a new profile. Backups never carry
// a TMDB token (backup.js), so a new profile uses this one's.
function initImport() {
  const input = document.getElementById('import-app-input');
  input.addEventListener('change', async () => {
    const file = input.files[0];
    input.value = '';
    if (!file) return;
    try {
      const payload = await readBackupFile(file);
      const choice = await importChoiceDialog(payload);
      if (!choice) return;
      if (choice !== 'new') {
        await importIntoThisProfile(payload, choice);
        return;
      }
      const profile = await restoreBackup(payload, {
        displayName: payload.profile.displayName,
        tmdbApiKey: legacyBackupApiKey(payload) || user.tmdbApiKey,
      });
      const switchNow = await confirmDialog({
        title: 'Backup imported',
        message: `Imported as a new profile, "${profile.displayName}". It uses the same TMDB token as this profile.`,
        confirmLabel: 'Switch to it',
        cancelLabel: 'Stay here',
      });
      if (switchNow) {
        setActiveProfileId(profile.id);
        window.location.href = 'main.html';
      }
    } catch (error) {
      console.error('Backup import failed:', error);
      await confirmDialog({ title: "Couldn't import", message: error.message || 'Could not import that backup file.', confirmLabel: 'OK', cancelLabel: 'Close' });
    }
  });
}

// ---------- Online account (serverApi.js) ----------

function showServerError(err, title = 'Something went wrong') {
  console.error(title, err);
  return confirmDialog({ title, message: (err && err.message) || 'Try again in a moment.', confirmLabel: 'OK', cancelLabel: 'Close' });
}

// Runs an account action. A "signed out" reply means the server ended this device's session:
// the profile is removed from the device (decided with the user) and the picker says why.
async function accountAction(action, title) {
  try {
    return await action();
  } catch (err) {
    if (err && err.code === 'signed_out') {
      removeSignedOutProfiles();
      window.location.href = 'login.html';
      return undefined;
    }
    user = getActiveProfile();
    renderSections();
    await showServerError(err, title);
    return undefined;
  }
}

// The picker's create screen does it (it asks for whatever the sign-up mode needs: an invite
// code, or a note for the owner), keeping this profile and its library.
async function makeOnline() {
  const ok = await confirmDialog({
    title: 'Make this an online account?',
    message: `"${user.displayName}" becomes an online account you can sign in to on other devices, and everything in it is kept in sync. Everything stays on this device too.`,
    confirmLabel: 'Continue',
  });
  if (!ok) return;
  window.location.href = `login.html?screen=create&upgrade=${encodeURIComponent(user.id)}`;
}

// The account's email (signing in, and notices about the account). Decided with the user: a
// signed-in device isn't enough, so first prove it's the owner (a code to the current address),
// then a code to the new address. The old address is emailed a link to change it back (the
// server's side).
async function changeEmail() {
  const email = await promptDialog({ title: 'Change your email', label: 'New email', placeholder: 'you@example.com', confirmLabel: 'Next', value: '' });
  if (!email) return;
  const proof = await proveItsYou();
  if (!proof) return;
  if (await accountAction(() => requestEmailChangeCode(user, email, proof), "Couldn't change the email") === undefined) return;
  const code = await promptDialog({ title: 'Check your inbox', label: `The 6-digit code sent to ${email}`, placeholder: '123456', confirmLabel: 'Change email' });
  if (!code) return;
  if (await accountAction(() => confirmEmailChange(user, email, code), "Couldn't change the email") === undefined) return;
  user = getActiveProfile();
  renderSections();
}

// "Confirm it's you" (decided with the user: a signed-in device alone isn't enough): a code to the
// current address. Resolves the proof for requestEmailChangeCode, or null when cancelled.
async function proveItsYou() {
  const current = user.account.email;
  const ok = await confirmDialog({
    title: "Confirm it's you",
    message: `To keep your account safe, changing the email needs a code sent to ${current}.`,
    confirmLabel: 'Email me a code',
  });
  if (!ok) return null;
  if (await accountAction(() => requestCurrentEmailCode(user), "Couldn't send the code") === undefined) return null;
  const code = await promptDialog({ title: 'Check your inbox', label: `The 6-digit code sent to ${current}`, placeholder: '123456', confirmLabel: 'Next' });
  return code ? { currentEmailCode: code } : null;
}

// Signing another device in with this phone (decided with the user, like Discord): scan the QR on
// its sign-in screen (qrScanner.js), see which device it is, and confirm. No camera: sign in
// there with email (decided with the user: no typed fallback).
async function scanSignInQr() {
  const text = await openQrScanner({
    title: 'Scan a sign-in QR code',
    hint: 'Point the camera at the QR code on the other device\'s sign-in screen.',
    accept: value => Boolean(parseQrSignIn(value)),
  });
  const qr = text && parseQrSignIn(text);
  if (!qr) return;
  const request = await accountAction(() => scanQrSignIn(user, qr), "Couldn't read that code");
  if (!request) return;
  const ok = await confirmDialog({
    title: `Sign in on ${request.deviceName}?`,
    message: `It will be signed in to ${user.account.displayName} with everything in it. Only do this for a screen you're using yourself, not one someone sent you or asked you to scan.`,
    confirmLabel: 'Sign in',
  });
  if (!ok) return;
  if (await accountAction(() => approveQrSignIn(user, qr), "Couldn't sign it in") === undefined) return;
  await confirmDialog({ title: 'Signed in', message: `${request.deviceName} is signed in. It shows up under Signed-in devices, where you can sign it out.`, confirmLabel: 'OK', cancelLabel: null });
}

function formatDeviceTime(iso) {
  const date = new Date(iso);
  const days = Math.floor((Date.now() - date) / (24 * 60 * 60 * 1000));
  if (days < 1) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 30) return `${days} days ago`;
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

async function showDevices() {
  // The dialog opens at once with placeholder rows, then fills in.
  const { overlay, modal } = openDialog();
  modal.appendChild(el('h2', null, 'Signed-in devices'));
  const list = el('div', 'device-list');
  renderSkeletonLines(list, 2, 'device-row');
  modal.appendChild(list);
  // On a failure the dialog closes before the error shows.
  const devices = await accountAction(() => listAccountDevices(user).catch(err => { overlay.remove(); throw err; }), "Couldn't load your devices");
  if (!devices) {
    overlay.remove();
    return;
  }
  list.replaceChildren();
  devices.forEach(device => {
    const row = el('div', 'device-row');
    const text = el('div', 'device-row__text');
    text.appendChild(el('span', 'device-row__name', device.current ? `${device.deviceName} (this device)` : device.deviceName));
    text.appendChild(el('span', 'device-row__meta', `Last used ${formatDeviceTime(device.lastUsedAt)} · added ${formatDeviceTime(device.createdAt)}`));
    row.appendChild(text);
    if (!device.current) {
      const out = dialogButton('Sign out', 'secondary');
      out.classList.add('device-row__action');
      out.addEventListener('click', async () => {
        out.disabled = true;
        const result = await accountAction(() => signOutAccountDevice(user, device.id).then(() => true), "Couldn't sign that device out");
        if (result) row.remove();
        else out.disabled = false;
      });
      row.appendChild(out);
    }
    list.appendChild(row);
  });
  modal.appendChild(el('p', 'settings-row__sub', 'Signing a device out removes the account and its library from that device. Everything stays in your account, so signing in again brings it back.'));
  const actions = el('div', 'confirm-actions');
  const done = dialogButton('Done', 'primary');
  done.addEventListener('click', () => overlay.remove());
  actions.appendChild(done);
  modal.appendChild(actions);
}

// ---------- Leaving the account ----------
// Decided with the user: signing out removes the profile from the device, like any sign-out
// (everything is in the account). Leaving for good is "Turn into an offline profile" (keeps the
// library here, with a TMDB token, and deletes the account) or "Delete account and this library".

async function signOutThisDevice() {
  const ok = await confirmDialog({
    title: 'Sign out of this device?',
    message: `"${user.displayName}" and its library are removed from ${isNativeApp() ? 'this device' : 'this browser'}. Everything is saved to your account: sign in again to get it back.`,
    confirmLabel: 'Sign out',
  });
  if (!ok) return;
  // Send anything still waiting first, so nothing is lost.
  await syncNow().catch(() => {});
  if ((await accountAction(() => signOutOnlineAccount(user).then(() => true), "Couldn't sign out")) === undefined) return;
  deleteProfile(user.id);
  window.location.href = 'login.html';
}

// Asks for a TMDB token with the how-to, checks it, and resolves it (null when cancelled).
// An account that already uses its own token skips the question.
function offlineTokenDialog() {
  return new Promise(resolve => {
    const { overlay, modal } = openDialog();
    const form = el('form', 'dialog-form');
    form.appendChild(el('h2', null, 'Turn into an offline profile?'));
    form.appendChild(el('p', null, `"${user.displayName}" stays on this device with everything in it, but:`));
    const ownToken = usesOwnTmdbToken(user) && user.tmdbApiKey;
    const list = el('ul', 'dialog-list');
    [
      "it's no longer backed up to your account or synced. Back up with Export data (Data & backup) from now on;",
      'the online account is deleted: your other devices are signed out and remove it, and your friends lose you;',
      ownToken ? 'it keeps using your own TMDB token.' : 'it needs its own TMDB token, because Watchlog\'s is only for online accounts.',
    ].forEach(text => list.appendChild(el('li', null, text)));
    form.appendChild(list);
    let tokenField = null;
    if (!ownToken) {
      form.appendChild(buildTmdbTokenHowTo());
      tokenField = buildTextField({ label: 'TMDB API Read Access Token', type: 'password', icon: 'lock', placeholder: 'Paste your token', autocomplete: 'off' });
      tokenField.input.spellcheck = false;
      form.appendChild(tokenField);
    }
    const actions = el('div', 'confirm-actions');
    const close = result => { overlay.remove(); resolve(result); };
    const cancel = dialogButton('Cancel', 'secondary');
    cancel.addEventListener('click', () => close(null));
    const go = dialogButton('Turn offline', 'danger');
    go.type = 'submit';
    actions.append(cancel, go);
    form.appendChild(actions);
    modal.appendChild(form);
    if (tokenField) tokenField.input.focus();
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (ownToken) { close(user.tmdbApiKey); return; }
      const token = tokenField.input.value.trim();
      if (!token) { tokenField.setError('Paste your TMDB token.'); return; }
      tokenField.setError(null);
      go.disabled = true;
      go.textContent = 'Checking token…';
      const check = await validateTmdbApiKey(token);
      go.disabled = false;
      go.textContent = 'Turn offline';
      if (!check.ok) { tokenField.setError(check.message); return; }
      close(token);
    });
  });
}

async function turnIntoOfflineProfile() {
  const token = await offlineTokenDialog();
  if (!token) return;
  // Everything the account has comes down first, so the offline profile is complete.
  await syncNow().catch(() => {});
  if ((await accountAction(() => deleteOnlineAccount(user).then(() => true), "Couldn't delete the online account")) === undefined) return;
  updateProfile(user.id, { tmdbApiKey: token });
  user = getActiveProfile();
  renderProfileCard();
  renderSections();
  await confirmDialog({
    title: 'Now an offline profile',
    message: `"${user.displayName}" lives on this device only from now on, and isn't backed up anywhere. Use Export data now and then to keep a copy.`,
    confirmLabel: 'OK',
    cancelLabel: null,
  });
}

async function deleteAccountAndLibrary() {
  const ok = await confirmDialog({
    title: 'Delete the account and this library?',
    message: `This deletes the online account on the server, signs out every device, and removes "${user.displayName}" and its library from this one. Your friends lose you. It can't be undone. To keep your library, choose "Turn into an offline profile" instead.`,
    confirmLabel: 'Delete everything',
    danger: true,
  });
  if (!ok) return;
  if ((await accountAction(() => deleteOnlineAccount(user).then(() => true), "Couldn't delete the account")) === undefined) return;
  deleteProfile(user.id);
  window.location.href = 'login.html';
}

// Changing the account's own TMDB token (only when the owner made it use one): checked with
// TMDB, then saved to the account, so the other devices get it on their next sync.
function changeOwnTmdbToken() {
  const { overlay, modal } = openDialog();
  const form = el('form', 'dialog-form');
  form.appendChild(el('h2', null, 'Your TMDB token'));
  form.appendChild(el('p', null, 'The owner of this Watchlog asked that your account use its own TMDB token. A new one is saved to your account, and your other devices get it too.'));
  const field = buildTextField({ label: 'TMDB API Read Access Token', type: 'password', icon: 'lock', value: user.tmdbApiKey || '', autocomplete: 'off', helper: 'The long token on themoviedb.org → Settings → API' });
  field.input.spellcheck = false;
  form.appendChild(field);
  const actions = el('div', 'confirm-actions');
  const cancel = dialogButton('Cancel', 'secondary');
  cancel.addEventListener('click', () => overlay.remove());
  const save = dialogButton('Save', 'primary');
  save.type = 'submit';
  actions.append(cancel, save);
  form.appendChild(actions);
  modal.appendChild(form);
  field.input.focus();
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const token = field.input.value.trim();
    if (!token) { field.setError('Paste your TMDB token.'); return; }
    if (token === user.tmdbApiKey) { overlay.remove(); return; }
    save.disabled = true;
    save.textContent = 'Checking token…';
    const check = await validateTmdbApiKey(token);
    if (!check.ok) {
      field.setError(check.message);
      save.disabled = false;
      save.textContent = 'Save';
      return;
    }
    const saved = await accountAction(() => saveOwnTmdbToken(user, token), "Couldn't save the token");
    overlay.remove();
    if (saved === undefined) return;
    user = getActiveProfile();
    renderSections();
  });
}

// ---------- Sync (sync.js) ----------

function syncTimeText(iso) {
  const minutes = Math.floor((Date.now() - Date.parse(iso)) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

function syncStatusText(status) {
  if (status.syncing) return 'Syncing…';
  if (status.status === 'error') return `Couldn't sync: ${status.lastError.message}`;
  const waiting = status.pending ? `${status.pending} change${status.pending === 1 ? '' : 's'} waiting to sync` : null;
  if (!status.lastSyncAt) return waiting || 'Not synced yet';
  return waiting ? `${waiting} · last synced ${syncTimeText(status.lastSyncAt)}` : `Synced ${syncTimeText(status.lastSyncAt)}`;
}

// The Sync row, kept up to date when a sync runs on its own (sync.js's SYNC_EVENT).
let currentSyncRow = null;
window.addEventListener(SYNC_EVENT, () => { if (currentSyncRow && currentSyncRow.isConnected) showSyncStatus(currentSyncRow); });

async function showSyncStatus(row) {
  const sub = row.querySelector('.settings-row__sub');
  if (!sub) return;
  try {
    sub.textContent = syncStatusText(await getSyncStatus());
  } catch (error) {
    sub.textContent = "Couldn't read the sync status";
  }
}

async function syncFromSettings(row) {
  if (row.classList.contains('is-busy')) return;
  row.classList.add('is-busy');
  const sub = row.querySelector('.settings-row__sub');
  if (sub) sub.textContent = 'Syncing…';
  await syncNow().catch(() => {});
  row.classList.remove('is-busy');
  await showSyncStatus(row);
}

// The Account section (decided with the user: the online account's rows and the profile's rows
// together). Online: sync, email, own TMDB token (when the owner made it
// use one), devices, switch, sign out, reset, then the two ways to leave the account. Offline:
// make it online, TMDB token, switch, reset, delete.
function accountSection() {
  const account = user.account;
  const switchRow = settingsRow({ label: 'Switch profile', onClick: () => logout() });
  const resetRow = settingsRow({
    label: 'Reset all data',
    sub: account ? 'Empties this library on every signed-in device' : 'Empties this profile\'s library on this device',
    danger: true, action: 'Reset', onClick: resetAllData,
  });
  if (!account || !isSignedIn(user)) {
    return settingsSection('Account', [
      account ? null : settingsRow({ label: 'Make this an online account', sub: 'Sign in to it on your other devices, synced and backed up', onClick: makeOnline }),
      settingsRow({ label: 'TMDB token', sub: 'The API Read Access Token this profile uses', action: 'Change', onClick: () => openProfileDialog({ focusToken: true }) }),
      switchRow,
      resetRow,
      settingsRow({ label: 'Delete profile', sub: 'Removes the profile and all its data from this device', danger: true, action: 'Delete', onClick: deleteThisProfile }),
    ], 'account');
  }
  const syncRow = settingsRow({ label: 'Sync', sub: 'Checking…', action: 'Sync now', onClick: () => syncFromSettings(syncRow) });
  currentSyncRow = syncRow;
  showSyncStatus(syncRow);
  const tokenRow = usesOwnTmdbToken(user)
    ? settingsRow({ label: 'TMDB token', sub: 'Your own, as the owner asked. Saved to your account for all your devices', action: 'Change', onClick: changeOwnTmdbToken })
    : null;
  return settingsSection('Account', [
    syncRow,
    settingsRow({ label: 'Email', sub: account.email ? `${account.email} · you sign in with codes sent here` : 'None yet', action: 'Change', onClick: changeEmail }),
    tokenRow,
    settingsRow({ label: 'Scan a sign-in QR code', sub: 'Sign in on another device: scan the QR on its sign-in screen', onClick: scanSignInQr }),
    settingsRow({ label: 'Signed-in devices', onClick: showDevices }),
    switchRow,
    settingsRow({ label: 'Sign out of this device', sub: 'Removes it from here. Everything stays in your account', action: 'Sign out', onClick: signOutThisDevice }),
    resetRow,
    settingsRow({ label: 'Turn into an offline profile', sub: 'Keeps your library here and deletes the online account', danger: true, action: 'Turn offline', onClick: turnIntoOfflineProfile }),
    settingsRow({ label: 'Delete account and this library', sub: 'Deletes the account on the server and this profile here', danger: true, action: 'Delete', onClick: deleteAccountAndLibrary }),
  ], 'account');
}

// The owner's own section, at the bottom (decided with the user): the admin page.
function adminSection() {
  const account = user.account;
  if (!account || !account.isAdmin || !isSignedIn(user)) return null;
  return settingsSection('Admin', [
    settingsRow({
      label: 'Admin page',
      sub: account.pendingRequests ? `${account.pendingRequests} waiting to join` : 'Sign-ups, invites, accounts and limits',
      badge: account.pendingRequests || null,
      action: 'Open',
      onClick: () => { window.location.href = 'admin.html'; },
    }),
  ], 'admin');
}

// ---------- Account ----------

async function deleteThisProfile() {
  const ok = await confirmDialog({
    title: 'Delete profile?',
    message: `Delete "${user.displayName}" and all of its watched and list data from this phone? This can't be undone.`,
    confirmLabel: 'Delete',
    danger: true,
  });
  if (!ok) return;
  // An online profile's sign-in ends too; the account itself stays (delete it above for that).
  if (user.account) await signOutOnlineAccount(user).catch(() => {});
  deleteProfile(user.id);
  window.location.href = 'login.html';
}

async function resetAllData() {
  const online = Boolean(user.account);
  const ok = await confirmDialog({
    title: 'Reset all data?',
    message: online
      ? `This removes everything in "${user.displayName}"'s library on every device signed in to this account: watched history, lists, Watchlist and favourites. The account, the profile and its settings stay. This can't be undone.`
      : `This removes everything in "${user.displayName}"'s library from this phone: watched history, lists, Watchlist and favourites. The profile, its token and settings stay. This can't be undone.`,
    confirmLabel: 'Reset',
    danger: true,
  });
  if (!ok) return;
  // Online: fetch what the account has first, so the reset deletes that too, and send the
  // deletions straight away. If this device is offline they go on its next sync.
  if (online) await syncNow().catch(() => {});
  await fetch('/api/reset', { method: 'POST', credentials: 'same-origin' });
  if (online) await syncNow().catch(() => {});
  refreshEpisodeNotifications({ force: true }).catch(() => {});
  window.location.href = 'profile.html';
}

// ---------- Sections ----------

// ---------- Privacy (online accounts; server/src/routes/friends.js) ----------
// Decided with the user: who can add you (a public profile is added at once, a private one
// approves each request), your @username, and one switch per thing friends can see
// (serverApi.js's SHARE_SWITCHES). Read from the server each time Settings draws it.

function privacyRows(data) {
  const account = user.account;
  const rows = [
    settingsRow({
      label: 'Friends',
      sub: account.friendRequests ? `${account.friendRequests} waiting for an answer` : 'Find people, answer requests, see your friends',
      badge: account.friendRequests || null,
      onClick: () => { window.location.href = 'friends.html'; },
    }),
  ];
  if (!data) return rows;
  rows.push(settingsRow({
    label: 'Username',
    // Changing it is once a day (decided with the user; the server enforces it).
    sub: data.username ? `@${data.username} · how people find you · you can change it once a day` : 'Not chosen yet. People find you by it.',
    action: data.username ? 'Change' : 'Choose',
    onClick: () => changeUsername(data.username),
  }));
  rows.push(settingsRow({
    label: 'Private profile',
    sub: data.profilePublic
      ? 'Off: anyone can add you as a friend straight away'
      : 'On: people send you a request, and you choose who to accept',
    switchOn: !data.profilePublic,
    onSwitch: on => changeProfilePrivacy(!on, data),
  }));
  SHARE_SWITCHES.forEach(item => rows.push(settingsRow({
    label: item.label,
    sub: item.sub,
    switchOn: Boolean(data.share && data.share[item.key]),
    onSwitch: on => savePrivacy({ share: { [item.key]: on } }),
  })));
  return rows;
}

function drawPrivacy(data, error = null) {
  const old = document.getElementById('privacy');
  if (!old) return;
  const rows = privacyRows(data);
  if (error) rows.push(settingsRow({ label: "Couldn't load your privacy settings", sub: error, action: 'Try again', onClick: () => loadPrivacy() }));
  const fresh = settingsSection('Privacy', rows, 'privacy');
  const note = el('p', 'settings-section__note', 'Only friends ever see your library, and only what is switched on here.');
  fresh.appendChild(note);
  old.replaceWith(fresh);
}

async function loadPrivacy() {
  try {
    drawPrivacy(await getFriends(user));
  } catch (err) {
    drawPrivacy(null, err.message || 'Try again in a moment.');
  }
}

async function savePrivacy(changes) {
  try {
    await setPrivacy(user, changes);
  } catch (err) {
    await confirmDialog({ title: "Couldn't change it", message: err.message || 'Try again.', confirmLabel: 'OK', cancelLabel: 'Close' });
  }
  await loadPrivacy();
}

async function changeProfilePrivacy(makePublic, data) {
  if (makePublic && data.incoming && data.incoming.length) {
    const n = data.incoming.length;
    const ok = await confirmDialog({
      title: 'Make your profile public?',
      message: `Anyone can then add you straight away, and the ${n} request${n === 1 ? '' : 's'} waiting now will be accepted.`,
      confirmLabel: 'Make public',
    });
    if (!ok) {
      await loadPrivacy();
      return;
    }
  }
  await savePrivacy({ profilePublic: makePublic });
}

async function changeUsername(current) {
  const value = await promptDialog({ title: current ? 'Change your username' : 'Choose a username', label: 'Username', placeholder: 'e.g. duarte.c', value: current || '', confirmLabel: 'Save' });
  if (value == null || !value.trim() || value.trim().replace(/^@/, '') === current) return;
  try {
    await setUsername(user, value.trim());
  } catch (err) {
    await confirmDialog({ title: "Couldn't save it", message: err.message || 'Try again.', confirmLabel: 'OK', cancelLabel: 'Close' });
  }
  await loadPrivacy();
}

function privacySection() {
  if (!user.account || !isSignedIn(user)) return null;
  loadPrivacy();
  const placeholder = el('div', 'settings-row skeleton');
  placeholder.setAttribute('aria-hidden', 'true');
  placeholder.appendChild(el('div', 'skeleton-line short skeleton-shimmer'));
  return settingsSection('Privacy', [...privacyRows(null), placeholder], 'privacy');
}

// ---------- Stremio (online accounts; server/src/routes/stremio.js) ----------
// Decided with the user: a personal addon link installed in Stremio marks what's played to 90%
// or more, or ticked, as watched here, puts library adds on a "Stremio" list, and shows the
// Watchlist, Keep watching and lists as rows in Stremio. Stremio keeps the rows it got at
// install, so installing again updates them. Choosing Automatic / Always ask / Check only comes later (the design
// doc's "Choosing how plays are marked"). Read from the server each time Settings draws it.

const STREMIO_NOTE = 'A movie or episode you stop at 90% or later is marked watched, and so is anything you tick watched in Stremio. Titles you add to your Stremio library go on a "Stremio" list. Unticking or removing something in Stremio changes nothing here. Your Watchlist, Keep watching and lists show as rows in Stremio. Needs Stremio Web or a current Stremio app: the old Stremio 4 for Windows never reports what you play.';

function stremioPlayedLabel(item) {
  const episode = item.mediaType === 'tv' && item.seasonNumber != null ? ` S${item.seasonNumber} E${item.episodeNumber}` : '';
  return `${item.title || 'Unknown title'}${episode}${item.rewatch ? ' (again)' : ''}`;
}

// How finished plays and ticks are marked (decided with the user; server/src/routes/stremio.js).
const STREMIO_MODE_OPTIONS = [
  ['check', 'Check only', 'Marked watched, and listed on Home for a week so you can undo a wrong one'],
  ['ask', 'Always ask', 'Waits on Home until you press Mark watched. Ticks too; library adds never wait'],
  ['auto', 'Automatic', 'Marked watched, nothing else to do'],
];

function stremioModeRow(mode) {
  const row = el('div', 'settings-row settings-row--choice');
  const text = el('span', 'settings-row__text');
  text.appendChild(el('span', 'settings-row__label', 'When you finish something'));
  const option = STREMIO_MODE_OPTIONS.find(([id]) => id === mode) || STREMIO_MODE_OPTIONS[2];
  text.appendChild(el('span', 'settings-row__sub', option[2]));
  row.appendChild(text);
  const chips = el('div', 'chip-wrap');
  chips.setAttribute('role', 'group');
  chips.setAttribute('aria-label', 'When you finish something');
  STREMIO_MODE_OPTIONS.forEach(([id, label]) => chips.appendChild(buildChip(label, {
    selected: id === option[0],
    onClick: () => { if (id !== option[0]) stremioAction(profile => setStremioMode(profile, id)); },
  })));
  row.appendChild(chips);
  return row;
}

function stremioRows(data) {
  if (!data) return [];
  if (!data.connected) {
    return [settingsRow({
      label: 'Connect Stremio',
      sub: 'Add the Watchlog addon to Stremio, and what you watch there is marked watched here',
      action: 'Connect',
      onClick: () => stremioAction(connectStremio),
    })];
  }
  const links = data.manifestUrl ? stremioInstallLinks(data.manifestUrl) : null;
  const noLink = 'Make a new link to install it again';
  const rows = [
    settingsRow({
      label: 'Install in the Stremio app',
      sub: links ? 'Opens Stremio, ready to install. Install it again after you make a list, so Stremio shows its row' : noLink,
      disabled: !links,
      onClick: () => { window.location.href = links.app; },
    }),
    settingsRow({
      label: 'Install in Stremio Web',
      sub: links ? 'Opens web.stremio.com, ready to install (or to update the rows)' : noLink,
      disabled: !links,
      onClick: () => { window.open(links.web, '_blank', 'noopener'); },
    }),
    settingsRow({
      label: 'Addon link',
      sub: links ? 'Paste it into Stremio\'s addon search. Keep it to yourself: it stands for your account' : noLink,
      action: 'Copy',
      disabled: !links,
      onClick: () => copyStremioLink(data.manifestUrl),
    }),
    stremioModeRow(data.mode),
    settingsRow({
      label: 'Last heard from Stremio',
      sub: data.lastEventAt ? timeAgo(data.lastEventAt) : 'Not yet. Install the addon, then play something',
    }),
  ];
  if (data.recent && data.recent.length) {
    rows.push(settingsRow({ label: 'Recently marked watched', sub: data.recent.map(stremioPlayedLabel).join(' · ') }));
  }
  rows.push(settingsRow({
    label: 'New link',
    sub: 'The old one stops working, so install the new one in Stremio',
    action: 'New link',
    onClick: async () => {
      const ok = await confirmDialog({ title: 'Make a new link?', message: 'The addon you installed in Stremio stops working. You then install the new link in Stremio.', confirmLabel: 'Make a new link' });
      if (ok) await stremioAction(connectStremio);
    },
  }));
  rows.push(settingsRow({
    label: 'Disconnect',
    sub: 'Stremio stops marking things here. Remove the addon in Stremio too',
    danger: true,
    action: 'Disconnect',
    onClick: async () => {
      const ok = await confirmDialog({ title: 'Disconnect Stremio?', message: 'What you watch in Stremio is no longer marked here. Everything already marked stays.', confirmLabel: 'Disconnect', danger: true });
      if (ok) await stremioAction(disconnectStremio);
    },
  }));
  return rows;
}

function drawStremio(data, error = null) {
  const old = document.getElementById('stremio');
  if (!old) return;
  const rows = stremioRows(data);
  if (error) rows.push(settingsRow({ label: "Couldn't load Stremio", sub: error, action: 'Try again', onClick: () => loadStremio() }));
  const fresh = settingsSection('Stremio', rows, 'stremio');
  fresh.appendChild(el('p', 'settings-section__note', STREMIO_NOTE));
  old.replaceWith(fresh);
}

async function loadStremio() {
  try {
    drawStremio(await getStremioLink(user));
  } catch (err) {
    drawStremio(null, err.message || 'Try again in a moment.');
  }
}

// Connect, New link or Disconnect, then draws the answer (connect's reply has the new link).
async function stremioAction(action) {
  try {
    const reply = await action(user);
    if (reply && reply.connected !== undefined) drawStremio(reply);
    else await loadStremio();
  } catch (err) {
    await confirmDialog({ title: "Couldn't do that", message: err.message || 'Try again.', confirmLabel: 'OK', cancelLabel: null });
  }
}

async function copyStremioLink(link) {
  try {
    await navigator.clipboard.writeText(link);
    await confirmDialog({ title: 'Link copied', message: "Paste it into Stremio's addon search (Addons, then the search box) and press Install.", confirmLabel: 'OK', cancelLabel: null });
  } catch (err) {
    await confirmDialog({ title: 'Your addon link', message: link, confirmLabel: 'OK', cancelLabel: null });
  }
}

function stremioSection() {
  if (!user.account || !isSignedIn(user)) {
    return settingsSection('Stremio', [settingsRow({
      label: 'Stremio',
      sub: 'Marks what you watch in Stremio as watched here. Needs an online account: make this one online under Account',
    })], 'stremio');
  }
  loadStremio();
  const placeholder = el('div', 'settings-row skeleton');
  placeholder.setAttribute('aria-hidden', 'true');
  placeholder.appendChild(el('div', 'skeleton-line short skeleton-shimmer'));
  return settingsSection('Stremio', [placeholder], 'stremio');
}

function renderSections() {
  const current = prefs();
  const container = document.getElementById('settings-sections');
  container.innerHTML = '';
  container.className = 'stack';
  container.style.gap = 'var(--space-6)';

  container.appendChild(settingsSection('Notifications', notificationRows(current), 'notifications'));

  container.appendChild(settingsSection('Library', [
    settingsRow({
      label: 'Region',
      sub: 'For Popular, release dates and reminders',
      value: current.region ? displayName('region', current.region) : `Automatic (${displayName('region', profileRegion(user))})`,
      onClick: chooseRegion,
    }),
    settingsRow({ label: 'Language', sub: 'Titles, overviews and episode names', value: languageName(current.language), onClick: chooseLanguage }),
  ], 'library'));

  const backupNow = user.account ? null : settingsRow({ label: 'Back up now', sub: 'Save a copy to Documents/Watchlog', action: 'Back up', onClick: () => backUpNow(backupNow), disabled: !isNativeApp() });
  const exportRow = settingsRow({ label: 'Export data', sub: exportSub(), action: 'Export', onClick: () => exportData(exportRow) });
  container.appendChild(settingsSection('Data & backup', [
    settingsRow({
      label: 'Auto-backup',
      sub: autoBackupSub(current),
      switchOn: user.account ? false : current.autoBackup,
      disabled: !isNativeApp() || Boolean(user.account),
      onSwitch: on => { savePrefs({ autoBackup: on }); renderSections(); },
    }),
    backupNow,
    exportRow,
    settingsRow({ label: 'Import data', sub: 'Load a backup into this profile, or as a new one', action: 'Import', onClick: () => document.getElementById('import-app-input').click() }),
  ].filter(Boolean), 'data'));

  container.appendChild(accountSection());
  const privacy = privacySection();
  if (privacy) container.appendChild(privacy);
  const privacyLink = document.getElementById('settings-nav-privacy');
  if (privacyLink) privacyLink.hidden = !privacy;
  container.appendChild(stremioSection());

  container.appendChild(settingsSection('About', [
    settingsRow({ label: 'About Watchlog', onClick: () => { window.location.href = 'about.html'; } }),
    settingsRow({ label: "What's new", onClick: () => { window.location.href = 'news.html'; } }),
    settingsRow({ label: 'Send feedback', onClick: () => { window.location.href = 'feedback.html'; } }),
    settingsRow({ label: 'Licences', onClick: () => { window.location.href = 'licences.html'; } }),
  ], 'about'));

  const admin = adminSection();
  if (admin) container.appendChild(admin);
  const adminLink = document.getElementById('settings-nav-admin');
  if (adminLink) adminLink.hidden = !admin;
}

// The web app's version comes from version.json, written when the site is deployed
// (tools/write-web-version.js). Serving public/ locally has none.
async function webVersionLabel() {
  try {
    const response = await fetch('version.json', { cache: 'no-store' });
    if (!response.ok) return 'Watchlog · web preview';
    const info = await response.json();
    if (info.versionName) return `Watchlog · version ${info.versionName} (web)`;
    return info.commit ? `Watchlog · web build ${info.commit}` : 'Watchlog · web';
  } catch (error) {
    return 'Watchlog · web';
  }
}

// The installed version comes from the app's own native plugin.
async function renderVersion() {
  const versionEl = document.getElementById('app-version');
  const plugin = typeof backgroundPlugin === 'function' ? backgroundPlugin() : null;
  if (!isNativeApp() || !plugin) {
    versionEl.textContent = await webVersionLabel();
    return;
  }
  try {
    const info = await plugin.getAppInfo();
    versionEl.textContent = `Watchlog · version ${info.versionName}`;
  } catch (error) {
    versionEl.textContent = 'Watchlog';
  }
}

// Laptops: the sticky section list (the design's WebSettings) marks the section being read.
function initSectionNav() {
  const nav = document.getElementById('settings-nav');
  if (!nav || !isLaptopLayout()) return;
  const links = [...nav.querySelectorAll('a')];
  const update = () => {
    let current = links[0];
    links.forEach(link => {
      const section = document.getElementById(link.getAttribute('href').slice(1));
      if (section && section.getBoundingClientRect().top <= 120) current = link;
    });
    // At the bottom of the page the last sections can't scroll up to the top.
    if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2) current = links[links.length - 1];
    links.forEach(link => {
      link.classList.toggle('is-on', link === current);
      if (link === current) link.setAttribute('aria-current', 'true');
      else link.removeAttribute('aria-current');
    });
  };
  window.addEventListener('scroll', update, { passive: true });
  update();
}

document.addEventListener('DOMContentLoaded', async () => {
  user = await requireLogin();
  if (!user) return;
  renderProfileCard();
  document.getElementById('settings-profile').addEventListener('click', () => openProfileDialog());
  document.getElementById('settings-web-edit').addEventListener('click', () => openProfileDialog());
  renderAppearance();
  renderSections();
  initImport();
  renderVersion();
  initSectionNav();
  // Friends' "Privacy" link: the section is drawn after the page loads.
  if (window.location.hash === '#privacy') {
    const target = document.getElementById('privacy');
    if (target) setTimeout(() => target.scrollIntoView(), 50);
  }
});
