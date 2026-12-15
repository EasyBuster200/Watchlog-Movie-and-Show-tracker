// Signing in with a QR code (routes/qrLogin.js, decided with the user, like Discord): the new
// device asks for a sign-in request and shows it as a QR, a signed-in phone scans and approves
// it, and the new device collects its session.

import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { QR_LOGIN_SECONDS, QR_LIMITS } from '../src/routes/qrLogin.js';
import { ANDROID_PACKAGE, ANDROID_CERT_SHA256 } from '../src/appLinks.js';
import { createEnv, createCtx, ORIGIN, signupEmail } from './helpers.js';

let ipCount = 10;
async function api(env, method, path, { body, token, ip = `198.51.100.${ipCount}` } = {}) {
  const headers = { 'CF-Connecting-IP': ip };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await worker.fetch(new Request(ORIGIN + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env, createCtx());
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function phone(env, name = 'Ana') {
  const made = await api(env, 'POST', '/v1/accounts', { body: { displayName: name, deviceName: 'Phone', ...(await signupEmail(env)) }, ip: `203.0.113.${ipCount++}` });
  assert.equal(made.status, 201);
  return made.body;
}

const newLogin = env => api(env, 'POST', '/v1/qr-logins', { body: { deviceName: 'Chrome on Windows' } }).then(r => r.body);

test('a new device shows a QR, the phone scans and approves it, and the device is signed in once', async () => {
  const env = createEnv();
  const ana = await phone(env);
  const login = await newLogin(env);
  assert.equal(login.qrText, `${ORIGIN}/approve#l=${login.id}&c=${login.code}`, 'the QR is a link to this site\'s approve page, the codes in the fragment');
  assert.ok(Date.parse(login.expiresAt) - Date.now() <= QR_LOGIN_SECONDS * 1000);
  const poll = () => api(env, 'POST', `/v1/qr-logins/${login.id}/poll`, { body: { secret: login.secret } });

  assert.deepEqual((await poll()).body, { status: 'waiting', scanned: false });
  const scanned = await api(env, 'POST', `/v1/qr-logins/${login.id}/scan`, { token: ana.token, body: { code: login.code } });
  assert.equal(scanned.body.deviceName, 'Chrome on Windows', 'the phone sees which device it is');
  assert.deepEqual((await poll()).body, { status: 'waiting', scanned: true }, 'the new device can say "check your phone"');

  assert.equal((await api(env, 'POST', `/v1/qr-logins/${login.id}/approve`, { token: ana.token, body: { code: login.code } })).status, 200);
  const signedIn = await poll();
  assert.equal(signedIn.status, 201);
  assert.equal(signedIn.body.status, 'approved');
  assert.equal(signedIn.body.account.id, ana.account.id);
  assert.equal(signedIn.body.session.deviceName, 'Chrome on Windows');
  assert.equal((await api(env, 'GET', '/v1/account', { token: signedIn.body.token })).status, 200, 'the new session works');
  assert.equal((await poll()).body.error, 'qr_expired', 'collected once');
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM qr_logins').get().n, 0);
});

test("the QR alone can't collect the session; wrong codes, expiry and a second approval are refused", async () => {
  const env = createEnv();
  const ana = await phone(env);
  const rui = await phone(env, 'Rui');
  const login = await newLogin(env);
  // Someone who only saw the QR (id and code) can't poll without the secret.
  assert.equal((await api(env, 'POST', `/v1/qr-logins/${login.id}/poll`, { body: { secret: login.code } })).body.error, 'qr_expired');
  assert.equal((await api(env, 'POST', `/v1/qr-logins/${login.id}/scan`, { token: ana.token, body: { code: 'wrong' } })).body.error, 'qr_expired');
  assert.equal((await api(env, 'POST', `/v1/qr-logins/${login.id}/scan`, { body: { code: login.code } })).status, 401, 'scanning needs a signed-in phone');

  await api(env, 'POST', `/v1/qr-logins/${login.id}/approve`, { token: ana.token, body: { code: login.code } });
  assert.equal((await api(env, 'POST', `/v1/qr-logins/${login.id}/approve`, { token: rui.token, body: { code: login.code } })).body.error, 'qr_expired', 'only one phone approves');
  const signedIn = await api(env, 'POST', `/v1/qr-logins/${login.id}/poll`, { body: { secret: login.secret } });
  assert.equal(signedIn.body.account.id, ana.account.id);

  const old = await newLogin(env);
  env.DB.sqlite.prepare('UPDATE qr_logins SET expires_at = ?').run(new Date(Date.now() - 1000).toISOString());
  assert.equal((await api(env, 'POST', `/v1/qr-logins/${old.id}/scan`, { token: ana.token, body: { code: old.code } })).body.error, 'qr_expired');
  assert.equal((await api(env, 'POST', `/v1/qr-logins/${old.id}/poll`, { body: { secret: old.secret } })).status, 410);
});

test('a suspended account approved just before can no longer collect; making codes is rate-limited', async () => {
  const env = createEnv();
  const ana = await phone(env);
  const login = await newLogin(env);
  await api(env, 'POST', `/v1/qr-logins/${login.id}/approve`, { token: ana.token, body: { code: login.code } });
  env.DB.sqlite.prepare("UPDATE accounts SET status = 'suspended' WHERE id = ?").run(ana.account.id);
  assert.equal((await api(env, 'POST', `/v1/qr-logins/${login.id}/poll`, { body: { secret: login.secret } })).status, 410);

  const [limit] = QR_LIMITS.createPerClient;
  const env2 = createEnv();
  let last;
  for (let i = 0; i <= limit; i++) last = await api(env2, 'POST', '/v1/qr-logins', { body: {}, ip: '192.0.2.99' });
  assert.equal(last.status, 429);
});

test('migration 0016 replaced pairing codes with QR sign-ins', async () => {
  const env = createEnv();
  const tables = env.DB.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(r => r.name);
  assert.ok(tables.includes('qr_logins'));
  assert.ok(!tables.includes('pairing_codes'));
  const ana = await phone(env);
  for (const path of ['/v1/pairing-codes', '/v1/sessions/pair']) {
    // 405 for /sessions/pair: /sessions/:id still exists (signing a device out), for DELETE only.
    assert.ok([404, 405].includes((await api(env, 'POST', path, { token: ana.token, body: {} })).status), path);
  }
});

test('the site vouches for the Android app, so sign-in links open it (App Links)', async () => {
  const response = await worker.fetch(new Request(`${ORIGIN}/.well-known/assetlinks.json`), createEnv(), createCtx());
  assert.equal(response.status, 200);
  assert.match(response.headers.get('Content-Type'), /^application\/json/);
  const [link] = await response.json();
  assert.deepEqual(link.relation, ['delegate_permission/common.handle_all_urls']);
  assert.deepEqual(link.target, { namespace: 'android_app', package_name: ANDROID_PACKAGE, sha256_cert_fingerprints: [ANDROID_CERT_SHA256] });
  assert.equal(ANDROID_PACKAGE, 'com.tvtimeclone.app', 'the application id never changes');
  assert.match(ANDROID_CERT_SHA256, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
});
