-- The server's recent errors (server/src/errors.js), shown on the admin page's Usage section so
-- the owner doesn't need the Cloudflare dashboard to see what went wrong. Only the newest
-- ERROR_LOG_KEEP rows are kept.
CREATE TABLE error_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  source TEXT NOT NULL,     -- what failed: "GET /v1/sync", "notifications", "backup", "email"
  message TEXT NOT NULL     -- the error's message, cut to 500 characters
);
