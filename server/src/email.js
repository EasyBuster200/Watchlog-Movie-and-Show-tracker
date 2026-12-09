// Email (roadmap Phase 3c): one-time codes to verify an address and to recover an account,
// notices about the account (a recovery started or was cancelled, the address changed), and
// an alert to the owner when someone asks to join.
//
// Sent through Resend's API (decided with the user: Cloudflare's own sending is free only to
// addresses verified in the Cloudflare account). Needs the RESEND_API_KEY Worker secret (a key
// with sending access only) and the domain verified in Resend (DNS records on the zone);
// EMAIL_FROM (a var) overrides the sender. Resend's free plan sends 100 a day, so the server
// stops at EMAIL_LIMITS.perDay and says so.
//
// Without the key nothing is sent: requests that need an email answer 503 email_unavailable.
// EMAIL_DEV_LOG = "on" (only ever in .dev.vars) instead logs each email, codes included, so
// sign-up can be tried locally.
//
// Emails are plain text: nothing to render, and nothing for a mail app to block.

import { ApiError } from './router.js';
import { sha256, rateLimit, nowIso, BURST_LIMITS } from './auth.js';
import { recordError } from './errors.js';

const RESEND_API = 'https://api.resend.com/emails';
const DEFAULT_FROM = 'Watchlog <no-reply@watchlogtracker.com>';
export const EMAIL_LIMITS = { perDay: 90 };
export const EMAIL_CODE_MINUTES = 15;
export const EMAIL_CODE_TRIES = 5;
const EMAIL_MAX = 254;

export function normalizeEmail(input) {
  const email = typeof input === 'string' ? input.trim().toLowerCase() : '';
  if (!email || email.length > EMAIL_MAX || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return null;
  return email;
}

export const hashEmail = email => sha256(`email:${email}`);
const hashEmailCode = (purpose, emailHash, code) => sha256(`email-code:${purpose}:${emailHash}:${code}`);

function devLog(env) {
  return String(env.EMAIL_DEV_LOG || '').toLowerCase() === 'on';
}

export function emailConfigured(env) {
  return Boolean(env.RESEND_API_KEY) || devLog(env);
}

const UNAVAILABLE = () => new ApiError(503, 'email_unavailable', "Emails can't be sent right now. Try again later.");

// Sends one email ({ to, subject, text }). Throws email_unavailable / email_busy when it can't
// be sent, so a person waiting for a code hears about it; callers that only notify catch it.
export async function sendEmail(env, { to, subject, text }, { fetchImpl = fetch } = {}) {
  if (!emailConfigured(env)) throw UNAVAILABLE();
  try {
    await rateLimit(env, 'email:all', EMAIL_LIMITS.perDay, 24 * 60 * 60);
  } catch (error) {
    throw new ApiError(503, 'email_busy', 'Too many emails went out today. Try again tomorrow.');
  }
  // And per minute (burst limit), so a burst can't use up the day's emails at once.
  try {
    await rateLimit(env, 'email:all:minute', ...BURST_LIMITS.emailsPerMinute);
  } catch (error) {
    throw new ApiError(503, 'email_busy', 'Lots of emails are going out right now. Try again in a minute.', { retryAfter: (error.extra && error.extra.retryAfter) || 60 });
  }
  if (!env.RESEND_API_KEY) {
    console.log(`Email (not sent, EMAIL_DEV_LOG) to ${to}: ${subject}\n${text}`);
    return { ok: true, logged: true };
  }
  let response;
  try {
    response = await fetchImpl(RESEND_API, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: env.EMAIL_FROM || DEFAULT_FROM, to: [to], subject, text }),
    });
  } catch (error) {
    console.error('Email failed', error && error.message ? error.message : error);
    throw UNAVAILABLE();
  }
  if (!response.ok) {
    console.error('Email refused', response.status, await response.text().catch(() => ''));
    throw UNAVAILABLE();
  }
  return { ok: true };
}

// For notices nobody is waiting on: a failure is logged, never thrown.
export function sendNotice(env, message, options) {
  return sendEmail(env, message, options).catch(async error => {
    console.error('Notice email not sent', error && error.code ? error.code : error);
    await recordError(env, 'email', error);
    return { ok: false };
  });
}

function sixDigits() {
  // Rejection sampling keeps every code equally likely.
  const limit = Math.floor(0xffffffff / 1000000) * 1000000;
  for (;;) {
    const n = crypto.getRandomValues(new Uint32Array(1))[0];
    if (n < limit) return String(n % 1000000).padStart(6, '0');
  }
}

