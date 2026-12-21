// The profile picker and sign-in screens (login.html), drawn into #auth one screen at a
// time:
//   home      Who's watching? - the profiles on this device (Edit / Delete), Sign in, Offline
//             profile, Import backup
//   offline   New offline profile (display name + TMDB token); also Edit profile (an online
//             profile's token is optional: it uses the server's), the last step of restoring a
//             backup (backups never contain the token - see backup.js), and adding a token to a
//             signed-out online profile kept as an offline copy
//   import    Import a backup: choose the .json file
//   restore   Ready to restore: what's in the file, then restore it as an offline profile
//   Online accounts (roadmap Phase 3; calls in serverApi.js):
//   signin    Sign in: the account's email (decided with the user: no account keys or
//             passwords), then signin-code, the code emailed to it
//             The Sign in screen also shows a QR for a signed-in phone to scan (qrSignInBlock)
//   create    Create an account: a name and an email, plus what the owner's sign-up mode asks
//             for (an invite code, or a note saying who you are), then create-code, the code
//             emailed to it. Also turns an offline profile into an online one
//             (?screen=create&upgrade=<profile id>, from Settings).
//   waiting   Waiting for the owner's approval (sign-up mode 'approval'): check again, or
//             withdraw the request
//   Online profiles need no TMDB token: they use the server's TMDB proxy, which has the owner's
//   (localApi.js's tmdbAccess). Only offline profiles bring their own.
//   Both code screens have Send again with a countdown (resendLine).
// The screens are plain DOM built from media.js's helpers (ttIcon, buildTextField, el).

const authEl = document.getElementById('auth');
const importInput = document.getElementById('import-backup-input');

// The backup being restored: { payload, fileName } between Import and the final form.
let pendingRestore = null;

function initials(displayName) {
  return displayName.trim().split(/\s+/).map(word => word[0]).slice(0, 2).join('').toUpperCase();
}

// ---------- Small pieces ----------

function authMark() {
  const mark = el('div', 'auth__mark');
  mark.innerHTML = ttIcon('play', { size: 28, filled: true });
  return mark;
}

function authHead({ title, text = null, centred = false, mark = centred }) {
  const head = el('div', `auth__head${centred ? ' auth__head--centred' : ''}`);
  if (mark) head.appendChild(authMark());
  head.appendChild(el('h1', 'auth__title', title));
  if (text) head.appendChild(el('p', 'auth__text', text));
  return head;
}

function backButton(onClick) {
  const back = el('button', 'tt-back auth__back');
  back.type = 'button';
  back.setAttribute('aria-label', 'Back');
  back.innerHTML = ttIcon('back', { size: 20, strokeWidth: 2 });
  back.addEventListener('click', onClick);
  return back;
}

function button(label, variant, onClick, { type = 'button', icon = null } = {}) {
  const b = el('button', `tt-btn tt-btn--${variant}`);
  b.type = type;
  if (icon) b.insertAdjacentHTML('beforeend', ttIcon(icon, { size: 18, strokeWidth: 2 }));
  b.appendChild(document.createTextNode(label));
  if (onClick) b.addEventListener('click', onClick);
  return b;
}

