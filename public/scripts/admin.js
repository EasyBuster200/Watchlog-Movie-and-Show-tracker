// The owner's admin page (admin.html; roadmap Phase 8 part 1), on top of the server's
// /v1/admin/... API (server/src/routes/admin.js). It uses the session of an online profile on
// this device whose account is the admin (the server's ADMIN_ACCOUNT_IDS secret). There's no
// separate admin password: being signed in as the owner on this device is what lets you in.
//
// Sections: notifications on this device (Web Push), sign-up requests (approve / decline),
// numbers, the sign-up mode, invites, users (sign out, suspend, delete), the TMDB proxy's switch
// and daily cap, emails (today's count, lifting the 70 for the day, switches), and the activity
// log. People's libraries are never shown: counts only.
//
// A quick-access list of the sections (drawAdminNav, decided with the user, like Settings'): a
// sticky column on laptops, a sticky row of links on phones, with a count or a mark on sections
// that need a look (adminAlerts): people asking to join, new feedback, server errors, and emails,
// usage, TMDB or backups near a limit.
//
// Two layouts from the same pieces (the design's Admin and WebAdmin): one column on phones;
// on laptops (media.js's isLaptopLayout) the browser shell, a stats strip, then requests,
// accounts and activity as tables in the main column, and the sign-up mode (option cards),
// invites, TMDB, emails, backups and this device in a 360px side column.

const adminEl = document.getElementById('admin');
let adminProfile = null;
let web = false;
// The account whose Manage row is open, kept across re-renders.
let openUserId = null;

const SIGNUP_MODE_TEXT = {
  closed: ['Closed', 'Nobody new can make an account.'],
  invite: ['Invite only', 'New accounts need an invite code from here.'],
  approval: ['Approval', 'Anyone can ask; you approve them here. An invite code skips the wait.'],
  open: ['Open', 'Anyone can make an account (still rate limited).'],
};

const ACTION_TEXT = {
  approve: 'Approved', decline: 'Declined', withdraw: 'Request withdrawn', delete: 'Deleted', suspend: 'Suspended', unsuspend: 'Unsuspended',
  'sign-out': 'Signed out', 'tmdb-mode': 'Changed TMDB token', 'errors.clear': 'Cleared the error log', 'new-key': 'Emailed a new key', 'recovery.cancel': 'Cancelled a recovery', 'invite.create': 'Made an invite', 'invite.send': 'Sent an invite again', 'invite.cancel': 'Cancelled an invite', 'feedback.update': 'Updated feedback', 'feedback.delete': 'Deleted feedback', settings: 'Changed settings', backup: 'Backed up',
};

function adminRequest(method, path, body) {
  return accountRequest(adminProfile, method, `/v1/admin${path}`, body);
}

