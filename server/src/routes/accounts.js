// Online accounts: create one (or ask to join), sign a device in (a code emailed to the account;
// signing in with a QR code from a signed-in phone is routes/qrLogin.js), see and change the
// account, list and sign out devices, delete the account. See docs/DEVELOPMENT.md ("Accounts API") for the request
// and response shapes.
//
// There are no account keys or passwords (decided with the user; migration 0014): signing in is
// POST /sign-in/code { email } then POST /sessions { email, code }. The code request answers the
// same whether or not the address has an account (one without gets a note instead), and both code
// requests make the next one wait (email.js's RESEND_WAITS).
//
// Who may create an account depends on the admin page's sign-up mode (settings.js). In
// 'approval' mode an account without an invite code starts 'pending': it gets a session like
// any account, but can only check on itself until the owner approves it, and the
// owner's devices get a push notification (push.js) and an email (email.js).
//
// Every account has a verified email (roadmap Phase 3c): sign-up first asks for a code sent to
// it (POST /email-codes), and POST /accounts needs that code. The address can be changed later
// (POST /account/email-code, then PUT /account/email).
//
// Changing it is guarded two ways (decided with the user; migration 0012):
//   1. POST /account/email-code needs proof it's the owner, not just a signed-in device: a code
//      sent to the current address (POST /account/email-confirm-code, then `currentEmailCode`).
//   2. The old address gets a link to change it back for EMAIL_UNDO_DAYS (POST /email-undo, no
//      sign-in): the email goes back and every device is signed out.

import { route, json, noContent, readJson, ApiError } from '../router.js';
import { verifyTurnstile, turnstileSiteKey } from '../turnstile.js';
import {
  generateSessionToken, sha256,
  pairingCodeData, hashInviteCode,
  createSession, requireAuth, rateLimit, clientKey, cleanName, nowIso, burstLimit, BURST_LIMITS,
} from '../auth.js';
import { getSettings } from '../settings.js';
import { usernameAvailability, INVALID_USERNAME, USERNAME_TAKEN } from '../usernames.js';
import { isAdmin, adminIds, audit } from '../admin.js';
import { notifyAdmins } from '../push.js';
import {
  normalizeEmail, hashEmail, sendEmail, sendNotice, issueEmailCode, useEmailCode, checkCodeWait, recordCodeSend,
  codeEmail, alreadyHaveAccountEmail, noAccountEmail, emailChangedEmail, emailRestoredEmail, joinRequestEmail,
  requestWithdrawnEmail,
} from '../email.js';

const NAME_MAX = 40;
const DEVICE_MAX = 60;
const NOTE_MAX = 200;
const HOUR = 3600;

// Account creation is limited per address and overall, whatever the sign-up mode.
export const LIMITS = {
  createAccountPerClient: [5, HOUR],
  createAccountTotal: [100, 24 * HOUR],
  signInPerClient: [10, 15 * 60],
  emailCodesPerClient: [10, HOUR],
  emailCodesPerAddress: [6, HOUR],
  signInCodesPerClient: [10, HOUR],
  signInCodesPerAddress: [6, HOUR],
  emailChangesPerAccount: [5, HOUR],
  emailConfirmCodesPerAccount: [5, HOUR],
  emailUndoPerClient: [10, HOUR],
  // Checking usernames as you type (GET /usernames/:name), so it can't be used to list them all.
  usernameChecksPerClient: [300, HOUR],
};

// How long the old address's "change it back" link works.
export const EMAIL_UNDO_DAYS = 7;
const hashUndoToken = token => sha256(`email-undo:${token}`);

const limited = (env, key, [limit, seconds]) => rateLimit(env, key, limit, seconds);

// tmdbMode: whose TMDB token it uses, 'shared' (the owner's, through the proxy) or 'own'
// (routes/tmdbToken.js); tmdbTokenSetAt: when its own token was last saved to the account.
export function accountJson(row) {
  return {
    id: row.id, displayName: row.displayName, email: row.email || null, createdAt: row.createdAt, status: row.status || 'active',
    tmdbMode: row.tmdbMode || 'shared', tmdbTokenSetAt: row.tmdbTokenSetAt || null, username: row.username || null,
  };
}

export const ACCOUNT_COLUMNS = 'id, display_name AS displayName, email, created_at AS createdAt, status, tmdb_mode AS tmdbMode, tmdb_token_set_at AS tmdbTokenSetAt, username';