function linkButton(label, onClick) {
  const b = el('button', 'tt-link', label);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

// "New to Watchlog? Create an account" - a line of muted text ending in a link.
function promptLine(text, linkLabel, onClick) {
  const p = el('p', 'auth__prompt', `${text} `);
  p.appendChild(linkButton(linkLabel, onClick));
  return p;
}

function errorLine() {
  const p = el('p', 'auth-error');
  p.hidden = true;
  p.setAttribute('role', 'alert');
  p.show = message => { p.textContent = message; p.hidden = !message; };
  return p;
}

// Offline profile + Import backup, side by side.
function secondaryPair() {
  const row = el('div', 'auth__pair');
  row.appendChild(button('Offline profile', 'secondary', () => show('offline')));
  row.appendChild(button('Import backup', 'secondary', () => show('import')));
  return row;
}

function show(screen, opts = {}) {
  authEl.innerHTML = '';
  window.scrollTo(0, 0);
  SCREENS[screen](opts);
  const first = authEl.querySelector('input');
  if (first && opts.focus !== false && screen !== 'home') first.focus();
}

// ---------- Who's watching? ----------

function profileMeta(profile) {
  const meta = el('span', 'auth-profile__meta');
  // An online profile carries its `account` (serverApi.js).
  if (isPendingAccount(profile) && isSignedIn(profile)) {
    meta.innerHTML = ttIcon('clock', { size: 14 });
    meta.appendChild(document.createTextNode('Waiting for approval'));
  } else if (profile.account) {
    meta.innerHTML = ttIcon('cloud', { size: 14 });
    meta.appendChild(document.createTextNode(isSignedIn(profile) ? 'Synced' : 'Online account · signed out'));
  } else {
    meta.innerHTML = ttIcon('lock', { size: 14 });
    meta.appendChild(document.createTextNode('Offline · this device only'));
  }
  return meta;
}

// A signed-out online profile signs in again; a profile with neither a session nor its own
// token (an offline copy kept at sign-out) gets a token first. Everything else just opens.
function openProfileFromList(profile) {
  if (isPendingAccount(profile) && isSignedIn(profile)) {
    show('waiting', { profileId: profile.id });
    return;
  }
  if (profile.account && !isSignedIn(profile) && !profile.tmdbApiKey) {
    setActiveProfileId(profile.id);
    show('signin');
    return;
  }
  if (!profile.account && !profile.tmdbApiKey) {
    show('offline', { profile, notice: 'To use this profile offline, add your own TMDB token.' });
    return;
  }
  setActiveProfileId(profile.id);
  window.location.href = 'main.html';
}

async function deleteWithConfirm(profile) {
  const ok = await confirmDialog({
    title: `Delete ${profile.displayName}?`,
    message: profile.account
      ? 'This deletes the profile and everything it has tracked on this device, and signs this device out of the online account. The account itself isn\'t deleted.'
      : 'This deletes the profile and everything it has tracked on this device. It can\'t be undone.',
    confirmLabel: 'Delete',
    danger: true,
  });
  if (!ok) return;
  if (profile.account) await signOutOnlineAccount(profile).catch(() => {});
  deleteProfile(profile.id);
  show('home');
}

function renderHome() {
  authEl.appendChild(authHead({ title: "Who's watching?", centred: true }));
  const removed = takeSignedOutNotice();
  if (removed) {
    const note = el('div', 'auth__note');
    note.innerHTML = ttIcon('cloud', { size: 18 });
    const names = removed.map(name => `"${name}"`).join(', ');
    note.appendChild(el('span', null, `This device was signed out of ${names}, so ${removed.length === 1 ? 'it was' : 'they were'} removed from here. Sign in to get everything back.`));
    authEl.appendChild(note);
  }

  const profiles = getProfiles();
  if (profiles.length) {
    const list = el('div', 'auth-profiles');
    profiles.forEach(profile => {
      const row = el('div', 'auth-profile');
      const open = el('button', 'auth-profile__open');
      open.type = 'button';
      open.setAttribute('aria-label', `Open ${profile.displayName}`);
      open.addEventListener('click', () => openProfileFromList(profile));
      open.appendChild(el('span', 'auth-profile__avatar', initials(profile.displayName)));
      const text = el('span', 'auth-profile__text');
      text.appendChild(el('span', 'auth-profile__name', profile.displayName));
      text.appendChild(profileMeta(profile));
      open.appendChild(text);
      row.appendChild(open);

      const edit = el('button', 'auth-profile__action', 'Edit');
      edit.type = 'button';
      edit.setAttribute('aria-label', `Edit ${profile.displayName}`);
      edit.addEventListener('click', () => show('offline', { profile }));
      const del = el('button', 'auth-profile__action auth-profile__action--danger', 'Delete');
      del.type = 'button';
      del.setAttribute('aria-label', `Delete ${profile.displayName}`);
      del.addEventListener('click', () => deleteWithConfirm(profile));
      row.appendChild(edit);
      row.appendChild(del);
      list.appendChild(row);
    });
    authEl.appendChild(list);
  }

  const actions = el('div', 'auth__actions');
  // Decided with the user: making an account is the big button; signing in is the smaller line
  // at the bottom.
  actions.appendChild(button('Create an account', 'primary', () => show('create')));
  actions.appendChild(secondaryPair());
  authEl.appendChild(actions);
  authEl.appendChild(promptLine('Already have an account?', 'Sign in', () => show('signin')));
}

// ---------- New offline profile / Edit / last step of a restore ----------

function renderOfflineForm({ profile = null, restore = null, notice = null } = {}) {
  // An online profile reaches TMDB through the server and can't add its own token (decided with
  // the user), so its Edit is just the name.
  const nameOnly = Boolean(profile && profile.account);
  const tokenOptional = nameOnly;
  authEl.appendChild(backButton(() => show(restore ? 'restore' : 'home')));
  const title = restore ? 'Finish restoring' : profile ? 'Edit profile' : 'New offline profile';
  const text = restore
    ? "Backups don't include a TMDB token, so enter one to finish."
    : nameOnly ? 'Change the name this profile shows.'
    : profile ? 'Change the name or the TMDB token this profile uses.'
      : 'No account, no email. Just a name and your own TMDB token.';
  authEl.appendChild(authHead({ title, text }));
  if (notice) {
    const note = el('div', 'auth__note');
    note.innerHTML = ttIcon('lock', { size: 18 });
    note.appendChild(el('span', null, notice));
    authEl.appendChild(note);
  }

  const form = el('form', 'auth__form');
  form.noValidate = true;
  const nameField = buildTextField({
    label: 'Display name', icon: 'user', placeholder: 'e.g. Sam', autocomplete: 'nickname', maxLength: 40,
    value: restore ? restore.payload.profile.displayName : profile ? profile.displayName : '',
  });
  const tokenField = buildTextField({
    label: 'TMDB API Read Access Token', type: 'password', icon: 'lock', placeholder: 'Paste your token',
    autocomplete: 'off',
    helper: tokenOptional ? 'Optional: this online profile uses Watchlog\'s. Only needed to use it offline.' : 'The long token on themoviedb.org → Settings → API',
    value: restore ? (legacyBackupApiKey(restore.payload) || '') : profile ? (profile.tmdbApiKey || '') : '',
  });
  tokenField.input.spellcheck = false;
  form.appendChild(nameField);
  if (!nameOnly) form.appendChild(tokenField);

  if (!profile) {
    const note = el('div', 'auth__note');
    note.innerHTML = ttIcon('cloud', { size: 18 });
    note.appendChild(el('span', null, 'Everything stays on this device and nothing syncs. Export a backup from Settings to move it to another device.'));
    form.appendChild(note);
  }

  const error = errorLine();
  form.appendChild(error);
  const row = el('div', 'auth__pair');
  row.appendChild(button('Cancel', 'secondary', () => show(restore ? 'restore' : 'home')));
  const submit = button(restore ? 'Restore backup' : profile ? 'Save changes' : 'Create profile', 'primary', null, { type: 'submit' });
  row.appendChild(submit);
  form.appendChild(row);

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const displayName = nameField.input.value.trim();
    const tmdbApiKey = nameOnly ? '' : tokenField.input.value.trim();
    nameField.setError(displayName ? null : 'Enter a name.');
    tokenField.setError(tmdbApiKey || tokenOptional ? null : 'Paste your TMDB token.');
    error.show('');
    if (!displayName || (!tmdbApiKey && !tokenOptional)) return;

    const keyChanged = Boolean(tmdbApiKey) && (!profile || profile.tmdbApiKey !== tmdbApiKey);
    const label = submit.textContent;
    submit.disabled = true;
    try {
      if (keyChanged) {
        submit.textContent = 'Checking token…';
        const check = await validateTmdbApiKey(tmdbApiKey);
        if (!check.ok) {
          tokenField.setError(check.message);
          return;
        }
      }
      if (restore) {
        submit.textContent = 'Restoring…';
        const restored = await restoreBackup(restore.payload, { displayName, tmdbApiKey });
        pendingRestore = null;
        setActiveProfileId(restored.id);
        window.location.href = 'main.html';
        return;
      }
      if (profile && nameOnly) updateProfile(profile.id, { displayName });
      else if (profile) updateProfile(profile.id, { displayName, tmdbApiKey: tmdbApiKey || null });
      else createProfile({ displayName, tmdbApiKey });
      if (notice && profile) { openProfileFromList(getProfiles().find(p => p.id === profile.id)); return; }
      show('home');
    } catch (err) {
      console.error('Saving profile failed:', err);
      error.show(err.message || 'Something went wrong saving that profile.');
    } finally {
      submit.disabled = false;
      submit.textContent = label;
    }
  });
  authEl.appendChild(form);
}

