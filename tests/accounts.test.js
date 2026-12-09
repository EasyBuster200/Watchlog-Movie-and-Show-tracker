// The app's side of online accounts (public/scripts/serverApi.js), against a fake Watchlog server.
// The real server's behaviour is tested in server/test/accounts.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('./harness');

const KEY = 'ABCD-EFGH-JKMN-PQRS-TVWX-YZ01-2345';

function signInReply(overrides = {}) {
  return {
    status: 201,
    body: {
      account: { id: 'acc-1', displayName: 'Ana', createdAt: '2026-11-24T10:00:00.000Z', keyChangedAt: '2026-11-24T10:00:00.000Z' },
      session: { id: 'sess-1', deviceName: 'Test', current: true },
      token: 'token-1',
      ...overrides,
    },
  };
}

// A small fake server: replies by "METHOD /path".
function fakeServer(routes) {
  return (method, path, req) => {
    const handler = routes[`${method} ${path}`];
    if (!handler) return { status: 404, body: { error: 'not_found', message: 'Not found.' } };
    return typeof handler === 'function' ? handler(req) : handler;
  };
}

const activeAccount = app => JSON.parse(JSON.stringify(app.run('getActiveProfile().account')));

test('asking to join sends the note and invite code; a pending account is marked as waiting', async () => {
  const app = createApp({
    server: fakeServer({
      'GET /v1/signup': { body: { mode: 'approval', firstAccount: false } },
      'POST /v1/accounts': req => signInReply({ accountKey: KEY, account: { id: 'acc-1', displayName: 'Rui', status: req.body.inviteCode ? 'active' : 'pending' } }),
    }),
  });
  assert.deepEqual(await app.call('getSignupMode'), { mode: 'approval', firstAccount: false });
  const created = await app.call('createOnlineAccount', 'Rui', { note: "Ana's brother" });
  assert.deepEqual(app.serverRequests.at(-1).body, { displayName: 'Rui', deviceName: 'Unknown device', note: "Ana's brother" });
  const id = app.run('getActiveProfileId()');
  app.context.__created = created;
  app.run(`linkProfileToAccount('${id}', __created)`);
  assert.equal(app.run('isPendingAccount(getActiveProfile())'), true);

  const withInvite = await app.call('createOnlineAccount', 'Mum', { inviteCode: 'ABCD-EFGH' });
  assert.equal(app.serverRequests.at(-1).body.inviteCode, 'ABCD-EFGH');
  assert.equal(withInvite.account.status, 'active');
});

test('checking the account picks up approval and the admin flag; a 403 "pending" marks the profile', async () => {
  let status = 'pending';
  const app = createApp({
    server: fakeServer({
      'GET /v1/account': () => ({ body: { account: { id: 'acc-1', displayName: 'Ana', status }, isAdmin: status === 'active' } }),
      'POST /v1/pairing-codes': { status: 403, body: { error: 'account_pending', message: 'Waiting.' } },
    }),
  });
  const id = app.run('getActiveProfileId()');
  app.run(`linkProfileToAccount('${id}', ${JSON.stringify(signInReply().body)})`);
  await app.run('refreshOnlineAccount(getActiveProfile())');
  assert.equal(activeAccount(app).status, 'pending');
  status = 'active';
  await app.run('refreshOnlineAccount(getActiveProfile())');
  assert.equal(activeAccount(app).status, 'active');
  assert.equal(activeAccount(app).isAdmin, true);

  await assert.rejects(app.run('createPairingCode(getActiveProfile())'), /Waiting/);
  assert.equal(activeAccount(app).status, 'pending');
});

test('the web app uses its own address; the Android app the production server; an override wins', () => {
  assert.equal(createApp().run('serverBaseUrl()'), 'http://localhost');
  const native = createApp({ native: true });
  assert.equal(native.run('serverBaseUrl()'), 'https://watchlogtracker.com');
  native.context.localStorage.setItem('watchlog_server_url', 'https://pr-9-watchlog.example.dev/');
  assert.equal(native.run('serverBaseUrl()'), 'https://pr-9-watchlog.example.dev');
});