// Makes a code for `purpose` and `email` (replacing any earlier one) and returns it.
export async function issueEmailCode(env, purpose, email, accountId = null, now = new Date()) {
  const emailHash = await hashEmail(email);
  const code = sixDigits();
  const expiresAt = new Date(now.getTime() + EMAIL_CODE_MINUTES * 60 * 1000).toISOString();
  await env.DB.prepare(
    `INSERT INTO email_codes (purpose, email_hash, account_id, code_hash, attempts, created_at, expires_at) VALUES (?, ?, ?, ?, 0, ?, ?)
     ON CONFLICT (purpose, email_hash) DO UPDATE SET account_id = excluded.account_id, code_hash = excluded.code_hash,
       attempts = 0, created_at = excluded.created_at, expires_at = excluded.expires_at`
  ).bind(purpose, emailHash, accountId, await hashEmailCode(purpose, emailHash, code), nowIso(now), expiresAt).run();
  return code;
}

const WRONG_CODE = () => new ApiError(400, 'wrong_email_code', 'That code is wrong or has expired. Ask for a new one.');

// Checks a code and uses it up. Returns its row ({ accountId }). A wrong code counts as a try;
// after EMAIL_CODE_TRIES the code is gone.
export async function useEmailCode(env, purpose, email, code, now = new Date()) {
  const digits = String(code || '').replace(/\D/g, '');
  const emailHash = await hashEmail(email);
  const row = await env.DB.prepare(
    'SELECT account_id AS accountId, code_hash AS codeHash, attempts, expires_at AS expiresAt FROM email_codes WHERE purpose = ? AND email_hash = ?'
  ).bind(purpose, emailHash).first();
  if (!row || Date.parse(row.expiresAt) <= now.getTime() || row.attempts >= EMAIL_CODE_TRIES) throw WRONG_CODE();
  if (digits.length !== 6 || await hashEmailCode(purpose, emailHash, digits) !== row.codeHash) {
    await env.DB.prepare('UPDATE email_codes SET attempts = attempts + 1 WHERE purpose = ? AND email_hash = ?').bind(purpose, emailHash).run();
    throw WRONG_CODE();
  }
  // Delete it in one statement, so the same code can't be used twice at once.
  const used = await env.DB.prepare('DELETE FROM email_codes WHERE purpose = ? AND email_hash = ? AND code_hash = ? RETURNING account_id AS accountId')
    .bind(purpose, emailHash, row.codeHash).first();
  if (!used) throw WRONG_CODE();
  return { accountId: used.accountId, emailHash };
}

// ---------- The emails ----------

const SIGN_OFF = '\n\nWatchlog\nYou get this email because this address was entered in the Watchlog app.';

export function codeEmail(purpose, code) {
  const what = {
    signup: 'finish making your Watchlog account', change: 'use this address for your Watchlog account', recover: 'recover your Watchlog account',
    confirm: 'confirm it\'s you before changing your Watchlog email',
  }[purpose];
  return {
    subject: `${code} is your Watchlog code`,
    text: `Your code is ${code}. Enter it in Watchlog to ${what}. It works once, for ${EMAIL_CODE_MINUTES} minutes.\n\nIf you didn't ask for it, ignore this email.${SIGN_OFF}`,
  };
}

export function alreadyHaveAccountEmail() {
  return {
    subject: 'You already have a Watchlog account',
    text: `Someone tried to make a Watchlog account with this address, but it already belongs to an account.\n\nIf it was you and you can't get in, choose "Lost your key?" on the sign-in screen. If it wasn't you, ignore this email.${SIGN_OFF}`,
  };
}

export function recoveryStartedEmail(completesAt) {
  return {
    subject: 'Someone is recovering your Watchlog account',
    text: `A device asked to recover your Watchlog account with a code sent to this address. It gets a new account key on ${new Date(completesAt).toUTCString()}, and every other device is signed out then.\n\nIf this wasn't you, open Watchlog on any device that's signed in to the account and tap Cancel. Nothing changes until then.${SIGN_OFF}`,
  };
}

export function recoveryCancelledEmail() {
  return {
    subject: 'Recovery of your Watchlog account was cancelled',
    text: `A signed-in device cancelled the recovery of your Watchlog account. Your account key hasn't changed.${SIGN_OFF}`,
  };
}

// The owner gave a locked-out account a new key from the admin page (decided with the user: it
// goes to the account's own verified email, so the owner never sees anyone's key).
export function adminNewKeyEmail(accountKey) {
  return {
    subject: 'Your new Watchlog account key',
    text: `The owner of this Watchlog made a new account key for you:

${accountKey}

On the sign-in screen, choose Sign in and type it. Your old key no longer works, and every device was signed out. Your library is safe on the account.

Save the key somewhere safe (a password manager is ideal), then delete this email.${SIGN_OFF}`,
  };
}