const INVALID_EMAIL = () => new ApiError(400, 'invalid_email', "That doesn't look like an email address.");
const EMAIL_TAKEN = () => new ApiError(409, 'email_taken', 'Another account already uses that email. If it is yours, choose Sign in.');

async function accountIdByEmail(env, email) {
  const row = await env.DB.prepare('SELECT id FROM accounts WHERE email_hash = ?').bind(await hashEmail(email)).first();
  return row ? row.id : null;
}

// The owner's email alert about a request to join (on top of the push notification).
// `build(adminUrl)` makes the email: someone asked to join, or withdrew their request.
async function emailAdmins(env, request, build) {
  const ids = adminIds(env);
  if (!ids.length) return;
  const { results } = await env.DB.prepare(`SELECT email FROM accounts WHERE email IS NOT NULL AND id IN (${ids.map(() => '?').join(', ')})`).bind(...ids).all();
  const adminUrl = `${new URL(request.url).origin}/admin.html#requests`;
  for (const row of results) await sendNotice(env, { to: row.email, ...build(adminUrl) }, { kind: 'owner' });
}

function sessionJson(session, currentId) {
  return {
    id: session.id,
    deviceName: session.deviceName,
    createdAt: session.createdAt,
    lastUsedAt: session.lastUsedAt,
    current: session.id === currentId,
  };
}

function deviceNameFrom(body) {
  return cleanName(body.deviceName, { max: DEVICE_MAX, fallback: 'Unknown device' });
}

async function signedInResponse(env, account, deviceName, extra = {}) {
  const { token, session } = await createSession(env, account.id, deviceName);
  return json({ account: accountJson(account), session: sessionJson(session, session.id), token, ...extra }, 201);
}

const SUSPENDED = () => new ApiError(403, 'account_suspended', 'This account is suspended. Ask the owner of this Watchlog.');

async function isFirstAccount(env) {
  return !(await env.DB.prepare('SELECT 1 FROM accounts LIMIT 1').first());
}

// The sign-up mode that applies right now: the very first account always gets in.
async function signupMode(env) {
  if (await isFirstAccount(env)) return { mode: 'open', firstAccount: true };
  return { mode: (await getSettings(env)).signupMode, firstAccount: false };
}

// The invite row for a code, if it can still be used.
async function usableInvite(env, code, now) {
  const data = pairingCodeData(code);
  if (!data) return null;
  const row = await env.DB.prepare('SELECT id, email_hash AS emailHash FROM invites WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?')
    .bind(await hashInviteCode(data), now).first();
  return row || null;
}

// What the sign-up screen should ask for.
// Whether a username is free, for the Create account and Pick a username screens (decided with
// the user: checked as you type). No sign-in needed; limited per address. Signed in, your own
// username counts as free.
route('GET', '/usernames/:name', async ({ request, env, params }) => {
  await burstLimit(env, request);
  await limited(env, `username-check:client:${await clientKey(request)}`, LIMITS.usernameChecksPerClient);
  let me = null;
  if (request.headers.get('Authorization')) {
    try { me = (await requireAuth(request, env, { allowPending: true })).account.id; } catch (error) { /* checked as anyone */ }
  }
  return json(await usernameAvailability(env, decodeURIComponent(params.name), { exceptAccountId: me }));
});

route('GET', '/signup', async ({ env }) => {
  return json(await signupMode(env));
});

// The bot check's public site key (turnstile.js), or null when it's off.
route('GET', '/turnstile', async ({ env }) => json({ siteKey: turnstileSiteKey(env) }));

// Sign-up step 1: a code to the address. If it already belongs to an account, that address gets
// a note saying so instead, and the answer is the same (so nobody learns who has an account).
route('POST', '/email-codes', async ({ request, env }) => {
  await burstLimit(env, request);
  const body = await readJson(request);
  const email = normalizeEmail(body.email);
  if (!email) throw INVALID_EMAIL();
  if (body.purpose !== undefined && body.purpose !== 'signup') throw new ApiError(400, 'invalid_purpose', 'Unknown code purpose.');
  await verifyTurnstile(env, request, body.turnstileToken);
  await limited(env, `email-code:client:${await clientKey(request)}`, LIMITS.emailCodesPerClient);
  const emailHash = await hashEmail(email);
  await checkCodeWait(env, emailHash);
  await limited(env, `email-code:address:${emailHash}`, LIMITS.emailCodesPerAddress);
  if (await accountIdByEmail(env, email)) {
    await sendEmail(env, { to: email, ...alreadyHaveAccountEmail() }, { kind: 'codes' });
  } else {
    const code = await issueEmailCode(env, 'signup', email);
    await sendEmail(env, { to: email, ...codeEmail('signup', code) }, { kind: 'codes' });
  }
  return json({ sent: true, nextSendAt: await recordCodeSend(env, emailHash) });
});

