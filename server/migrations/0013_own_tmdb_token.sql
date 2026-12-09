-- Whose TMDB token an online account uses (decided with the user; routes/tmdbToken.js):
--   'shared': the owner's, through the proxy (routes/tmdb.js) - every account until now;
--   'own':    the person's own, which the owner requires when approving them or later from
--             the admin page. The proxy refuses these accounts.
ALTER TABLE accounts ADD COLUMN tmdb_mode TEXT NOT NULL DEFAULT 'shared';

-- The person's own token, saved to the account so it's typed on one device only. Encrypted
-- with AES-GCM under the TOKEN_ENCRYPTION_KEY Worker secret (tokenVault.js), never in plain text.
ALTER TABLE accounts ADD COLUMN tmdb_token_enc TEXT;
ALTER TABLE accounts ADD COLUMN tmdb_token_set_at TEXT;