test('creating an account links it to the profile, with the key this device was given', async () => {
  const app = createApp({ server: fakeServer({ 'POST /v1/accounts': signInReply({ accountKey: KEY.toLowerCase() }) }) });
  await app.run("createOnlineAccount('Ana').then(r => linkProfileToAccount(getActiveProfileId(), r, { accountKey: r.accountKey }))");

  const [request] = app.serverRequests;
  assert.equal(request.url, 'http://localhost/v1/accounts');
  assert.equal(request.body.displayName, 'Ana');
  assert.ok(request.body.deviceName, 'the device names itself');

  const account = activeAccount(app);
  assert.equal(account.id, 'acc-1');
  assert.equal(account.sessionToken, 'token-1');
  assert.equal(account.accountKey, KEY, 'kept in its grouped, upper-case form');
  assert.equal(account.keySavedAt, null, 'not saved until the person confirms it');
  assert.equal(app.run("profileForAccount('acc-1').id"), app.run('getActiveProfileId()'));
});

test('signing in again on the same profile keeps what was already known about the key', async () => {
  const app = createApp({ server: fakeServer({ 'POST /v1/sessions': signInReply({ token: 'token-2' }) }) });
  const id = app.run('getActiveProfileId()');
  app.run(`linkProfileToAccount('${id}', ${JSON.stringify(signInReply().body)}, { accountKey: '${KEY}' })`);
  app.run(`markAccountKeySaved('${id}')`);
  const before = activeAccount(app);

  await app.run(`signInWithAccountKey('${KEY}').then(r => linkProfileToAccount('${id}', r))`);
  const after = activeAccount(app);
  assert.equal(after.sessionToken, 'token-2');
  assert.equal(after.accountKey, KEY);
  assert.equal(after.keySavedAt, before.keySavedAt);
  assert.equal(after.linkedAt, before.linkedAt);
});

test('signed-in requests send the session token; a signed-out reply clears it but keeps the account', async () => {
  let signedIn = true;
  const app = createApp({
    server: fakeServer({
      'GET /v1/account': () => (signedIn
        ? { body: { account: { id: 'acc-1', displayName: 'Ana B.' }, session: { id: 'sess-1' } } }
        : { status: 401, body: { error: 'signed_out', message: 'This device is signed out. Sign in again.' } }),
    }),
  });
  const id = app.run('getActiveProfileId()');
  app.run(`linkProfileToAccount('${id}', ${JSON.stringify(signInReply().body)})`);

  await app.run('refreshOnlineAccount(getActiveProfile())');
  assert.equal(app.serverRequests[0].headers.Authorization, 'Bearer token-1');
  assert.equal(activeAccount(app).displayName, 'Ana B.', 'a rename on another device shows up');

  signedIn = false;
  await assert.rejects(app.run('refreshOnlineAccount(getActiveProfile())'), error => error.code === 'signed_out');
  const account = activeAccount(app);
  assert.equal(account.sessionToken, null);
  assert.equal(account.id, 'acc-1');
  assert.equal(app.run('isSignedIn(getActiveProfile())'), false);
  await assert.rejects(app.run('createPairingCode(getActiveProfile())'), error => error.code === 'signed_out', 'nothing is sent once signed out');
  assert.equal(app.serverRequests.length, 2);
});

test('errors come back as messages a person can read', async () => {
  const offline = createApp(); // no server: every request fails like a dropped connection
  await assert.rejects(offline.run("signInWithAccountKey('x')"), error => error.code === 'offline' && /connection/.test(error.message));

  const limited = createApp({ server: () => ({ status: 429, headers: { 'Retry-After': '90' }, body: { error: 'too_many_requests', message: 'Too many attempts. Wait a little and try again.' } }) });
  await assert.rejects(limited.run("signInWithAccountKey('x')"), error => error.status === 429 && /about 2 minutes/.test(error.message));

  const wrong = createApp({ server: () => ({ status: 401, body: { error: 'wrong_key', message: 'No account has that key.' } }) });
  await assert.rejects(wrong.run("signInWithAccountKey('x')"), error => error.code === 'wrong_key' && error.message === 'No account has that key.');

  const notWatchlog = createApp({ server: () => ({ status: 404, text: '<html>Not found</html>' }) });
  await assert.rejects(notWatchlog.run("signInWithAccountKey('x')"), error => error.code === 'unavailable');
});

