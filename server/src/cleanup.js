// Weekly housekeeping, run by the Cron Trigger before the backup (index.js): deletes expired
// sessions and QR sign-in requests, rate-limit counters from windows that are over, the record of
// notifications sent (push_log) after two weeks, and stored TMDB facts nobody has needed for a
// month (notifications.js), and Stremio plays two weeks after they ended. Nothing here
// is needed for correctness (expired rows are already refused when used); it keeps the
// database, and so its backups, small.

const RATE_LIMIT_KEEP_SECONDS = 2 * 24 * 60 * 60; // longer than any rate-limit window
const DAY_MS = 24 * 60 * 60 * 1000;
const PUSH_LOG_KEEP_DAYS = 14;
const TITLES_KEEP_DAYS = 30;
const STREMIO_ITEMS_KEEP_DAYS = 7; // Home's "From Stremio" items (routes/stremio.js)
const STREMIO_PLAYS_KEEP_DAYS = 14; // routes/stremio.js: what a play marked is kept in sync_records

export async function runCleanup(env, now = new Date()) {
  const iso = now.toISOString();
  const oldestWindow = Math.floor(now.getTime() / 1000) - RATE_LIMIT_KEEP_SECONDS;
  const ago = days => new Date(now.getTime() - days * DAY_MS).toISOString();
  const [sessions, codes, limits, pushLog, titles, emailCodes] = await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(iso),
    env.DB.prepare('DELETE FROM qr_logins WHERE expires_at <= ?').bind(iso),
    env.DB.prepare('DELETE FROM rate_limits WHERE window_start < ?').bind(oldestWindow),
    env.DB.prepare('DELETE FROM push_log WHERE sent_at < ?').bind(ago(PUSH_LOG_KEEP_DAYS)),
    env.DB.prepare('DELETE FROM tmdb_titles WHERE fetched_at < ?').bind(ago(TITLES_KEEP_DAYS)),
    env.DB.prepare('DELETE FROM email_codes WHERE expires_at <= ?').bind(iso),
    env.DB.prepare('DELETE FROM email_changes WHERE undo_until <= ?').bind(iso),
    env.DB.prepare('DELETE FROM email_sends WHERE last_sent_at < ?').bind(ago(1)),
    env.DB.prepare("DELETE FROM stremio_plays WHERE state IN ('done', 'in_progress') AND settled_at < ?").bind(ago(STREMIO_PLAYS_KEEP_DAYS)),
    env.DB.prepare("DELETE FROM stremio_items WHERE state = 'done' OR created_at < ?").bind(ago(STREMIO_ITEMS_KEEP_DAYS)),
  ]);
  const changes = result => (result && result.meta && result.meta.changes) || 0;
  return { sessions: changes(sessions), qrLogins: changes(codes), rateLimits: changes(limits), pushLog: changes(pushLog), titles: changes(titles), emailCodes: changes(emailCodes) };
}