function when(iso) {
  if (!iso) return 'never';
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return days === 1 ? '1 day ago' : `${days} days ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

function count(n) {
  return Number(n || 0).toLocaleString();
}

// A titled section with a card. Not added to the page: render() places it.
function section(title, id = null) {
  const wrap = el('section', 'settings-section');
  if (id) wrap.id = id;
  const head = el('div', 'admin-section__head');
  head.appendChild(el('h2', 'tt-filter-label settings-section__title', title));
  wrap.appendChild(head);
  const card = el('div', 'settings-card');
  wrap.appendChild(card);
  return { wrap, head, card };
}

function row(label, sub = null, actions = []) {
  const r = el('div', 'settings-row admin-row');
  const text = el('span', 'settings-row__text');
  text.appendChild(el('span', 'settings-row__label', label));
  if (sub) text.appendChild(el('span', 'settings-row__sub', sub));
  r.appendChild(text);
  if (actions.length) {
    const box = el('span', 'admin-row__actions');
    actions.forEach(a => box.appendChild(a));
    r.appendChild(box);
  }
  return r;
}

// `variant`: 'pill' (the small round SettingsRow button), 'secondary', 'primary' or 'danger'.
function smallButton(label, variant, onClick) {
  const b = el('button', variant === 'pill' ? 'settings-row__btn' : `admin-btn admin-btn--${variant}`, label);
  b.type = 'button';
  b.addEventListener('click', async () => {
    b.disabled = true;
    try { await onClick(); } finally { b.disabled = false; }
  });
  return b;
}

async function act(run, failTitle = "That didn't work") {
  try {
    const result = await run();
    await render();
    return result;
  } catch (err) {
    await confirmDialog({ title: failTitle, message: err.message || 'Something went wrong. Try again.', confirmLabel: 'OK' });
    return undefined;
  }
}

function message(title, text, extra = []) {
  adminEl.innerHTML = '';
  const card = el('div', 'settings-card admin-message');
  card.appendChild(el('h2', null, title));
  card.appendChild(el('p', null, text));
  extra.forEach(node => card.appendChild(node));
  adminEl.appendChild(card);
}

// ---------- Which profile on this device is the owner ----------

async function findAdminProfile() {
  const activeId = getActiveProfileId();
  // A pending profile counts too: the owner's own account may be waiting (see requireAdmin).
  const signedIn = getProfiles().filter(p => isSignedIn(p))
    .sort((a, b) => (b.id === activeId) - (a.id === activeId));
  let firstAccount = null;
  for (const profile of signedIn) {
    try {
      const data = await refreshOnlineAccount(profile);
      if (data.isAdmin) return { profile: getProfiles().find(p => p.id === profile.id) };
      if (!firstAccount) firstAccount = data.account;
    } catch (err) {
      if (err.code === 'offline' || err.code === 'unavailable') return { error: err };
    }
  }
  return { notAdmin: firstAccount };
}

// ---------- Notifications on this device (Web Push) ----------

// The helpers (webPushSupported, setDevicePush, ...) are in serverApi.js, shared with Settings,
// where the same device turns on episode, release and recap notifications.

function renderPush(serverHasPush) {
  const { wrap, card } = section('This device', 'device');
  if (!serverHasPush) {
    card.appendChild(row('Notifications', 'Not set up on the server yet (the VAPID keys, see docs/DEVELOPMENT.md).'));
    return wrap;
  }
  if (!webPushSupported()) {
    card.appendChild(row('Notifications', isNativeAppPlatform()
      ? "The Android app can't get these yet. Open the admin page in a browser, or add Watchlog to an iPhone's Home Screen."
      : "This browser can't receive push notifications."));
    return wrap;
  }
  if (onIphoneBrowserTab()) {
    card.appendChild(row('Notifications', 'On iPhone, add Watchlog to the Home Screen (Share → Add to Home Screen) and open the admin page from there.'));
    return wrap;
  }
  const subscribed = devicePushKinds(adminProfile).requests && Notification.permission === 'granted';
  const label = web ? 'Notify me here' : 'Notify me on this device';
  const sw = buildSwitch('Notify me on this device', subscribed, async on => {
    try {
      await setDevicePush(adminProfile, { requests: on });
    } catch (err) {
      sw.setOn(!on);
      await confirmDialog({ title: "Couldn't change notifications", message: err.message || 'Try again.', confirmLabel: 'OK' });
    }
  });
  const r = row(label, 'When someone asks to join, or withdraws their request');
  r.appendChild(sw);
  card.appendChild(r);
  card.appendChild(row('Send a test', null, [smallButton('Send', 'pill', async () => {
    try {
      const result = await accountRequest(adminProfile, 'POST', '/v1/push/test');
      await confirmDialog({ title: 'Test sent', message: result.sent ? `Sent to ${result.sent} device${result.sent === 1 ? '' : 's'}.` : 'No device has notifications on yet.', confirmLabel: 'OK' });
    } catch (err) {
      await confirmDialog({ title: "Couldn't send", message: err.message, confirmLabel: 'OK' });
    }
  })]));
  return wrap;
}

// ---------- Sections ----------

// `withdrawn`: requests the person took back in the last week, so one you were told about doesn't
// just vanish. Nothing to answer, so they aren't counted.
function renderRequests(users, withdrawn) {
  const pending = users.filter(u => u.status === 'pending');
  const { wrap, card } = section(pending.length ? `Asking to join (${pending.length})` : 'Asking to join', 'requests');
  if (!pending.length && !withdrawn.length) {
    card.appendChild(row(web ? 'Nobody is waiting. New requests show up here, and on this device if notifications are on.' : 'Nobody is waiting', null));
    card.lastChild.classList.add('admin-row--quiet');
    return wrap;
  }
  pending.forEach(user => {
    const sub = [user.requestNote ? `"${user.requestNote}"` : 'No note', `asked ${when(user.createdAt)}`].join(' · ');
    const r = row(user.displayName, sub, [
      smallButton('Decline', 'secondary', () => act(async () => {
        const ok = await confirmDialog({ title: `Decline ${user.displayName}?`, message: 'Their request is deleted. They can ask again.', confirmLabel: 'Decline', danger: true });
        if (ok) await adminRequest('DELETE', `/users/${user.id}`);
      })),
      // Decided with the user: when approving, choose whether they may use your TMDB token or
      // have to add their own (they're asked for it, and the email says how to get one).
      smallButton('Approve, own token needed', 'secondary', () => act(() => adminRequest('POST', `/users/${user.id}/approve`, { tmdbMode: 'own' }))),
      smallButton('Approve', 'primary', () => act(() => adminRequest('POST', `/users/${user.id}/approve`, { tmdbMode: 'shared' }))),
    ]);
    r.classList.add('admin-request');
    const avatar = el('span', 'admin-request__avatar web-only', '?');
    avatar.setAttribute('aria-hidden', 'true');
    r.insertBefore(avatar, r.firstChild);
    card.appendChild(r);
  });
  withdrawn.forEach(request => {
    const r = row(request.name, `Withdrew their request ${when(request.at)}`, [el('span', 'tt-pill tt-pill--neutral', 'Withdrawn')]);
    r.classList.add('admin-row--quiet');
    card.appendChild(r);
  });
  return wrap;
}

function backupNote(overview) {
  const backup = overview.lastBackup
    ? `Last backup: ${overview.lastBackup.at ? when(overview.lastBackup.at) : overview.lastBackup.key}${web ? ' (Sundays 03:00 UTC)' : ''}`
    : 'No backup yet (Sundays 03:00 UTC)';
  return `${backup}${overview.accounts.suspended ? ` · ${overview.accounts.suspended} suspended` : ''}`;
}

// Phone: StatTiles. Laptop: one card of five numbers, TMDB use with a progress bar.
function renderNumbers(overview) {
  const cap = overview.settings.tmdbDailyCap;
  if (web) {
    const wrap = el('div', 'admin-glance');
    const strip = el('section', 'settings-card admin-stats');
    strip.setAttribute('aria-label', 'At a glance');
    const stat = (value, label) => {
      const s = el('div', 'admin-stat');
      s.append(el('b', null, value), el('span', null, label));
      strip.appendChild(s);
      return s;
    };
    stat(count(overview.accounts.active), 'Accounts');
    stat(count(overview.activeLast7Days), 'Active this week');
    stat(count(overview.devices), 'Signed-in devices');
    const tmdb = stat(count(overview.tmdbToday), `TMDB today · cap ${count(cap)}`);
    const bar = buildProgressBar(overview.tmdbToday, cap, 'TMDB requests today');
    bar.classList.add('admin-stat__bar');
    tmdb.appendChild(bar);
    stat(count(overview.syncRecords), 'Synced records');
    wrap.appendChild(strip);
    wrap.appendChild(el('p', 'admin-note', backupNote(overview)));
    return wrap;
  }
  const wrap = el('section', 'settings-section');
  wrap.appendChild(el('h2', 'tt-filter-label settings-section__title', 'At a glance'));
  const grid = el('div', 'stat-grid admin-tiles');
  grid.appendChild(buildStatTile(count(overview.accounts.active), 'Accounts'));
  grid.appendChild(buildStatTile(count(overview.activeLast7Days), 'Active this week'));
  grid.appendChild(buildStatTile(count(overview.devices), 'Signed-in devices'));
  grid.appendChild(buildStatTile(count(overview.syncRecords), 'Synced records'));
  grid.appendChild(buildStatTile(count(overview.tmdbToday), `TMDB today (cap ${cap})`, { wide: true }));
  wrap.appendChild(grid);
  wrap.appendChild(el('p', 'settings-row__sub admin-note', backupNote(overview)));
  return wrap;
}

// Phone: chips and the chosen mode's description. Laptop: OptionCards.
function renderSignupMode(settings) {
  const { wrap, card } = section('Who can join', 'signup');
  const pick = mode => act(() => adminRequest('PATCH', '/settings', { signupMode: mode }));
  if (web) {
    card.classList.add('admin-modes');
    card.setAttribute('role', 'radiogroup');
    card.setAttribute('aria-label', 'Sign-up mode');
    Object.entries(SIGNUP_MODE_TEXT).forEach(([mode, [label, text]]) => {
      const on = settings.signupMode === mode;
      const option = el('button', `tt-option${on ? ' tt-option--on' : ''}`);
      option.type = 'button';
      option.setAttribute('role', 'radio');
      option.setAttribute('aria-checked', on ? 'true' : 'false');
      const dot = el('span', 'tt-option__dot');
      dot.setAttribute('aria-hidden', 'true');
      const words = el('span', 'tt-option__text');
      words.append(el('span', 'tt-option__label', label), el('span', 'tt-option__desc', text));
      option.append(dot, words);
      if (!on) option.addEventListener('click', () => pick(mode));
      card.appendChild(option);
    });
    return wrap;
  }
  const block = el('div', 'settings-block');
  const chips = el('div', 'chip-wrap');
  chips.setAttribute('role', 'group');
  chips.setAttribute('aria-label', 'Sign-up mode');
  Object.entries(SIGNUP_MODE_TEXT).forEach(([mode, [label]]) => {
    chips.appendChild(buildChip(label, { selected: settings.signupMode === mode, onClick: () => pick(mode) }));
  });
  block.appendChild(chips);
  block.appendChild(el('p', 'settings-row__sub admin-mode-text', SIGNUP_MODE_TEXT[settings.signupMode][1]));
  card.appendChild(block);
  return wrap;
}

function inviteStatus(invite) {
  if (invite.usedAt) return `Used by ${invite.usedBy || 'a deleted account'} ${when(invite.usedAt)}`;
  if (Date.parse(invite.expiresAt) <= Date.now()) return 'Expired';
  return `Unused · expires ${new Date(invite.expiresAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`;
}

// Decided with the user: an invite is for a person. Their name and email; the server emails
// them the code and a link that fills everything in, and the code only works with that address.
// An email that already has an account gets nothing (the dialog says so).
function newInvite() {
  return new Promise(resolve => {
    const { overlay, modal } = openDialog();
    const form = el('form', 'dialog-form');
    form.appendChild(el('h2', null, 'New invite'));
    form.appendChild(el('p', null, "They get an email with a code that lets them straight in. It works once, with that address only, for 7 days."));
    const nameField = buildTextField({ label: 'Name', icon: 'user', placeholder: 'e.g. Mum', maxLength: 60 });
    const emailField = buildTextField({ label: 'Email', type: 'email', icon: 'mail', placeholder: 'them@example.com', autocomplete: 'off', inputMode: 'email' });
    const error = el('p', 'auth-error');
    error.hidden = true;
    const actions = el('div', 'confirm-actions');
    const close = result => { overlay.remove(); resolve(result); };
    const cancel = dialogButton('Cancel', 'secondary');
    cancel.addEventListener('click', () => close(null));
    const send = dialogButton('Send invite', 'primary');
    send.type = 'submit';
    actions.append(cancel, send);
    form.append(nameField, emailField, error, actions);
    modal.appendChild(form);
    nameField.input.focus();
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const name = nameField.input.value.trim();
      const email = emailField.input.value.trim();
      nameField.setError(name ? null : 'Enter their name.');
      emailField.setError(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? null : 'Enter their email address.');
      if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return;
      error.hidden = true;
      send.disabled = true;
      send.textContent = 'Sending…';
      try {
        const made = await adminRequest('POST', '/invites', { name, email, days: 7 });
        close(made);
        await confirmDialog({ title: 'Invite sent', message: `${name} has an email at ${made.invite.email} with their code. You can show it or send it again from Invites while it's unused.`, confirmLabel: 'OK', cancelLabel: null });
        await render();
      } catch (err) {
        error.textContent = err.message || "Couldn't send the invite. Try again.";
        error.hidden = false;
        send.disabled = false;
        send.textContent = 'Send invite';
      }
    });
  });
}