test('a new key replaces the stored one and has to be saved again', async () => {
  const app = createApp({ server: fakeServer({ 'POST /v1/account/key': { body: { accountKey: 'ZZZZ-YYYY-XXXX-WWWW-VVVV-TTTT-SSSS', account: {} } } }) });
  const id = app.run('getActiveProfileId()');
  app.run(`linkProfileToAccount('${id}', ${JSON.stringify(signInReply().body)}, { accountKey: '${KEY}', keySaved: true })`);
  await app.run('makeNewAccountKey(getActiveProfile())');
  const account = activeAccount(app);
  assert.equal(account.accountKey, 'ZZZZ-YYYY-XXXX-WWWW-VVVV-TTTT-SSSS');
  assert.equal(account.keySavedAt, null);
});

test('signing out turns the profile back into an offline one, even if the server already forgot it', async () => {
  for (const reply of [{ status: 204 }, { status: 401, body: { error: 'signed_out', message: 'x' } }]) {
    const app = createApp({ server: fakeServer({ 'DELETE /v1/session': reply }) });
    const id = app.run('getActiveProfileId()');
    app.run(`linkProfileToAccount('${id}', ${JSON.stringify(signInReply().body)})`);
    await app.run('signOutOnlineAccount(getActiveProfile())');
    assert.equal(app.run('getActiveProfile().account'), null);
    assert.equal(app.run('getActiveProfile().tmdbApiKey'), 'test-key', 'the profile itself is untouched');
  }

  const offline = createApp();
  const id = offline.run('getActiveProfileId()');
  offline.run(`linkProfileToAccount('${id}', ${JSON.stringify(signInReply().body)})`);
  await offline.run('signOutOnlineAccount(getActiveProfile())');
  assert.equal(offline.run('getActiveProfile().account'), null, 'signing out works offline too');
});

test('deleting the online account keeps the profile and its library on this device', async () => {
  const app = createApp({ server: fakeServer({ 'DELETE /v1/account': { status: 204 } }) });
  await app.api('POST', '/api/watched/movies/1', { title: 'Kept' });
  const id = app.run('getActiveProfileId()');
  app.run(`linkProfileToAccount('${id}', ${JSON.stringify(signInReply().body)})`);
  await app.run('deleteOnlineAccount(getActiveProfile())');
  assert.equal(app.serverRequests[0].method, 'DELETE');
  assert.equal(app.run('getActiveProfile().account'), null);
  assert.equal((await app.getAll('watched_movies')).length, 1);
});

test('an abandoned sign-in is ended on the server', async () => {
  const app = createApp({ server: fakeServer({ 'DELETE /v1/session': { status: 204 } }) });
  await app.run(`discardSignIn(${JSON.stringify(signInReply().body)})`);
  assert.equal(app.serverRequests[0].headers.Authorization, 'Bearer token-1');
});

test('the save-your-key check: the last 4 characters, as a person might type them', () => {
  const app = createApp();
  const key = 'ABCD-EFGH-JKMN-PQRS-TVWX-YZ01-2O45'.replace('O', '0');
  assert.equal(app.run(`accountKeyConfirmMatches('${key}', '2045')`), true);
  assert.equal(app.run(`accountKeyConfirmMatches('${key}', '2o45')`), true, 'O for 0');
  assert.equal(app.run(`accountKeyConfirmMatches('${key}', '2-04 5')`), true);
  assert.equal(app.run(`accountKeyConfirmMatches('${key}', '2046')`), false);
  assert.equal(app.run(`accountKeyConfirmMatches('${key}', '45')`), false, 'exactly 4');
  assert.equal(app.run("formatAccountKey('abcdefghjk')"), 'ABCD-EFGH-JK');
});

test("an online profile's TMDB requests go through the server, and a signed-out reply ends the session", async () => {
  let signedIn = true;
  const app = createApp({
    server: (method, path, req) => (signedIn
      ? { body: { results: [{ id: 1, title: 'Shown', adult: false }, { id: 2, title: 'Hidden', adult: true }] } }
      : { status: 401, body: { error: 'signed_out', message: 'x' } }),
  });
  const id = app.run('getActiveProfileId()');
  app.run(`linkProfileToAccount('${id}', ${JSON.stringify(signInReply().body)})`);

  const ok = await app.api('GET', '/api/tmdb/trending/movie/week');
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.results.map(r => r.title), ['Shown'], 'adult titles are still filtered');
  assert.equal(app.serverRequests[0].url, 'http://localhost/v1/tmdb/trending/movie/week');
  assert.equal(app.serverRequests[0].headers.Authorization, 'Bearer token-1');
  assert.equal(app.tmdbCalls.length, 0, 'TMDB is never called directly');

  signedIn = false;
  assert.equal((await app.api('GET', '/api/tmdb/trending/movie/week')).status, 401);
  assert.equal(activeAccount(app).sessionToken, null);

  // Signed out, it falls back to the profile's own token (this test profile has one).
  await app.api('GET', '/api/tmdb/movie/550');
  assert.deepEqual(app.tmdbCalls, ['/movie/550']);
});