// The answer to a join request (approval mode), so nobody waits without knowing.
// How to get a TMDB token, for the emails to accounts that have to use their own.
const TMDB_TOKEN_STEPS = `How to get a TMDB token (free, about 5 minutes):
1. Make a free account at https://www.themoviedb.org/signup and confirm your email.
2. Open https://www.themoviedb.org/settings/api and ask for an API key: choose "Developer", accept the terms and fill in the form (a personal app; a short description is fine).
3. On the same page, copy the long "API Read Access Token" (not the short "API Key").
4. Paste it into Watchlog when it asks. You only do this once: your other devices get it from your account.`;

// ownToken: the owner wants them to use their own TMDB token (routes/admin.js's approve).
export function requestApprovedEmail(displayName, { ownToken = false } = {}) {
  if (ownToken) {
    return {
      subject: "You're in: add a TMDB token to start",
      text: `Hi ${displayName},

The owner of this Watchlog approved your request, but your account needs its own TMDB token first. Watchlog gets every movie and show from TMDB, and the owner asked that you use your own access to it. Open Watchlog (or https://watchlogtracker.com) and it asks for the token.

${TMDB_TOKEN_STEPS}${SIGN_OFF}`,
    };
  }
  return {
    subject: "You're in: your Watchlog account is ready",
    text: `Hi ${displayName},

The owner of this Watchlog approved your request. Open Watchlog (or https://watchlogtracker.com) and you're straight in; if it still says "Waiting for approval", tap Check again.${SIGN_OFF}`,
  };
}

// The owner switched an existing account to its own TMDB token (routes/admin.js).
export function ownTokenRequiredEmail(displayName) {
  return {
    subject: 'Watchlog needs your own TMDB token',
    text: `Hi ${displayName},

The owner of this Watchlog asked that your account use its own TMDB token from now on (Watchlog gets every movie and show from TMDB). Your library is safe. The next time you open Watchlog it asks for the token, and movie and show information loads again once it's added.

${TMDB_TOKEN_STEPS}${SIGN_OFF}`,
  };
}

export function requestDeclinedEmail(displayName) {
  return {
    subject: 'Your Watchlog request',
    text: `Hi ${displayName},

Your request to join this Watchlog wasn't accepted, so the account it made was removed. If you think that's a mistake, ask the owner.${SIGN_OFF}`,
  };
}

export function adminRecoveryCancelledEmail() {
  return {
    subject: 'Recovery of your Watchlog account was cancelled',
    text: `The owner of this Watchlog cancelled the recovery of your Watchlog account. Your account key hasn't changed.

If you started it and still can't get in, ask the owner.${SIGN_OFF}`,
  };
}

// To the previous address. `undoUrl`: its "change it back" link (accounts.js), or null when an
// earlier change's link is still open (that one keeps working).
export function emailChangedEmail(newEmail, { undoUrl = null, undoUntil = null } = {}) {
  const undo = undoUrl
    ? `If you didn't do this, change it back with this link (it works until ${new Date(undoUntil).toUTCString()}):\n${undoUrl}\n\nThat also signs every device out of the account.`
    : "If you didn't do this, use the link in the email about the earlier change to change it back.";
  return {
    subject: 'Your Watchlog email was changed',
    text: `Your Watchlog account's email is now ${newEmail}. This address won't get its emails any more.\n\n${undo}${SIGN_OFF}`,
  };
}

export function emailRestoredEmail() {
  return {
    subject: 'Your Watchlog email was changed back',
    text: `Your Watchlog account's email is this address again, and every device was signed out.\n\nSign in with your account key. If you don't have it, choose "Lost your key?" on the sign-in screen and use this address. It's also a good idea to make a new key once you're in (Settings > Account key > New).${SIGN_OFF}`,
  };
}

// The owner's copy of a bug report (routes/feedback.js; decided with the user: bugs are emailed,
// ideas wait on the admin page). `details` are the app facts the Feedback page attached.
export function bugReportEmail({ title, message, expected, details, replyEmail, adminUrl }) {
  const facts = Object.entries(details || {}).map(([key, value]) => `${key}: ${value}`).join('\n');
  const summary = title || message.replace(/\s+/g, ' ').slice(0, 60);
  const parts = [
    title,
    `What happened:\n${message}`,
    expected ? `What they expected:\n${expected}` : null,
    facts || null,
    replyEmail ? `Reply to: ${replyEmail}` : 'No reply address given.',
    `All reports: ${adminUrl}`,
  ];
  return {
    subject: `Watchlog bug report: ${summary}`,
    text: parts.filter(Boolean).join('\n\n') + SIGN_OFF,
  };
}

export function joinRequestEmail({ displayName, note, email, adminUrl }) {
  return {
    subject: `${displayName} wants to join Watchlog`,
    text: `${displayName} (${email}) asked to join your Watchlog.\n\n${note ? `Their note: "${note}"\n\n` : ''}Approve or decline: ${adminUrl}${SIGN_OFF}`,
  };
}