// Sign-in step 1: a code to the account's address. An address with no account gets a note
// saying so instead, and the answer is the same either way.
route('POST', '/sign-in/code', async ({ request, env }) => {
  await burstLimit(env, request);
  const body = await readJson(request);
  const email = normalizeEmail(body.email);
  if (!email) throw INVALID_EMAIL();
  await verifyTurnstile(env, request, body.turnstileToken);
  await limited(env, `sign-in-code:client:${await clientKey(request)}`, LIMITS.signInCodesPerClient);
  const emailHash = await hashEmail(email);
  await checkCodeWait(env, emailHash);
  await limited(env, `sign-in-code:address:${emailHash}`, LIMITS.signInCodesPerAddress);
  const accountId = await accountIdByEmail(env, email);
  if (accountId) {
    const code = await issueEmailCode(env, 'signin', email, accountId);
    await sendEmail(env, { to: email, ...codeEmail('signin', code) }, { kind: 'codes' });
  } else {
    await sendEmail(env, { to: email, ...noAccountEmail(new URL(request.url).origin) }, { kind: 'codes' });
  }
  return json({ sent: true, nextSendAt: await recordCodeSend(env, emailHash) });
});

// Create an account (or, in 'approval' mode without an invite, ask to join), signed in on this
// device.
route('POST', '/accounts', async ({ request, env, ctx }) => {
  await burstLimit(env, request);
  const body = await readJson(request);
  const displayName = cleanName(body.displayName, { max: NAME_MAX });
  if (!displayName) throw new ApiError(400, 'name_required', 'Enter a name for the account.');
  const client = await clientKey(request);
  await limited(env, `create-account:client:${client}`, LIMITS.createAccountPerClient);
  await limited(env, 'create-account:all', LIMITS.createAccountTotal);
  await limited(env, 'create-account:all:minute', BURST_LIMITS.accountsPerMinute);

  const now = nowIso();
  const { mode } = await signupMode(env);
  const inviteCode = typeof body.inviteCode === 'string' && body.inviteCode.trim() ? body.inviteCode : null;
  let invite = null;
  if (mode === 'closed') throw new ApiError(403, 'signup_closed', "Sign-ups are closed right now. Ask the owner of this Watchlog.");
  if (inviteCode && mode !== 'open') {
    invite = await usableInvite(env, inviteCode, now);
    if (!invite) throw new ApiError(400, 'wrong_invite', 'That invite code is wrong, used or expired. Ask for a new one.');
  }
  if (mode === 'invite' && !invite) throw new ApiError(403, 'invite_required', 'You need an invite code to make an account.');
  // The @username (required, decided with the user), checked before the email code is used up.
  if (typeof body.username !== 'string' || !body.username.trim()) throw new ApiError(400, 'username_required', 'Pick a username.');
  const usernameCheck = await usernameAvailability(env, body.username);
  if (usernameCheck.reason === 'invalid') throw INVALID_USERNAME();
  if (!usernameCheck.available) throw USERNAME_TAKEN();
  const status = mode === 'approval' && !invite ? 'pending' : 'active';
  const requestNote = status === 'pending' ? cleanName(body.note, { max: NOTE_MAX }) : null;

  // The email, proven by the code sent to it (POST /email-codes).
  const email = normalizeEmail(body.email);
  if (!email) throw INVALID_EMAIL();
  // An invite made for a person only works with their address (routes/admin.js).
  if (invite && invite.emailHash && invite.emailHash !== await hashEmail(email)) {
    throw new ApiError(400, 'invite_other_email', 'That invite is for a different email address. Use the address it was sent to.');
  }
  const { emailHash } = await useEmailCode(env, 'signup', email, body.emailCode);
  if (await accountIdByEmail(env, email)) throw EMAIL_TAKEN();

  const account = { id: crypto.randomUUID(), displayName, email, createdAt: now, status, username: usernameCheck.username };
  try {
    // key_hash: no keys any more (migration 0014), so a value no hash can equal.
    await env.DB.prepare(`INSERT INTO accounts (id, key_hash, display_name, status, request_note, created_at, key_changed_at, email, email_hash, email_verified_at, username)
                          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(account.id, `retired:${account.id}`, displayName, status, requestNote, now, now, email, emailHash, now, account.username).run();
  } catch (error) {
    // Two sign-ups racing for one name: the unique index decides.
    if (/UNIQUE/i.test(String(error && error.message))) throw /username/i.test(String(error.message)) ? USERNAME_TAKEN() : EMAIL_TAKEN();
    throw error;
  }

  if (invite) {
    // Claim the invite only if it's still unused: two sign-ups racing for one code can't both win.
    const claimed = await env.DB.prepare('UPDATE invites SET used_at = ?, used_by = ? WHERE id = ? AND used_at IS NULL')
      .bind(now, account.id, invite.id).run();
    if (!claimed.meta || !claimed.meta.changes) {
      await env.DB.prepare('DELETE FROM accounts WHERE id = ?').bind(account.id).run();
      throw new ApiError(400, 'wrong_invite', 'That invite code was just used. Ask for a new one.');
    }
  }
  if (status === 'pending') {
    const notify = notifyAdmins(env, {
      title: 'Someone wants to join Watchlog',
      body: requestNote ? `${displayName}: "${requestNote}"` : displayName,
      url: '/admin.html#requests',
      tag: 'signup-requests',
    }).catch(error => console.error('Push to the owner failed', error && error.stack ? error.stack : error));
    const mail = emailAdmins(env, request, adminUrl => joinRequestEmail({ displayName, note: requestNote, email, adminUrl }))
      .catch(error => console.error('Email to the owner failed', error && error.stack ? error.stack : error));
    if (ctx && ctx.waitUntil) { ctx.waitUntil(notify); ctx.waitUntil(mail); } else await Promise.all([notify, mail]);
  }
  return signedInResponse(env, account, deviceNameFrom(body));
});

// Sign-in step 2: the code from the email signs this device in. A pending account signs in too
// (it can only check on itself until approved).
route('POST', '/sessions', async ({ request, env }) => {
  await burstLimit(env, request);
  const body = await readJson(request);
  await limited(env, `sign-in:client:${await clientKey(request)}`, LIMITS.signInPerClient);
  const email = normalizeEmail(body.email);
  if (!email) throw INVALID_EMAIL();
  const { accountId } = await useEmailCode(env, 'signin', email, body.code);
  const account = await env.DB.prepare(`SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE id = ?`).bind(accountId).first();
  if (!account) throw new ApiError(400, 'wrong_email_code', 'That code is wrong or has expired. Ask for a new one.');
  if (account.status === 'suspended') throw SUSPENDED();
  return signedInResponse(env, account, deviceNameFrom(body));
});

// Also how a device waiting for approval checks on itself (account.status).
route('GET', '/account', async ({ request, env }) => {
  const { account, session } = await requireAuth(request, env, { allowPending: true });
  return json({ account: accountJson(account), session: sessionJson(session, session.id), isAdmin: isAdmin(env, account.id) });
});

// Changing the email, step 0: a code to the current address, to prove they still read it.
route('POST', '/account/email-confirm-code', async ({ request, env }) => {
  const { account } = await requireAuth(request, env, { allowPending: true });
  if (!account.email) throw new ApiError(400, 'no_email', 'This account has no email yet.');
  await limited(env, `email-confirm:account:${account.id}`, LIMITS.emailConfirmCodesPerAccount);
  const code = await issueEmailCode(env, 'confirm', account.email, account.id);
  await sendEmail(env, { to: account.email, ...codeEmail('confirm', code) }, { kind: 'account' });
  return json({ sent: true });
});

// Proof that the person is the account's owner: the code sent to its current address.
async function proveOwner(env, account, body) {
  if (body.currentEmailCode && account.email) {
    const { accountId } = await useEmailCode(env, 'confirm', account.email, body.currentEmailCode);
    if (accountId !== account.id) throw new ApiError(400, 'wrong_email_code', 'That code is wrong or has expired. Ask for a new one.');
    return;
  }
  // Only an account that somehow has no email can skip it (every account has one since 0006).
  if (account.email) throw new ApiError(403, 'proof_required', 'Confirm it\'s you with a code sent to your current email.');
}

// Changing the email, step 1: proof it's the owner, then a code to the new address.
route('POST', '/account/email-code', async ({ request, env }) => {
  const { account } = await requireAuth(request, env, { allowPending: true });
  const body = await readJson(request);
  const email = normalizeEmail(body.email);
  if (!email) throw INVALID_EMAIL();
  await limited(env, `email-change:account:${account.id}`, LIMITS.emailChangesPerAccount);
  const owner = await accountIdByEmail(env, email);
  if (owner === account.id) throw new ApiError(400, 'same_email', 'That is already your email.');
  if (owner) throw EMAIL_TAKEN();
  await proveOwner(env, account, body);
  const code = await issueEmailCode(env, 'change', email, account.id);
  await sendEmail(env, { to: email, ...codeEmail('change', code) }, { kind: 'account' });
  return json({ sent: true });
});

// Changing the email, step 2: the code proves the new address. The old one is told, with a link
// to change it back (kept from an earlier change while that one's still open).
route('PUT', '/account/email', async ({ request, env }) => {
  const { account } = await requireAuth(request, env, { allowPending: true });
  const body = await readJson(request);
  const email = normalizeEmail(body.email);
  if (!email) throw INVALID_EMAIL();
  const { accountId, emailHash } = await useEmailCode(env, 'change', email, body.code);
  if (accountId !== account.id) throw new ApiError(400, 'wrong_email_code', 'That code is wrong or has expired. Ask for a new one.');
  const now = nowIso();
  try {
    await env.DB.prepare('UPDATE accounts SET email = ?, email_hash = ?, email_verified_at = ?, email_changed_at = ? WHERE id = ?').bind(email, emailHash, now, now, account.id).run();
  } catch (error) {
    if (/UNIQUE/i.test(String(error && error.message))) throw EMAIL_TAKEN();
    throw error;
  }
  if (account.email && account.email !== email) {
    let undoUrl = null;
    let undoUntil = null;
    const open = await env.DB.prepare('SELECT undo_until AS undoUntil FROM email_changes WHERE account_id = ?').bind(account.id).first();
    if (!open || Date.parse(open.undoUntil) <= Date.now()) {
      const token = generateSessionToken();
      undoUntil = new Date(Date.now() + EMAIL_UNDO_DAYS * 24 * HOUR * 1000).toISOString();
      await env.DB.prepare(
        `INSERT INTO email_changes (account_id, old_email, undo_hash, changed_at, undo_until) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (account_id) DO UPDATE SET old_email = excluded.old_email, undo_hash = excluded.undo_hash,
           changed_at = excluded.changed_at, undo_until = excluded.undo_until`
      ).bind(account.id, account.email, await hashUndoToken(token), now, undoUntil).run();
      undoUrl = `${new URL(request.url).origin}/email-undo#${token}`;
    }
    await sendNotice(env, { to: account.email, ...emailChangedEmail(email, { undoUrl, undoUntil }) }, { kind: 'account' });
  }
  return json({ account: accountJson({ ...account, email }) });
});