test('a copy kept at sign-out is a separate offline profile: signing in again does not reuse it', async () => {
  const app = createApp({ server: fakeServer({ 'DELETE /v1/session': { status: 204 } }) });
  await app.api('POST', '/api/watched/movies/1', { title: 'Kept' });
  const id = app.run('getActiveProfileId()');
  app.run(`linkProfileToAccount('${id}', ${JSON.stringify(signInReply().body)})`);
  await app.run('signOutOnlineAccount(getActiveProfile())');
  assert.equal(app.run('getActiveProfile().account'), null);
  assert.equal(app.run("profileForAccount('acc-1')"), null, 'the kept copy is not the account\'s profile any more');
  assert.equal((await app.getAll('watched_movies')).length, 1, 'it keeps its library');
});

test('a device the server signed out gets its session back on the same profile', async () => {
  const app = createApp();
  const id = app.run('getActiveProfileId()');
  app.run(`linkProfileToAccount('${id}', ${JSON.stringify(signInReply().body)})`);
  app.run(`updateProfile('${id}', { account: { ...getActiveProfile().account, sessionToken: null } })`);
  assert.equal(app.run("profileForAccount('acc-1').id"), id);
  app.run(`linkProfileToAccount('${id}', ${JSON.stringify(signInReply({ token: 'token-2' }).body)})`);
  assert.equal(activeAccount(app).sessionToken, 'token-2');
  assert.equal(app.run('getProfiles().length'), 1);
});

test("this device's notification switches belong to one profile and are forgotten on sign-out", async () => {
  const app = createApp({ server: fakeServer({ 'DELETE /v1/session': { status: 204 } }) });
  const id = app.run('getActiveProfileId()');
  app.run(`linkProfileToAccount('${id}', ${JSON.stringify(signInReply().body)})`);
  app.run(`localStorage.setItem(PUSH_DEVICE_KEY, JSON.stringify({ profileId: '${id}', kinds: { episodes: true, recap: true }, timeZone: 'Europe/Lisbon', region: 'PT' }))`);
  assert.deepEqual(JSON.parse(JSON.stringify(app.run('devicePushKinds(getActiveProfile())'))), { requests: false, episodes: true, releases: false, recap: true, friends: false });
  assert.deepEqual(JSON.parse(JSON.stringify(app.run("devicePushKinds({ id: 'someone-else' })"))), { requests: false, episodes: false, releases: false, recap: false, friends: false });
  assert.equal(app.run('webPushSupported()'), false, 'no push in the test page');
  await app.run('signOutOnlineAccount(getActiveProfile())');
  assert.equal(app.run('localStorage.getItem(PUSH_DEVICE_KEY)'), null);
});

test('sign-up sends the email and its code; the email is kept on the profile and can be changed', async () => {
  const app = createApp({
    server: fakeServer({
      'POST /v1/email-codes': { body: { sent: true } },
      'POST /v1/accounts': req => signInReply({ accountKey: KEY, account: { id: 'acc-1', displayName: req.body.displayName, email: req.body.email, status: 'active' } }),
      'POST /v1/account/email-code': { body: { sent: true } },
      'PUT /v1/account/email': req => ({ body: { account: { id: 'acc-1', displayName: 'Ana', email: req.body.email } } }),
    }),
  });
  await app.call('requestSignupCode', 'ana@example.com');
  assert.deepEqual(app.serverRequests.at(-1).body, { email: 'ana@example.com' });
  const created = await app.call('createOnlineAccount', 'Ana', { email: 'ana@example.com', emailCode: '123456' });
  assert.equal(app.serverRequests.at(-1).body.emailCode, '123456');
  const id = app.run('getActiveProfileId()');
  app.context.__created = created;
  app.run(`linkProfileToAccount('${id}', __created)`);
  assert.equal(activeAccount(app).email, 'ana@example.com');

  await app.run("requestEmailChangeCode(getActiveProfile(), 'ana.new@example.com')");
  await app.run("confirmEmailChange(getActiveProfile(), 'ana.new@example.com', '654321')");
  assert.deepEqual(app.serverRequests.at(-1).body, { email: 'ana.new@example.com', code: '654321' });
  assert.equal(activeAccount(app).email, 'ana.new@example.com');
});

