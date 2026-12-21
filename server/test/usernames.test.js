// Usernames are required (Phase 4, decided with the user): picked at sign-up and checked as you
// type (GET /v1/usernames/:name), carried in the account data the app gets, and changed at most
// once a day (the first pick doesn't count).
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { createEnv, createCtx, ORIGIN, signupEmail, signInCode } from './helpers.js';

let ipCount = 1;
async function api(env, method, path, { body, token, ip = `198.51.100.${ipCount++ % 250}` } = {}) {
  const headers = { 'CF-Connecting-IP': ip };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const ctx = createCtx();
  const response = await worker.fetch(new Request(ORIGIN + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env, ctx);
  await Promise.all(ctx.waits);
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

const signUp = async (env, username, extra = {}) => api(env, 'POST', '/v1/accounts', {
  body: { displayName: 'Someone', deviceName: 'Phone', ...(await signupEmail(env)), username, ...extra },
});
const check = (env, name, token) => api(env, 'GET', `/v1/usernames/${encodeURIComponent(name)}`, { token }).then(r => r.body);
const setUsername = (env, token, username) => api(env, 'PUT', '/v1/friends/username', { token, body: { username } });

test('checking a username as you type: free, taken (any case), reserved, invalid; your own counts as free', async () => {
  const env = createEnv();
  const ana = (await signUp(env, 'Ana.Silva')).body;
  assert.equal(ana.account.username, 'ana.silva', 'stored lower case');
  assert.deepEqual(await check(env, 'rui'), { username: 'rui', available: true, reason: null });
  assert.deepEqual(await check(env, '@ANA.SILVA'), { username: 'ana.silva', available: false, reason: 'taken' });
  assert.deepEqual(await check(env, 'admin'), { username: 'admin', available: false, reason: 'reserved' });
  assert.deepEqual(await check(env, 'a b'), { username: null, available: false, reason: 'invalid' });
  assert.equal((await check(env, 'ana.silva', ana.token)).available, true, 'signed in, your own name is yours');
});

test('signing up needs a free username, and a taken one is refused before the email code is used up', async () => {
  const env = createEnv();
  await signUp(env, 'ana');
  const email = await signupEmail(env);
  const missing = await api(env, 'POST', '/v1/accounts', { body: { displayName: 'Rui', ...email, username: '' } });
  assert.equal(missing.body.error, 'username_required');
  assert.equal((await api(env, 'POST', '/v1/accounts', { body: { displayName: 'Rui', ...email, username: 'a' } })).body.error, 'invalid_username');
  assert.equal((await api(env, 'POST', '/v1/accounts', { body: { displayName: 'Rui', ...email, username: 'ANA' } })).body.error, 'username_taken');
  const made = await api(env, 'POST', '/v1/accounts', { body: { displayName: 'Rui', ...email, username: 'rui' } });
  assert.equal(made.status, 201, 'the same email code still works');
  assert.equal(made.body.account.username, 'rui');
});

test('the username comes with signing in, the account and every sync; an old account without one says null', async () => {
  const env = createEnv();
  const made = (await signUp(env, 'bea')).body;
  const signedIn = await api(env, 'POST', '/v1/sessions', { body: { ...(await signInCode(env, made.account.email)), deviceName: 'Laptop' } });
  assert.equal(signedIn.body.account.username, 'bea');
  assert.equal((await api(env, 'GET', '/v1/account', { token: made.token })).body.account.username, 'bea');
  assert.equal((await api(env, 'POST', '/v1/sync', { token: made.token, body: { since: 0, changes: [] } })).body.username, 'bea');

  env.DB.sqlite.prepare('UPDATE accounts SET username = NULL WHERE id = ?').run(made.account.id); // made before Phase 4
  assert.equal((await api(env, 'POST', '/v1/sync', { token: made.token, body: { since: 0, changes: [] } })).body.username, null);
});

test('a username changes at most once a day; the first pick, the same name and a refused one do not count', async () => {
  const env = createEnv();
  await signUp(env, 'taken.name');
  const made = (await signUp(env, 'first')).body;
  env.DB.sqlite.prepare('UPDATE accounts SET username = NULL WHERE id = ?').run(made.account.id); // an old account
  assert.deepEqual((await setUsername(env, made.token, 'picked')).body, { username: 'picked' }, 'the first pick');
  assert.equal((await setUsername(env, made.token, 'picked')).status, 200, 'the same name changes nothing');
  assert.equal((await setUsername(env, made.token, 'taken.name')).body.error, 'username_taken');
  assert.deepEqual((await setUsername(env, made.token, 'changed')).body, { username: 'changed' }, "the day's change");
  const again = await setUsername(env, made.token, 'changed.again');
  assert.equal(again.status, 429);
  assert.equal(again.body.error, 'username_change_wait');
  assert.match(again.body.message, /once a day/);
});
