// Invites made for a person (routes/admin.js, migration 0015): a name and an email, the code
// emailed to them and only usable with that address, Show and Send again while unused, nothing
// for an address that already has an account.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { createEnv, createCtx, ORIGIN, signupEmail } from './helpers.js';

const VAULT_KEY = Buffer.alloc(32, 3).toString('base64');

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

let ipCount = 30;
const nextIp = () => `203.0.113.${ipCount++ % 250}`;

async function signUp(env, displayName, email, extra = {}) {
  return api(env, 'POST', '/v1/accounts', { body: { displayName, deviceName: 'Phone', ...(await signupEmail(env, email)), ...extra }, ip: nextIp() });
}

// Resend, faked: every email is kept in `inbox`.
function withMail(fn) {
  return async () => {
    const inbox = [];
    const original = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      if (String(url) === 'https://api.resend.com/emails') {
        const body = JSON.parse(init.body);
        inbox.push({ to: body.to[0], subject: body.subject, text: body.text });
        return new Response('{"id":"x"}', { status: 200 });
      }
      return original(url, init);
    };
    try {
      await fn(inbox);
    } finally {
      globalThis.fetch = original;
    }
  };
}

async function withOwner(overrides = {}) {
  const env = createEnv({ signupMode: null, RESEND_API_KEY: 'resend-key', TOKEN_ENCRYPTION_KEY: VAULT_KEY, ...overrides });
  const owner = (await signUp(env, 'Owner', 'owner@example.com')).body;
  env.ADMIN_ACCOUNT_IDS = owner.account.id;
  return { env, admin: owner.token };
}

const codeIn = mail => mail.text.match(/^([0-9A-Z]{4}-[0-9A-Z]{4})$/m)[1];

test('an invite is emailed to the person, works once, only with their address, and skips the wait', withMail(async inbox => {
  const { env, admin } = await withOwner();
  const make = body => api(env, 'POST', '/v1/admin/invites', { token: admin, body });
  assert.equal((await make({ email: 'mum@example.com' })).body.error, 'name_required');
  assert.equal((await make({ name: 'Mum', email: 'not an email' })).body.error, 'invalid_email');
  assert.equal((await make({ name: 'Mum', email: 'mum@example.com', days: 99 })).status, 400);

  const made = await make({ name: 'Mum', email: 'Mum@Example.com', days: 3 });
  assert.equal(made.status, 201);
  assert.equal(made.body.code, undefined, 'the code is never in the reply');
  assert.equal(made.body.invite.email, 'mum@example.com');
  assert.equal(made.body.invite.hasCode, true);
  const mail = inbox.at(-1);
  assert.equal(mail.to, 'mum@example.com');
  assert.match(mail.subject, /invited/);
  const code = codeIn(mail);
  assert.match(mail.text, /profile-picker\.html\?screen=create#invite=/, 'a link with everything filled in');
  assert.ok(mail.text.includes(`invite=${code}`));
  const stored = env.DB.sqlite.prepare('SELECT code_enc FROM invites WHERE id = ?').get(made.body.invite.id);
  assert.ok(stored.code_enc && !stored.code_enc.includes(code), 'kept encrypted');

  assert.equal((await make({ name: 'Mum again', email: 'mum@example.com' })).body.error, 'invite_exists');
  assert.equal((await make({ name: 'Owner', email: 'owner@example.com' })).body.error, 'email_registered');
  assert.equal(inbox.length, 1, 'nothing was sent for those');

  const wrong = await signUp(env, 'Someone', 'someone@example.com', { inviteCode: code });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.body.error, 'invite_other_email');
  const mum = await signUp(env, 'Mum', 'mum@example.com', { inviteCode: code.toLowerCase() });
  assert.equal(mum.body.account.status, 'active', 'an invite skips the approval');
  assert.equal((await signUp(env, 'Twice', 'mum2@example.com', { inviteCode: code })).body.error, 'wrong_invite');

  const invites = (await api(env, 'GET', '/v1/admin/invites', { token: admin })).body.invites;
  assert.equal(invites[0].name, 'Mum');
  assert.equal(invites[0].usedBy, 'Mum');
  assert.equal((await api(env, 'GET', `/v1/admin/invites/${made.body.invite.id}/code`, { token: admin })).status, 404, 'used: no code any more');
}));

