-- The Stremio addon (server/src/routes/stremio.js): an account's personal addon link, the plays
-- Stremio reports through it, and IMDb ids (what Stremio uses) matched to TMDB ids.

-- The spike that came before it (a throwaway branch) made this table itself, on previews only.
DROP TABLE IF EXISTS stremio_spike_events;

-- One link per account. The secret is the address Stremio calls, so only its hash is used to
-- find the account; a copy encrypted with TOKEN_ENCRYPTION_KEY lets Settings show it again.
CREATE TABLE stremio_links (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  secret_hash TEXT NOT NULL UNIQUE,
  secret_encrypted TEXT,
  created_at TEXT NOT NULL,
  last_event_at TEXT
);

-- One play of a movie or an episode, from its first player event to its stop (or 6 quiet hours).
-- Positions and lengths are milliseconds, as Stremio sends them.
-- state: 'playing' (open), 'finished' (90% or more, waiting to be marked: TMDB couldn't be
-- asked yet), 'in_progress' (stopped before 90%), 'done' (marked or nothing to mark: see result).
-- result: 'watched', 'rewatch', 'already' (watched before, not counted again), 'not_found' (no
-- TMDB match), 'gave_up' (TMDB couldn't be asked for 3 days).
CREATE TABLE stremio_plays (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  video_id TEXT NOT NULL,          -- tt0903747 (a movie) or tt0903747:2:5 (an episode)
  media_type TEXT NOT NULL,        -- 'movie' or 'series'
  imdb_id TEXT NOT NULL,
  season INTEGER,
  episode INTEGER,
  start_position INTEGER NOT NULL,
  last_position INTEGER NOT NULL,
  furthest_position INTEGER NOT NULL,
  duration INTEGER NOT NULL DEFAULT 0,
  started_at TEXT NOT NULL,
  last_event_at TEXT NOT NULL,
  last_write_at TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'playing',
  result TEXT,
  settled_at TEXT
);
-- At most one open play per video, so two events arriving together can't start two.
CREATE UNIQUE INDEX stremio_plays_open ON stremio_plays (account_id, video_id) WHERE state = 'playing';
CREATE INDEX stremio_plays_state ON stremio_plays (state, last_event_at);
CREATE INDEX stremio_plays_account ON stremio_plays (account_id, settled_at);

-- IMDb id -> TMDB id, asked once per title with TMDB's /find and shared by every account.
-- tmdb_id is NULL when TMDB has no match (asked again after a week). data: what a watched
-- record shows ({ title, year, releaseDate, posterPath, voteAverage }).
CREATE TABLE imdb_tmdb (
  imdb_id TEXT PRIMARY KEY,
  media_type TEXT NOT NULL,        -- 'movie' or 'tv'
  tmdb_id INTEGER,
  data TEXT,
  fetched_at TEXT NOT NULL
);
