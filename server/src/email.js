// Email (roadmap Phase 3c): one-time codes to sign up, to sign in (decided with the user: email
// codes replaced account keys) and to change the address, notices about the account (the
// address changed), the answers to join requests, and the owner's alerts (join requests, bug
// reports).
//
// Sent through Resend's API (decided with the user: Cloudflare's own sending is free only to
// addresses verified in the Cloudflare account). Needs the RESEND_API_KEY Worker secret (a key
// with sending access only) and the domain verified in Resend (DNS records on the zone);
// EMAIL_FROM (a var) overrides the sender.
//
// The day's allowance (decided with the user): Resend's free plan sends 100 a day
// (EMAIL_LIMITS.perDay). Every email has a kind (EMAIL_KINDS); everything but sign-up and
// sign-in codes stops at EMAIL_LIMITS.othersPerDay (70), so the last 30 are kept for people
// trying to get in. The admin page can lift that for the rest of the UTC day (settings.js's
// emailOverrideUntil), and switch some kinds off (EMAIL_SWITCHES). The owner gets a push when
// the day's count reaches EMAIL_LIMITS.warnAt.
//
// Without the key nothing is sent: requests that need an email answer 503 email_unavailable.
// EMAIL_DEV_LOG = "on" (only ever in .dev.vars) instead logs each email, codes included, so
// sign-up can be tried locally.
//
// Emails are plain text: nothing to render, and nothing for a mail app to block.

import { ApiError } from './router.js';
import { sha256, rateLimit, nowIso, BURST_LIMITS } from './auth.js';
import { recordError } from './errors.js';
import { getSettings, emailOverrideActive } from './settings.js';
import { notifyAdmins } from './push.js';

const RESEND_API = 'https://api.resend.com/emails';
const DEFAULT_FROM = 'Watchlog <no-reply@watchlogtracker.com>';
export const EMAIL_LIMITS = { perDay: 100, othersPerDay: 70, warnAt: 70 };

// Kinds of email. 'codes': sign-up and sign-in codes and the notes sent instead of one (they may
// use the whole day); 'requester': the answers to join requests and TMDB token emails; 'owner':
// the owner's alerts; 'account': email-change codes and notices (no switch: the "change it back"
// link must always go out).
export const EMAIL_KINDS = ['codes', 'requester', 'owner', 'account'];
// Kind -> the settings.js switch that can turn it off.
export const EMAIL_SWITCHES = { codes: 'emailCodes', requester: 'emailRequester', owner: 'emailOwner' };

// "Send again" (decided with the user): after the first code the next can be sent after 30 s,
// then 1 min, then every 5 min. The count starts over after a quiet RESEND_STREAK_MINUTES.
export const RESEND_WAITS = [30, 60, 300];
export const RESEND_STREAK_MINUTES = 15;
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
const DAY = 24 * 60 * 60;
export const EMAIL_COUNTER = 'email:all';
const dayWindowStart = now => Math.floor(now.getTime() / 1000 / DAY) * DAY;

function pausedError(kind) {
  if (kind === 'codes') return new ApiError(503, 'email_paused', "Codes can't be emailed right now. Try again later, or add this device from one that's signed in (Settings > Add a device).");
  return new ApiError(503, 'email_paused', 'These emails are switched off right now.');
}

// Counts one email against the day, refusing it (nothing counted) when its kind's limit is
// reached. The UPDATE's WHERE keeps the count from going past the limit.
async function countEmail(env, kind, settings, now) {
  const limit = kind === 'codes' || emailOverrideActive(settings, now) ? EMAIL_LIMITS.perDay : EMAIL_LIMITS.othersPerDay;
  const row = await env.DB.prepare(
    `INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, 1)
     ON CONFLICT (key, window_start) DO UPDATE SET count = count + 1 WHERE count < ?
     RETURNING count`
  ).bind(EMAIL_COUNTER, dayWindowStart(now), limit).first();
  if (!row) {
    throw new ApiError(503, 'email_busy', kind === 'codes'
      ? 'Too many emails went out today. Try again tomorrow.'
      : "Today's emails are used up, apart from sign-in codes. Try again tomorrow.");
  }
  return row.count;
}

// The owner's warning that the day's emails are running out (decided with the user: at 70).
async function warnOwner(env, count) {
  await notifyAdmins(env, {
    title: `${count} of ${EMAIL_LIMITS.perDay} emails sent today`,
    body: `Only sign-in and sign-up codes go out from now until midnight UTC. Lift the limit or switch emails off on the admin page.`,
    url: '/admin.html#emails',
    tag: 'email-limit',
  }).catch(error => console.error('Email limit push failed', error && error.stack ? error.stack : error));
}