// An unused invite's code, hidden until Show (GET /invites/:id/code; it's kept encrypted).
function inviteCodeRow(invite) {
  const r = row(invite.name || 'Invite', [invite.email, inviteStatus(invite)].filter(Boolean).join(' · '));
  const text = r.querySelector('.settings-row__text');
  const codeEl = el('span', 'admin-invite__code', '••••-••••');
  text.appendChild(codeEl);
  const box = el('span', 'admin-row__actions');
  let shown = false;
  const show = smallButton('Show', 'pill', async () => {
    if (shown) {
      codeEl.textContent = '••••-••••';
      show.textContent = 'Show';
      shown = false;
      return;
    }
    try {
      const { code } = await adminRequest('GET', `/invites/${invite.id}/code`);
      codeEl.textContent = code;
      show.textContent = 'Hide';
      shown = true;
    } catch (err) {
      await confirmDialog({ title: "Couldn't show it", message: err.message || 'Try again.', confirmLabel: 'OK', cancelLabel: null });
    }
  });
  const again = smallButton('Send again', 'pill', async () => {
    const ok = await confirmDialog({ title: `Send ${invite.name || 'the invite'} the email again?`, message: `The same code goes to ${invite.email}.`, confirmLabel: 'Send again' });
    if (!ok) return;
    const sent = await act(() => adminRequest('POST', `/invites/${invite.id}/send`), "Couldn't send it");
    if (sent) await confirmDialog({ title: 'Sent', message: `It's on its way to ${invite.email}.`, confirmLabel: 'OK', cancelLabel: null });
  });
  const cancel = smallButton('Cancel', 'pill', () => act(() => adminRequest('DELETE', `/invites/${invite.id}`)));
  box.append(show, again, cancel);
  r.appendChild(box);
  r.classList.add('admin-invite');
  return r;
}

// Unused invites with their codes first (Show, Send again, Cancel), then used and expired ones.
// Invites made before codes were kept (migration 0015) can only be cancelled.
function renderInvites(invites) {
  const { wrap, head, card } = section('Invites', 'invites');
  if (web) {
    head.appendChild(smallButton('New invite', 'primary', newInvite));
  } else {
    card.appendChild(row('New invite', 'Email someone a code that lets them straight in', [smallButton('Invite', 'primary', newInvite)]));
  }
  const isOpen = invite => !invite.usedAt && Date.parse(invite.expiresAt) > Date.now();
  const shown = [...invites.filter(isOpen), ...invites.filter(i => !isOpen(i))].slice(0, 30);
  shown.forEach(invite => {
    if (isOpen(invite) && invite.hasCode) {
      card.appendChild(inviteCodeRow(invite));
      return;
    }
    const sub = [invite.email, inviteStatus(invite), isOpen(invite) ? 'code not kept' : null].filter(Boolean).join(' · ');
    card.appendChild(row(invite.name || 'Invite', sub, isOpen(invite) ? [
      smallButton('Cancel', 'pill', () => act(() => adminRequest('DELETE', `/invites/${invite.id}`))),
    ] : []));
  });
  if (web) {
    if (!shown.length) card.appendChild(row('No invites yet', null));
    wrap.appendChild(el('p', 'admin-note', 'Emailed to the person; each works once, with their address only, for 7 days.'));
  }
  return wrap;
}

