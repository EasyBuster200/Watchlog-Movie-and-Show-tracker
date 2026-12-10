// The admin page's emails: the answer to a join request. (Emailing a new key and cancelling a
// recovery went with account keys; email limits and switches are in email.test.js.)

import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { createEnv, createCtx, ORIGIN, signupEmail } from './helpers.js';

async function api(env, method, path, { body, token, ip = '203.0.113.90' } = {}) {
  const headers = { 'CF-Connecting-IP': ip };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const ctx = createCtx();
  const response = await worker.fetch(new Request(ORIGIN + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env, ctx);
  await Promise.all(ctx.waits);
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

// Resend, faked: every email sent is kept in `inbox`; `failing` makes sends fail.
function withMail(fn) {
  return async () => {
    const inbox = [];
    const state = { failing: false };
    const original = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      if (String(url) === 'https://api.resend.com/emails') {
        if (state.failing) return new Response('{"message":"down"}', { status: 500 });
        const body = JSON.parse(init.body);
        inbox.push({ to: body.to[0], subject: body.subject, text: body.text });
        return new Response('{"id":"x"}', { status: 200 });
      }
      return original(url, init);
    };
    try {
      await fn(inbox, state);
    } finally {
      globalThis.fetch = original;
    }
  };
}

let ipCount = 120;
async function signUp(env, name, email) {
  const made = await api(env, 'POST', '/v1/accounts', { body: { displayName: name, deviceName: 'Phone', ...(await signupEmail(env, email)) }, ip: `203.0.113.${ipCount++ % 250}` });
  assert.equal(made.status, 201);
  return made.body;
}

test('the person who asked to join is emailed the answer: approved or declined', withMail(async inbox => {
  const env = createEnv({ RESEND_API_KEY: 'resend-key', signupMode: null });
  const owner = await signUp(env, 'Owner', 'owner@example.com');
  env.ADMIN_ACCOUNT_IDS = owner.account.id;
  const rui = await signUp(env, 'Rui', 'rui@example.com');
  const bea = await signUp(env, 'Bea', 'bea@example.com');
  assert.equal(rui.account.status, 'pending');
  inbox.length = 0;

  assert.equal((await api(env, 'POST', `/v1/admin/users/${rui.account.id}/approve`, { token: owner.token })).status, 200);
  assert.deepEqual(inbox.map(m => [m.to, m.subject]), [['rui@example.com', "You're in: your Watchlog account is ready"]]);

  assert.equal((await api(env, 'DELETE', `/v1/admin/users/${bea.account.id}`, { token: owner.token })).status, 204);
  assert.deepEqual(inbox.at(-1).to, 'bea@example.com');
  assert.match(inbox.at(-1).text, /wasn't accepted/);

  // Deleting an account that was already in sends nothing.
  inbox.length = 0;
  assert.equal((await api(env, 'DELETE', `/v1/admin/users/${rui.account.id}`, { token: owner.token })).status, 204);
  assert.equal(inbox.length, 0);
}));
