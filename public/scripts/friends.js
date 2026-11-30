// Friends (roadmap Phase 7; the laptop TopNav's Friends tab, and Profile's Friends row on
// phones). Decided with the user (part 3): no friend codes. You pick an @username, find people by
// username or name, share your link (/u/<username>, which opens this page as ?add=<username>),
// answer requests (only private profiles get them: a public one is added at once), and see your
// friends and the accounts you blocked. What friends see is in Settings > Privacy.
// On laptops the page leads with the activity feed (friendActivity.js) and puts all of that in a
// side column. Everything goes through serverApi.js to /v1/friends, which enforces every rule.

let me = null;
let addUsername = null;

const RELATION_TEXT = { requested: 'Request sent', incoming: 'Wants to be your friend', friends: 'Friends', self: "That's you" };

function rootEl() {
  return document.getElementById('friends-side') || document.getElementById('friends');
}

function section(title, { aside = null, into = rootEl(), id = null } = {}) {
  const wrap = el('section', 'stack');
  if (id) wrap.id = id;
  const head = el('div', 'tt-section');
  head.appendChild(el('h2', null, title));
  if (aside) head.appendChild(aside);
  wrap.appendChild(head);
  const card = el('div', 'settings-card');
  wrap.appendChild(card);
  into.appendChild(wrap);
  return card;
}

function smallButton(label, variant, onClick) {
  const b = el('button', `tt-btn tt-btn--${variant} friend-btn`, label);
  b.type = 'button';
  b.addEventListener('click', async event => {
    event.preventDefault();
    event.stopPropagation();
    b.disabled = true;
    try { await onClick(); } finally { b.disabled = false; }
  });
  return b;
}

function initialsOf(name) {
  return String(name || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?';
}

function handleOf(person) {
  return person.username ? `@${person.username}` : null;
}

function personRow(person, sub, actions = [], { href = null } = {}) {
  const row = el(href ? 'a' : 'div', 'settings-row friend-row');
  if (href) row.href = href;
  row.appendChild(el('span', 'friend-row__avatar', initialsOf(person.displayName)));
  const text = el('span', 'settings-row__text');
  text.appendChild(el('span', 'settings-row__label', person.displayName));
  const subText = [handleOf(person), sub].filter(Boolean).join(' · ');
  if (subText) text.appendChild(el('span', 'settings-row__sub', subText));
  row.appendChild(text);
  if (actions.length) {
    const box = el('span', 'friend-row__actions');
    actions.forEach(a => box.appendChild(a));
    row.appendChild(box);
  } else if (href) {
    const chevron = el('span', 'settings-row__value');
    chevron.innerHTML = ttIcon('chevron', { size: 18 });
    row.appendChild(chevron);
  }
  return row;
}

function shortDate(iso) {
  return iso ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '';
}

async function act(action, title) {
  try {
    await action();
  } catch (err) {
    await confirmDialog({ title, message: err.message || 'Try again.', confirmLabel: 'OK', cancelLabel: 'Close' });
  }
  await render();
}

function renderMessage(title, text, button) {
  const box = el('div', 'admin-message settings-card');
  box.appendChild(el('h2', null, title));
  box.appendChild(el('p', null, text));
  if (button) box.appendChild(button);
  document.getElementById('friends').appendChild(box);
}

async function addFriend(person) {
  const result = await sendFriendRequest(me, person.username ? { username: person.username } : { accountId: person.id });
  if (result.status === 'friends') {
    await confirmDialog({
      title: `You and ${result.friend.displayName} are friends`,
      message: person.relation === 'incoming' ? 'They had already asked you.' : 'Their profile is public, so you were added straight away.',
      confirmLabel: 'OK',
      cancelLabel: 'Close',
    });
  }
}

// The button for someone in search results or behind a share link, by how you stand with them.
function relationActions(person) {
  switch (person.relation) {
    case 'friends': {
      const open = el('a', 'tt-btn tt-btn--secondary friend-btn', 'View');
      open.href = `friend.html?id=${encodeURIComponent(person.id)}`;
      return [open];
    }
    case 'requested':
      return [smallButton('Cancel request', 'secondary', () => act(() => dropFriendRequest(me, person.id), "Couldn't cancel"))];
    case 'incoming':
      return [smallButton('Accept', 'primary', () => act(() => acceptFriendRequest(me, person.id), "Couldn't accept"))];
    case 'self':
      return [];
    default:
      return [smallButton(person.profilePublic ? 'Add friend' : 'Send request', 'primary', () => act(() => addFriend(person), "Couldn't add them"))];
  }
}

function personSub(person) {
  return RELATION_TEXT[person.relation] || (person.profilePublic ? 'Public profile' : 'Private profile');
}

// ?add=<username> (a share link): who it is, with one button.
async function renderAddFromLink() {
  if (!addUsername) return;
  const card = section('Add a friend', { id: 'friend-link' });
  try {
    const { person } = await getPersonByUsername(me, addUsername);
    card.appendChild(personRow(person, personSub(person), relationActions(person)));
  } catch (err) {
    const block = el('div', 'settings-block');
    block.appendChild(el('p', 'settings-row__sub', err.code === 'no_such_user' ? `Nobody is called @${addUsername}. Check the link with your friend.` : (err.message || "Couldn't load it.")));
    card.appendChild(block);
  }
}

function renderUsernameSetup(data) {
  const card = section(data.username ? 'Your username' : 'Choose a username');
  const form = el('form', 'settings-block');
  form.noValidate = true;
  if (!data.username) form.appendChild(el('p', 'settings-row__sub', 'People find you by it, and your share link uses it. You can change it later.'));
  const field = buildTextField({ label: 'Username', icon: 'user', placeholder: 'e.g. duarte.c', value: data.username || '', autocomplete: 'username', maxLength: 21, helper: '3 to 20 letters, numbers, dots or underscores.' });
  field.input.spellcheck = false;
  field.input.autocapitalize = 'none';
  form.appendChild(field);
  const submit = el('button', 'tt-btn tt-btn--primary', data.username ? 'Change username' : 'Save username');
  submit.type = 'submit';
  form.appendChild(submit);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const value = field.input.value.trim().replace(/^@/, '');
    if (!value) { field.setError('Choose a username.'); return; }
    field.setError(null);
    submit.disabled = true;
    try {
      await setUsername(me, value);
      await render();
    } catch (err) {
      field.setError(err.message || 'Something went wrong. Try again.');
      submit.disabled = false;
    }
  });
  card.appendChild(form);
}

