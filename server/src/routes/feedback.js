// Bug reports and suggestions (the Feedback page, feedback.html). Anyone can send one, offline
// profiles included (decided with the user), behind the bot check (Turnstile) and limits. They
// go only to the owner: the admin page's Feedback section, and an email for each bug report.
//
//   POST   /v1/feedback                { kind, title, message, expected, email, details, turnstileToken }
//   GET    /v1/admin/feedback          the newest FEEDBACK_LIST_LIMIT, plus how many are new
//   PATCH  /v1/admin/feedback/:id      { status, note }
//   DELETE /v1/admin/feedback/:id

import { route, json, noContent, readJson, ApiError } from '../router.js';
import { rateLimit, clientKey, burstLimit, requireAuth, nowIso } from '../auth.js';
import { verifyTurnstile } from '../turnstile.js';
import { normalizeEmail, sendNotice, bugReportEmail } from '../email.js';
import { requireAdmin, adminIds, audit } from '../admin.js';

const DAY = 24 * 60 * 60;
export const FEEDBACK_KINDS = ['bug', 'idea'];
export const FEEDBACK_STATUSES = ['new', 'planned', 'fixed', 'closed'];
export const FEEDBACK_LIMITS = {
  perClient: [5, DAY],
  overall: [100, DAY],
};
export const FEEDBACK_MAX = { title: 120, message: 3000, expected: 1000, note: 1000 };
export const FEEDBACK_LIST_LIMIT = 200;
// The facts the page may attach, each cut to 200 characters; anything else is dropped.
const DETAIL_KEYS = ['version', 'platform', 'browser', 'page', 'profile'];

function text(value, max) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
}

function cleanDetails(details) {
  if (!details || typeof details !== 'object') return {};
  const out = {};
  DETAIL_KEYS.forEach(key => {
    const value = text(details[key], 200);
    if (value) out[key] = value;
  });
  return out;
}

// The sender's account when they're signed in; nobody has to be.
async function optionalAccountId(request, env) {
  if (!/^Bearer\s/i.test(request.headers.get('Authorization') || '')) return null;
  try {
    const { account } = await requireAuth(request, env, { allowPending: true });
    return account.id;
  } catch (error) {
    return null;
  }
}

async function emailOwner(env, request, report) {
  const ids = adminIds(env);
  if (!ids.length) return;
  const { results } = await env.DB.prepare(`SELECT email FROM accounts WHERE email IS NOT NULL AND id IN (${ids.map(() => '?').join(', ')})`).bind(...ids).all();
  const adminUrl = `${new URL(request.url).origin}/admin.html#feedback`;
  for (const row of results) await sendNotice(env, { to: row.email, ...bugReportEmail({ ...report, adminUrl }) }, { kind: 'owner' });
}

route('POST', '/feedback', async ({ request, env, ctx }) => {
  await burstLimit(env, request);
  const body = await readJson(request);
  const kind = body.kind;
  if (!FEEDBACK_KINDS.includes(kind)) throw new ApiError(400, 'invalid_kind', 'Choose a bug report or a suggestion.');
  const message = text(body.message, FEEDBACK_MAX.message);
  if (!message) throw new ApiError(400, 'message_needed', kind === 'bug' ? 'Say what happened.' : 'Describe your idea.');
  let replyEmail = null;
  if (typeof body.email === 'string' && body.email.trim()) {
    replyEmail = normalizeEmail(body.email);
    if (!replyEmail) throw new ApiError(400, 'invalid_email', "That doesn't look like an email address.");
  }
  await verifyTurnstile(env, request, body.turnstileToken);
  await rateLimit(env, `feedback:client:${await clientKey(request)}`, ...FEEDBACK_LIMITS.perClient);
  await rateLimit(env, 'feedback:all', ...FEEDBACK_LIMITS.overall);

  const report = {
    title: text(body.title, FEEDBACK_MAX.title),
    message,
    expected: kind === 'bug' ? text(body.expected, FEEDBACK_MAX.expected) : null,
    details: cleanDetails(body.details),
    replyEmail,
  };
  const row = await env.DB.prepare(
    `INSERT INTO feedback (created_at, kind, title, message, expected, details, reply_email, account_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`
  ).bind(nowIso(), kind, report.title, report.message, report.expected, JSON.stringify(report.details), report.replyEmail, await optionalAccountId(request, env)).first();
  if (kind === 'bug') {
    const sending = emailOwner(env, request, report);
    if (ctx && ctx.waitUntil) ctx.waitUntil(sending);
    else await sending;
  }
  return json({ id: row.id }, 201);
});

function feedbackJson(row) {
  let details = {};
  try {
    details = row.details ? JSON.parse(row.details) : {};
  } catch (error) {
    details = {};
  }
  return {
    id: row.id, createdAt: row.created_at, kind: row.kind, title: row.title, message: row.message,
    expected: row.expected, details, replyEmail: row.reply_email, accountId: row.account_id,
    accountName: row.account_name || null, status: row.status, note: row.note,
  };
}

route('GET', '/admin/feedback', async ({ request, env }) => {
  await requireAdmin(request, env);
  const [{ results }, counts] = await Promise.all([
    env.DB.prepare(
      `SELECT f.*, a.display_name AS account_name FROM feedback f LEFT JOIN accounts a ON a.id = f.account_id
       ORDER BY f.id DESC LIMIT ?`
    ).bind(FEEDBACK_LIST_LIMIT).all(),
    env.DB.prepare("SELECT COUNT(*) AS total, SUM(status = 'new') AS fresh FROM feedback").first(),
  ]);
  return json({ items: results.map(feedbackJson), total: counts.total || 0, newCount: counts.fresh || 0 });
});

async function findFeedback(env, id) {
  const row = await env.DB.prepare('SELECT * FROM feedback WHERE id = ?').bind(Number(id)).first();
  if (!row) throw new ApiError(404, 'not_found', 'That report no longer exists.');
  return row;
}

route('PATCH', '/admin/feedback/:id', async ({ request, env, params }) => {
  const { account: admin } = await requireAdmin(request, env);
  const row = await findFeedback(env, params.id);
  const body = await readJson(request);
  const status = body.status === undefined ? row.status : body.status;
  if (!FEEDBACK_STATUSES.includes(status)) throw new ApiError(400, 'invalid_status', 'Unknown status.');
  const note = body.note === undefined ? row.note : text(body.note, FEEDBACK_MAX.note);
  await env.DB.prepare('UPDATE feedback SET status = ?, note = ? WHERE id = ?').bind(status, note, row.id).run();
  await audit(env, admin.id, 'feedback.update', String(row.id), { status });
  return json(feedbackJson({ ...row, status, note }));
});

route('DELETE', '/admin/feedback/:id', async ({ request, env, params }) => {
  const { account: admin } = await requireAdmin(request, env);
  const row = await findFeedback(env, params.id);
  await env.DB.prepare('DELETE FROM feedback WHERE id = ?').bind(row.id).run();
  await audit(env, admin.id, 'feedback.delete', String(row.id), { kind: row.kind });
  return noContent();
});