// ---------- Import a backup / Ready to restore ----------

function renderImport({ error: message = '' } = {}) {
  authEl.appendChild(backButton(() => show('home')));
  authEl.appendChild(authHead({
    title: 'Import a backup',
    text: 'Restore a profile from a Watchlog backup file. Your shows, movies, lists and watch history come back as they were.',
  }));
  const drop = el('button', 'auth-drop');
  drop.type = 'button';
  const icon = el('span', 'auth-drop__icon');
  icon.innerHTML = ttIcon('folder', { size: 22 });
  drop.appendChild(icon);
  drop.appendChild(el('span', 'auth-drop__title', 'Choose a backup file'));
  drop.appendChild(el('span', 'auth-drop__text', 'The .json file from Settings → Export data or Auto-backup'));
  drop.addEventListener('click', () => importInput.click());
  authEl.appendChild(drop);
  const error = errorLine();
  error.show(message);
  authEl.appendChild(error);
}

importInput.addEventListener('change', async () => {
  const file = importInput.files[0];
  importInput.value = '';
  if (!file) return;
  try {
    pendingRestore = { payload: await readBackupFile(file), fileName: file.name };
    show('restore');
  } catch (err) {
    console.error('Backup import failed:', err);
    show('import', { error: err.message || "Couldn't read that backup file." });
  }
});

// What a backup holds, for the summary: shows = distinct shows with a watched episode, movies =
// watched movies, lists = the person's own lists (not the Watchlist).
function backupCounts(payload) {
  const data = payload.data;
  return {
    shows: new Set(data.watched_episodes.map(e => e.showId)).size,
    movies: data.watched_movies.length,
    lists: data.lists.filter(l => !l.isDefault).length,
  };
}

function renderRestore() {
  if (!pendingRestore) { show('import'); return; }
  const { payload, fileName } = pendingRestore;
  authEl.appendChild(backButton(() => show('import')));
  authEl.appendChild(authHead({ title: 'Ready to restore', text: "Check what's in the file, then pick how to bring it in." }));

  const card = el('div', 'auth-summary');
  const fileRow = el('div', 'auth-summary__file');
  const check = el('span', 'auth-summary__check');
  check.innerHTML = ttIcon('check', { size: 16, strokeWidth: 2.2 });
  fileRow.appendChild(check);
  fileRow.appendChild(el('span', 'auth-summary__name', fileName));
  fileRow.appendChild(linkButton('Change', () => importInput.click()));
  card.appendChild(fileRow);
  const counts = backupCounts(payload);
  const saved = payload.exportedAt ? new Date(payload.exportedAt) : null;
  [
    ['Profile', payload.profile.displayName],
    ['Shows', counts.shows],
    ['Movies', counts.movies],
    ['Lists', counts.lists],
    ['Saved', saved && !Number.isNaN(saved.getTime()) ? saved.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : 'Unknown'],
  ].forEach(([label, value]) => {
    const row = el('div', 'auth-summary__row');
    row.appendChild(el('span', null, label));
    row.appendChild(el('span', 'auth-summary__value', String(value)));
    card.appendChild(row);
  });
  authEl.appendChild(card);

  const actions = el('div', 'auth__actions');
  actions.appendChild(button('Restore as offline profile', 'primary', () => show('offline', { restore: pendingRestore })));
  actions.appendChild(button('Sign in and restore to my account', 'secondary', () => show('signin', { restore: pendingRestore })));
  authEl.appendChild(actions);
  authEl.appendChild(el('p', 'auth__fine', legacyBackupApiKey(payload)
    ? 'This backup has a TMDB token; you can check it on the next step.'
    : "The backup has no TMDB token, so we'll ask for one next."));
}

// ---------- Online accounts (serverApi.js; hidden until syncing exists) ----------

// Opens a profile, or the page that sent us here (Settings, after making an offline profile an
// online one). A profile still waiting for approval goes to the waiting screen instead.
function openProfile(profileId, next = 'main.html') {
  setActiveProfileId(profileId);
  const profile = getProfiles().find(p => p.id === profileId);
  if (isPendingAccount(profile)) {
    show('waiting', { profileId });
    return;
  }
  window.location.href = next;
}

// After a sign-in (an email code or a device code): the account's profile on this device, if it has one (signed out
// by the server), just gets the new session; otherwise a new profile is made for it (named after
// the account, no TMDB token needed), or the backup being restored becomes that profile. A copy
// kept at sign-out stays a separate offline profile.
async function afterSignIn(signIn, { restore = null } = {}) {
  const existing = profileForAccount(signIn.account.id);
  if (existing && !restore) {
    linkProfileToAccount(existing.id, signIn);
    openProfile(existing.id);
    return;
  }
  let profile;
  if (restore) {
    profile = await restoreBackup(restore.payload, { displayName: restore.payload.profile.displayName, tmdbApiKey: null });
    pendingRestore = null;
  } else {
    profile = createProfile({ displayName: signIn.account.displayName, tmdbApiKey: null });
  }
  linkProfileToAccount(profile.id, signIn);
  openProfile(profile.id);
}

// Signing in, step 1: the account's email gets a code (renderSignInCode is step 2).
function renderSignIn({ restore = null, email = '' } = {}) {
  authEl.appendChild(backButton(() => show(restore ? 'restore' : 'home')));
  authEl.appendChild(authHead({
    title: 'Welcome back',
    text: restore ? 'Sign in, and the backup is restored into your account on this device.' : "Enter your account's email and we'll send you a code to sign in.",
    centred: true,
  }));
  const form = el('form', 'auth__form');
  form.noValidate = true;
  const emailField = buildTextField({ label: 'Email', type: 'email', icon: 'mail', placeholder: 'you@example.com', autocomplete: 'email', inputMode: 'email', value: email });
  form.appendChild(emailField);
  const error = errorLine();
  form.appendChild(error);
  const submit = button('Send code', 'primary', null, { type: 'submit' });
  form.appendChild(submit);
  const botSlot = botCheckSlot();
  form.appendChild(botSlot);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const value = emailField.input.value.trim();
    if (!emailLooksValid(value)) { emailField.setError('Enter the email address on your account.'); return; }
    emailField.setError(null);
    error.show('');
    submit.disabled = true;
    try {
      const reply = await requestSignInCode(value, await passBotCheck(botSlot));
      show('signin-code', { email: value, nextSendAt: reply && reply.nextSendAt, restore });
    } catch (err) {
      if (err.code === 'invalid_email') emailField.setError(err.message);
      else error.show(err.message || 'Something went wrong. Try again.');
    } finally {
      submit.disabled = false;
    }
  });
  authEl.appendChild(form);
  const qrOr = el('div', 'auth__or');
  qrOr.appendChild(el('span', null, 'or'));
  authEl.appendChild(qrOr);
  authEl.appendChild(qrSignInBlock({ restore }));
  if (!restore) {
    const or = el('div', 'auth__or');
    or.appendChild(el('span', null, 'or'));
    authEl.appendChild(or);
    authEl.appendChild(secondaryPair());
    authEl.appendChild(promptLine('New to Watchlog?', 'Create an account', () => show('create')));
  }
}

