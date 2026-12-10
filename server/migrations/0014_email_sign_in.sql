-- Signing in with a code sent to the account's email (decided with the user): account keys and
-- "Lost your key?" recovery are gone.

-- Every key stops working. The column stays (it's NOT NULL UNIQUE, and SQLite can't drop that
-- without rebuilding the table): each account gets a value no SHA-256 hash can ever equal.
UPDATE accounts SET key_hash = 'retired:' || id;

-- Recoveries waiting out their hold, and their codes, are dropped: signing in by email does the
-- same job at once.
DROP TABLE recoveries;
DELETE FROM email_codes WHERE purpose = 'recover';

-- "Send again" waits per address (email.js's RESEND_WAITS): how many codes (or notes instead of
-- one) went out in the current streak, and when the last did.
CREATE TABLE email_sends (
  email_hash TEXT PRIMARY KEY,
  sends INTEGER NOT NULL,
  last_sent_at TEXT NOT NULL
);
