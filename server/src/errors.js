// The server's recent errors, kept in D1 (table error_log, migration 0009) for the admin page's
// Usage section: unexpected API errors (api.js), and failed notifications, cleanups, backups
// and notice emails. Only the newest ERROR_LOG_KEEP are kept. Recording never throws: a
// failure to log mustn't become a second failure.

import { nowIso } from './auth.js';

export const ERROR_LOG_KEEP = 100;
const MESSAGE_MAX = 500;

export async function recordError(env, source, error) {
  try {
    if (!env || !env.DB) return;
    const message = String((error && (error.message || error.code)) || error || 'Unknown error').slice(0, MESSAGE_MAX);
    await env.DB.batch([
      env.DB.prepare('INSERT INTO error_log (at, source, message) VALUES (?, ?, ?)').bind(nowIso(), String(source).slice(0, 120), message),
      env.DB.prepare('DELETE FROM error_log WHERE id <= (SELECT id FROM error_log ORDER BY id DESC LIMIT 1 OFFSET ?)').bind(ERROR_LOG_KEEP),
    ]);
  } catch (logError) {
    console.error('Could not record an error', logError && logError.message ? logError.message : logError);
  }
}

// In the background when there's a ctx (the response isn't held up), else awaited.
export function recordErrorLater(env, ctx, source, error) {
  const done = recordError(env, source, error);
  if (ctx && ctx.waitUntil) ctx.waitUntil(done);
  else return done;
  return undefined;
}

export async function recentErrors(env, limit = 20) {
  const { results } = await env.DB.prepare('SELECT id, at, source, message FROM error_log ORDER BY id DESC LIMIT ?').bind(limit).all();
  return results;
}