// ---------- Signing in with your phone (decided with the user, like Discord) ----------
// A QR code for a phone that's signed in to scan (Settings → Scan a sign-in QR code). A request
// lasts 2 minutes and is replaced while the screen is open, up to QR_MAX_CODES times (then a
// button asks for a new one); the screen asks the server every QR_POLL_MS whether the phone has
// approved it, and signs in when it has.
const QR_POLL_MS = 2000;
const QR_MAX_CODES = 15;

function qrSignInBlock({ restore = null } = {}) {
  const box = el('section', 'auth-qr');
  const art = el('div', 'auth-qr__code');
  art.setAttribute('aria-busy', 'true');
  const text = el('div', 'auth-qr__text');
  text.appendChild(el('h2', 'auth-qr__title', 'Sign in with your phone'));
  text.appendChild(el('p', 'auth__fine auth-qr__how', 'Scan it with the camera of a phone that\'s signed in to Watchlog, or in Watchlog: Settings → Scan a sign-in QR code.'));
  const status = el('p', 'auth-qr__status');
  status.setAttribute('role', 'status');
  text.appendChild(status);
  box.append(art, text);

  let login = null;
  let codes = 0;
  let timer = null;
  let busy = false;
  const stop = () => { clearInterval(timer); timer = null; };

  function paused() {
    stop();
    login = null;
    art.replaceChildren();
    const again = button('Show a new code', 'secondary', () => { codes = 0; start(); });
    art.appendChild(again);
    status.textContent = '';
  }

  async function fresh() {
    if (codes >= QR_MAX_CODES) { paused(); return; }
    try {
      login = await startQrLogin();
    } catch (err) {
      login = null;
      art.replaceChildren();
      status.textContent = err.message || "Couldn't make a code. Sign in with your email instead.";
      stop();
      return;
    }
    codes++;
    const svg = buildQrSvg(login.qrText, { size: 168, label: 'QR code to sign in with your phone' });
    art.replaceChildren(svg || el('p', 'auth__fine', "The code can't be drawn here. Sign in with your email instead."));
    art.removeAttribute('aria-busy');
    status.textContent = '';
  }

  async function tick() {
    if (!box.isConnected) { stop(); return; }
    if (!login || busy) return;
    busy = true;
    try {
      if (Date.parse(login.expiresAt) - Date.now() < 3000) { await fresh(); return; }
      const reply = await pollQrLogin(login);
      if (reply.status === 'approved') {
        stop();
        status.textContent = 'Signing in…';
        await afterSignIn(reply, { restore });
        return;
      }
      status.textContent = reply.scanned ? 'Scanned. Confirm on your phone to sign in.' : '';
    } catch (err) {
      if (err.code === 'qr_expired') await fresh();
      // Offline for a moment: keep trying.
    } finally {
      busy = false;
    }
  }

  function start() {
    stop();
    fresh().then(() => { if (login && !timer) timer = setInterval(tick, QR_POLL_MS); });
  }
  start();
  return box;
}

// What the owner's sign-up mode asks for (serverApi.js's getSignupMode):
//   open / first account  a name
//   invite                a name and an invite code
//   approval              a name, a note for the owner, and an optional invite code (which skips
//                         the wait)
//   closed                nothing: it says so
// `upgrade` is an offline profile (from Settings) that becomes this account, keeping its library.
// The @username field (Phase 4, decided with the user): checked as you type ("@ana is free" /
// "taken"), optionally filled with a free suggestion from a name until it's edited by hand.
// field.ensureFree() resolves the username when it's free (checking again), else null with the
// reason shown under the field.
const USERNAME_CHECK_MS = 400;
function usernameField({ profile = null, initial = '' } = {}) {
  const field = buildTextField({ label: 'Username', icon: 'user', placeholder: 'e.g. ana.silva', autocomplete: 'username', maxLength: 21, helper: 'Friends find you by it. Letters, numbers, dots and underscores.' });
  field.input.spellcheck = false;
  field.input.autocapitalize = 'none';
  field.input.value = initial;
  field.edited = Boolean(initial);
  let timer = null;
  let asked = 0;
  const say = (message, ok = false) => {
    field.setError(ok ? null : message);
    if (ok) {
      const hint = field.querySelector('.tt-field__hint');
      hint.textContent = message;
      hint.hidden = false;
    }
    field.classList.toggle('tt-field--ok', ok);
  };
  async function check({ quiet = false } = {}) {
    const raw = field.input.value.trim();
    const name = cleanUsername(raw);
    const mine = ++asked;
    if (!raw) { if (!quiet) say('Pick a username.'); else say(''); return null; }
    if (!name) { say(USERNAME_HINT); return null; }
    try {
      const result = await checkUsername(name, profile);
      if (mine !== asked) return null;
      if (result.available) { say(`@${result.username} is free.`, true); return result.username; }
      say(result.reason === 'invalid' ? USERNAME_HINT : `@${result.username} is taken. Try another.`);
      return null;
    } catch (err) {
      if (mine !== asked) return null;
      say(err.message || "Couldn't check it. Try again.");
      return null;
    }
  }
  field.input.addEventListener('input', () => {
    field.edited = true;
    field.classList.remove('tt-field--ok');
    clearTimeout(timer);
    timer = setTimeout(() => check({ quiet: true }), USERNAME_CHECK_MS);
  });
  // A free suggestion from a name, while the field hasn't been typed in.
  let suggested = 0;
  field.suggestFrom = async name => {
    if (field.edited) return;
    const mine = ++suggested;
    const free = name ? await freeUsernameSuggestion(name, profile).catch(() => null) : null;
    if (mine !== suggested || field.edited) return;
    field.input.value = free || '';
    if (free) say(`@${free} is free.`, true); else say('');
  };
  field.ensureFree = () => { clearTimeout(timer); return check(); };
  return field;
}