test('a recovery is remembered on this device until it finishes or is cancelled', async () => {
  let ready = false;
  const app = createApp({
    server: fakeServer({
      'POST /v1/recovery/code': { body: { sent: true } },
      'POST /v1/recovery': { status: 201, body: { recoveryToken: 'rec-1', completesAt: '2026-11-27T12:00:00.000Z', displayName: 'Ana' } },
      'POST /v1/recovery/complete': () => (ready
        ? signInReply({ accountKey: KEY })
        : { status: 409, body: { error: 'recovery_waiting', message: 'Not yet.' } }),
    }),
  });
  await app.call('requestRecoveryCode', 'ana@example.com');
  const entry = await app.call('startRecovery', 'Ana@Example.com', '123456');
  assert.deepEqual(app.serverRequests.at(-1).body, { email: 'Ana@Example.com', code: '123456', deviceName: 'Unknown device' });
  assert.deepEqual(JSON.parse(JSON.stringify(app.run('pendingRecoveries()'))), [{ token: 'rec-1', email: 'ana@example.com', displayName: 'Ana', completesAt: '2026-11-27T12:00:00.000Z' }]);

  await assert.rejects(app.call('completeRecovery', entry), err => err.code === 'recovery_waiting');
  assert.equal(app.run('pendingRecoveries().length'), 1, 'still waiting');
  ready = true;
  const signIn = await app.call('completeRecovery', entry);
  assert.equal(signIn.accountKey, KEY);
  assert.equal(app.run('pendingRecoveries().length'), 0);

  // A cancelled one is forgotten too.
  const cancelled = createApp({ server: fakeServer({ 'POST /v1/recovery/complete': { status: 404, body: { error: 'recovery_cancelled', message: 'Cancelled.' } } }) });
  cancelled.run(`saveRecoveries([{ token: 'rec-2', email: 'a@b.co', displayName: 'Ana', completesAt: '2026-11-27T12:00:00.000Z' }])`);
  await assert.rejects(cancelled.run("completeRecovery(pendingRecoveries()[0])"), err => err.code === 'recovery_cancelled');
  assert.equal(cancelled.run('pendingRecoveries().length'), 0);
});

test('a signed-in device learns about a recovery from sync, and can cancel it', async () => {
  const app = createApp({ server: fakeServer({ 'DELETE /v1/account/recovery': { status: 204 } }) });
  const id = app.run('getActiveProfileId()');
  app.run(`linkProfileToAccount('${id}', ${JSON.stringify(signInReply().body)})`);
  app.run("noteRecovery(getActiveProfile(), { completesAt: '2026-11-27T12:00:00.000Z' })");
  assert.deepEqual(activeAccount(app).recovery, { completesAt: '2026-11-27T12:00:00.000Z' });
  await app.run('cancelAccountRecovery(getActiveProfile())');
  assert.equal(app.serverRequests.at(-1).method, 'DELETE');
  assert.equal(activeAccount(app).recovery, null);
  app.run("noteRecovery(getActiveProfile(), { completesAt: '2026-11-28T12:00:00.000Z' })");
  app.run('noteRecovery(getActiveProfile(), undefined)');
  assert.equal(activeAccount(app).recovery, null, 'cleared once the sync reply stops mentioning it');
});