test('Show and Send again for an unused invite; expired and cancelled ones stop working', withMail(async inbox => {
  const { env, admin } = await withOwner();
  await api(env, 'PATCH', '/v1/admin/settings', { token: admin, body: { signupMode: 'invite' } });
  assert.equal((await signUp(env, 'No code', 'nocode@example.com')).body.error, 'invite_required');

  const made = (await api(env, 'POST', '/v1/admin/invites', { token: admin, body: { name: 'Rui', email: 'rui@example.com' } })).body.invite;
  const code = codeIn(inbox.at(-1));
  assert.deepEqual((await api(env, 'GET', `/v1/admin/invites/${made.id}/code`, { token: admin })).body, { code });
  assert.equal((await api(env, 'POST', `/v1/admin/invites/${made.id}/send`, { token: admin })).status, 200);
  assert.equal(inbox.length, 2);
  assert.equal(codeIn(inbox.at(-1)), code, 'the same code again');
  const log = (await api(env, 'GET', '/v1/admin/audit', { token: admin })).body.entries;
  assert.equal(log[0].action, 'invite.send');

  env.DB.sqlite.prepare("UPDATE invites SET expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(made.id);
  assert.equal((await api(env, 'GET', `/v1/admin/invites/${made.id}/code`, { token: admin })).body.error, 'invite_expired');
  assert.equal((await signUp(env, 'Rui', 'rui@example.com', { inviteCode: code })).body.error, 'wrong_invite', 'expired');

  const other = (await api(env, 'POST', '/v1/admin/invites', { token: admin, body: { name: 'Ana', email: 'ana@example.com' } })).body.invite;
  const anaCode = codeIn(inbox.at(-1));
  assert.equal((await api(env, 'DELETE', `/v1/admin/invites/${other.id}`, { token: admin })).status, 204);
  assert.equal((await signUp(env, 'Ana', 'ana@example.com', { inviteCode: anaCode })).body.error, 'wrong_invite');
}));

test('invites from before 0015 still work for anyone, but have no code to show', withMail(async () => {
  const { env, admin } = await withOwner();
  env.DB.sqlite.prepare("INSERT INTO invites (id, code_hash, note, created_at, expires_at) VALUES ('old', 'x', 'Old', '2026-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z')").run();
  const list = (await api(env, 'GET', '/v1/admin/invites', { token: admin })).body.invites;
  assert.deepEqual([list[0].name, list[0].email, list[0].hasCode], ['Old', null, false]);
  assert.equal((await api(env, 'GET', '/v1/admin/invites/old/code', { token: admin })).body.error, 'no_code');
}));

test('no invite is kept when the email fails, or when codes cannot be stored', withMail(async () => {
  const { env, admin } = await withOwner({ TOKEN_ENCRYPTION_KEY: undefined });
  const res = await api(env, 'POST', '/v1/admin/invites', { token: admin, body: { name: 'Mum', email: 'mum@example.com' } });
  assert.equal(res.status, 503);
  assert.equal(res.body.error, 'token_storage_unavailable');

  env.TOKEN_ENCRYPTION_KEY = VAULT_KEY;
  await api(env, 'PATCH', '/v1/admin/settings', { token: admin, body: { emailRequester: 'off' } });
  const paused = await api(env, 'POST', '/v1/admin/invites', { token: admin, body: { name: 'Mum', email: 'mum@example.com' } });
  assert.equal(paused.status, 503);
  assert.equal(paused.body.error, 'email_paused');
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM invites').get().n, 0);
}));
