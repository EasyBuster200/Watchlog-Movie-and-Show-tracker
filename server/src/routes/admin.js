// The admin page's API (roadmap Phase 8 part 1), for the owner only (admin.js: ADMIN_ACCOUNT_IDS).
// Every change is written to the audit log. People's libraries are never shown here: counts and
// metadata only (the roadmap's privacy promise).
//
//   GET    /v1/admin/overview               counts, settings, today's TMDB use and emails, the last backup
//   GET    /v1/admin/users                  every account, sign-up requests first
//   POST   /v1/admin/users/:id/approve      a request becomes an account (they're emailed);
//                                           { tmdbMode: 'own' }: it has to use its own TMDB token
//   POST   /v1/admin/users/:id/tmdb-mode    { mode: 'shared' | 'own' }: whose TMDB token it uses
//   POST   /v1/admin/users/:id/suspend      signed out everywhere, can't sign in
//   POST   /v1/admin/users/:id/unsuspend
//   POST   /v1/admin/users/:id/sign-out     signs out all its devices
//   DELETE /v1/admin/users/:id              deletes it (also how a request is declined; emailed)
//   GET    /v1/admin/invites                POST { name, email, days } -> { invite } (emailed)
//   GET    /v1/admin/invites/:id/code       an unused invite's code, to show it again
//   POST   /v1/admin/invites/:id/send       emails the same code again
//   DELETE /v1/admin/invites/:id            an unused one
//   GET    /v1/admin/settings               PATCH { signupMode, tmdbProxy, tmdbDailyCap, emailCodes,
//                                           emailRequester, emailOwner ('on' | 'off'),
//                                           emailOverride (true: lift the 70 until midnight UTC) }
//   GET    /v1/admin/audit                  the last 100 actions
//   GET    /v1/admin/usage[?fresh=1]        free plan usage and the recent server errors (usage.js)
//   DELETE /v1/admin/errors                 clears the error log
//   POST   /v1/admin/backup                 runs the weekly database backup now (6 an hour)
//
// Admin accounts themselves can't be suspended, signed out or deleted from here (so the owner
// can't lock themself out by a mis-tap).

