-- Invites made for a person (decided with the user; routes/admin.js): the owner gives a name
-- (kept in `note`, as before) and an email. The code is emailed to them, only works with that
-- address, and stays readable for the owner while it's unused (the admin page's Show), so it's
-- also stored encrypted with the TOKEN_ENCRYPTION_KEY secret (tokenVault.js). Invites made
-- before this have no email and no stored code.
ALTER TABLE invites ADD COLUMN email TEXT;
ALTER TABLE invites ADD COLUMN email_hash TEXT;
ALTER TABLE invites ADD COLUMN code_enc TEXT;
ALTER TABLE invites ADD COLUMN sent_at TEXT;
