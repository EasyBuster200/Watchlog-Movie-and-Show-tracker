// The admin page's API (roadmap Phase 8 part 1), for the owner only (admin.js: ADMIN_ACCOUNT_IDS).
// Every change is written to the audit log. People's libraries are never shown here: counts and
// metadata only (the roadmap's privacy promise).
//
//   GET    /v1/admin/overview               counts, settings, today's TMDB use, the last backup
//   GET    /v1/admin/users                  every account, sign-up requests first
//   POST   /v1/admin/users/:id/approve      a request becomes an account (they're emailed);
//                                           { tmdbMode: 'own' }: it has to use its own TMDB token
//   POST   /v1/admin/users/:id/tmdb-mode    { mode: 'shared' | 'own' }: whose TMDB token it uses
//   POST   /v1/admin/users/:id/suspend      signed out everywhere, can't sign in
//   POST   /v1/admin/users/:id/unsuspend
//   POST   /v1/admin/users/:id/sign-out     signs out all its devices
//   POST   /v1/admin/users/:id/new-key      a new account key, emailed to them (part 2)
//   DELETE /v1/admin/users/:id/recovery     cancels a recovery in progress (part 2)
//   DELETE /v1/admin/users/:id              deletes it (also how a request is declined; emailed)
//   GET    /v1/admin/invites                POST { note, days } -> { invite, code }
//   DELETE /v1/admin/invites/:id            an unused one
//   GET    /v1/admin/settings               PATCH { signupMode, tmdbProxy, tmdbDailyCap }
//   GET    /v1/admin/audit                  the last 100 actions
//   GET    /v1/admin/usage[?fresh=1]        free plan usage and the recent server errors (usage.js)
//   DELETE /v1/admin/errors                 clears the error log
//   POST   /v1/admin/backup                 runs the weekly database backup now (6 an hour)
//
// Admin accounts themselves can't be suspended, signed out or deleted from here (so the owner
// can't lock themself out by a mis-tap).

import { route, json, noContent, readJson, ApiError } from '../router.js';
import {
  generatePairingCode, pairingCodeData, hashInviteCode, nowIso, cleanName,
  generateAccountKey, accountKeyData, hashAccountKey, rateLimit,
} from '../auth.js';
import {
  sendEmail, sendNotice, emailConfigured, adminNewKeyEmail, adminRecoveryCancelledEmail, requestApprovedEmail, requestDeclinedEmail,
  ownTokenRequiredEmail, EMAIL_LIMITS,
} from '../email.js';
import { requireAdmin, isAdmin, adminIds, audit } from '../admin.js';
import { getSettings, updateSettings } from '../settings.js';
import { pushConfigured } from '../push.js';
import { getUsage } from '../usage.js';
import { recentErrors } from '../errors.js';
import { runBackup } from '../backup.js';

const DAY = 24 * 60 * 60;
const INVITE_DAYS_DEFAULT = 7;
const INVITE_DAYS_MAX = 30;

const dayWindow = (now = Date.now()) => Math.floor(now / 1000 / DAY) * DAY;
const daysAgo = days => new Date(Date.now() - days * DAY * 1000).toISOString();

