-- Signing in with a QR code (decided with the user, like Discord): the new device's sign-in
-- screen shows a QR, and a phone that's signed in scans it and approves (routes/qrLogin.js).
-- It replaces "Add a device" and its pairing codes, which go.

DROP TABLE pairing_codes;

-- A sign-in waiting for a phone, valid a couple of minutes (QR_LOGIN_SECONDS). The new device
-- keeps `secret` to collect its session; the QR carries `code` for the phone. Both are stored
-- hashed. `scanned_at` lets the new device say "Check your phone"; `account_id` is set when the
-- phone approves, and the row is deleted when the new device collects its session.
CREATE TABLE qr_logins (
  id TEXT PRIMARY KEY,
  secret_hash TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  device_name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  scanned_at TEXT,
  account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE,
  approved_at TEXT
);
CREATE INDEX qr_logins_expires ON qr_logins(expires_at);