// What the Manage row offers for one account; each asks first where it can't be undone.
function userActions(user) {
  const actions = [];
  const add = (label, variant, run) => actions.push(smallButton(label, variant, run));
  if (user.devices) add('Sign out all their devices', 'secondary', () => act(() => adminRequest('POST', `/users/${user.id}/sign-out`)));
  // Whose TMDB token they use. Switching to their own: their devices ask for one on the next
  // open, and they're emailed how to get it. Back to yours: their saved token is deleted.
  if (user.tmdbMode === 'own') {
    add('Let them use your TMDB token', 'secondary', async () => {
      const ok = await confirmDialog({
        title: `Let ${user.displayName} use your TMDB token?`,
        message: 'Their devices go back to your token through Watchlog, and the token they saved to their account is deleted.',
        confirmLabel: 'Use my token',
      });
      if (ok) await act(() => adminRequest('POST', `/users/${user.id}/tmdb-mode`, { mode: 'shared' }));
    });
  } else {
    add('Require their own TMDB token', 'secondary', async () => {
      const ok = await confirmDialog({
        title: `Require ${user.displayName}'s own TMDB token?`,
        message: "Your token stops working for them at once. The next time they open Watchlog it asks for their own token (once: it's saved to their account), and they're emailed how to get one. Their library stays.",
        confirmLabel: 'Require their own',
      });
      if (ok) await act(() => adminRequest('POST', `/users/${user.id}/tmdb-mode`, { mode: 'own' }));
    });
  }
  if (user.status === 'suspended') add('Unsuspend', 'secondary', () => act(() => adminRequest('POST', `/users/${user.id}/unsuspend`)));
  if (user.status === 'active') {
    add('Suspend', 'secondary', async () => {
      const ok = await confirmDialog({ title: `Suspend ${user.displayName}?`, message: "They're signed out everywhere and can't sign in until you unsuspend them. Their data stays.", confirmLabel: 'Suspend', danger: true });
      if (ok) await act(() => adminRequest('POST', `/users/${user.id}/suspend`));
    });
  }
  add('Delete account', 'danger', async () => {
    const ok = await confirmDialog({ title: `Delete ${user.displayName}?`, message: 'Their account and everything synced to it is deleted from the server. What their devices hold stays there. This can\'t be undone.', confirmLabel: 'Delete', danger: true });
    if (ok) await act(() => adminRequest('DELETE', `/users/${user.id}`));
  });
  return actions;
}

// The design's StatusPill: Active or Suspended.
function statusPill(user) {
  if (user.status === 'suspended') return el('span', 'tt-pill tt-pill--danger', 'Suspended');
  return el('span', 'tt-pill tt-pill--success', 'Active');
}

function manageButton(user, group) {
  const open = openUserId === user.id;
  const b = el('button', web ? 'admin-btn admin-btn--secondary' : 'settings-row__btn', 'Manage');
  b.type = 'button';
  b.setAttribute('aria-expanded', open ? 'true' : 'false');
  b.addEventListener('click', () => {
    openUserId = openUserId === user.id ? null : user.id;
    const nowOpen = openUserId === user.id;
    document.querySelectorAll('.admin-user__actions').forEach(node => node.remove());
    document.querySelectorAll('.admin-user [aria-expanded]').forEach(node => node.setAttribute('aria-expanded', 'false'));
    b.setAttribute('aria-expanded', nowOpen ? 'true' : 'false');
    if (nowOpen) group.appendChild(userActionsRow(user));
  });
  return b;
}

function userActionsRow(user) {
  const box = el('div', 'admin-user__actions');
  userActions(user).forEach(b => box.appendChild(b));
  return box;
}

function renderUsers(users) {
  const others = users.filter(u => u.status !== 'pending');
  const { wrap, card } = section(`Accounts (${others.length})`, 'accounts');
  if (web) {
    card.classList.add('admin-table', 'admin-table--users');
    const head = el('div', 'admin-trow admin-trow--head');
    ['Name', 'Status', 'Last seen', 'Devices', 'Records', ''].forEach((label, i) => head.appendChild(el('span', i === 3 || i === 4 ? 'num' : null, label)));
    card.appendChild(head);
  }
  others.forEach(user => {
    const group = el('div', 'admin-user');
    if (web) {
      const r = el('div', 'admin-trow');
      const name = el('span', 'admin-trow__name', user.displayName);
      if (user.isAdmin) name.appendChild(el('span', 'admin-trow__you', 'You · admin'));
      const status = el('span', 'admin-trow__status');
      status.appendChild(statusPill(user));
      if (user.tmdbMode === 'own') status.appendChild(el('span', 'tt-pill admin-token-pill', user.hasOwnToken ? 'Own token' : 'Needs token'));
      const manage = el('span', 'num');
      if (!user.isAdmin) manage.appendChild(manageButton(user, group));
      r.append(name, status, el('span', null, when(user.lastSeen)), el('span', 'num', count(user.devices)), el('span', 'num', count(user.records)), manage);
      group.appendChild(r);
    } else {
      const label = user.isAdmin ? `${user.displayName} (you, admin)` : user.displayName;
      const sub = [user.status === 'suspended' ? 'suspended' : null,
        user.tmdbMode === 'own' ? (user.hasOwnToken ? 'own TMDB token' : 'needs a TMDB token') : null, `last seen ${when(user.lastSeen)}`, `${user.devices} device${user.devices === 1 ? '' : 's'}`, `${count(user.records)} records`].filter(Boolean).join(' · ');
      const r = row(label, sub);
      if (!user.isAdmin) r.appendChild(manageButton(user, group));
      group.appendChild(r);
    }
    if (openUserId === user.id && !user.isAdmin) group.appendChild(userActionsRow(user));
    card.appendChild(group);
  });
  return wrap;
}

function renderTmdb(settings) {
  const { wrap, card } = section(web ? 'TMDB' : 'Movie and show information (TMDB)', 'tmdb');
  const r = row(web ? 'For online accounts' : 'TMDB for online accounts', settings.tmdbProxy === 'on' ? 'On: online accounts use your TMDB token' : 'Paused: online accounts get no posters or details');
  r.appendChild(buildSwitch('TMDB for online accounts', settings.tmdbProxy === 'on', on => act(() => adminRequest('PATCH', '/settings', { tmdbProxy: on ? 'on' : 'off' }))));
  card.appendChild(r);
  const cap = web ? count(settings.tmdbDailyCap) : settings.tmdbDailyCap;
  card.appendChild(row('Daily cap', `${cap} requests a day for everyone together`, [smallButton('Change', 'pill', async () => {
    const value = await promptDialog({ title: 'Daily cap', label: 'Requests per day (100 to 90000)', value: String(settings.tmdbDailyCap), confirmLabel: 'Save' });
    if (value !== null) await act(() => adminRequest('PATCH', '/settings', { tmdbDailyCap: Number(value) }));
  })]));
  return wrap;
}