async function renderCreate({ upgrade = null, values = null } = {}) {
  const upgrading = upgrade ? getProfiles().find(p => p.id === upgrade && !p.account) : null;
  authEl.appendChild(backButton(() => (upgrading ? openProfile(upgrading.id, 'settings.html') : show('home'))));
  const head = authHead({
    title: upgrading ? 'Make it an online account' : 'Create your account',
    text: 'Track what you watch and pick up where you left off on any device.',
    centred: true,
  });
  authEl.appendChild(head);
  const loading = el('p', 'auth__fine', 'Checking who can join…');
  authEl.appendChild(loading);

  let mode = 'open';
  try {
    mode = (await getSignupMode()).mode;
  } catch (err) {
    // Offline or no server: show the plain form; creating the account will say what's wrong.
  }
  loading.remove();

  if (mode === 'closed') {
    authEl.appendChild(el('p', 'auth__text', "Sign-ups are closed right now. If you know the owner of this Watchlog, ask them to open them or send you an invite."));
    authEl.appendChild(promptLine('Already have an account?', 'Sign in', () => show('signin')));
    return;
  }
  if (mode === 'approval') head.appendChild(el('p', 'auth__text', "The owner lets new people in. Ask below; you can use your account once they've approved it."));

  const form = el('form', 'auth__form');
  form.noValidate = true;
  const nameField = buildTextField({ label: 'Name', icon: 'user', placeholder: 'Your name', autocomplete: 'nickname', maxLength: 40 });
  if (upgrading) nameField.input.value = upgrading.displayName;
  if (values) nameField.input.value = values.displayName;
  form.appendChild(nameField);
  const userField = usernameField({ initial: values && values.username ? values.username : '' });
  form.appendChild(userField);
  let nameTimer = null;
  const suggest = () => { clearTimeout(nameTimer); nameTimer = setTimeout(() => userField.suggestFrom(nameField.input.value.trim()), USERNAME_CHECK_MS); };
  nameField.input.addEventListener('input', suggest);
  if (nameField.input.value.trim() && !userField.edited) suggest();
  const emailField = buildTextField({
    label: 'Email', type: 'email', icon: 'mail', placeholder: 'you@example.com', autocomplete: 'email', inputMode: 'email',
    helper: "You sign in with a code sent here. We'll send one now to check it.",
  });
  if (values) emailField.input.value = values.email;
  form.appendChild(emailField);
  let noteField = null;
  if (mode === 'approval') {
    noteField = buildTextField({ label: 'A note for the owner', icon: 'mail', placeholder: "e.g. Ana's brother", maxLength: 200, helper: 'So they know who you are.' });
    form.appendChild(noteField);
  }
  let inviteField = null;
  if (mode === 'invite' || mode === 'approval') {
    inviteField = buildTextField({
      label: mode === 'invite' ? 'Invite code' : 'Invite code (if you have one)',
      icon: 'lock', placeholder: 'XXXX-XXXX', autocomplete: 'off', maxLength: 12,
      helper: mode === 'invite' ? 'The owner of this Watchlog gives these out.' : "With one, you're in straight away.",
    });
    inviteField.input.spellcheck = false;
    inviteField.input.autocapitalize = 'characters';
    form.appendChild(inviteField);
  }
  const error = errorLine();
  form.appendChild(error);
  if (values && noteField) noteField.input.value = values.note || '';
  if (values && inviteField) inviteField.input.value = values.inviteCode || '';
  const submit = button('Continue', 'primary', null, { type: 'submit' });
  form.appendChild(submit);
  const botSlot = botCheckSlot();
  form.appendChild(botSlot);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const displayName = nameField.input.value.trim();
    const email = emailField.input.value.trim();
    const inviteCode = inviteField ? inviteField.input.value.trim() : '';
    nameField.setError(displayName ? null : 'Enter a name.');
    emailField.setError(emailLooksValid(email) ? null : 'Enter your email address.');
    if (inviteField) inviteField.setError(mode === 'invite' && !inviteCode ? 'Enter your invite code.' : null);
    if (!displayName || !emailLooksValid(email) || (mode === 'invite' && !inviteCode)) return;
    error.show('');
    submit.disabled = true;
    try {
      // The username first, so a taken one is caught before the email code is sent.
      const username = await userField.ensureFree();
      if (!username) return;
      const reply = await requestSignupCode(email, await passBotCheck(botSlot));
      show('create-code', {
        upgrade: upgrading ? upgrading.id : null,
        nextSendAt: reply && reply.nextSendAt,
        form: { mode, displayName, username, email, inviteCode: inviteCode || null, note: noteField ? noteField.input.value.trim() : null },
      });
    } catch (err) {
      console.error('Sending the sign-up code failed:', err);
      if (err.code === 'invalid_email') emailField.setError(err.message);
      else error.show(err.message || 'Something went wrong. Try again.');
    } finally {
      submit.disabled = false;
    }
  });
  authEl.appendChild(form);
  if (!upgrading) authEl.appendChild(promptLine('Already have an account?', 'Sign in', () => show('signin')));
}

// Waiting for the owner's approval. "Check again" asks the server; once approved, the profile
// opens. If the request was declined (the account deleted), it says so.
function renderWaiting({ profileId }) {
  const profile = getProfiles().find(p => p.id === profileId);
  if (!profile || !profile.account) { show('home'); return; }
  authEl.appendChild(backButton(() => { clearActiveProfile(); show('home'); }));
  const head = el('div', 'auth__head auth__head--centred');
  const badge = el('div', 'auth__badge');
  badge.innerHTML = ttIcon('clock', { size: 24 });
  head.appendChild(badge);
  head.appendChild(el('h1', 'auth__title', 'Waiting for approval'));
  head.appendChild(el('p', 'auth__text', `The owner of this Watchlog needs to let "${profile.account.displayName}" in. Check back any time.`));
  authEl.appendChild(head);
  const status = el('p', 'auth__fine');
  status.setAttribute('role', 'status');
  const check = button('Check again', 'primary', async () => {
    check.disabled = true;
    status.textContent = 'Checking…';
    try {
      const data = await refreshOnlineAccount(profile);
      if (data.account.status === 'active') {
        openProfile(profileId);
        return;
      }
      status.textContent = 'Still waiting. You can close the app; your place is kept.';
    } catch (err) {
      status.textContent = err.code === 'signed_out'
        ? "This request was declined or removed. You can withdraw it below, or ask the owner."
        : err.message;
    } finally {
      check.disabled = false;
    }
  });
  authEl.appendChild(check);
  authEl.appendChild(status);
  authEl.appendChild(promptLine('Changed your mind?', 'Withdraw the request', async () => {
    const ok = await confirmDialog({
      title: 'Withdraw your request?',
      message: profile.tmdbApiKey
        ? 'The request is deleted. This profile stays on this device as an offline profile.'
        : 'The request and this profile on this device are deleted.',
      confirmLabel: 'Withdraw',
      danger: true,
    });
    if (!ok) return;
    if (isSignedIn(profile)) await deleteOnlineAccount(profile).catch(() => unlinkProfileAccount(profile.id));
    else unlinkProfileAccount(profile.id);
    if (!profile.tmdbApiKey) deleteProfile(profile.id);
    clearActiveProfile();
    show('home');
  }));
}