// Sends one email ({ to, subject, text }) of a kind (EMAIL_KINDS). Throws email_unavailable /
// email_busy / email_paused when it can't be sent, so a person waiting for a code hears about
// it; callers that only notify use sendNotice.
export async function sendEmail(env, { to, subject, text }, { kind, fetchImpl = fetch, now = new Date() } = {}) {
  if (!EMAIL_KINDS.includes(kind)) throw new Error(`Unknown email kind: ${kind}`);
  if (!emailConfigured(env)) throw UNAVAILABLE();
  const settings = await getSettings(env);
  if (EMAIL_SWITCHES[kind] && settings[EMAIL_SWITCHES[kind]] === 'off') throw pausedError(kind);
  const count = await countEmail(env, kind, settings, now);
  if (count === EMAIL_LIMITS.warnAt) await warnOwner(env, count);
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

// For notices nobody is waiting on: a failure is logged, never thrown. A kind that's switched
// off is skipped quietly.
export function sendNotice(env, message, options) {
  return sendEmail(env, message, options).catch(async error => {
    if (error && error.error === 'email_paused') return { ok: false, paused: true };
    console.error('Notice email not sent', error && error.error ? error.error : error);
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

// "Send again": throws 429 code_wait when this address had a code (or a note instead) too
// recently. Asked before sending; recordCodeSend after. Returns nothing.
export async function checkCodeWait(env, emailHash, now = new Date()) {
  const row = await env.DB.prepare('SELECT sends, last_sent_at AS lastSentAt FROM email_sends WHERE email_hash = ?').bind(emailHash).first();
  const wait = codeWaitAfter(row, now);
  if (wait > 0) {
    throw new ApiError(429, 'code_wait', `Wait ${wait} seconds before asking for another code.`, { retryAfter: wait });
  }
}

function streakSends(row, now) {
  if (!row) return 0;
  return now.getTime() - Date.parse(row.lastSentAt) < RESEND_STREAK_MINUTES * 60 * 1000 ? row.sends : 0;
}

// Seconds still to wait (0 = it can be sent).
function codeWaitAfter(row, now) {
  const sends = streakSends(row, now);
  if (!sends) return 0;
  const readyAt = Date.parse(row.lastSentAt) + RESEND_WAITS[Math.min(sends, RESEND_WAITS.length) - 1] * 1000;
  return Math.max(0, Math.ceil((readyAt - now.getTime()) / 1000));
}

// Records a sent code and returns when the next one may go (ISO), for the app's timer.
export async function recordCodeSend(env, emailHash, now = new Date()) {
  const row = await env.DB.prepare('SELECT sends, last_sent_at AS lastSentAt FROM email_sends WHERE email_hash = ?').bind(emailHash).first();
  const sends = streakSends(row, now) + 1;
  await env.DB.prepare(
    `INSERT INTO email_sends (email_hash, sends, last_sent_at) VALUES (?, ?, ?)
     ON CONFLICT (email_hash) DO UPDATE SET sends = excluded.sends, last_sent_at = excluded.last_sent_at`
  ).bind(emailHash, sends, nowIso(now)).run();
  return new Date(now.getTime() + RESEND_WAITS[Math.min(sends, RESEND_WAITS.length) - 1] * 1000).toISOString();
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
    signup: 'finish making your Watchlog account', signin: 'sign in', change: 'use this address for your Watchlog account',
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
    text: `Someone tried to make a Watchlog account with this address, but it already belongs to an account.\n\nIf it was you, choose Sign in and enter this address: you'll get a code to sign in with. If it wasn't you, ignore this email.${SIGN_OFF}`,
  };
}

// Sent instead of a sign-in code when no account uses the address (the app says "Check your
// inbox" either way, so nobody can test which addresses have accounts).
export function noAccountEmail(origin) {
  return {
    subject: 'No Watchlog account uses this address',
    text: `Someone asked to sign in to Watchlog with this address, but no account uses it.\n\nIf it was you, check you typed the address your account uses, or make an account: ${origin}/login.html?screen=create\n\nIf it wasn't you, ignore this email.${SIGN_OFF}`,
  };
}

// The answer to a join request (approval mode), so nobody waits without knowing.
// How to get a TMDB token, for the emails to accounts that have to use their own.
const TMDB_TOKEN_STEPS = `How to get a TMDB token (free, about 5 minutes):
1. Make a free account at https://www.themoviedb.org/ and confirm your email.
2. Signed in, open Settings → API (from your profile picture) and ask for an API key: choose "Developer", accept the terms and fill in the form (a personal app; a short description is fine).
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

// An invite the owner made for this person (routes/admin.js): the code, and a link that opens
// Create account with their name, email and the code filled in (in the #fragment, so it never
// reaches a server log).
export function inviteEmail({ name, code, link, expiresAt }) {
  const until = new Date(expiresAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  return {
    subject: "You're invited to Watchlog",
    text: `Hi ${name},

You're invited to Watchlog, an app for keeping track of the shows and movies you watch.

Make your account here (your name, email and invite code are filled in):
${link}

Or open Watchlog, choose "Create an account", use this email address and enter the invite code:
${code}

The invite works once, with this email address only, until ${until}.${SIGN_OFF}`,
  };
}

export function requestDeclinedEmail(displayName) {
  return {
    subject: 'Your Watchlog request',
    text: `Hi ${displayName},

Your request to join this Watchlog wasn't accepted, so the account it made was removed. If you think that's a mistake, ask the owner.${SIGN_OFF}`,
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
    text: `Your Watchlog account's email is this address again, and every device was signed out.\n\nTo sign in, choose Sign in and enter this address: you'll get a code. It's also a good idea to check that your email account itself is safe.${SIGN_OFF}`,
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

// The person took their request back before it was answered (decided with the user: the owner is
// told, or the request in the email above would just be missing from the admin page).
export function requestWithdrawnEmail({ displayName, email, adminUrl }) {
  return {
    subject: `${displayName} withdrew their request to join Watchlog`,
    text: `${displayName} (${email}) asked to join your Watchlog, then withdrew the request. There's nothing to approve; they can ask again.\n\nAdmin page: ${adminUrl}${SIGN_OFF}`,
  };
}

export function joinRequestEmail({ displayName, note, email, adminUrl }) {
  return {
    subject: `${displayName} wants to join Watchlog`,
    text: `${displayName} (${email}) asked to join your Watchlog.\n\n${note ? `Their note: "${note}"\n\n` : ''}Approve or decline: ${adminUrl}${SIGN_OFF}`,
  };
}