test('friends: the app calls the right routes, and keeps the request count from sync', async () => {
  const app = createApp({
    server: fakeServer({
      'GET /v1/friends': { body: { username: 'ana', profilePublic: false, share: {}, friends: [], incoming: [], outgoing: [], blocked: [] } },
      'POST /v1/friends/requests': { status: 201, body: { status: 'sent', friend: { id: 'acc-2', displayName: 'Rui' } } },
      'PUT /v1/friends/username': req => ({ body: { username: req.body.username } }),
      'GET /v1/friends/search': { body: { people: [] } },
      'POST /v1/friends/requests/acc-2/accept': { status: 204 },
      'DELETE /v1/friends/requests/acc-2': { status: 204 },
      'DELETE /v1/friends/acc-2': { status: 204 },
      'POST /v1/friends/acc-2/block': { status: 204 },
      'DELETE /v1/friends/blocks/acc-2': { status: 204 },
      'PUT /v1/friends/settings': req => ({ body: { profilePublic: Boolean(req.body.profilePublic), share: req.body.share || {} } }),
      'GET /v1/friends/acc-2/library': { body: { friend: { id: 'acc-2', displayName: 'Rui' }, shares: { watched: false } } },
    }),
  });
  const id = app.run('getActiveProfileId()');
  app.run(`linkProfileToAccount('${id}', ${JSON.stringify(signInReply().body)})`);
  assert.equal((await app.run('getFriends(getActiveProfile())')).username, 'ana');
  await app.run("sendFriendRequest(getActiveProfile(), { username: 'rui' })");
  assert.deepEqual(app.serverRequests.at(-1).body, { username: 'rui' });
  await app.run("sendFriendRequest(getActiveProfile(), { accountId: 'acc-2' })");
  assert.deepEqual(app.serverRequests.at(-1).body, { accountId: 'acc-2' });
  assert.equal((await app.run("setUsername(getActiveProfile(), 'ana.s')")).username, 'ana.s');
  await app.run("searchPeople(getActiveProfile(), 'ru i')");
  assert.ok(app.serverRequests.at(-1).url.endsWith('/v1/friends/search?q=ru%20i'));
  for (const call of ['acceptFriendRequest', 'dropFriendRequest', 'removeFriend', 'blockAccount', 'unblockAccount']) {
    await app.run(`${call}(getActiveProfile(), 'acc-2')`);
  }
  assert.deepEqual(app.serverRequests.slice(-5).map(r => `${r.method} ${r.path}`), [
    'POST /v1/friends/requests/acc-2/accept',
    'DELETE /v1/friends/requests/acc-2',
    'DELETE /v1/friends/acc-2',
    'POST /v1/friends/acc-2/block',
    'DELETE /v1/friends/blocks/acc-2',
  ]);
  assert.equal((await app.run('setPrivacy(getActiveProfile(), { profilePublic: true })')).profilePublic, true);
  assert.deepEqual(app.serverRequests.at(-1).body, { profilePublic: true });
  assert.equal((await app.run("getFriendLibrary(getActiveProfile(), 'acc-2')")).shares.watched, false);

  assert.equal(app.run('canAskAboutFriends(getActiveProfile())'), true, 'friend count not known yet: ask');
  app.run('noteFriendRequests(getActiveProfile(), { incoming: 2, count: 3 })');
  assert.equal(activeAccount(app).friendRequests, 2);
  assert.equal(activeAccount(app).friendCount, 3);
  app.run('noteFriendRequests(getActiveProfile(), undefined)');
  assert.equal(activeAccount(app).friendRequests, 0, 'cleared once none are waiting');
  assert.equal(activeAccount(app).friendCount, 0);
  assert.equal(app.run('canAskAboutFriends(getActiveProfile())'), false, 'no friends: pages leave the server alone');
});

test('friends step 2: friends on a title and the activity feed call the right routes', async () => {
  const app = createApp({
    server: fakeServer({
      'GET /v1/friends/title/tv/1399': { body: { friends: [{ id: 'acc-2', displayName: 'Rui', episodes: 3, latest: { season: 1, episode: 3 } }] } },
      'GET /v1/friends/activity': { body: { items: [], days: 30 } },
    }),
  });
  const id = app.run('getActiveProfileId()');
  app.run(`linkProfileToAccount('${id}', ${JSON.stringify(signInReply().body)})`);
  assert.equal((await app.run("getTitleFriends(getActiveProfile(), 'tv', 1399)")).friends[0].displayName, 'Rui');
  assert.equal((await app.run('getFriendActivity(getActiveProfile())')).days, 30);
});

// ---------- Own TMDB token and sign-out removal (decided with the user) ----------