// ---------- Emails (server/src/email.js) ----------
// Decided with the user: Resend sends 100 a day; everything but sign-in and sign-up codes stops at
// 70, so the last 30 are kept for people getting in. "Lift" lets the rest use all 100 until
// midnight UTC. The owner gets a push at 70 (devices with "Notify me" on). Three kinds can be
// switched off.

const EMAIL_SWITCH_ROWS = [
  { key: 'emailCodes', label: 'Sign-in and sign-up codes', on: 'On', off: "Off: nobody can sign in on a new device or make an account. Add a device (QR code) still works." },
  { key: 'emailRequester', label: 'Answers to join requests', on: "On: approved, declined, and how to add a TMDB token", off: 'Off: people who asked to join aren\'t told' },
  { key: 'emailOwner', label: 'Your alerts', on: 'On: an email for each join request, withdrawn request and bug report', off: 'Off: push notifications and this page still tell you' },
];

function overrideUntil(settings) {
  const until = settings.emailOverrideUntil && Date.parse(settings.emailOverrideUntil);
  return until && until > Date.now() ? until : null;
}

async function setEmailSwitch(item, on) {
  if (item.key === 'emailCodes' && !on) {
    const ok = await confirmDialog({
      title: 'Stop emailing codes?',
      message: "Nobody can sign in on a new device or make an account until you switch them back on. Devices already signed in aren't affected, and Add a device (QR code) still works.",
      confirmLabel: 'Stop codes',
      danger: true,
    });
    if (!ok) { await render(); return; }
  }
  await act(() => adminRequest('PATCH', '/settings', { [item.key]: on ? 'on' : 'off' }));
}

function renderEmails(overview) {
  const { wrap, card } = section('Emails', 'emails');
  const emails = overview.emails || { today: 0, perDay: 100, othersPerDay: 70 };
  const settings = overview.settings;
  const lifted = overrideUntil(settings);
  if (emails.configured === false) card.appendChild(row("Email isn't set up", 'RESEND_API_KEY is missing on this server, so nothing is sent.'));
  card.appendChild(meterRow('Sent today', emails.today, emails.perDay, {
    extra: lifted ? 'everything may use all of them today' : `others stop at ${emails.othersPerDay}; the rest are for codes`,
  }));
  const until = lifted ? new Date(lifted).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : null;
  card.appendChild(row(
    `Lift the ${emails.othersPerDay} limit`,
    lifted
      ? `Lifted until midnight UTC (${until} here): every email may use all ${emails.perDay}.`
      : `Join answers, your alerts and email changes stop at ${emails.othersPerDay} a day. For an emergency, let them use all ${emails.perDay} until midnight UTC.`,
    [smallButton(lifted ? 'Undo' : 'Lift', 'pill', () => act(() => adminRequest('PATCH', '/settings', { emailOverride: !lifted })))],
  ));
  EMAIL_SWITCH_ROWS.forEach(item => {
    const on = settings[item.key] !== 'off';
    const r = row(item.label, on ? item.on : item.off);
    r.appendChild(buildSwitch(item.label, on, value => setEmailSwitch(item, value)));
    card.appendChild(r);
  });
  return wrap;
}

// ---------- Database backups ----------

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