// ---------- Email codes ----------

function emailLooksValid(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}

// Where the bot check (serverApi.js's passBotCheck) appears while an email code is being sent.
function botCheckSlot() {
  const slot = el('div', 'bot-check');
  slot.hidden = true;
  return slot;
}

function codeField(label) {
  const field = buildTextField({ label, icon: 'lock', placeholder: '123456', autocomplete: 'one-time-code', maxLength: 6, inputMode: 'numeric' });
  field.input.spellcheck = false;
  return field;
}

function waitLabel(seconds) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

// "Didn't get it?" under a code screen (decided with the user): Send again waits 30 seconds after
// the first code, then 1 minute, then 5 minutes. The server keeps the same waits and says when the
// next may go (nextSendAt), so the countdown matches it. `send(turnstileToken)` sends the code
// again and resolves the server's reply.
function resendLine({ nextSendAt, send }) {
  const wrap = el('div', 'auth__resend');
  // Not a live region: the countdown changes every second. `status` announces what happened.
  const line = el('p', 'auth__prompt');
  const status = el('p', 'auth__fine');
  status.setAttribute('role', 'status');
  const slot = botCheckSlot();
  let readyAt = Date.parse(nextSendAt) || Date.now() + 30 * 1000;
  let timer = null;
  let lastShown = null;

  function render() {
    const left = Math.ceil((readyAt - Date.now()) / 1000);
    if (left > 0) {
      lastShown = 'wait';
      line.textContent = `Didn't get it? Check spam. You can send it again in ${waitLabel(left)}.`;
      return;
    }
    clearInterval(timer);
    timer = null;
    if (lastShown === 'link') return;
    lastShown = 'link';
    line.replaceChildren(document.createTextNode("Didn't get it? Check spam, or "), linkButton('send it again', resend));
  }

  async function resend() {
    lastShown = null;
    line.textContent = 'Sending…';
    status.textContent = '';
    try {
      const reply = await send(await passBotCheck(slot));
      readyAt = Date.parse(reply && reply.nextSendAt) || Date.now() + 60 * 1000;
      status.textContent = 'Sent again. Use the newest code.';
    } catch (err) {
      if (err.code === 'code_wait' && err.retryAfter) readyAt = Date.now() + err.retryAfter * 1000;
      else readyAt = Date.now();
      status.textContent = err.message || "Couldn't send it. Try again.";
    }
    start();
  }

  function start() {
    render();
    if (timer || readyAt <= Date.now()) return;
    timer = setInterval(() => {
      if (!wrap.isConnected) { clearInterval(timer); timer = null; return; }
      render();
    }, 1000);
  }

  wrap.append(line, slot, status);
  start();
  return wrap;
}

// Signing in, step 2: the code from the email.
function renderSignInCode({ email, nextSendAt = null, restore = null }) {
  authEl.appendChild(backButton(() => show('signin', { restore, email })));
  const head = el('div', 'auth__head auth__head--centred');
  const icon = el('div', 'auth__badge');
  icon.innerHTML = ttIcon('mail', { size: 24 });
  head.appendChild(icon);
  head.appendChild(el('h1', 'auth__title', 'Check your inbox'));
  const text = el('p', 'auth__text', 'If an account uses ');
  text.appendChild(el('strong', null, email));
  text.appendChild(document.createTextNode(', we sent it a code. It works for 15 minutes.'));
  head.appendChild(text);
  authEl.appendChild(head);
  const form = el('form', 'auth__form');
  form.noValidate = true;
  const field = codeField('Code from the email');
  form.appendChild(field);
  const error = errorLine();
  form.appendChild(error);
  const submit = button('Sign in', 'primary', null, { type: 'submit' });
  form.appendChild(submit);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const code = field.input.value.trim();
    if (!code) { field.setError('Enter the code from the email.'); return; }
    field.setError(null);
    error.show('');
    submit.disabled = true;
    try {
      await afterSignIn(await signInWithEmailCode(email, code), { restore });
    } catch (err) {
      if (err.code === 'wrong_email_code') field.setError(err.message);
      else error.show(err.message || 'Something went wrong. Try again.');
    } finally {
      submit.disabled = false;
    }
  });
  authEl.appendChild(form);
  authEl.appendChild(resendLine({ nextSendAt, send: token => requestSignInCode(email, token) }));
}

