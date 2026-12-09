-- Safer email changes (decided with the user; routes/accounts.js):
--   1. changing it needs proof: the account key, or a code sent to the current address;
--   2. the old address gets a link to change it back, for EMAIL_UNDO_DAYS (7);
--   3. "Lost your key?" is refused for 7 days after a change (RECOVERY_BLOCK_DAYS_AFTER_EMAIL_CHANGE).

-- When the email last changed (null: never, or changed back with the undo link).
ALTER TABLE accounts ADD COLUMN email_changed_at TEXT;

-- The undo link sent to the previous address. One per account: while one is open, a second
-- change keeps it, so the original address can still take the account back.
CREATE TABLE email_changes (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  old_email TEXT NOT NULL,
  undo_hash TEXT NOT NULL UNIQUE,
  changed_at TEXT NOT NULL,
  undo_until TEXT NOT NULL
);