// The old address's "change it back" link (no sign-in: whoever changed it may hold the devices).
// The email goes back and every device is signed out (waiting QR sign-ins go too), so the owner signs
// in again with a code to that address.
route('POST', '/email-undo', async ({ request, env }) => {
  await burstLimit(env, request);
  const body = await readJson(request);
  await limited(env, `email-undo:client:${await clientKey(request)}`, LIMITS.emailUndoPerClient);
  const token = typeof body.token === 'string' ? body.token.trim() : '';
  const gone = () => new ApiError(404, 'undo_expired', 'This link has expired or was already used.');
  if (!token) throw gone();
  const row = await env.DB.prepare('DELETE FROM email_changes WHERE undo_hash = ? AND undo_until > ? RETURNING account_id AS accountId, old_email AS oldEmail')
    .bind(await hashUndoToken(token), nowIso()).first();
  if (!row) throw gone();
  const oldHash = await hashEmail(row.oldEmail);
  const taken = await env.DB.prepare('SELECT id FROM accounts WHERE email_hash = ? AND id != ?').bind(oldHash, row.accountId).first();
  if (taken) throw new ApiError(409, 'email_taken', 'Another account uses that address now, so it can\'t be changed back. Ask the owner of this Watchlog.');
  const now = nowIso();
  await env.DB.batch([
    env.DB.prepare('UPDATE accounts SET email = ?, email_hash = ?, email_verified_at = ?, email_changed_at = NULL WHERE id = ?').bind(row.oldEmail, oldHash, now, row.accountId),
    env.DB.prepare('DELETE FROM sessions WHERE account_id = ?').bind(row.accountId),
    env.DB.prepare('DELETE FROM qr_logins WHERE account_id = ?').bind(row.accountId),
    env.DB.prepare('DELETE FROM email_codes WHERE account_id = ?').bind(row.accountId),
  ]);
  await sendNotice(env, { to: row.oldEmail, ...emailRestoredEmail() }, { kind: 'account' });
  return json({ restored: true, email: row.oldEmail });
});

