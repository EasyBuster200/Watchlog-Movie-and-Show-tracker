-- The Stremio addon: how finished plays and ticks are marked (decided with the user,
-- server/src/routes/stremio.js), and the items Home's "From Stremio" section lists.

-- 'auto' (marked, nothing else), 'check' (marked and listed on Home, with Mark unwatched) or 'ask'
-- (listed on Home, marked only on Mark watched). Links made before this stay 'auto'; new
-- connections start on 'check'.
ALTER TABLE stremio_links ADD COLUMN mode TEXT NOT NULL DEFAULT 'auto';

-- What Home lists for 7 days: a finished play ('play') or a tick ('tick'; a whole show ticked is
-- one item). episodes: JSON [[season, episode], ...] for a show, NULL for a movie. state:
-- 'waiting' (Always ask, not answered), 'marked' (Check only, written), 'done' (answered or
-- dismissed). written: JSON [{ kind, key }] of the watched / rewatch records it wrote, which Mark
-- unwatched removes (only those, decided with the user).
CREATE TABLE stremio_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  media_type TEXT NOT NULL,        -- 'movie' or 'tv'
  tmdb_id INTEGER NOT NULL,
  imdb_id TEXT NOT NULL,
  episodes TEXT,
  percent INTEGER,                 -- how far a play got
  start_early INTEGER NOT NULL DEFAULT 0, -- a play that started in the first 10% (may count as a rewatch)
  watched_at TEXT NOT NULL,
  state TEXT NOT NULL,
  written TEXT,
  created_at TEXT NOT NULL,
  answered_at TEXT
);
CREATE INDEX stremio_items_account ON stremio_items (account_id, state, created_at);