function backupFileName(key) {
  return String(key || '').replace(/^d1\//, '');
}

// "Back up now" runs the Sunday backup on the server (POST /v1/admin/backup) and says how it went:
// D1's export, or a JSON copy because the export failed (with the reason, which usually points
// at the token or BACKUP_ACCOUNT_ID).
async function backUpNow(button) {
  button.disabled = true;
  button.textContent = 'Backing up…';
  try {
    const { backup } = await adminRequest('POST', '/backup');
    const what = `${backupFileName(backup.key)}${backup.bytes ? `, ${formatBytes(backup.bytes)}` : ''}`;
    if (backup.exportError) {
      await confirmDialog({
        title: 'Saved a JSON copy instead',
        message: `D1's export didn't work, so the server saved its own JSON copy (${what}). The export said: ${backup.exportError}`,
        confirmLabel: 'OK', cancelLabel: 'Close',
      });
    } else {
      await confirmDialog({ title: 'Backup saved', message: `${what} is in the watchlog-backups bucket.`, confirmLabel: 'OK', cancelLabel: 'Close' });
    }
  } catch (err) {
    await confirmDialog({ title: "The backup didn't work", message: err.message || 'Something went wrong. Try again.', confirmLabel: 'OK', cancelLabel: 'Close' });
  }
  await render().catch(() => {});
}

function renderBackups(overview) {
  const { wrap, card } = section('Backups', 'backups');
  const last = overview.lastBackup;
  const sub = last
    ? `Last: ${last.at ? when(last.at) : backupFileName(last.key)}${last.bytes ? ` · ${formatBytes(last.bytes)}` : ''}. Weekly on Sundays, 03:00 UTC.`
    : 'None yet. Weekly on Sundays, 03:00 UTC.';
  const button = el('button', 'settings-row__btn', 'Back up');
  button.type = 'button';
  button.addEventListener('click', () => backUpNow(button));
  card.appendChild(row('Back up now', sub, [button]));
  return wrap;
}

function activityText(entry) {
  if (entry.action === 'backup') {
    const d = entry.details || {};
    if (d.ok === false) return `Failed: ${d.error || 'unknown error'}`;
    return `${backupFileName(d.key)}${d.exportError ? ' (JSON copy: the export failed)' : ''}`;
  }
  const about = entry.targetName || (entry.details && entry.details.name) || (entry.details && entry.details.note) || '';
  return entry.action === 'settings' && entry.details ? Object.entries(entry.details).map(([k, v]) => `${k}: ${v}`).join(', ') : about;
}

function renderActivity(entries) {
  const { wrap, card } = section('Activity', 'activity');
  if (!entries.length) {
    card.appendChild(row('Nothing yet', null));
    return wrap;
  }
  if (web) {
    card.classList.add('admin-table', 'admin-table--activity');
    const head = el('div', 'admin-trow admin-trow--head');
    head.append(el('span', null, 'What'), el('span', null, 'Who / details'), el('span', 'num', 'When'));
    card.appendChild(head);
  }
  entries.slice(0, 30).forEach(entry => {
    const what = ACTION_TEXT[entry.action] || entry.action;
    const detail = activityText(entry);
    if (web) {
      const r = el('div', 'admin-trow');
      r.append(el('span', 'admin-trow__name', what), el('span', null, detail), el('span', 'num', when(entry.at)));
      const group = el('div', 'admin-user');
      group.appendChild(r);
      card.appendChild(group);
    } else {
      card.appendChild(row(what, [detail, when(entry.at)].filter(Boolean).join(' · ')));
    }
  });
  return wrap;
}

// ---------- Usage and server errors (GET /v1/admin/usage) ----------
// One meter per free-plan limit: Cloudflare's numbers (with the USAGE_API_TOKEN secret), the
// database and backup sizes, and the app's own daily counters. Loaded after the rest of the page
// (asking Cloudflare can take a second) and kept between re-renders; Refresh asks again.

let lastUsage = null;

function meterRow(label, value, max, { unit = '', extra = null, format = count } = {}) {
  const r = el('div', 'settings-row admin-row admin-meter');
  const text = el('span', 'settings-row__text');
  text.appendChild(el('span', 'settings-row__label', label));
  const pct = max ? Math.min(100, Math.round((100 * value) / max)) : 0;
  const sub = `${format(value)} of ${format(max)}${unit ? ` ${unit}` : ''} · ${pct}%${extra ? ` · ${extra}` : ''}`;
  text.appendChild(el('span', 'settings-row__sub', sub));
  const bar = buildProgressBar(value, max || 1, label);
  if (pct >= 80) r.classList.add('admin-meter--high');
  text.appendChild(bar);
  r.appendChild(text);
  return r;
}

function ms(value) {
  return value == null ? '?' : `${Math.round(value * 10) / 10} ms`;
}

function fillUsage(card, usage) {
  card.innerHTML = '';
  const { limits, cloudflare: cf, storage, app } = usage;
  if (cf.workers) {
    card.appendChild(meterRow('Worker requests today', cf.workers.requestsToday, limits.workersRequestsPerDay, {
      extra: `${count(cf.workers.errorsToday)} errors · CPU ${ms(cf.workers.cpuP50)} typical, ${ms(cf.workers.cpuP99)} slowest (limit ${limits.workersCpuMsPerInvocation} ms)`,
    }));
  }
  if (cf.d1) {
    card.appendChild(meterRow('Database rows read today', cf.d1.rowsReadToday, limits.d1RowsReadPerDay, { extra: `${count(cf.d1.readQueriesToday)} queries` }));
    card.appendChild(meterRow('Database rows written today', cf.d1.rowsWrittenToday, limits.d1RowsWrittenPerDay, { extra: `${count(cf.d1.writeQueriesToday)} queries` }));
  }
  if (cf.r2) {
    card.appendChild(meterRow('Backup storage writes (Class A) this month', cf.r2.classA, limits.r2ClassAPerMonth));
    card.appendChild(meterRow('Backup storage reads (Class B) this month', cf.r2.classB, limits.r2ClassBPerMonth));
  }
  if (cf.problem) card.appendChild(row("Cloudflare's numbers", cf.problem));
  if (storage.databaseBytes != null) {
    card.appendChild(meterRow('Database size', storage.databaseBytes, limits.d1DatabaseBytes, { format: formatBytes }));
  } else {
    card.appendChild(row('Database size', "Not reported here (the live server's database reports it)."));
  }
  if (storage.backups) {
    card.appendChild(meterRow('Backup storage', storage.backups.bytes, limits.r2StorageBytes, {
      format: formatBytes, extra: `${count(storage.backups.objects)} file${storage.backups.objects === 1 ? '' : 's'}`,
    }));
  }
  if (app.tmdbDailyCap) card.appendChild(meterRow('TMDB requests today', app.tmdbToday, app.tmdbDailyCap, { extra: 'your daily cap' }));
  if (app.emailsPerDay) card.appendChild(meterRow('Emails sent today', app.emailsToday, app.emailsPerDay, { extra: "Resend's free limit (Emails below)" }));
}

function renderUsage() {
  const { wrap, head, card } = section('Usage', 'usage');
  const updated = el('span', 'admin-usage__when', '');
  const refresh = smallButton('Refresh', 'pill', () => loadUsage(card, updated, true));
  head.append(updated, refresh);
  if (lastUsage) {
    fillUsage(card, lastUsage);
    updated.textContent = `Updated ${when(lastUsage.fetchedAt)} · days in UTC`;
  } else {
    card.appendChild(row('Loading…', null));
    loadUsage(card, updated, false);
  }
  return wrap;
}

async function loadUsage(card, updated, fresh) {
  try {
    lastUsage = await adminRequest('GET', `/usage${fresh ? '?fresh=1' : ''}`);
    fillUsage(card, lastUsage);
    updated.textContent = `Updated ${when(lastUsage.fetchedAt)} · days in UTC`;
    const errors = document.getElementById('server-errors');
    if (errors) errors.replaceWith(renderErrors(lastUsage.errors));
    drawAdminNav();
  } catch (err) {
    card.innerHTML = '';
    card.appendChild(row("Couldn't load usage", err.message || 'Try again.'));
  }
}

function renderErrors(errors) {
  const { wrap, head, card } = section('Server errors', 'server-errors');
  if (!errors) {
    card.appendChild(row('Loading…', null));
    return wrap;
  }
  if (!errors.length) {
    card.appendChild(row('No errors recorded', 'Unexpected server errors, and failed notifications, backups and emails, show up here.'));
    return wrap;
  }
  head.appendChild(smallButton('Clear', 'pill', async () => {
    await act(() => adminRequest('DELETE', '/errors'));
    lastUsage = { ...lastUsage, errors: [] };
    const current = document.getElementById('server-errors');
    if (current) current.replaceWith(renderErrors([]));
    drawAdminNav();
  }));
  errors.forEach(e => card.appendChild(row(e.source, `${e.message} · ${when(e.at)}`)));
  return wrap;
}

// ---------- Feedback (GET /v1/admin/feedback; the Feedback page, feedback.html) ----------
// Bug reports and ideas, newest first, only ever shown here. Open shows the whole report, a
// reply link when they left an email, and a status (New / Planned / Fixed / Closed) with a note.

const FEEDBACK_STATUS_TEXT = { new: 'New', planned: 'Planned', fixed: 'Fixed', closed: 'Closed' };
const FEEDBACK_SHOWN = 50;
let openFeedbackId = null;

function feedbackPill(item) {
  const tone = { new: 'warning', fixed: 'success' }[item.status];
  return el('span', `tt-pill tt-pill--${tone || 'neutral'}`, FEEDBACK_STATUS_TEXT[item.status] || item.status);
}

function feedbackBody(item) {
  const box = el('div', 'admin-fb__body');
  const add = (label, text) => {
    if (!text) return;
    box.appendChild(el('span', 'admin-fb__label', label));
    box.appendChild(el('p', 'admin-fb__text', text));
  };
  add(item.kind === 'bug' ? 'What happened' : 'The idea', item.message);
  add('What they expected', item.expected);
  add('Details', Object.entries(item.details || {}).map(([k, v]) => `${k}: ${v}`).join(' · '));
  add('From', [item.accountName ? `${item.accountName} (online account)` : 'Not signed in', item.replyEmail].filter(Boolean).join(' · '));

  const controls = el('div', 'admin-fb__controls');
  const status = document.createElement('select');
  status.className = 'admin-fb__select';
  status.setAttribute('aria-label', 'Status');
  Object.entries(FEEDBACK_STATUS_TEXT).forEach(([value, label]) => {
    const option = el('option', null, label);
    option.value = value;
    option.selected = value === item.status;
    status.appendChild(option);
  });
  const note = document.createElement('input');
  note.className = 'admin-fb__note';
  note.placeholder = 'Your note (only you see it)';
  note.setAttribute('aria-label', 'Your note');
  note.value = item.note || '';
  note.maxLength = 1000;
  controls.append(status, note);
  controls.appendChild(smallButton('Save', 'primary', () => act(() => adminRequest('PATCH', `/feedback/${item.id}`, { status: status.value, note: note.value }))));
  if (item.replyEmail) {
    const reply = el('a', 'admin-btn admin-btn--secondary', 'Reply');
    const subject = `Re: your Watchlog ${item.kind === 'bug' ? 'bug report' : 'idea'}${item.title ? `: ${item.title}` : ''}`;
    reply.href = `mailto:${item.replyEmail}?subject=${encodeURIComponent(subject)}`;
    controls.appendChild(reply);
  }
  controls.appendChild(smallButton('Delete', 'danger', () => act(async () => {
    const ok = await confirmDialog({ title: 'Delete this report?', message: 'It is removed for good.', confirmLabel: 'Delete', danger: true });
    if (ok) await adminRequest('DELETE', `/feedback/${item.id}`);
  })));
  box.appendChild(controls);
  return box;
}

function renderFeedback(feedback) {
  const items = (feedback && feedback.items) || [];
  const fresh = (feedback && feedback.newCount) || 0;
  const { wrap, card } = section(fresh ? `Feedback (${fresh} new)` : 'Feedback', 'feedback');
  if (!feedback) {
    card.appendChild(row("Couldn't load feedback", 'Try again in a moment.'));
    return wrap;
  }
  if (!items.length) {
    card.appendChild(row('No feedback yet', 'Bug reports and ideas from the Send feedback page show up here. Bug reports are also emailed to you.'));
    return wrap;
  }
  items.slice(0, FEEDBACK_SHOWN).forEach(item => {
    const group = el('div', 'admin-user admin-fb');
    const label = item.title || item.message.replace(/\s+/g, ' ').slice(0, 80);
    const sub = [item.kind === 'bug' ? 'Bug' : 'Idea', when(item.createdAt), item.accountName || item.replyEmail || 'anonymous'].join(' · ');
    const r = row(label, sub);
    r.classList.add(`admin-fb--${item.status}`);
    const end = el('span', 'admin-row__actions');
    end.appendChild(feedbackPill(item));
    const open = el('button', 'settings-row__btn', 'Open');
    open.type = 'button';
    open.setAttribute('aria-expanded', openFeedbackId === item.id ? 'true' : 'false');
    open.addEventListener('click', () => {
      openFeedbackId = openFeedbackId === item.id ? null : item.id;
      const existing = group.querySelector('.admin-fb__body');
      if (existing) existing.remove();
      open.setAttribute('aria-expanded', openFeedbackId === item.id ? 'true' : 'false');
      if (openFeedbackId === item.id) group.appendChild(feedbackBody(item));
    });
    end.appendChild(open);
    r.appendChild(end);
    group.appendChild(r);
    if (openFeedbackId === item.id) group.appendChild(feedbackBody(item));
    card.appendChild(group);
  });
  if (items.length > FEEDBACK_SHOWN) card.appendChild(row(`And ${items.length - FEEDBACK_SHOWN} older`, 'Delete old ones to see them.'));
  return wrap;
}

// ---------- The quick-access list ----------

const ADMIN_NAV_LABELS = {
  device: 'This device', requests: 'Asking to join', feedback: 'Feedback', usage: 'Usage', accounts: 'Accounts',
  activity: 'Activity', 'server-errors': 'Server errors', signup: 'Who can join', invites: 'Invites', tmdb: 'TMDB',
  emails: 'Emails', backups: 'Backups',
};
const BACKUP_STALE_DAYS = 8;
let lastAdminData = null;

// Any free-plan meter at 80% or more (the same numbers as fillUsage).
function usageIsHigh(usage) {
  if (!usage) return false;
  const { limits, cloudflare: cf, storage, app } = usage;
  const pairs = [];
  if (cf.workers) pairs.push([cf.workers.requestsToday, limits.workersRequestsPerDay]);
  if (cf.d1) pairs.push([cf.d1.rowsReadToday, limits.d1RowsReadPerDay], [cf.d1.rowsWrittenToday, limits.d1RowsWrittenPerDay]);
  if (cf.r2) pairs.push([cf.r2.classA, limits.r2ClassAPerMonth], [cf.r2.classB, limits.r2ClassBPerMonth]);
  if (storage.databaseBytes != null) pairs.push([storage.databaseBytes, limits.d1DatabaseBytes]);
  if (storage.backups) pairs.push([storage.backups.bytes, limits.r2StorageBytes]);
  if (app.tmdbDailyCap) pairs.push([app.tmdbToday, app.tmdbDailyCap]);
  return pairs.some(([value, max]) => max && value / max >= 0.8);
}

// What needs a look, per section id: { count } (a number badge) or { note } (a mark, the words
// in its tooltip).
function adminAlerts({ overview, users, feedback }) {
  const alerts = {};
  const pending = users.filter(u => u.status === 'pending').length;
  if (pending) alerts.requests = { count: pending, note: `${pending} waiting` };
  if (feedback && feedback.newCount) alerts.feedback = { count: feedback.newCount, note: `${feedback.newCount} new` };
  if (lastUsage && lastUsage.errors && lastUsage.errors.length) alerts['server-errors'] = { count: lastUsage.errors.length, note: `${lastUsage.errors.length} recorded` };
  if (usageIsHigh(lastUsage)) alerts.usage = { note: 'Something is at 80% or more of its free limit' };
  const emails = overview.emails;
  if (emails && (emails.configured === false || emails.today >= emails.othersPerDay)) {
    alerts.emails = { note: emails.configured === false ? "Email isn't set up" : `${emails.today} sent today` };
  }
  const settings = overview.settings;
  if (settings.tmdbProxy !== 'on') alerts.tmdb = { note: 'Paused' };
  else if (settings.tmdbDailyCap && overview.tmdbToday / settings.tmdbDailyCap >= 0.8) alerts.tmdb = { note: 'Near the daily cap' };
  const last = overview.lastBackup;
  const lastAt = last && last.at ? Date.parse(last.at) : null;
  if (!last || (lastAt && Date.now() - lastAt > BACKUP_STALE_DAYS * 24 * 3600 * 1000)) {
    alerts.backups = { note: last ? `None in ${BACKUP_STALE_DAYS} days` : 'None yet' };
  }
  return alerts;
}

// The list follows the page's own order (laptops: the main column, then the side column).
function drawAdminNav() {
  const nav = document.getElementById('admin-nav');
  if (!nav || !lastAdminData) return;
  const alerts = adminAlerts(lastAdminData);
  nav.innerHTML = '';
  adminEl.querySelectorAll('section[id]').forEach(sectionEl => {
    const label = ADMIN_NAV_LABELS[sectionEl.id];
    if (!label) return;
    const link = el('a', 'admin-nav__link');
    link.href = `#${sectionEl.id}`;
    link.appendChild(el('span', 'admin-nav__label', label));
    const alert = alerts[sectionEl.id];
    if (alert) {
      link.classList.add('admin-nav__link--alert');
      const mark = alert.count ? el('span', 'tt-badge', String(alert.count)) : el('span', 'admin-nav__dot');
      mark.setAttribute('aria-hidden', 'true');
      link.title = alert.note;
      link.appendChild(mark);
      link.appendChild(el('span', 'visually-hidden', ` (${alert.note})`));
    }
    link.addEventListener('click', event => {
      event.preventDefault();
      sectionEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
      history.replaceState(null, '', link.href);
    });
    nav.appendChild(link);
  });
  nav.hidden = !nav.children.length;
  markAdminNav();
}

// Marks the section being read (as Settings' initSectionNav does).
function markAdminNav() {
  const nav = document.getElementById('admin-nav');
  if (!nav || nav.hidden) return;
  const links = [...nav.querySelectorAll('a')];
  const offset = web ? 120 : 140;
  let current = links[0];
  links.forEach(link => {
    const target = document.getElementById(link.getAttribute('href').slice(1));
    if (target && target.getBoundingClientRect().top <= offset) current = link;
  });
  if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2) current = links[links.length - 1];
  links.forEach(link => {
    const on = link === current;
    link.classList.toggle('is-on', on);
    if (on) link.setAttribute('aria-current', 'true'); else link.removeAttribute('aria-current');
  });
  // Phones: keep the current link in view in the sideways row.
  if (!web && current && current.dataset.shown !== '1') {
    links.forEach(link => { delete link.dataset.shown; });
    current.dataset.shown = '1';
    nav.scrollTo({ left: Math.max(0, current.offsetLeft - 16), behavior: 'smooth' });
  }
}