// Sign-up's second step: the code sent to the email. Creating the account needs it.
function renderCreateCode({ form: fields, upgrade = null, nextSendAt = null }) {
  authEl.appendChild(backButton(() => show('create', { upgrade, values: fields })));
  const head = el('div', 'auth__head auth__head--centred');
  const icon = el('div', 'auth__badge');
  icon.innerHTML = ttIcon('mail', { size: 24 });
  head.appendChild(icon);
  head.appendChild(el('h1', 'auth__title', 'Check your inbox'));
  const text = el('p', 'auth__text', 'We sent a code to ');
  text.appendChild(el('strong', null, fields.email));
  text.appendChild(document.createTextNode('. It works for 15 minutes.'));
  head.appendChild(text);
  authEl.appendChild(head);
  const form = el('form', 'auth__form');
  form.noValidate = true;
  const field = codeField('Code from the email');
  form.appendChild(field);
  const error = errorLine();
  form.appendChild(error);
  const submit = button(fields.mode === 'approval' && !fields.inviteCode ? 'Ask to join' : 'Create account', 'primary', null, { type: 'submit' });
  form.appendChild(submit);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const emailCode = field.input.value.trim();
    if (!emailCode) { field.setError('Enter the code from the email.'); return; }
    field.setError(null);
    error.show('');
    submit.disabled = true;
    try {
      const created = await createOnlineAccount(fields.displayName, { email: fields.email, emailCode, username: fields.username, inviteCode: fields.inviteCode, note: fields.note });
      const upgrading = upgrade ? getProfiles().find(p => p.id === upgrade && !p.account) : null;
      const profile = upgrading || createProfile({ displayName: created.account.displayName, tmdbApiKey: null });
      linkProfileToAccount(profile.id, created);
      openProfile(profile.id, upgrading ? 'settings.html' : 'main.html');
    } catch (err) {
      console.error('Creating an account failed:', err);
      if (err.code === 'wrong_email_code') field.setError(err.message);
      // Someone took it in the meantime: back to the form to pick another (the code still works).
      else if (err.code === 'username_taken' || err.code === 'invalid_username') error.show(`${err.message} Go back and pick another username; this code still works for a few minutes.`);
      else error.show(err.message || 'Something went wrong. Try again.');
    } finally {
      submit.disabled = false;
    }
  });
  authEl.appendChild(form);
  authEl.appendChild(resendLine({ nextSendAt, send: token => requestSignupCode(fields.email, token) }));
}

// ---------- An account that has to use its own TMDB token ----------

// The owner chose that this account uses its own TMDB token (server/src/routes/tmdbToken.js).
// Every page sends it here until this device has one (auth.js). First the account is asked for
// one another device saved; otherwise the person adds it, with the how-to. Saved to the account,
// so their other devices don't ask.
async function renderTmdbToken({ profileId, next = 'main.html' }) {
  const profile = getProfiles().find(p => p.id === profileId);
  if (!profile || !profile.account) { show('home'); return; }
  const go = () => { setActiveProfileId(profileId); window.location.href = next; };
  authEl.appendChild(authHead({ title: 'Add your TMDB token' }));
  const waiting = el('p', 'auth__fine', 'Checking your account…');
  waiting.setAttribute('role', 'status');
  authEl.appendChild(waiting);
  try {
    if (await fetchSavedTmdbToken(profile)) { go(); return; }
  } catch (err) {
    if (err.code === 'signed_out') {
      removeSignedOutProfiles();
      show('home');
      return;
    }
    // Offline or the server is busy: asking for the token still works.
  }
  waiting.remove();
  authEl.appendChild(el('p', 'auth__text tmdb-token__lead',
    `The owner of this Watchlog asked that "${profile.account.displayName}" use its own TMDB token. Watchlog gets every movie and show from TMDB. You add it once: your other devices get it from your account.`));
  authEl.appendChild(buildTmdbTokenHowTo());

  const form = el('form', 'auth__form');
  form.noValidate = true;
  const tokenField = buildTextField({
    label: 'TMDB API Read Access Token', type: 'password', icon: 'lock', placeholder: 'Paste your token', autocomplete: 'off',
  });
  tokenField.input.spellcheck = false;
  form.appendChild(tokenField);
  const error = errorLine();
  form.appendChild(error);
  const submit = button('Save token', 'primary', null, { type: 'submit' });
  form.appendChild(submit);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const token = tokenField.input.value.trim();
    tokenField.setError(token ? null : 'Paste your TMDB token.');
    error.show('');
    if (!token) return;
    submit.disabled = true;
    submit.textContent = 'Checking token…';
    try {
      const check = await validateTmdbApiKey(token);
      if (!check.ok) { tokenField.setError(check.message); return; }
      submit.textContent = 'Saving…';
      await saveOwnTmdbToken(getProfiles().find(p => p.id === profileId), token);
      go();
    } catch (err) {
      error.show(err.message || "Couldn't save it. Try again.");
    } finally {
      submit.disabled = false;
      submit.textContent = 'Save token';
    }
  });
  authEl.appendChild(form);
  authEl.appendChild(promptLine('Not now?', 'Switch profile', () => { clearActiveProfile(); show('home'); }));
}

// An online account made before usernames were required (Phase 4): it has to pick one before using
// the app (decided with the user: nothing else on this screen). auth.js sends every page here.
function renderUsername({ profileId, next = 'main.html' }) {
  const profile = getProfiles().find(p => p.id === profileId);
  if (!profile || !profile.account) { show('home'); return; }
  const go = () => { setActiveProfileId(profileId); window.location.href = next; };
  if (!needsUsername(profile)) { go(); return; }
  authEl.appendChild(authHead({
    title: 'Pick a username',
    text: `Every Watchlog account has an @username now: friends find "${profile.account.displayName}" by it. You can change it later in Settings, once a day.`,
    centred: true,
  }));
  const form = el('form', 'auth__form');
  form.noValidate = true;
  const field = usernameField({ profile });
  form.appendChild(field);
  field.suggestFrom(profile.account.displayName);
  const error = errorLine();
  form.appendChild(error);
  const submit = button('Continue', 'primary', null, { type: 'submit' });
  form.appendChild(submit);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    error.show('');
    submit.disabled = true;
    try {
      const username = await field.ensureFree();
      if (!username) return;
      await setUsername(profile, username);
      go();
    } catch (err) {
      if (err.code === 'signed_out') { removeSignedOutProfiles(); show('home'); return; }
      if (err.code === 'username_taken' || err.code === 'invalid_username') field.setError(err.message);
      else error.show(err.message || 'Something went wrong. Try again.');
    } finally {
      submit.disabled = false;
    }
  });
  authEl.appendChild(form);
  field.input.focus();
}

const SCREENS = {
  home: renderHome,
  offline: renderOfflineForm,
  import: renderImport,
  restore: renderRestore,
  signin: renderSignIn,
  'signin-code': renderSignInCode,
  create: renderCreate,
  'create-code': renderCreateCode,
  waiting: renderWaiting,
  'tmdb-token': renderTmdbToken,
  username: renderUsername,
};

