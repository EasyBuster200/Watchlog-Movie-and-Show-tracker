// Bug reports and suggestions (routes/feedback.js): anyone can send, only the owner reads them,
// and bug reports are emailed to the owner.

import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { SITEVERIFY_URL } from '../src/turnstile.js';
import { FEEDBACK_LIMITS } from '../src/routes/feedback.js';
import { createEnv, createCtx, ORIGIN, signupEmail } from './helpers.js';

async function api(env, method, path, { body, token, ip = '198.51.100.40' } = {}) {
  const headers = { 'CF-Connecting-IP': ip };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const ctx = createCtx();
  const response = await worker.fetch(new Request(ORIGIN + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env, ctx);
  await Promise.all(ctx.waits);
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

// Resend and Turnstile's siteverify, faked.
function withFakes(fn) {
  return async () => {
    const fakes = { inbox: [], verdict: 'pass' };
    const original = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      if (String(url) === 'https://api.resend.com/emails') {
        const body = JSON.parse(init.body);
        fakes.inbox.push({ to: body.to[0], subject: body.subject, text: body.text });
        return new Response('{"id":"x"}', { status: 200 });
      }
      if (String(url) === SITEVERIFY_URL) return Response.json({ success: fakes.verdict === 'pass' });
      return original(url, init);
    };
    try {
      await fn(fakes);
    } finally {
      globalThis.fetch = original;
    }
  };
}

async function withOwner(env) {
  const owner = (await api(env, 'POST', '/v1/accounts', { body: { displayName: 'Owner', deviceName: 'Laptop', ...(await signupEmail(env, 'owner@example.com')) }, ip: '198.51.100.1' })).body;
  env.ADMIN_ACCOUNT_IDS = owner.account.id;
  return owner;
}

test('anyone can report a bug; the owner gets an email and sees it on the admin page', withFakes(async fakes => {
  const env = createEnv({ RESEND_API_KEY: 'resend-key' });
  const owner = await withOwner(env);
  fakes.inbox.length = 0;

  const sent = await api(env, 'POST', '/v1/feedback', { body: {
    kind: 'bug', title: 'Airing strip empty', message: 'Nothing shows on Home.', expected: 'My shows',
    email: 'Rui@Example.com', details: { version: '2.105', platform: 'web', page: '/main.html', secret: 'dropped' },
  } });
  assert.equal(sent.status, 201);
  assert.equal(fakes.inbox.length, 1);
  assert.equal(fakes.inbox[0].to, 'owner@example.com');
  assert.match(fakes.inbox[0].subject, /bug report: Airing strip empty/);
  assert.match(fakes.inbox[0].text, /Nothing shows on Home\./);
  assert.match(fakes.inbox[0].text, /Reply to: rui@example\.com/);
  assert.match(fakes.inbox[0].text, /version: 2\.105/);
  assert.doesNotMatch(fakes.inbox[0].text, /dropped/);

  const list = await api(env, 'GET', '/v1/admin/feedback', { token: owner.token });
  assert.equal(list.status, 200);
  assert.equal(list.body.newCount, 1);
  assert.deepEqual(list.body.items[0].details, { version: '2.105', platform: 'web', page: '/main.html' });
  assert.equal(list.body.items[0].accountId, null);
}));

test('ideas are not emailed; a signed-in sender is linked; only the owner can read and change them', withFakes(async fakes => {
  const env = createEnv({ RESEND_API_KEY: 'resend-key' });
  const owner = await withOwner(env);
  const rui = (await api(env, 'POST', '/v1/accounts', { body: { displayName: 'Rui', deviceName: 'Phone', ...(await signupEmail(env)) }, ip: '198.51.100.2' })).body;
  fakes.inbox.length = 0;

  const idea = await api(env, 'POST', '/v1/feedback', { token: rui.token, body: { kind: 'idea', message: 'A dark calendar.' } });
  assert.equal(idea.status, 201);
  assert.equal(fakes.inbox.length, 0);

  assert.equal((await api(env, 'GET', '/v1/admin/feedback', { token: rui.token })).status, 403);
  const items = (await api(env, 'GET', '/v1/admin/feedback', { token: owner.token })).body.items;
  assert.equal(items[0].accountName, 'Rui');

  const changed = await api(env, 'PATCH', `/v1/admin/feedback/${idea.body.id}`, { token: owner.token, body: { status: 'planned', note: 'After the calendar' } });
  assert.equal(changed.body.status, 'planned');
  assert.equal(changed.body.note, 'After the calendar');
  assert.equal((await api(env, 'PATCH', `/v1/admin/feedback/${idea.body.id}`, { token: owner.token, body: { status: 'maybe' } })).status, 400);
  assert.equal((await api(env, 'DELETE', `/v1/admin/feedback/${idea.body.id}`, { token: owner.token })).status, 204);
  assert.equal((await api(env, 'GET', '/v1/admin/feedback', { token: owner.token })).body.total, 0);
}));

test('bad reports are refused, and each address can send only a few a day', withFakes(async () => {
  const env = createEnv();
  assert.equal((await api(env, 'POST', '/v1/feedback', { body: { kind: 'rant', message: 'x' } })).status, 400);
  assert.equal((await api(env, 'POST', '/v1/feedback', { body: { kind: 'bug', message: '  ' } })).body.error, 'message_needed');
  assert.equal((await api(env, 'POST', '/v1/feedback', { body: { kind: 'bug', message: 'x', email: 'nope' } })).body.error, 'invalid_email');
  for (let i = 0; i < FEEDBACK_LIMITS.perClient[0]; i++) {
    assert.equal((await api(env, 'POST', '/v1/feedback', { body: { kind: 'idea', message: `idea ${i}` }, ip: '198.51.100.9' })).status, 201);
  }
  assert.equal((await api(env, 'POST', '/v1/feedback', { body: { kind: 'idea', message: 'one more' }, ip: '198.51.100.9' })).status, 429);
}));

test('with Turnstile on, a report needs a passing check', withFakes(async fakes => {
  const env = createEnv({ TURNSTILE_SITE_KEY: 'site', TURNSTILE_SECRET_KEY: 'secret' });
  assert.equal((await api(env, 'POST', '/v1/feedback', { body: { kind: 'idea', message: 'x' } })).body.error, 'bot_check_needed');
  fakes.verdict = 'fail';
  assert.equal((await api(env, 'POST', '/v1/feedback', { body: { kind: 'idea', message: 'x', turnstileToken: 't' } })).status, 403);
  fakes.verdict = 'pass';
  assert.equal((await api(env, 'POST', '/v1/feedback', { body: { kind: 'idea', message: 'x', turnstileToken: 't' } })).status, 201);
}));