async function lastBackup(env) {
  if (!env.BACKUPS) return null;
  try {
    let newest = null;
    let cursor;
    do {
      const page = await env.BACKUPS.list({ prefix: 'd1/', cursor });
      for (const object of page.objects) if (!newest || object.key > newest.key) newest = object;
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    if (!newest) return null;
    return { key: newest.key, at: newest.uploaded ? new Date(newest.uploaded).toISOString() : null, bytes: newest.size ?? null };
  } catch (error) {
    return null;
  }
}

route('GET', '/admin/overview', async ({ request, env }) => {
  await requireAdmin(request, env);
  const now = nowIso();
  const [statuses, active, devices, records, tmdb, invites] = await Promise.all([
    env.DB.prepare('SELECT status, COUNT(*) AS n FROM accounts GROUP BY status').all(),
    env.DB.prepare('SELECT COUNT(DISTINCT account_id) AS n FROM sessions WHERE last_used_at > ?').bind(daysAgo(7)).first(),
    env.DB.prepare('SELECT COUNT(*) AS n FROM sessions WHERE expires_at > ?').bind(now).first(),
    env.DB.prepare('SELECT COUNT(*) AS n FROM sync_records WHERE deleted = 0').first(),
    env.DB.prepare("SELECT count FROM rate_limits WHERE key = 'tmdb:all' AND window_start = ?").bind(dayWindow()).first(),
    env.DB.prepare('SELECT COUNT(*) AS n FROM invites WHERE used_at IS NULL AND expires_at > ?').bind(now).first(),
  ]);
  const accounts = { active: 0, pending: 0, suspended: 0 };
  statuses.results.forEach(r => { accounts[r.status] = r.n; });
  return json({
    accounts,
    activeLast7Days: active ? active.n : 0,
    devices: devices ? devices.n : 0,
    syncRecords: records ? records.n : 0,
    tmdbToday: tmdb ? tmdb.count : 0,
    openInvites: invites ? invites.n : 0,
    settings: await getSettings(env, { fresh: true }),
    lastBackup: await lastBackup(env),
    push: pushConfigured(env),
    environment: env.ENVIRONMENT || null,
  });
});

// Usage (usage.js, cached 10 minutes; ?fresh=1 asks again) and the server's recent errors.
route('GET', '/admin/usage', async ({ request, env }) => {
  await requireAdmin(request, env);
  const fresh = new URL(request.url).searchParams.get('fresh') === '1';
  const settings = await getSettings(env);
  const [usage, errors] = await Promise.all([
    getUsage(env, { fresh, tmdbDailyCap: settings.tmdbDailyCap, emailsPerDay: EMAIL_LIMITS.perDay }),
    recentErrors(env, 20),
  ]);
  return json({ ...usage, errors });
});

route('DELETE', '/admin/errors', async ({ request, env }) => {
  const { account: admin } = await requireAdmin(request, env);
  await env.DB.prepare('DELETE FROM error_log').run();
  await audit(env, admin.id, 'errors.clear', null, {});
  return noContent();
});

route('GET', '/admin/users', async ({ request, env }) => {
  await requireAdmin(request, env);
  const now = nowIso();
  const { results } = await env.DB.prepare(
    `SELECT a.id, a.display_name AS displayName, a.email, a.status, a.created_at AS createdAt, a.request_note AS requestNote,
            (SELECT MAX(last_used_at) FROM sessions s WHERE s.account_id = a.id) AS lastSeen,
            (SELECT COUNT(*) FROM sessions s WHERE s.account_id = a.id AND s.expires_at > ?) AS devices,
            (SELECT COUNT(*) FROM sync_records r WHERE r.account_id = a.id AND r.deleted = 0) AS records,
            (SELECT count FROM rate_limits l WHERE l.key = 'tmdb:account:' || a.id AND l.window_start = ?) AS tmdbToday,
            (SELECT completes_at FROM recoveries r WHERE r.account_id = a.id) AS recoveryUntil,
            a.tmdb_mode AS tmdbMode, a.tmdb_token_set_at IS NOT NULL AS hasOwnToken
       FROM accounts a
      ORDER BY a.status = 'pending' DESC, a.created_at DESC
      LIMIT 1000`
  ).bind(now, dayWindow()).all();
  return json({ users: results.map(u => ({ ...u, tmdbToday: u.tmdbToday || 0, tmdbMode: u.tmdbMode || 'shared', hasOwnToken: Boolean(u.hasOwnToken), isAdmin: isAdmin(env, u.id) })) });
});

async function targetAccount(env, id) {
  const row = await env.DB.prepare('SELECT id, display_name AS displayName, status, email, tmdb_mode AS tmdbMode FROM accounts WHERE id = ?').bind(id).first();
  if (!row) throw new ApiError(404, 'not_found', 'There is no such account.');
  if (isAdmin(env, row.id)) throw new ApiError(400, 'is_admin', "That's an admin account; change it in ADMIN_ACCOUNT_IDS first.");
  return row;
}

// The person who asked hears the answer by email (approved or declined), sent after the change
// and in the background: a failed email doesn't undo it (sendNotice only logs).
function tellRequester(ctx, env, email, message) {
  if (!email) return undefined;
  const notice = sendNotice(env, { to: email, ...message });
  if (ctx && ctx.waitUntil) ctx.waitUntil(notice);
  return notice;
}

const TMDB_MODES = ['shared', 'own'];
const INVALID_TMDB_MODE = () => new ApiError(400, 'invalid_tmdb_mode', "Choose 'shared' (your token) or 'own' (theirs).");

// Decided with the user: the owner picks when approving whether the person may use the owner's
// TMDB token ('shared', through the proxy) or has to add their own ('own': the app asks for it
// before anything else, and the approval email says how to get one).
route('POST', '/admin/users/:id/approve', async ({ request, env, params, ctx }) => {
  const { account: admin } = await requireAdmin(request, env);
  const body = await readJson(request);
  const tmdbMode = body.tmdbMode === undefined ? 'shared' : body.tmdbMode;
  if (!TMDB_MODES.includes(tmdbMode)) throw INVALID_TMDB_MODE();
  const target = await targetAccount(env, params.id);
  if (target.status !== 'pending') throw new ApiError(400, 'not_pending', 'That account is not waiting for approval.');
  await env.DB.prepare("UPDATE accounts SET status = 'active', tmdb_mode = ? WHERE id = ?").bind(tmdbMode, target.id).run();
  await audit(env, admin.id, 'approve', target.id, { name: target.displayName, tmdbMode });
  tellRequester(ctx, env, target.email, requestApprovedEmail(target.displayName, { ownToken: tmdbMode === 'own' }));
  return json({ ok: true });
});

// Switching later (the Manage panel). To 'own': their devices ask for a token on the next open
// (the proxy refuses them, and sync replies say so) and they're emailed how to get one. Back to
// 'shared': the saved token is deleted, since it's no longer needed.
route('POST', '/admin/users/:id/tmdb-mode', async ({ request, env, params, ctx }) => {
  const { account: admin } = await requireAdmin(request, env);
  const body = await readJson(request);
  if (!TMDB_MODES.includes(body.mode)) throw INVALID_TMDB_MODE();
  const target = await targetAccount(env, params.id);
  if ((target.tmdbMode || 'shared') === body.mode) return json({ ok: true, tmdbMode: body.mode });
  if (body.mode === 'own') {
    await env.DB.prepare("UPDATE accounts SET tmdb_mode = 'own' WHERE id = ?").bind(target.id).run();
    if (target.status === 'active') tellRequester(ctx, env, target.email, ownTokenRequiredEmail(target.displayName));
  } else {
    await env.DB.prepare("UPDATE accounts SET tmdb_mode = 'shared', tmdb_token_enc = NULL, tmdb_token_set_at = NULL WHERE id = ?").bind(target.id).run();
  }
  await audit(env, admin.id, 'tmdb-mode', target.id, { name: target.displayName, mode: body.mode });
  return json({ ok: true, tmdbMode: body.mode });
});

route('POST', '/admin/users/:id/suspend', async ({ request, env, params }) => {
  const { account: admin } = await requireAdmin(request, env);
  const target = await targetAccount(env, params.id);
  await env.DB.batch([
    env.DB.prepare("UPDATE accounts SET status = 'suspended' WHERE id = ?").bind(target.id),
    env.DB.prepare('DELETE FROM sessions WHERE account_id = ?').bind(target.id),
    env.DB.prepare('DELETE FROM pairing_codes WHERE account_id = ?').bind(target.id),
  ]);
  await audit(env, admin.id, 'suspend', target.id, { name: target.displayName });
  return json({ ok: true });
});

route('POST', '/admin/users/:id/unsuspend', async ({ request, env, params }) => {
  const { account: admin } = await requireAdmin(request, env);
  const target = await targetAccount(env, params.id);
  if (target.status !== 'suspended') throw new ApiError(400, 'not_suspended', 'That account is not suspended.');
  await env.DB.prepare("UPDATE accounts SET status = 'active' WHERE id = ?").bind(target.id).run();
  await audit(env, admin.id, 'unsuspend', target.id, { name: target.displayName });
  return json({ ok: true });
});

route('POST', '/admin/users/:id/sign-out', async ({ request, env, params }) => {
  const { account: admin } = await requireAdmin(request, env);
  const target = await targetAccount(env, params.id);
  const result = await env.DB.prepare('DELETE FROM sessions WHERE account_id = ?').bind(target.id).run();
  await audit(env, admin.id, 'sign-out', target.id, { name: target.displayName, devices: (result.meta && result.meta.changes) || 0 });
  return json({ ok: true });
});

// Someone who lost their key and can't use "Lost your key?" (decided with the user: the key is
// emailed to the account's own address, never shown here). The email goes first, so a failed
// send changes nothing; then every device is signed out and any recovery is cancelled.
export const ADMIN_NEW_KEYS_PER_ACCOUNT = [5, 24 * 3600];

route('POST', '/admin/users/:id/new-key', async ({ request, env, params }) => {
  const { account: admin } = await requireAdmin(request, env);
  const target = await targetAccount(env, params.id);
  if (target.status === 'pending') throw new ApiError(400, 'is_pending', 'Approve the request first.');
  if (!target.email) throw new ApiError(400, 'no_email', 'That account has no email address to send a key to.');
  if (!emailConfigured(env)) throw new ApiError(503, 'email_unavailable', "Email isn't set up on this server, so the key can't be sent.");
  await rateLimit(env, `admin-new-key:account:${target.id}`, ...ADMIN_NEW_KEYS_PER_ACCOUNT);
  const accountKey = generateAccountKey();
  await sendEmail(env, { to: target.email, ...adminNewKeyEmail(accountKey) });
  const now = nowIso();
  await env.DB.batch([
    env.DB.prepare('UPDATE accounts SET key_hash = ?, key_changed_at = ? WHERE id = ?').bind(await hashAccountKey(accountKeyData(accountKey)), now, target.id),
    env.DB.prepare('DELETE FROM sessions WHERE account_id = ?').bind(target.id),
    env.DB.prepare('DELETE FROM pairing_codes WHERE account_id = ?').bind(target.id),
    env.DB.prepare('DELETE FROM recoveries WHERE account_id = ?').bind(target.id),
  ]);
  await audit(env, admin.id, 'new-key', target.id, { name: target.displayName });
  return json({ ok: true, sentTo: maskEmail(target.email) });
});

route('DELETE', '/admin/users/:id/recovery', async ({ request, env, params, ctx }) => {
  const { account: admin } = await requireAdmin(request, env);
  const target = await targetAccount(env, params.id);
  const result = await env.DB.prepare('DELETE FROM recoveries WHERE account_id = ?').bind(target.id).run();
  if (!(result.meta && result.meta.changes)) throw new ApiError(404, 'no_recovery', 'That account has no recovery in progress.');
  if (target.email) {
    const notice = sendNotice(env, { to: target.email, ...adminRecoveryCancelledEmail() });
    if (ctx && ctx.waitUntil) ctx.waitUntil(notice); else await notice;
  }
  await audit(env, admin.id, 'recovery.cancel', target.id, { name: target.displayName });
  return noContent();
});

// "a•••@example.com": enough for the owner to tell the person where to look.
export function maskEmail(email) {
  const [local, domain] = String(email).split('@');
  return domain ? `${local.slice(0, 1)}•••@${domain}` : '•••';
}

route('DELETE', '/admin/users/:id', async ({ request, env, params, ctx }) => {
  const { account: admin } = await requireAdmin(request, env);
  const target = await targetAccount(env, params.id);
  await env.DB.prepare('DELETE FROM accounts WHERE id = ?').bind(target.id).run();
  const declined = target.status === 'pending';
  await audit(env, admin.id, declined ? 'decline' : 'delete', target.id, { name: target.displayName });
  // Only a declined request gets an email; deleting an existing account is the owner's business.
  if (declined) tellRequester(ctx, env, target.email, requestDeclinedEmail(target.displayName));
  return noContent();
});

// ---------- Invites ----------

function inviteJson(row) {
  return { id: row.id, note: row.note, createdAt: row.createdAt, expiresAt: row.expiresAt, usedAt: row.usedAt, usedBy: row.usedByName || null };
}

route('GET', '/admin/invites', async ({ request, env }) => {
  await requireAdmin(request, env);
  const { results } = await env.DB.prepare(
    `SELECT i.id, i.note, i.created_at AS createdAt, i.expires_at AS expiresAt, i.used_at AS usedAt, a.display_name AS usedByName
       FROM invites i LEFT JOIN accounts a ON a.id = i.used_by
      ORDER BY i.created_at DESC LIMIT 200`
  ).all();
  return json({ invites: results.map(inviteJson) });
});

route('POST', '/admin/invites', async ({ request, env }) => {
  const { account: admin } = await requireAdmin(request, env);
  const body = await readJson(request);
  const days = body.days === undefined ? INVITE_DAYS_DEFAULT : Number(body.days);
  if (!Number.isInteger(days) || days < 1 || days > INVITE_DAYS_MAX) throw new ApiError(400, 'invalid_days', `An invite lasts 1 to ${INVITE_DAYS_MAX} days.`);
  const note = cleanName(body.note, { max: 60 });
  const code = generatePairingCode();
  const now = new Date();
  const invite = { id: crypto.randomUUID(), note, createdAt: nowIso(now), expiresAt: new Date(now.getTime() + days * DAY * 1000).toISOString(), usedAt: null };
  await env.DB.prepare('INSERT INTO invites (id, code_hash, note, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
    .bind(invite.id, await hashInviteCode(pairingCodeData(code)), note, invite.createdAt, invite.expiresAt).run();
  await audit(env, admin.id, 'invite.create', invite.id, { note, days });
  return json({ invite: inviteJson(invite), code }, 201);
});

route('DELETE', '/admin/invites/:id', async ({ request, env, params }) => {
  const { account: admin } = await requireAdmin(request, env);
  const result = await env.DB.prepare('DELETE FROM invites WHERE id = ? AND used_at IS NULL').bind(params.id).run();
  if (!result.meta || !result.meta.changes) throw new ApiError(404, 'not_found', 'No unused invite has that id.');
  await audit(env, admin.id, 'invite.cancel', params.id);
  return noContent();
});

// ---------- Settings and the log ----------

route('GET', '/admin/settings', async ({ request, env }) => {
  await requireAdmin(request, env);
  return json({ settings: await getSettings(env, { fresh: true }) });
});

route('PATCH', '/admin/settings', async ({ request, env }) => {
  const { account: admin } = await requireAdmin(request, env);
  const body = await readJson(request);
  let result;
  try {
    result = await updateSettings(env, body);
  } catch (message) {
    if (typeof message === 'string') throw new ApiError(400, 'invalid_setting', message);
    throw message;
  }
  if (Object.keys(result.changed).length) await audit(env, admin.id, 'settings', null, result.changed);
  return json({ settings: result.settings });
});

// The Sunday backup, on demand (the admin page's "Back up now"): the same runBackup as the Cron
// Trigger, so it tests the real setup (token, account id, bucket) and leaves a real copy. Each
// D1 export holds the database's other requests for a moment, hence the hourly limit. The answer
// says how it was made: `method` 'd1-export', or 'json' with `exportError` when the export failed.
export const BACKUP_NOW_PER_HOUR = 6;

route('POST', '/admin/backup', async ({ request, env }) => {
  const { account: admin } = await requireAdmin(request, env);
  await rateLimit(env, `admin:backup:${admin.id}`, BACKUP_NOW_PER_HOUR, 3600);
  if (!env.BACKUPS) throw new ApiError(503, 'backups_unavailable', 'The backup bucket (BACKUPS) is not set up on this server.');
  let result;
  try {
    result = await runBackup(env);
  } catch (error) {
    console.error('Backup now failed', error && error.stack ? error.stack : error);
    await audit(env, admin.id, 'backup', null, { ok: false, error: String(error && error.message ? error.message : error).slice(0, 300) });
    throw new ApiError(502, 'backup_failed', `The backup failed: ${error && error.message ? error.message : 'unknown error'}`);
  }
  await audit(env, admin.id, 'backup', null, { key: result.key, method: result.method, ...(result.exportError ? { exportError: result.exportError.slice(0, 300) } : {}) });
  return json({ backup: result });
});

route('GET', '/admin/audit', async ({ request, env }) => {
  await requireAdmin(request, env);
  const { results } = await env.DB.prepare(
    `SELECT l.id, l.at, l.admin_id AS adminId, l.action, l.target, l.details, a.display_name AS targetName
       FROM audit_log l LEFT JOIN accounts a ON a.id = l.target
      ORDER BY l.id DESC LIMIT 100`
  ).all();
  return json({
    entries: results.map(e => ({ ...e, details: e.details ? JSON.parse(e.details) : null })),
    admins: adminIds(env).length,
  });
});
