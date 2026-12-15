// Signing in with a QR code (decided with the user, like Discord; migration 0016). The new
// device's sign-in screen asks for a sign-in request and shows it as a QR; a phone that's signed
// in scans it (Settings → Scan a sign-in QR code), sees which device it is and approves; the new
// device, which checks every couple of seconds, then collects its own session.
//
//   POST /v1/qr-logins                 { deviceName }          -> { id, secret, code, expiresAt }
//   POST /v1/qr-logins/:id/poll        { secret }              -> { status: 'waiting', scanned }
//                                                                 or 201 { status: 'approved', account, session, token }
//                                                                 410 qr_expired when gone
//   POST /v1/qr-logins/:id/scan        { code }  signed in     -> { deviceName, createdAt }
//   POST /v1/qr-logins/:id/approve     { code }  signed in     -> { ok }
//
// The QR is a link to this site's approve page with the id and `code` in its #fragment
// (qrLink: <origin>/approve#l=<id>&c=<code>, so they never reach a server log), which a phone's
// camera app opens in the Watchlog app (Android App Links, appLinks.js) or the browser
// (public/approve.html); Settings' scanner reads it too. `secret` never leaves the new device, so a photo of the QR can't be used to collect the session. A request lasts
// QR_LOGIN_SECONDS and is used once. Only an active account can approve.

import { route, json, readJson, ApiError } from '../router.js';
import { sha256, generateSessionToken, createSession, requireAuth, rateLimit, clientKey, cleanName, nowIso, burstLimit } from '../auth.js';
import { accountJson, ACCOUNT_COLUMNS } from './accounts.js';

export const QR_LOGIN_SECONDS = 120;
export const QR_APPROVE_PATH = '/approve';
export const qrLink = (origin, id, code) => `${origin}${QR_APPROVE_PATH}#l=${id}&c=${code}`;
const HOUR = 3600;
const DEVICE_MAX = 60;

export const QR_LIMITS = {
  createPerClient: [40, HOUR], // a screen left open asks for a new one every 2 minutes
  pollPerClient: [400, 10 * 60], // one every 2 seconds, with room for a second screen
  scansPerAccount: [30, HOUR],
};

const limited = (env, key, [limit, seconds]) => rateLimit(env, key, limit, seconds);
const hashSecret = secret => sha256(`qr-secret:${secret}`);
const hashCode = code => sha256(`qr-code:${code}`);
const GONE = () => new ApiError(410, 'qr_expired', 'This sign-in code has expired or was already used. Show a new one on the other device.');

function sessionJson(session) {
  return { id: session.id, deviceName: session.deviceName, createdAt: session.createdAt, lastUsedAt: session.lastUsedAt, current: true };
}

route('POST', '/qr-logins', async ({ request, env }) => {
  await burstLimit(env, request);
  const body = await readJson(request);
  await limited(env, `qr-create:client:${await clientKey(request)}`, QR_LIMITS.createPerClient);
  const id = crypto.randomUUID();
  const secret = generateSessionToken();
  const code = generateSessionToken().slice(0, 22);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + QR_LOGIN_SECONDS * 1000).toISOString();
  await env.DB.prepare(
    'INSERT INTO qr_logins (id, secret_hash, code_hash, device_name, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).bind(id, await hashSecret(secret), await hashCode(code), cleanName(body.deviceName, { max: DEVICE_MAX, fallback: 'Unknown device' }), nowIso(now), expiresAt).run();
  return json({ id, secret, code, expiresAt, qrText: qrLink(new URL(request.url).origin, id, code) }, 201);
});

// The new device, every couple of seconds. Collecting an approved sign-in deletes the request
// in the same statement, so it works once.
route('POST', '/qr-logins/:id/poll', async ({ request, env, params }) => {
  const body = await readJson(request);
  await limited(env, `qr-poll:client:${await clientKey(request)}`, QR_LIMITS.pollPerClient);
  const secretHash = await hashSecret(String(body.secret || ''));
  const row = await env.DB.prepare('SELECT account_id AS accountId, scanned_at AS scannedAt, expires_at AS expiresAt, device_name AS deviceName FROM qr_logins WHERE id = ? AND secret_hash = ?')
    .bind(params.id, secretHash).first();
  if (!row) throw GONE();
  if (!row.accountId) {
    if (Date.parse(row.expiresAt) <= Date.now()) throw GONE();
    return json({ status: 'waiting', scanned: Boolean(row.scannedAt) });
  }
  const claimed = await env.DB.prepare('DELETE FROM qr_logins WHERE id = ? AND secret_hash = ? AND account_id IS NOT NULL RETURNING account_id AS accountId')
    .bind(params.id, secretHash).first();
  if (!claimed) throw GONE();
  const account = await env.DB.prepare(`SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE id = ? AND status = 'active'`).bind(claimed.accountId).first();
  if (!account) throw GONE();
  const { token, session } = await createSession(env, account.id, row.deviceName);
  return json({ status: 'approved', account: accountJson(account), session: sessionJson(session), token }, 201);
});

// The phone's two steps: what it scanned (shown so the person can check it's their device),
// then approving it.
async function scannedRequest(env, id, code) {
  const row = await env.DB.prepare('SELECT device_name AS deviceName, created_at AS createdAt, expires_at AS expiresAt, account_id AS accountId FROM qr_logins WHERE id = ? AND code_hash = ?')
    .bind(String(id), await hashCode(String(code || ''))).first();
  if (!row || row.accountId || Date.parse(row.expiresAt) <= Date.now()) throw GONE();
  return row;
}

route('POST', '/qr-logins/:id/scan', async ({ request, env, params }) => {
  const { account } = await requireAuth(request, env);
  await limited(env, `qr-scan:account:${account.id}`, QR_LIMITS.scansPerAccount);
  const body = await readJson(request);
  const row = await scannedRequest(env, params.id, body.code);
  await env.DB.prepare('UPDATE qr_logins SET scanned_at = ? WHERE id = ?').bind(nowIso(), params.id).run();
  return json({ deviceName: row.deviceName, createdAt: row.createdAt });
});

route('POST', '/qr-logins/:id/approve', async ({ request, env, params }) => {
  const { account } = await requireAuth(request, env);
  const body = await readJson(request);
  await scannedRequest(env, params.id, body.code);
  // Only if nobody approved it meanwhile.
  const result = await env.DB.prepare('UPDATE qr_logins SET account_id = ?, approved_at = ? WHERE id = ? AND account_id IS NULL')
    .bind(account.id, nowIso(), params.id).run();
  if (!result.meta || !result.meta.changes) throw GONE();
  return json({ ok: true });
});