// Other pages can open a screen directly: ?screen=offline&profile=<id>&notice=token (a signed-out copy
// that needs its own token), ?screen=signin (a signed-out profile), ?screen=create&upgrade=<id>
// (Settings' "Make this an online account"), ?screen=waiting&profile=<id> (waiting for approval)
// ?screen=pair (old Add a device links: Sign in now, where the QR is), or
// ?screen=tmdb-token&profile=<id>&next=<page> (an account that has to add its own TMDB token), or
// ?screen=username&profile=<id>&next=<page> (an account that has to pick an @username).
// Online profiles the server signed out are removed first (serverApi.js).
(function start() {
  removeSignedOutProfiles();
  const params = new URLSearchParams(window.location.search);
  const screen = params.get('screen');
  const profileParam = params.get('profile') && getProfiles().find(p => p.id === params.get('profile'));
  if (screen === 'offline' && profileParam) {
    show('offline', { profile: profileParam, notice: params.get('notice') === 'token' ? "You're signed out, so this copy needs your own TMDB token to keep working offline." : null });
  } else if (screen === 'tmdb-token' && profileParam) {
    const next = params.get('next') || 'main.html';
    // Only pages of this app (no "//" or scheme), so the link can't send anyone elsewhere.
    show('tmdb-token', { profileId: profileParam.id, next: /^[\w.-]+\.html(\?[^#]*)?$/.test(next) ? next : 'main.html' });
  } else if (screen === 'username' && profileParam) {
    const next = params.get('next') || 'main.html';
    show('username', { profileId: profileParam.id, next: /^[\w.-]+\.html(\?[^#]*)?$/.test(next) ? next : 'main.html' });
  } else if (screen === 'waiting' && profileParam) {
    show('waiting', { profileId: profileParam.id });
  } else if (screen === 'create') {
    // An invite email's link (server/src/routes/admin.js): name, email and code in the #fragment,
    // filled in, then dropped from the address bar.
    const invite = new URLSearchParams(window.location.hash.slice(1));
    const values = invite.get('invite') ? { displayName: invite.get('name') || '', email: invite.get('email') || '', inviteCode: invite.get('invite') } : null;
    if (values) history.replaceState(null, '', window.location.pathname + window.location.search);
    show('create', { upgrade: params.get('upgrade'), values });
  } else if (screen === 'signin') {
    show(screen);
  } else if (screen === 'pair') {
    // Old "Add a device" links (pairing codes went with QR sign-in).
    history.replaceState(null, '', window.location.pathname);
    show('signin');
  } else {
    show('home');
  }
})();

// ---------- Laptop layout: the poster mosaic ----------

// On laptops (the same test as style.css's laptop rules), the sign-in screens sit on the right
// of a split layout with a mosaic of posters on the left (the design's browser layout). The
// posters are this week's trending movies from the server (GET /v1/posters: just poster paths,
// no sign-in needed), loaded from TMDB's image server. Without them (offline, the server's TMDB
// switch off) the mosaic shows plain tiles instead. As drawn: columns of posters, each column
// staggered, tilted, under a fade, with the wordmark and a line about the app.
// The posters fill the whole side whatever the window's size (decided with the user: four
// columns of four left the bottom and sides empty on big screens): the tiles grow a little with
// the side's width, and there are as many columns and rows as cover it, redrawn on resize.
const MOSAIC_OFFSETS = [0, -90, -40, -130];
const MOSAIC_GAP = 16;
let mosaicPosters = null;

// Columns, rows and tile width that cover a side of this size, tilt and stagger included.
function mosaicGrid(width, height) {
  const tile = Math.max(150, Math.min(220, Math.round(width / 4.2)));
  const columns = Math.ceil((width + 160) / (tile + MOSAIC_GAP)) + 1;
  const rows = Math.ceil((height + 260) / (tile * 1.5 + MOSAIC_GAP)) + 1;
  return { tile, columns, rows };
}

function drawPosterArt(mosaic) {
  const old = mosaic.querySelector('.auth__mosaic-art');
  const { tile, columns, rows } = mosaicGrid(mosaic.clientWidth, mosaic.clientHeight);
  if (old && old.dataset.grid === `${tile}:${columns}:${rows}`) return;
  const posters = mosaicPosters || [];
  const art = el('div', 'auth__mosaic-art');
  art.setAttribute('aria-hidden', 'true');
  art.dataset.grid = `${tile}:${columns}:${rows}`;
  art.style.setProperty('--mosaic-tile', `${tile}px`);
  let n = 0;
  for (let c = 0; c < columns; c++) {
    const column = el('div', 'auth__mosaic-col');
    column.style.marginTop = `${MOSAIC_OFFSETS[c % MOSAIC_OFFSETS.length]}px`;
    for (let i = 0; i < rows; i++, n++) {
      const tile = el('div', 'auth__mosaic-tile');
      const path = posters.length ? posters[n % posters.length] : null;
      if (path) {
        const img = document.createElement('img');
        img.src = `https://image.tmdb.org/t/p/w342${path}`;
        img.alt = '';
        img.loading = 'lazy';
        img.decoding = 'async';
        img.addEventListener('error', () => img.remove());
        tile.appendChild(img);
      }
      column.appendChild(tile);
    }
    art.appendChild(column);
  }
  if (old) old.replaceWith(art);
  else mosaic.prepend(art);
}

async function fillPosterMosaic() {
  const mosaic = document.getElementById('auth-mosaic');
  if (!mosaic || mosaic.dataset.filled || !isLaptopLayout()) return;
  mosaic.dataset.filled = '1';
  let posters = [];
  try {
    const response = await fetch(`${serverBaseUrl()}/v1/posters`);
    if (response.ok) posters = ((await response.json()).posters || []).filter(p => typeof p === 'string');
  } catch (error) { /* offline: plain tiles */ }
  mosaicPosters = posters;
  drawPosterArt(mosaic);
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if (isLaptopLayout()) drawPosterArt(mosaic); }, 150);
  });
  const fade = el('div', 'auth__mosaic-fade');
  fade.setAttribute('aria-hidden', 'true');
  const pitch = el('div', 'auth__pitch');
  pitch.appendChild(brandMark('span', 'auth__brand'));
  pitch.appendChild(el('h2', null, 'Every show and movie you watch, in one place.'));
  pitch.appendChild(el('p', null, 'Track episodes, keep a watchlist and see what airs next across your phone and browser.'));
  // The tiles are decoration (hidden above); the wordmark and the line are read out.
  mosaic.removeAttribute('aria-hidden');
  mosaic.append(fade, pitch);
}

fillPosterMosaic();
if (window.matchMedia) {
  const laptop = window.matchMedia(LAPTOP_QUERY);
  if (laptop.addEventListener) laptop.addEventListener('change', fillPosterMosaic);
}
