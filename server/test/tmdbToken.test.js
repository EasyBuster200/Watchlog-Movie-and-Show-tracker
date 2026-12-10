// Whose TMDB token an account uses (routes/tmdbToken.js, routes/admin.js's approve and
// tmdb-mode, the proxy's refusal, sync replies) and the encrypted storage (tokenVault.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { encryptToken, decryptToken } from '../src/tokenVault.js';
import { createEnv, createCtx, ORIGIN, signupEmail, signInCode } from './helpers.js';

const VAULT_KEY = Buffer.alloc(32, 7).toString('base64');
const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJhdWQiOiJ0ZXN0In0.c2lnbmF0dXJlLWZvci10ZXN0cw';

async function api(env, method, path, { body, token, ip = '203.0.113.1' } = {}) {
  const headers = { 'CF-Connecting-IP': ip };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const ctx = createCtx();
  const response = await worker.fetch(new Request(ORIGIN + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env, ctx);
  await Promise.all(ctx.waits);
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

let ipCount = 120;
const nextIp = () => `203.0.113.${ipCount++ % 250}`;

async function signUp(env, displayName) {
  return (await api(env, 'POST', '/v1/accounts', { body: { displayName, deviceName: 'Phone', ...(await signupEmail(env)) }, ip: nextIp() })).body;
}

// Emails (Resend, faked) and TMDB (any other fetch) in one stub.
function withFetch(fn) {
  return async () => {
    const inbox = [];
    const tmdb = [];
    const original = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      if (String(url) === 'https://api.resend.com/emails') {
        const body = JSON.parse(init.body);
        inbox.push({ to: body.to[0], subject: body.subject, text: body.text });
        return new Response('{"id":"x"}', { status: 200 });
      }
      tmdb.push(String(url));
      return new Response('{"id":550}', { status: 200 });
    };
    try {
      await fn({ inbox, tmdb });
    } finally {
      globalThis.fetch = original;
    }
  };
}

async function withOwner(overrides = {}) {
  const env = createEnv({ signupMode: null, TMDB_TOKEN: 'owner-token', TOKEN_ENCRYPTION_KEY: VAULT_KEY, RESEND_API_KEY: 'resend-key', ...overrides });
  const owner = await signUp(env, 'Owner');
  env.ADMIN_ACCOUNT_IDS = owner.account.id;
  return { env, admin: owner.token };
}

const sync = (env, token) => api(env, 'POST', '/v1/sync', { token, body: { since: 0, changes: [] } });

test('the vault: tokens round-trip, are bound to their account, and need the secret', async () => {
  const env = { TOKEN_ENCRYPTION_KEY: VAULT_KEY };
  const stored = await encryptToken(env, 'account-a', TOKEN);
  assert.match(stored, /^v1:/);
  assert.ok(!stored.includes(TOKEN));
  assert.notEqual(await encryptToken(env, 'account-a', TOKEN), stored, 'a fresh IV every time');
  assert.equal(await decryptToken(env, 'account-a', stored), TOKEN);
  assert.equal(await decryptToken(env, 'account-b', stored), null, 'moved to another account, it does not decrypt');
  assert.equal(await decryptToken({ TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 9).toString('base64') }, 'account-a', stored), null, 'another secret');
  await assert.rejects(encryptToken({}, 'account-a', TOKEN), { error: 'token_storage_unavailable' });
  await assert.rejects(encryptToken({ TOKEN_ENCRYPTION_KEY: 'c2hvcnQ=' }, 'account-a', TOKEN), { error: 'token_storage_unavailable' });
});

