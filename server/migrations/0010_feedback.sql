-- Bug reports and suggestions from the Feedback page (server/src/routes/feedback.js). Only the
-- owner sees them, on the admin page (decided with the user: nothing public). Anyone can send
-- one, offline profiles too, so account_id is often NULL.
CREATE TABLE feedback (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  kind TEXT NOT NULL,                 -- 'bug' or 'idea'
  title TEXT,                         -- a short summary (optional)
  message TEXT NOT NULL,              -- what happened / the idea
  expected TEXT,                      -- bugs: what they expected instead (optional)
  details TEXT,                       -- JSON: app version, platform, browser, page, profile kind
  reply_email TEXT,                   -- only when they gave one
  account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'new', -- new / planned / fixed / closed
  note TEXT                           -- the owner's own note
);
CREATE INDEX feedback_created ON feedback (created_at);
