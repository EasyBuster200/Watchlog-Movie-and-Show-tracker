import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { EMAIL_LIMITS, normalizeEmail } from '../src/email.js';
import { generateVapidKeys, base64UrlEncode } from '../src/webpush.js';
import { createEnv, createCtx, ORIGIN, signupEmail } from './helpers.js';

async function api(env, method, path, { body, token, ip = '203.0.113.50' } = {}) {
  const headers = { 'CF-Connecting-IP': ip };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const ctx = createCtx();
  const response = await worker.fetch(new Request(ORIGIN + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env, ctx);
  await Promise.all(ctx.waits);
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

// Resend, faked: every email sent is kept in `inbox` ({ to, subject, text, from }).
function withMail(fn) {
  return async () => {
    const inbox = [];
    const original = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      if (String(url) === 'https://api.resend.com/emails') {
        assert.equal(init.headers.Authorization, 'Bearer resend-key');
        const body = JSON.parse(init.body);
        inbox.push({ to: body.to[0], subject: body.subject, text: body.text, from: body.from });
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

const mailEnv = (extra = {}) => createEnv({ RESEND_API_KEY: 'resend-key', ...extra });
const codeIn = mail => mail.text.match(/Your code is (\d{6})/)[1];

let ipCount = 60;
const ip = () => `203.0.113.${ipCount++}`;

async function signUp(env, email = 'ana@example.com', name = 'Ana') {
  const made = await api(env, 'POST', '/v1/accounts', { body: { displayName: name, deviceName: 'Phone', ...(await signupEmail(env, email)) }, ip: ip() });
  assert.equal(made.status, 201);
  return made.body;
}

test('email addresses are tidied and checked', () => {
  assert.equal(normalizeEmail('  Ana@Example.COM '), 'ana@example.com');
  assert.equal(normalizeEmail('ana@example'), null);
  assert.equal(normalizeEmail('not an email'), null);
});

test('signing up needs the code sent to the email', withMail(async inbox => {
  const env = mailEnv();
  assert.equal((await api(env, 'POST', '/v1/email-codes', { body: { email: 'nope' } })).body.error, 'invalid_email');
  const sent = (await api(env, 'POST', '/v1/email-codes', { body: { email: 'Ana@Example.com' } })).body;
  assert.equal(sent.sent, true);
  assert.ok(Math.abs(Date.parse(sent.nextSendAt) - Date.now() - 30000) < 2000, 'the next code can go in 30 seconds');
  assert.equal(inbox.length, 1);
  assert.equal(inbox[0].to, 'ana@example.com');
  assert.equal(inbox[0].from, 'Watchlog <no-reply@watchlogtracker.com>');
  const code = codeIn(inbox[0]);

  const body = { displayName: 'Ana', deviceName: 'Phone', email: 'ana@example.com', username: 'ana' };
  assert.equal((await api(env, 'POST', '/v1/accounts', { body })).body.error, 'wrong_email_code', 'no code');
  assert.equal((await api(env, 'POST', '/v1/accounts', { body: { ...body, emailCode: code === '000000' ? '111111' : '000000' } })).body.error, 'wrong_email_code');
  const made = await api(env, 'POST', '/v1/accounts', { body: { ...body, emailCode: code } });
  assert.equal(made.status, 201);
  assert.equal(made.body.account.email, 'ana@example.com');
  assert.equal(made.body.accountKey, undefined, 'no account key');
  assert.equal((await api(env, 'POST', '/v1/accounts', { body: { ...body, username: 'ana.two', emailCode: code }, ip: ip() })).body.error, 'wrong_email_code', 'a code works once');

  // The same address again (after the wait): a note to the inbox instead of a code, and the same answer.
  env.DB.sqlite.prepare('DELETE FROM email_sends').run();
  assert.equal((await api(env, 'POST', '/v1/email-codes', { body: { email: 'ana@example.com' }, ip: ip() })).body.sent, true);
  assert.match(inbox[1].subject, /already have a Watchlog account/);
  assert.match(inbox[1].text, /choose Sign in/);
  const again = await api(env, 'POST', '/v1/accounts', { body: { ...body, ...(await signupEmail(env, 'ana@example.com')) }, ip: ip() });
  assert.equal(again.status, 409);
  assert.equal(again.body.error, 'email_taken');
}));

test('a code is gone after five wrong tries', withMail(async inbox => {
  const env = mailEnv();
  await api(env, 'POST', '/v1/email-codes', { body: { email: 'rui@example.com' } });
  const code = codeIn(inbox[0]);
  const wrong = code === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) {
    await api(env, 'POST', '/v1/accounts', { body: { displayName: 'Rui', email: 'rui@example.com', username: 'rui', emailCode: wrong }, ip: ip() });
  }
  assert.equal((await api(env, 'POST', '/v1/accounts', { body: { displayName: 'Rui', email: 'rui@example.com', username: 'rui', emailCode: code }, ip: ip() })).body.error, 'wrong_email_code');
}));

test('signing in: a code to the account, a note to an address without one, the same answer', withMail(async inbox => {
  const env = mailEnv();
  const ana = await signUp(env);
  inbox.length = 0;

  const answer = await api(env, 'POST', '/v1/sign-in/code', { body: { email: ' ANA@example.com ' }, ip: ip() });
  assert.equal(answer.status, 200);
  assert.deepEqual(Object.keys(answer.body).sort(), ['nextSendAt', 'sent']);
  assert.equal(inbox[0].to, 'ana@example.com');
  assert.match(inbox[0].text, /to sign in/);
  const signedIn = await api(env, 'POST', '/v1/sessions', { body: { email: 'ana@example.com', code: codeIn(inbox[0]), deviceName: 'Laptop' }, ip: ip() });
  assert.equal(signedIn.status, 201);
  assert.equal(signedIn.body.account.id, ana.account.id);
  assert.equal(signedIn.body.session.deviceName, 'Laptop');

  const nobody = await api(env, 'POST', '/v1/sign-in/code', { body: { email: 'nobody@example.com' }, ip: ip() });
  assert.deepEqual(Object.keys(nobody.body).sort(), ['nextSendAt', 'sent'], 'the same answer');
  assert.equal(inbox[1].to, 'nobody@example.com');
  assert.match(inbox[1].subject, /No Watchlog account/);
  assert.match(inbox[1].text, /login\.html\?screen=create/);
  assert.doesNotMatch(inbox[1].text, /Your code is/);
  assert.equal((await api(env, 'POST', '/v1/sign-in/code', { body: { email: 'nope' }, ip: ip() })).body.error, 'invalid_email');
}));

test('a suspended account gets no session, and a pending one signs in to wait', withMail(async inbox => {
  const env = mailEnv();
  const ana = await signUp(env);
  env.DB.sqlite.prepare("UPDATE accounts SET status = 'suspended' WHERE id = ?").run(ana.account.id);
  await api(env, 'POST', '/v1/sign-in/code', { body: { email: 'ana@example.com' }, ip: ip() });
  assert.equal((await api(env, 'POST', '/v1/sessions', { body: { email: 'ana@example.com', code: codeIn(inbox.at(-1)) }, ip: ip() })).body.error, 'account_suspended');

  env.DB.sqlite.prepare("UPDATE accounts SET status = 'pending' WHERE id = ?").run(ana.account.id);
  env.DB.sqlite.prepare('DELETE FROM email_sends').run();
  await api(env, 'POST', '/v1/sign-in/code', { body: { email: 'ana@example.com' }, ip: ip() });
  const waiting = await api(env, 'POST', '/v1/sessions', { body: { email: 'ana@example.com', code: codeIn(inbox.at(-1)) }, ip: ip() });
  assert.equal(waiting.status, 201);
  assert.equal(waiting.body.account.status, 'pending');
}));

test('"Send again" waits 30 seconds, then 1 minute, then 5 minutes; a quiet 15 minutes starts over', withMail(async inbox => {
  const env = mailEnv();
  await signUp(env);
  const ask = () => api(env, 'POST', '/v1/sign-in/code', { body: { email: 'ana@example.com' }, ip: ip() });
  const backdate = seconds => env.DB.sqlite.prepare('UPDATE email_sends SET last_sent_at = ?').run(new Date(Date.now() - seconds * 1000).toISOString());
  const waitOf = answer => (Date.parse(answer.body.nextSendAt) - Date.now()) / 1000;

  const first = await ask();
  assert.ok(Math.abs(waitOf(first) - 30) < 2);
  const early = await ask();
  assert.equal(early.status, 429);
  assert.equal(early.body.error, 'code_wait');
  backdate(29);
  assert.equal((await ask()).status, 429, 'still a second to go');
  backdate(31);
  const second = await ask();
  assert.equal(second.status, 200);
  assert.ok(Math.abs(waitOf(second) - 60) < 2);
  backdate(59);
  assert.equal((await ask()).status, 429);
  backdate(61);
  const third = await ask();
  assert.ok(Math.abs(waitOf(third) - 300) < 2);
  backdate(301);
  const fourth = await ask();
  assert.ok(Math.abs(waitOf(fourth) - 300) < 2, 'and 5 minutes from then on');

  // Sign-up codes to the same address share the wait (it's the same inbox).
  assert.equal((await api(env, 'POST', '/v1/email-codes', { body: { email: 'ana@example.com' }, ip: ip() })).body.error, 'code_wait');

  backdate(16 * 60);
  assert.ok(Math.abs(waitOf(await ask()) - 30) < 2, 'starts over');
  // Only the codes that went out were mailed.
  assert.equal(inbox.filter(m => m.to === 'ana@example.com' && /Your code is/.test(m.text)).length, 5);
}));

test('without Resend, codes say email is unavailable', withMail(async () => {
  const off = createEnv();
  const answer = await api(off, 'POST', '/v1/email-codes', { body: { email: 'ana@example.com' } });
  assert.equal(answer.status, 503);
  assert.equal(answer.body.error, 'email_unavailable');
  assert.equal((await api(off, 'POST', '/v1/sign-in/code', { body: { email: 'ana@example.com' } })).body.error, 'email_unavailable');
}));

// ---------- The day's allowance and the switches ----------

const setTodaysEmails = (env, count) => env.DB.sqlite.prepare("INSERT OR REPLACE INTO rate_limits (key, window_start, count) VALUES ('email:all', ?, ?)")
  .run(Math.floor(Date.now() / 1000 / 86400) * 86400, count);
const todaysEmails = env => env.DB.sqlite.prepare("SELECT count FROM rate_limits WHERE key = 'email:all' AND window_start = ?")
  .get(Math.floor(Date.now() / 1000 / 86400) * 86400).count;

test('other emails stop at 70 a day; codes may use all 100; the owner can lift the 70 until midnight UTC', withMail(async inbox => {
  const env = mailEnv();
  const owner = await signUp(env, 'owner@example.com', 'Owner');
  env.ADMIN_ACCOUNT_IDS = owner.account.id;
  setTodaysEmails(env, EMAIL_LIMITS.othersPerDay);
  inbox.length = 0;

  // An email-change code (an "other" email) is refused, and nothing is counted.
  const change = await api(env, 'POST', '/v1/account/email-confirm-code', { token: owner.token });
  assert.equal(change.body.error, 'email_busy');
  assert.equal(todaysEmails(env), EMAIL_LIMITS.othersPerDay);
  // A sign-in code still goes, up to 100.
  assert.equal((await api(env, 'POST', '/v1/sign-in/code', { body: { email: 'owner@example.com' }, ip: ip() })).status, 200);
  assert.equal(todaysEmails(env), EMAIL_LIMITS.othersPerDay + 1);
  setTodaysEmails(env, EMAIL_LIMITS.perDay);
  assert.equal((await api(env, 'POST', '/v1/sign-in/code', { body: { email: 'someone@example.com' }, ip: ip() })).body.error, 'email_busy');
  assert.equal(todaysEmails(env), EMAIL_LIMITS.perDay, 'never past 100');

  // The override lets the others through again, until the next midnight UTC.
  setTodaysEmails(env, EMAIL_LIMITS.othersPerDay);
  const lifted = await api(env, 'PATCH', '/v1/admin/settings', { token: owner.token, body: { emailOverride: true } });
  const until = new Date(lifted.body.settings.emailOverrideUntil);
  assert.equal(until.getUTCHours() + until.getUTCMinutes() + until.getUTCSeconds(), 0, 'midnight UTC');
  assert.ok(until.getTime() > Date.now() && until.getTime() <= Date.now() + 86400000);
  assert.equal((await api(env, 'POST', '/v1/account/email-confirm-code', { token: owner.token })).status, 200);
  const overview = (await api(env, 'GET', '/v1/admin/overview', { token: owner.token })).body;
  assert.equal(overview.emails.today, EMAIL_LIMITS.othersPerDay + 1);
  assert.equal(overview.emails.perDay, 100);
  assert.equal(overview.emails.othersPerDay, 70);
  assert.equal((await api(env, 'PATCH', '/v1/admin/settings', { token: owner.token, body: { emailOverride: false } })).body.settings.emailOverrideUntil, null);
  assert.equal((await api(env, 'POST', '/v1/account/email-confirm-code', { token: owner.token })).body.error, 'email_busy');
  assert.equal((await api(env, 'PATCH', '/v1/admin/settings', { token: owner.token, body: { emailOverride: 'yes' } })).status, 400);
}));

test('the owner gets a push when the 70th email of the day goes out', withMail(async inbox => {
  const vapid = await generateVapidKeys();
  const env = mailEnv({ VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey, VAPID_SUBJECT: 'mailto:owner@example.com' });
  const owner = await signUp(env, 'owner@example.com', 'Owner');
  env.ADMIN_ACCOUNT_IDS = owner.account.id;
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const p256dh = base64UrlEncode(await crypto.subtle.exportKey('raw', pair.publicKey));
  await api(env, 'PUT', '/v1/push/subscription', { token: owner.token, body: { endpoint: 'https://push.example/owner', keys: { p256dh, auth: base64UrlEncode(crypto.getRandomValues(new Uint8Array(16))) } } });

  const pushes = [];
  const mailFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('https://push.example/')) { pushes.push(String(url)); return new Response(null, { status: 201 }); }
    return mailFetch(url, init);
  };
  try {
    setTodaysEmails(env, EMAIL_LIMITS.warnAt - 2);
    await api(env, 'POST', '/v1/sign-in/code', { body: { email: 'a@example.com' }, ip: ip() });
    assert.equal(pushes.length, 0, 'not at 69');
    await api(env, 'POST', '/v1/sign-in/code', { body: { email: 'b@example.com' }, ip: ip() });
    assert.equal(pushes.length, 1, 'at 70');
    await api(env, 'POST', '/v1/sign-in/code', { body: { email: 'c@example.com' }, ip: ip() });
    assert.equal(pushes.length, 1, 'once');
  } finally {
    globalThis.fetch = mailFetch;
  }
}));

test('switches: codes off refuses them; answers and owner alerts off are skipped quietly', withMail(async inbox => {
  const env = mailEnv({ signupMode: null });
  const owner = await signUp(env, 'owner@example.com', 'Owner');
  env.ADMIN_ACCOUNT_IDS = owner.account.id;
  const set = body => api(env, 'PATCH', '/v1/admin/settings', { token: owner.token, body });
  assert.equal((await set({ emailCodes: 'maybe' })).status, 400);

  await set({ emailCodes: 'off' });
  inbox.length = 0;
  for (const path of ['/v1/sign-in/code', '/v1/email-codes']) {
    const refused = await api(env, 'POST', path, { body: { email: 'owner@example.com' }, ip: ip() });
    assert.equal(refused.status, 503);
    assert.equal(refused.body.error, 'email_paused');
    assert.match(refused.body.message, /Add a device/);
  }
  assert.equal(inbox.length, 0);
  await set({ emailCodes: 'on' });

  // The owner's alert about a request, and the answer to it.
  await set({ emailOwner: 'off', emailRequester: 'off' });
  const rui = await api(env, 'POST', '/v1/accounts', { body: { displayName: 'Rui', ...(await signupEmail(env, 'rui@example.com')) }, ip: ip() });
  assert.equal(rui.body.account.status, 'pending', 'asking to join still works');
  assert.equal((await api(env, 'POST', `/v1/admin/users/${rui.body.account.id}/approve`, { token: owner.token, body: {} })).status, 200);
  assert.equal(inbox.length, 0, 'neither email went out');
  assert.equal(env.DB.sqlite.prepare("SELECT COUNT(*) AS n FROM error_log").get().n, 0, 'a switched-off email is not an error');

  await set({ emailOwner: 'on', emailRequester: 'on' });
  await api(env, 'POST', '/v1/accounts', { body: { displayName: 'Bia', ...(await signupEmail(env, 'bia@example.com')) }, ip: ip() });
  assert.ok(inbox.some(m => m.to === 'owner@example.com'), 'back on');
}));

test('changing the email: a code to the current address proves it, then a code to the new one, and a note to the old one', withMail(async inbox => {
  const env = mailEnv();
  const ana = await signUp(env);
  await signUp(env, 'rui@example.com', 'Rui');
  const ask = body => api(env, 'POST', '/v1/account/email-code', { token: ana.token, body });
  assert.equal((await ask({ email: 'rui@example.com' })).body.error, 'email_taken');
  assert.equal((await ask({ email: 'ana@example.com' })).body.error, 'same_email');

  // A signed-in device alone isn't enough, and keys mean nothing now.
  const before = inbox.length;
  assert.equal((await ask({ email: 'ana.new@example.com' })).body.error, 'proof_required');
  assert.equal((await ask({ email: 'ana.new@example.com', accountKey: 'AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA' })).body.error, 'proof_required');
  assert.equal(inbox.length, before, 'no code goes to the new address without proof');

  await api(env, 'POST', '/v1/account/email-confirm-code', { token: ana.token });
  assert.equal(inbox.at(-1).to, 'ana@example.com');
  assert.match(inbox.at(-1).text, /confirm it's you/);
  const confirmCode = codeIn(inbox.at(-1));
  assert.equal((await ask({ email: 'ana.new@example.com', currentEmailCode: '000000' === confirmCode ? '111111' : '000000' })).body.error, 'wrong_email_code');
  await api(env, 'POST', '/v1/account/email-confirm-code', { token: ana.token });
  await env.DB.prepare('DELETE FROM rate_limits').run(); // past the 5-an-hour change limit
  assert.equal((await ask({ email: 'ana.new@example.com', currentEmailCode: codeIn(inbox.at(-1)) })).body.sent, true);
  const code = codeIn(inbox.at(-1));
  assert.equal(inbox.at(-1).to, 'ana.new@example.com');
  const changed = await api(env, 'PUT', '/v1/account/email', { token: ana.token, body: { email: 'ana.new@example.com', code } });
  assert.equal(changed.body.account.email, 'ana.new@example.com');
  assert.equal(inbox.at(-1).to, 'ana@example.com');
  assert.match(inbox.at(-1).text, /now ana\.new@example\.com/);
  assert.match(inbox.at(-1).text, /\/email-undo#[\w-]+/, 'with a link to change it back');
  assert.equal((await api(env, 'GET', '/v1/account', { token: ana.token })).body.account.email, 'ana.new@example.com');

  // A second change: the first change's link is still open, so this note has none of its own.
  await env.DB.prepare('DELETE FROM rate_limits').run(); // past the 5-an-hour change limit
  await api(env, 'POST', '/v1/account/email-confirm-code', { token: ana.token });
  await ask({ email: 'ana.third@example.com', currentEmailCode: codeIn(inbox.at(-1)) });
  await api(env, 'PUT', '/v1/account/email', { token: ana.token, body: { email: 'ana.third@example.com', code: codeIn(inbox.at(-1)) } });
  assert.equal(inbox.at(-1).to, 'ana.new@example.com');
  assert.doesNotMatch(inbox.at(-1).text, /email-undo/);
}));

async function changeEmail(env, inbox, ana, email) {
  await api(env, 'POST', '/v1/account/email-confirm-code', { token: ana.token });
  await api(env, 'POST', '/v1/account/email-code', { token: ana.token, body: { email, currentEmailCode: codeIn(inbox.at(-1)) } });
  await api(env, 'PUT', '/v1/account/email', { token: ana.token, body: { email, code: codeIn(inbox.at(-1)) } });
}

test('the old address can change the email back: every device is signed out, and it signs in again', withMail(async inbox => {
  const env = mailEnv();
  const ana = await signUp(env);
  await changeEmail(env, inbox, ana, 'thief@example.com');
  const link = inbox.at(-1).text.match(/email-undo#([\w-]+)/)[1];

  assert.equal((await api(env, 'POST', '/v1/email-undo', { body: { token: 'nope' }, ip: ip() })).body.error, 'undo_expired');
  const undone = await api(env, 'POST', '/v1/email-undo', { body: { token: link }, ip: ip() });
  assert.deepEqual(undone.body, { restored: true, email: 'ana@example.com' });
  assert.equal(inbox.at(-1).to, 'ana@example.com');
  assert.match(inbox.at(-1).subject, /changed back/);
  assert.match(inbox.at(-1).text, /choose Sign in/);
  assert.equal((await api(env, 'GET', '/v1/account', { token: ana.token })).status, 401, 'signed out everywhere');
  assert.equal((await api(env, 'POST', '/v1/email-undo', { body: { token: link }, ip: ip() })).body.error, 'undo_expired', 'only once');

  // The owner signs in with their own address; the other one has no account now.
  await api(env, 'POST', '/v1/sign-in/code', { body: { email: 'ana@example.com' }, ip: ip() });
  const signedIn = await api(env, 'POST', '/v1/sessions', { body: { email: 'ana@example.com', code: codeIn(inbox.at(-1)), deviceName: 'Phone' }, ip: ip() });
  assert.equal(signedIn.body.account.email, 'ana@example.com');
  await api(env, 'POST', '/v1/sign-in/code', { body: { email: 'thief@example.com' }, ip: ip() });
  assert.match(inbox.at(-1).subject, /No Watchlog account/);
}));

test('an expired undo link does nothing', withMail(async inbox => {
  const env = mailEnv();
  const ana = await signUp(env);
  await changeEmail(env, inbox, ana, 'ana.new@example.com');
  const link = inbox.at(-1).text.match(/email-undo#([\w-]+)/)[1];
  await env.DB.prepare('UPDATE email_changes SET undo_until = ?').bind('2000-01-01T00:00:00.000Z').run();
  assert.equal((await api(env, 'POST', '/v1/email-undo', { body: { token: link }, ip: ip() })).body.error, 'undo_expired');
  assert.equal((await api(env, 'GET', '/v1/account', { token: ana.token })).body.account.email, 'ana.new@example.com');
}));

test('the recovery and key routes are gone', async () => {
  const env = createEnv();
  for (const [method, path] of [['POST', '/v1/recovery/code'], ['POST', '/v1/recovery'], ['POST', '/v1/recovery/complete'], ['DELETE', '/v1/account/recovery']]) {
    assert.equal((await api(env, method, path, { body: {} })).status, 404, path);
  }
});

test("the owner gets an email about each request to join, with the person's address", withMail(async inbox => {
  const env = mailEnv({ signupMode: null });
  const owner = await signUp(env, 'owner@example.com', 'Owner');
  env.ADMIN_ACCOUNT_IDS = owner.account.id;
  const asked = await api(env, 'POST', '/v1/accounts', { body: { displayName: 'Rui', note: "Ana's brother", ...(await signupEmail(env, 'rui@example.com')) }, ip: ip() });
  assert.equal(asked.body.account.status, 'pending');
  const alert = inbox.find(m => m.to === 'owner@example.com');
  assert.ok(alert, 'the owner was emailed');
  assert.equal(alert.subject, 'Rui wants to join Watchlog');
  assert.match(alert.text, /rui@example\.com/);
  assert.match(alert.text, /Ana's brother/);
  assert.match(alert.text, /\/admin\.html#requests/);
  const users = await api(env, 'GET', '/v1/admin/users', { token: owner.token });
  assert.equal(users.body.users.find(u => u.displayName === 'Rui').email, 'rui@example.com');
}));

test('the owner gets an email when a request is withdrawn, not when a member leaves', withMail(async inbox => {
  const env = mailEnv({ signupMode: null });
  const owner = await signUp(env, 'owner@example.com', 'Owner');
  env.ADMIN_ACCOUNT_IDS = owner.account.id;
  const ask = async (displayName, email) => (await api(env, 'POST', '/v1/accounts', { body: { displayName, ...(await signupEmail(env, email)) }, ip: ip() })).body;
  const toOwner = () => inbox.filter(m => m.to === 'owner@example.com' && /withdrew/.test(m.subject));

  const rui = await ask('Rui', 'rui@example.com');
  assert.equal((await api(env, 'DELETE', '/v1/account', { token: rui.token })).status, 204);
  assert.equal(toOwner().length, 1);
  assert.equal(toOwner()[0].subject, 'Rui withdrew their request to join Watchlog');
  assert.match(toOwner()[0].text, /rui@example\.com/);

  const ana = await ask('Ana', 'ana@example.com');
  await api(env, 'POST', `/v1/admin/users/${ana.account.id}/approve`, { token: owner.token });
  assert.equal((await api(env, 'DELETE', '/v1/account', { token: ana.token })).status, 204);
  assert.equal(toOwner().length, 1);
}));

test('migration 0006 deletes every earlier account and what hangs off it', async () => {
  const { createD1, applyMigrations, MIGRATIONS_DIR } = await import('./helpers.js');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const before = fs.mkdtempSync(path.join(os.tmpdir(), 'watchlog-migrations-'));
  for (const file of fs.readdirSync(MIGRATIONS_DIR).filter(f => f < '0006')) fs.copyFileSync(path.join(MIGRATIONS_DIR, file), path.join(before, file));
  const db = createD1({ migrate: false });
  applyMigrations(db.sqlite, before);
  const now = '2026-11-01T00:00:00.000Z';
  db.sqlite.prepare("INSERT INTO accounts (id, key_hash, display_name, created_at, key_changed_at) VALUES ('old', 'h', 'Old', ?, ?)").run(now, now);
  db.sqlite.prepare("INSERT INTO sessions (id, account_id, token_hash, device_name, created_at, last_used_at, expires_at) VALUES ('s', 'old', 't', 'd', ?, ?, ?)").run(now, now, now);
  db.sqlite.prepare("INSERT INTO sync_records (account_id, kind, record_key, data, deleted, updated_at, seq) VALUES ('old', 'watched_movie', '550', '{}', 0, ?, 1)").run(now);

  applyMigrations(db.sqlite);
  for (const table of ['accounts', 'sessions', 'sync_records']) {
    assert.equal(db.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0, `${table} is empty`);
  }
  fs.rmSync(before, { recursive: true, force: true });
});

test('migration 0014 retires every account key and drops recoveries', async () => {
  const { createD1, applyMigrations, MIGRATIONS_DIR } = await import('./helpers.js');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const before = fs.mkdtempSync(path.join(os.tmpdir(), 'watchlog-migrations-'));
  for (const file of fs.readdirSync(MIGRATIONS_DIR).filter(f => f < '0014')) fs.copyFileSync(path.join(MIGRATIONS_DIR, file), path.join(before, file));
  const db = createD1({ migrate: false });
  applyMigrations(db.sqlite, before);
  const now = '2026-12-01T00:00:00.000Z';
  db.sqlite.prepare("INSERT INTO accounts (id, key_hash, display_name, created_at, key_changed_at, email, email_hash) VALUES ('a1', 'abc123', 'Ana', ?, ?, 'ana@example.com', 'h1')").run(now, now);
  db.sqlite.prepare("INSERT INTO recoveries (account_id, token_hash, requested_at, completes_at) VALUES ('a1', 't', ?, ?)").run(now, now);
  db.sqlite.prepare("INSERT INTO email_codes (purpose, email_hash, account_id, code_hash, created_at, expires_at) VALUES ('recover', 'h1', 'a1', 'c', ?, ?), ('signup', 'h2', NULL, 'c', ?, ?)").run(now, now, now, now);

  applyMigrations(db.sqlite);
  assert.equal(db.sqlite.prepare("SELECT key_hash FROM accounts WHERE id = 'a1'").get().key_hash, 'retired:a1');
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'recoveries'").get().n, 0);
  assert.deepEqual(db.sqlite.prepare('SELECT purpose FROM email_codes').all().map(r => r.purpose), ['signup']);
  fs.rmSync(before, { recursive: true, force: true });
});