window.addEventListener('scroll', () => markAdminNav(), { passive: true });

// ---------- Drawing the page ----------

async function render() {
  const [overview, { users, withdrawn = [] }, { invites }, { entries }, feedback] = await Promise.all([
    adminRequest('GET', '/overview'),
    adminRequest('GET', '/users'),
    adminRequest('GET', '/invites'),
    adminRequest('GET', '/audit'),
    adminRequest('GET', '/feedback').catch(() => null),
  ]);
  const scroll = window.scrollY;
  adminEl.innerHTML = '';
  if (web) {
    adminEl.appendChild(renderNumbers(overview));
    const grid = el('div', 'admin-grid');
    const main = el('div', 'admin-main');
    const aside = el('aside', 'admin-aside');
    main.append(renderRequests(users, withdrawn), renderFeedback(feedback), renderUsage(), renderUsers(users), renderActivity(entries), renderErrors(lastUsage && lastUsage.errors));
    aside.append(renderSignupMode(overview.settings), renderInvites(invites), renderTmdb(overview.settings), renderEmails(overview), renderBackups(overview), renderPush(overview.push));
    grid.append(main, aside);
    adminEl.appendChild(grid);
  } else {
    adminEl.append(
      renderPush(overview.push),
      renderRequests(users, withdrawn),
      renderFeedback(feedback),
      renderNumbers(overview),
      renderUsage(),
      renderSignupMode(overview.settings),
      renderInvites(invites),
      renderUsers(users),
      renderTmdb(overview.settings),
      renderEmails(overview),
      renderBackups(overview),
      renderActivity(entries),
      renderErrors(lastUsage && lastUsage.errors),
    );
  }
  lastAdminData = { overview, users, feedback };
  drawAdminNav();
  window.scrollTo(0, scroll);
  const target = { '#requests': 'requests', '#feedback': 'feedback', '#emails': 'emails' }[window.location.hash];
  if (target && !render.scrolled) {
    render.scrolled = true;
    document.getElementById(target).scrollIntoView();
  }
}