route('PATCH', '/account', async ({ request, env }) => {
  const { account } = await requireAuth(request, env);
  const body = await readJson(request);
  const displayName = cleanName(body.displayName, { max: NAME_MAX });
  if (!displayName) throw new ApiError(400, 'name_required', 'Enter a name for the account.');
  await env.DB.prepare('UPDATE accounts SET display_name = ? WHERE id = ?').bind(displayName, account.id).run();
  return json({ account: accountJson({ ...account, displayName }) });
});

// Deletes the account and everything the server holds for it (sessions, codes). Someone waiting
// for approval withdraws their request this way: the owner is told (push and email) and the admin
// page keeps showing it as withdrawn for a while (routes/admin.js), from the audit log, which only
// keeps the name. The status is part of the DELETE, so a request approved meanwhile isn't
// reported as withdrawn.
route('DELETE', '/account', async ({ request, env, ctx }) => {
  const { account } = await requireAuth(request, env, { allowPending: true });
  const withdrawn = await env.DB.prepare("DELETE FROM accounts WHERE id = ? AND status = 'pending'").bind(account.id).run();
  if (!withdrawn.meta || !withdrawn.meta.changes) {
    await env.DB.prepare('DELETE FROM accounts WHERE id = ?').bind(account.id).run();
    return noContent();
  }
  // Their request is gone by now, so nothing below may turn the answer into an error.
  const tell = Promise.all([
    audit(env, account.id, 'withdraw', account.id, { name: account.displayName }),
    // The same tag as the request's push, so it replaces that one if it's still showing.
    notifyAdmins(env, {
      title: 'A request to join was withdrawn',
      body: account.displayName,
      url: '/admin.html#requests',
      tag: 'signup-requests',
    }),
    emailAdmins(env, request, adminUrl => requestWithdrawnEmail({ displayName: account.displayName, email: account.email, adminUrl })),
  ].map(job => job.catch(error => console.error('Telling the owner about a withdrawn request failed', error && error.stack ? error.stack : error))));
  if (ctx && ctx.waitUntil) ctx.waitUntil(tell); else await tell;
  return noContent();
});

// The account's signed-in devices, most recently used first.
route('GET', '/sessions', async ({ request, env }) => {
  const { account, session } = await requireAuth(request, env);
  const { results } = await env.DB.prepare(
    `SELECT id, device_name AS deviceName, created_at AS createdAt, last_used_at AS lastUsedAt
       FROM sessions WHERE account_id = ? AND expires_at > ? ORDER BY last_used_at DESC`
  ).bind(account.id, nowIso()).all();
  return json({ sessions: results.map(s => sessionJson(s, session.id)) });
});

// Sign out this device.
route('DELETE', '/session', async ({ request, env }) => {
  const { session } = await requireAuth(request, env, { allowPending: true });
  await env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(session.id).run();
  return noContent();
});

// Sign out one of the account's devices (this one included).
route('DELETE', '/sessions/:id', async ({ request, env, params }) => {
  const { account } = await requireAuth(request, env);
  const result = await env.DB.prepare('DELETE FROM sessions WHERE id = ? AND account_id = ?').bind(params.id, account.id).run();
  if (!result.meta || !result.meta.changes) throw new ApiError(404, 'not_found', 'That device is not signed in to this account.');
  return noContent();
});