test('approved with "own token needed": the proxy refuses them, they save a token once, every device gets it', withFetch(async ({ inbox, tmdb }) => {
  const { env, admin } = await withOwner();
  const rui = await signUp(env, 'Rui');
  assert.equal((await api(env, 'POST', `/v1/admin/users/${rui.account.id}/approve`, { token: admin, body: { tmdbMode: 'nope' } })).body.error, 'invalid_tmdb_mode');
  assert.equal((await api(env, 'POST', `/v1/admin/users/${rui.account.id}/approve`, { token: admin, body: { tmdbMode: 'own' } })).status, 200);
  const mail = inbox.at(-1);
  assert.match(mail.subject, /TMDB token/);
  assert.match(mail.text, /API Read Access Token/, 'with the how-to');

  const account = (await api(env, 'GET', '/v1/account', { token: rui.token })).body.account;
  assert.equal(account.tmdbMode, 'own');
  assert.deepEqual((await sync(env, rui.token)).body.tmdb, { mode: 'own', tokenSetAt: null });
  const refused = await api(env, 'GET', '/v1/tmdb/movie/550', { token: rui.token });
  assert.equal(refused.status, 403);
  assert.equal(refused.body.error, 'own_token_required');
  assert.equal(tmdb.length, 0, 'the owner token was not used');
  assert.deepEqual((await api(env, 'GET', '/v1/account/tmdb-token', { token: rui.token })).body, { mode: 'own', token: null, setAt: null });

  assert.equal((await api(env, 'PUT', '/v1/account/tmdb-token', { token: rui.token, body: { token: 'not a token' } })).body.error, 'invalid_token');
  const saved = await api(env, 'PUT', '/v1/account/tmdb-token', { token: rui.token, body: { token: TOKEN } });
  assert.equal(saved.status, 200);
  const row = await env.DB.prepare('SELECT tmdb_token_enc AS enc FROM accounts WHERE id = ?').bind(rui.account.id).first();
  assert.ok(row.enc && !row.enc.includes(TOKEN), 'stored encrypted');

  // A second device signs in and fetches it.
  const second = (await api(env, 'POST', '/v1/sessions', { body: { ...(await signInCode(env, rui.account.email)), deviceName: 'Laptop' }, ip: nextIp() })).body;
  assert.equal(second.account.tmdbMode, 'own');
  assert.equal((await sync(env, second.token)).body.tmdb.tokenSetAt, saved.body.setAt);
  assert.deepEqual((await api(env, 'GET', '/v1/account/tmdb-token', { token: second.token })).body, { mode: 'own', token: TOKEN, setAt: saved.body.setAt });
}));

test('accounts on the owner token can use the proxy and cannot save a token', withFetch(async () => {
  const { env, admin } = await withOwner();
  const ana = await signUp(env, 'Ana');
  await api(env, 'POST', `/v1/admin/users/${ana.account.id}/approve`, { token: admin });
  assert.equal((await api(env, 'GET', '/v1/account', { token: ana.token })).body.account.tmdbMode, 'shared');
  assert.deepEqual((await sync(env, ana.token)).body.tmdb, { mode: 'shared', tokenSetAt: null });
  assert.equal((await api(env, 'GET', '/v1/tmdb/movie/550', { token: ana.token })).status, 200);
  const put = await api(env, 'PUT', '/v1/account/tmdb-token', { token: ana.token, body: { token: TOKEN } });
  assert.equal(put.status, 403);
  assert.equal(put.body.error, 'own_token_not_needed');
}));

test('the owner switches an account later: to its own token (emailed), and back (the saved token is deleted)', withFetch(async ({ inbox }) => {
  const { env, admin } = await withOwner();
  const ana = await signUp(env, 'Ana');
  await api(env, 'POST', `/v1/admin/users/${ana.account.id}/approve`, { token: admin });
  const sent = inbox.length;
  assert.equal((await api(env, 'POST', `/v1/admin/users/${ana.account.id}/tmdb-mode`, { token: admin, body: { mode: 'own' } })).status, 200);
  assert.equal(inbox.length, sent + 1);
  assert.match(inbox.at(-1).subject, /own TMDB token/);
  assert.equal((await api(env, 'GET', '/v1/tmdb/movie/550', { token: ana.token })).body.error, 'own_token_required');
  await api(env, 'PUT', '/v1/account/tmdb-token', { token: ana.token, body: { token: TOKEN } });
  let users = (await api(env, 'GET', '/v1/admin/users', { token: admin })).body.users;
  let row = users.find(u => u.id === ana.account.id);
  assert.equal(row.tmdbMode, 'own');
  assert.equal(row.hasOwnToken, true);

  await api(env, 'POST', `/v1/admin/users/${ana.account.id}/tmdb-mode`, { token: admin, body: { mode: 'shared' } });
  users = (await api(env, 'GET', '/v1/admin/users', { token: admin })).body.users;
  row = users.find(u => u.id === ana.account.id);
  assert.equal(row.tmdbMode, 'shared');
  assert.equal(row.hasOwnToken, false);
  assert.deepEqual((await sync(env, ana.token)).body.tmdb, { mode: 'shared', tokenSetAt: null });
  assert.equal((await api(env, 'GET', '/v1/tmdb/movie/550', { token: ana.token })).status, 200);
  const log = (await api(env, 'GET', '/v1/admin/audit', { token: admin })).body.entries;
  assert.equal(log[0].action, 'tmdb-mode');
}));

test('saving a token without the secret says the server is not set up for it', withFetch(async () => {
  const { env, admin } = await withOwner({ TOKEN_ENCRYPTION_KEY: undefined });
  const ana = await signUp(env, 'Ana');
  await api(env, 'POST', `/v1/admin/users/${ana.account.id}/approve`, { token: admin, body: { tmdbMode: 'own' } });
  const put = await api(env, 'PUT', '/v1/account/tmdb-token', { token: ana.token, body: { token: TOKEN } });
  assert.equal(put.status, 503);
  assert.equal(put.body.error, 'token_storage_unavailable');
}));