// The share link as a QR code (vendor/qrcode-generator.js), dark squares on white whatever the
// theme so any phone camera reads it. Null when the library didn't load.
function buildShareQr(link, username) {
  if (typeof qrcode !== 'function') return null;
  const qr = qrcode(0, 'M');
  qr.addData(link);
  qr.make();
  const n = qr.getModuleCount();
  const quiet = 4;
  let path = '';
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      if (qr.isDark(r, c)) path += `M${c + quiet} ${r + quiet}h1v1h-1z`;
    }
  }
  const size = n + quiet * 2;
  const box = el('div', 'friend-qr');
  box.innerHTML = `<svg viewBox="0 0 ${size} ${size}" width="168" height="168" role="img" aria-label="QR code for @${username}'s Watchlog link" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#ffffff"/><path d="${path}" fill="#000000"/></svg>`;
  box.appendChild(el('span', 'settings-row__sub', 'Show this to a friend: their phone camera opens your link.'));
  return box;
}

function renderShare(data) {
  const card = section('Share your profile');
  const block = el('div', 'settings-block');
  const link = friendShareLink(data.username);
  const qr = buildShareQr(link, data.username);
  if (qr) block.appendChild(qr);
  block.appendChild(el('p', 'friend-link__handle', `@${data.username}`));
  block.appendChild(el('p', 'settings-row__sub friend-link__url', link));
  block.appendChild(el('p', 'settings-row__sub', data.profilePublic
    ? 'Your profile is public: anyone with the link can add you straight away.'
    : 'Your profile is private: people with the link send you a request.'));
  const actions = el('div', 'friend-code__actions');
  const status = el('span', 'settings-row__sub');
  actions.appendChild(smallButton('Copy link', 'secondary', async () => {
    try {
      await navigator.clipboard.writeText(link);
      status.textContent = 'Copied.';
    } catch (err) {
      status.textContent = "Couldn't copy. Select the link instead.";
    }
  }));
  if (navigator.share) {
    actions.appendChild(smallButton('Share', 'secondary', async () => {
      try {
        await navigator.share({ title: 'Add me on Watchlog', text: `Add me on Watchlog: @${data.username}`, url: link });
      } catch (err) { /* cancelled */ }
    }));
  }
  actions.appendChild(status);
  block.appendChild(actions);
  card.appendChild(block);
}

function renderSearch() {
  const card = section('Find people');
  const block = el('div', 'settings-block');
  const field = buildTextField({ label: 'Username or name', icon: 'search', placeholder: 'Search people', autocomplete: 'off', maxLength: 40 });
  field.input.type = 'search';
  field.input.spellcheck = false;
  block.appendChild(field);
  card.appendChild(block);
  const results = el('div', 'friend-results');
  results.setAttribute('aria-live', 'polite');
  card.appendChild(results);
  let timer = null;
  let asked = 0;
  const run = async () => {
    const q = field.input.value.trim();
    const mine = ++asked;
    if (q.replace(/^@/, '').length < 2) {
      results.replaceChildren();
      return;
    }
    try {
      const { people } = await searchPeople(me, q);
      if (mine !== asked) return;
      results.replaceChildren();
      if (!people.length) {
        const none = el('div', 'settings-block');
        none.appendChild(el('p', 'settings-row__sub', `Nobody matches "${q}".`));
        results.appendChild(none);
      }
      people.forEach(person => results.appendChild(personRow(person, personSub(person), relationActions(person))));
    } catch (err) {
      if (mine !== asked) return;
      results.replaceChildren(el('div', 'settings-block', err.message || "Couldn't search. Try again."));
    }
  };
  field.input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(run, 300);
  });
}