import { route, json, noContent, readJson, ApiError } from '../router.js';
import {
  generatePairingCode, pairingCodeData, hashInviteCode, nowIso, cleanName, rateLimit,
} from '../auth.js';
import {
  sendEmail, sendNotice, emailConfigured, requestApprovedEmail, requestDeclinedEmail,
  ownTokenRequiredEmail, EMAIL_LIMITS, EMAIL_COUNTER, normalizeEmail, hashEmail, inviteEmail,
} from '../email.js';
import { encryptToken, decryptToken } from '../tokenVault.js';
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
  const [statuses, active, devices, records, tmdb, invites, emails] = await Promise.all([
    env.DB.prepare('SELECT status, COUNT(*) AS n FROM accounts GROUP BY status').all(),
    env.DB.prepare('SELECT COUNT(DISTINCT account_id) AS n FROM sessions WHERE last_used_at > ?').bind(daysAgo(7)).first(),
    env.DB.prepare('SELECT COUNT(*) AS n FROM sessions WHERE expires_at > ?').bind(now).first(),
    env.DB.prepare('SELECT COUNT(*) AS n FROM sync_records WHERE deleted = 0').first(),
    env.DB.prepare("SELECT count FROM rate_limits WHERE key = 'tmdb:all' AND window_start = ?").bind(dayWindow()).first(),
    env.DB.prepare('SELECT COUNT(*) AS n FROM invites WHERE used_at IS NULL AND expires_at > ?').bind(now).first(),
    env.DB.prepare('SELECT count FROM rate_limits WHERE key = ? AND window_start = ?').bind(EMAIL_COUNTER, dayWindow()).first(),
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
    // Today's emails (email.js): the switches and the override are in `settings`.
    emails: { today: emails ? emails.count : 0, configured: emailConfigured(env), ...EMAIL_LIMITS },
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

// Requests the person withdrew themself (DELETE /v1/account), listed with the waiting ones for a
// week. The account is gone, so they come from the audit log.
const WITHDRAWN_DAYS = 7;

route('GET', '/admin/users', async ({ request, env }) => {
  await requireAdmin(request, env);
  const now = nowIso();
  const { results } = await env.DB.prepare(
    `SELECT a.id, a.display_name AS displayName, a.email, a.status, a.created_at AS createdAt, a.request_note AS requestNote,
            (SELECT MAX(last_used_at) FROM sessions s WHERE s.account_id = a.id) AS lastSeen,
            (SELECT COUNT(*) FROM sessions s WHERE s.account_id = a.id AND s.expires_at > ?) AS devices,
            (SELECT COUNT(*) FROM sync_records r WHERE r.account_id = a.id AND r.deleted = 0) AS records,
            (SELECT count FROM rate_limits l WHERE l.key = 'tmdb:account:' || a.id AND l.window_start = ?) AS tmdbToday,
            a.tmdb_mode AS tmdbMode, a.tmdb_token_set_at IS NOT NULL AS hasOwnToken
       FROM accounts a
      ORDER BY a.status = 'pending' DESC, a.created_at DESC
      LIMIT 1000`
  ).bind(now, dayWindow()).all();
  const withdrawn = await env.DB.prepare("SELECT at, details FROM audit_log WHERE action = 'withdraw' AND at > ? ORDER BY id DESC LIMIT 20").bind(daysAgo(WITHDRAWN_DAYS)).all();
  return json({ withdrawn: withdrawn.results.map(w => ({ name: JSON.parse(w.details).name, at: w.at })), users: results.map(u => ({ ...u, tmdbToday: u.tmdbToday || 0, tmdbMode: u.tmdbMode || 'shared', hasOwnToken: Boolean(u.hasOwnToken), isAdmin: isAdmin(env, u.id) })) });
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
  const notice = sendNotice(env, { to: email, ...message }, { kind: 'requester' });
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
    env.DB.prepare('DELETE FROM qr_logins WHERE account_id = ?').bind(target.id),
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

// Decided with the user: an invite is made for a person, a name and an email. The code is
// emailed to them (never shown when it's made), works only with that address, and stays
// readable for the owner while it's unused (Show, stored encrypted), with Send again. An email
// that already has an account gets nothing. Invites from before (migration 0015) have neither.
// `name` is the old `note` column.
const INVITE_RESENDS = [5, DAY]; // Send again, per invite per day

function inviteJson(row) {
  return {
    id: row.id, name: row.note, email: row.email || null, createdAt: row.createdAt, expiresAt: row.expiresAt,
    usedAt: row.usedAt, usedBy: row.usedByName || null, sentAt: row.sentAt || null, hasCode: Boolean(row.codeEnc),
  };
}

const INVITE_COLUMNS = `i.id, i.note, i.email, i.code_enc AS codeEnc, i.sent_at AS sentAt, i.created_at AS createdAt,
       i.expires_at AS expiresAt, i.used_at AS usedAt, a.display_name AS usedByName`;

route('GET', '/admin/invites', async ({ request, env }) => {
  await requireAdmin(request, env);
  const { results } = await env.DB.prepare(
    `SELECT ${INVITE_COLUMNS} FROM invites i LEFT JOIN accounts a ON a.id = i.used_by
      ORDER BY i.created_at DESC LIMIT 200`
  ).all();
  return json({ invites: results.map(inviteJson) });
});

// The link in the invite email: Create account with everything filled in (login.js).
function inviteLink(request, { name, email, code }) {
  const fragment = new URLSearchParams({ invite: code, email, name }).toString();
  return `${new URL(request.url).origin}/login.html?screen=create#${fragment}`;
}

async function sendInvite(env, request, { id, name, email, code, expiresAt }) {
  await sendEmail(env, { to: email, ...inviteEmail({ name, code, link: inviteLink(request, { name, email, code }), expiresAt }) }, { kind: 'requester' });
  await env.DB.prepare('UPDATE invites SET sent_at = ? WHERE id = ?').bind(nowIso(), id).run();
}

// An unused, unexpired invite with an email and a stored code (Show and Send again need one).
async function openInvite(env, id) {
  const row = await env.DB.prepare(
    `SELECT ${INVITE_COLUMNS}, i.expires_at > ? AS live FROM invites i LEFT JOIN accounts a ON a.id = i.used_by WHERE i.id = ?`
  ).bind(nowIso(), id).first();
  if (!row || row.usedAt) throw new ApiError(404, 'not_found', 'No unused invite has that id.');
  if (!row.live) throw new ApiError(400, 'invite_expired', 'That invite has expired. Make a new one.');
  if (!row.codeEnc) throw new ApiError(400, 'no_code', "That invite was made before codes were kept, so it can't be shown or sent.");
  const code = await decryptToken(env, row.id, row.codeEnc);
  if (!code) throw new ApiError(500, 'code_unreadable', "That invite's code can't be read (the TOKEN_ENCRYPTION_KEY secret changed). Cancel it and make a new one.");
  return { row, code };
}

route('POST', '/admin/invites', async ({ request, env }) => {
  const { account: admin } = await requireAdmin(request, env);
  const body = await readJson(request);
  const days = body.days === undefined ? INVITE_DAYS_DEFAULT : Number(body.days);
  if (!Number.isInteger(days) || days < 1 || days > INVITE_DAYS_MAX) throw new ApiError(400, 'invalid_days', `An invite lasts 1 to ${INVITE_DAYS_MAX} days.`);
  const name = cleanName(body.name, { max: 60 });
  if (!name) throw new ApiError(400, 'name_required', "Enter the person's name.");
  const email = normalizeEmail(body.email);
  if (!email) throw new ApiError(400, 'invalid_email', "That doesn't look like an email address.");
  if (!emailConfigured(env)) throw new ApiError(503, 'email_unavailable', "Email isn't set up on this server, so the invite can't be sent.");
  const emailHash = await hashEmail(email);
  const existing = await env.DB.prepare('SELECT display_name AS displayName FROM accounts WHERE email_hash = ?').bind(emailHash).first();
  if (existing) throw new ApiError(409, 'email_registered', `That email already has an account (${existing.displayName}), so no invite was made.`);
  const now = new Date();
  const open = await env.DB.prepare('SELECT id FROM invites WHERE email_hash = ? AND used_at IS NULL AND expires_at > ?').bind(emailHash, nowIso(now)).first();
  if (open) throw new ApiError(409, 'invite_exists', 'That email already has an unused invite. Send it again from the list, or cancel it first.');

  const code = generatePairingCode();
  const invite = { id: crypto.randomUUID(), note: name, email, createdAt: nowIso(now), expiresAt: new Date(now.getTime() + days * DAY * 1000).toISOString(), usedAt: null };
  const codeEnc = await encryptToken(env, invite.id, code);
  await env.DB.prepare('INSERT INTO invites (id, code_hash, note, email, email_hash, code_enc, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(invite.id, await hashInviteCode(pairingCodeData(code)), name, email, emailHash, codeEnc, invite.createdAt, invite.expiresAt).run();
  try {
    await sendInvite(env, request, { id: invite.id, name, email, code, expiresAt: invite.expiresAt });
  } catch (error) {
    // Nobody could use it without the email, so it isn't kept.
    await env.DB.prepare('DELETE FROM invites WHERE id = ?').bind(invite.id).run();
    throw error;
  }
  await audit(env, admin.id, 'invite.create', invite.id, { name, days });
  return json({ invite: inviteJson({ ...invite, codeEnc, sentAt: nowIso() }) }, 201);
});

route('GET', '/admin/invites/:id/code', async ({ request, env, params }) => {
  await requireAdmin(request, env);
  const { code } = await openInvite(env, params.id);
  return json({ code });
});

route('POST', '/admin/invites/:id/send', async ({ request, env, params }) => {
  const { account: admin } = await requireAdmin(request, env);
  const { row, code } = await openInvite(env, params.id);
  await rateLimit(env, `admin:invite-resend:${row.id}`, ...INVITE_RESENDS);
  await sendInvite(env, request, { id: row.id, name: row.note, email: row.email, code, expiresAt: row.expiresAt });
  await audit(env, admin.id, 'invite.send', row.id, { name: row.note });
  return json({ ok: true });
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