function copyButton(text) {
  const b = smallButton('Copy', 'secondary', async () => {
    try { await navigator.clipboard.writeText(text); b.textContent = 'Copied'; } catch (err) { b.textContent = 'Select it'; }
  });
  return b;
}

document.addEventListener('DOMContentLoaded', async () => {
  // The browser shell (top bar, footer, "Settings / Admin" breadcrumbs) on laptops only: the
  // page has no bottom nav, as drawn for phones.
  web = isLaptopLayout();
  if (web) renderBrowserShell('profile');
  adminEl.appendChild(el('p', 'settings-row__sub', 'Loading…'));
  const found = await findAdminProfile();
  if (found.error) {
    message("Can't reach Watchlog", found.error.message);
    return;
  }
  if (found.notAdmin) {
    const id = el('code', 'admin-id', found.notAdmin.id);
    message('This account is not the admin',
      `"${found.notAdmin.displayName}" is signed in here, but it isn't the owner. To make it the admin, add this account id to the ADMIN_ACCOUNT_IDS secret on the watchlog Worker (Cloudflare dashboard → Settings → Variables and Secrets), then reload.`,
      [id, copyButton(found.notAdmin.id)]);
    return;
  }
  if (!found.profile) {
    const link = el('a', 'tt-btn tt-btn--primary', 'Sign in');
    link.href = 'login.html?screen=signin';
    message('Sign in first', "Sign in to the owner's online account on this device, then come back here.", [link]);
    return;
  }
  adminProfile = found.profile;
  try {
    await render();
  } catch (err) {
    message("Couldn't load the admin page", err.message || 'Try again.');
  }
});