function renderRequests(data) {
  if (data.incoming.length) {
    const card = section(`Requests (${data.incoming.length})`);
    data.incoming.forEach(person => card.appendChild(personRow(person, `Asked ${shortDate(person.at)}`, [
      smallButton('Accept', 'primary', () => act(() => acceptFriendRequest(me, person.id), "Couldn't accept")),
      smallButton('Decline', 'secondary', () => act(() => dropFriendRequest(me, person.id), "Couldn't decline")),
    ])));
  }
  if (data.outgoing.length) {
    const card = section('Sent');
    data.outgoing.forEach(person => card.appendChild(personRow(person, `Waiting since ${shortDate(person.at)}`, [
      smallButton('Cancel', 'secondary', () => act(() => dropFriendRequest(me, person.id), "Couldn't cancel")),
    ])));
  }
}

function renderFriendList(data) {
  const card = section(data.friends.length ? `Friends (${data.friends.length})` : 'Friends');
  if (!data.friends.length) {
    const empty = el('div', 'settings-block');
    empty.appendChild(el('p', 'settings-row__sub', 'No friends yet. Search for people you know, or send them your link.'));
    card.appendChild(empty);
    return;
  }
  data.friends.forEach(friend => card.appendChild(personRow(friend, `Friends since ${shortDate(friend.since)}`, [], { href: `friend.html?id=${encodeURIComponent(friend.id)}` })));
}

function renderBlocked(data) {
  if (!data.blocked.length) return;
  const card = section('Blocked');
  data.blocked.forEach(person => card.appendChild(personRow(person, "Can't find you or send you requests", [
    smallButton('Unblock', 'secondary', () => act(() => unblockAccount(me, person.id), "Couldn't unblock")),
  ])));
}

function renderPrivacyLink() {
  const link = el('a', 'friend-privacy-link', 'Privacy: who can add you and what friends see');
  link.href = 'settings.html#privacy';
  rootEl().appendChild(link);
}

// Laptops: the feed in the main column, everything else beside it.
function buildLaptopColumns(root) {
  const grid = el('div', 'friends-grid web-only');
  const main = el('section', 'friends-feed');
  const head = el('div', 'tt-section');
  head.appendChild(el('h2', null, "What your friends are up to"));
  main.appendChild(head);
  const feed = el('div', 'media-rows');
  main.appendChild(feed);
  const side = el('aside', 'friends-side');
  side.id = 'friends-side';
  grid.append(main, side);
  root.appendChild(grid);
  return feed;
}

async function render() {
  me = getActiveProfile();
  const root = document.getElementById('friends');
  if (!me.account) {
    root.innerHTML = '';
    const button = el('a', 'tt-btn tt-btn--primary', 'Make this an online account');
    button.href = `profile-picker.html?screen=create&upgrade=${encodeURIComponent(me.id)}`;
    renderMessage('Friends need an online account', "Friends find each other through their accounts, and see each other's libraries there. Your offline profile stays on this device.", button);
    return;
  }
  if (!isSignedIn(me)) {
    root.innerHTML = '';
    const button = el('a', 'tt-btn tt-btn--primary', 'Sign in');
    button.href = 'profile-picker.html?screen=signin';
    renderMessage('Signed out', 'Sign in to your online account again to see your friends.', button);
    return;
  }
  let data;
  try {
    data = await getFriends(me);
  } catch (err) {
    root.innerHTML = '';
    renderMessage("Couldn't load your friends", err.message || 'Try again in a moment.');
    return;
  }
  updateAccountFields(me.id, { friendRequests: data.incoming.length, friendCount: data.friends.length });
  const scroll = window.scrollY;
  root.innerHTML = '';
  let feed = null;
  if (isLaptopLayout()) feed = buildLaptopColumns(root);
  await renderAddFromLink();
  renderRequests(data);
  if (!data.username) renderUsernameSetup(data);
  renderSearch();
  if (data.username) renderShare(data);
  renderFriendList(data);
  renderBlocked(data);
  renderPrivacyLink();
  window.scrollTo(0, scroll);
  if (feed) {
    const shown = await renderFriendActivity(feed, { emptyText: 'Nothing from your friends in the last 30 days.' });
    if (shown === null) feed.replaceChildren(el('p', 'empty-note', 'Add friends to see what they watch, favourite and save.'));
  }
}

document.addEventListener('DOMContentLoaded', async () => {
  await requireLogin();
  addUsername = new URLSearchParams(window.location.search).get('add');
  try { sessionStorage.setItem('watchlog_friend_banner_seen', String((getActiveProfile().account || {}).friendRequests || 0)); } catch (error) { /* fine */ }
  render();
});