test('an account the owner made use its own token calls TMDB directly with it, fetched from the account', async () => {
  let saved = null;
  const app = createApp({
    server: fakeServer({
      'GET /v1/account/tmdb-token': () => ({ body: { mode: 'own', token: saved, setAt: saved ? '2026-12-09T10:00:00.000Z' : null } }),
      'PUT /v1/account/tmdb-token': req => { saved = req.body.token; return { body: { setAt: '2026-12-09T10:00:00.000Z' } }; },
    }),
  });
  const id = app.run('getActiveProfileId()');
  app.run(`updateProfile('${id}', { tmdbApiKey: null })`);
  app.run(`linkProfileToAccount('${id}', ${JSON.stringify(signInReply({ account: { id: 'acc-1', displayName: 'Ana', tmdbMode: 'own' } }).body)})`);
  assert.equal(app.run('usesOwnTmdbToken(getActiveProfile())'), true);
  assert.equal(app.run('needsTmdbToken(getActiveProfile())'), true);
  assert.equal(app.run('tmdbAccess(getActiveProfile())'), null, 'no token yet: nothing to call');
  assert.equal(await app.run('fetchSavedTmdbToken(getActiveProfile())'), null);

  await app.run("saveOwnTmdbToken(getActiveProfile(), 'own-token')");
  assert.equal(app.serverRequests.at(-1).body.token, 'own-token');
  assert.equal(app.run('needsTmdbToken(getActiveProfile())'), false);
  assert.equal(activeAccount(app).tmdbTokenSetAt, '2026-12-09T10:00:00.000Z');
  await app.api('GET', '/api/tmdb/movie/550');
  assert.deepEqual(app.tmdbCalls, ['/movie/550'], 'straight to TMDB, not the proxy');
  assert.equal(app.tmdbRequests[0].headers.Authorization, 'Bearer own-token');
});

test('sync replies switch the token mode: a newer saved token is fetched, and "shared" drops the own one', async () => {
  const app = createApp({
    server: fakeServer({ 'GET /v1/account/tmdb-token': { body: { mode: 'own', token: 'from-account', setAt: '2026-12-09T11:00:00.000Z' } } }),
  });
  const id = app.run('getActiveProfileId()');
  app.run(`updateProfile('${id}', { tmdbApiKey: null })`);
  app.run(`linkProfileToAccount('${id}', ${JSON.stringify(signInReply().body)})`);
  assert.equal(activeAccount(app).tmdbMode, 'shared');

  await app.run("noteTmdbMode(getActiveProfile(), { mode: 'own', tokenSetAt: '2026-12-09T11:00:00.000Z' })");
  assert.equal(activeAccount(app).tmdbMode, 'own');
  assert.equal(app.run('getActiveProfile().tmdbApiKey'), 'from-account');
  const asked = app.serverRequests.length;
  await app.run("noteTmdbMode(getActiveProfile(), { mode: 'own', tokenSetAt: '2026-12-09T11:00:00.000Z' })");
  assert.equal(app.serverRequests.length, asked, 'the same token is not fetched again');

  await app.run("noteTmdbMode(getActiveProfile(), { mode: 'shared', tokenSetAt: null })");
  assert.equal(activeAccount(app).tmdbMode, 'shared');
  assert.equal(app.run('getActiveProfile().tmdbApiKey'), null);
  assert.equal(app.run('tmdbAccess(getActiveProfile()).viaServer'), true);
});

test('a 403 from the proxy marks the account as needing its own token', async () => {
  const app = createApp({ server: () => ({ status: 403, body: { error: 'own_token_required', message: 'x' } }) });
  const id = app.run('getActiveProfileId()');
  app.run(`linkProfileToAccount('${id}', ${JSON.stringify(signInReply().body)})`);
  await app.api('GET', '/api/tmdb/movie/550');
  assert.equal(activeAccount(app).tmdbMode, 'own');
  assert.ok(activeAccount(app).sessionToken, 'still signed in');
});

test('profiles the server signed out are removed from the device; a declined request from an offline profile goes back to it', () => {
  const app = createApp({ server: fakeServer({}) });
  const id = app.run('getActiveProfileId()');
  app.run(`linkProfileToAccount('${id}', ${JSON.stringify(signInReply().body)})`);
  const other = app.run("createProfile({ displayName: 'Mum', tmdbApiKey: 'mums-token' }).id");
  app.run(`linkProfileToAccount('${other}', ${JSON.stringify(signInReply({ account: { id: 'acc-2', displayName: 'Mum', status: 'pending' } }).body)})`);
  assert.deepEqual(plainList(app.run('removeSignedOutProfiles()')), [], 'both still signed in');

  app.run(`updateAccountFields('${id}', { sessionToken: null })`);
  app.run(`updateAccountFields('${other}', { sessionToken: null })`);
  assert.deepEqual(plainList(app.run('removeSignedOutProfiles()')), ['Test']);
  const left = JSON.parse(JSON.stringify(app.run('getProfiles()')));
  assert.deepEqual(left.map(p => p.displayName), ['Mum']);
  assert.equal(left[0].account, null, 'Mum is an offline profile again');
});

function plainList(value) {
  return JSON.parse(JSON.stringify(value));
}
