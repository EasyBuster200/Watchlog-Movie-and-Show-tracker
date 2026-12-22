-- The Stremio addon, part 2 (server/src/routes/stremio.js, stremioTitles.js, stremioCatalogs.js):
-- library events and the Watchlog rows in Stremio.

-- When a title's full details (IMDb id, display fields, a show's aired episodes) were last asked,
-- and finding a title by its TMDB id (the rows start from Watchlog's records).
ALTER TABLE imdb_tmdb ADD COLUMN details_at TEXT;
CREATE INDEX imdb_tmdb_by_tmdb ON imdb_tmdb (media_type, tmdb_id);

-- Library events TMDB couldn't be asked about yet (watched ticks, library adds), kept for the
-- hourly job to try again, for up to 3 days. video_ids: the comma-separated episode ids, if any.
CREATE TABLE stremio_library_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  media_type TEXT NOT NULL,        -- 'movie' or 'series'
  imdb_id TEXT NOT NULL,
  action TEXT NOT NULL,            -- 'watched' or 'libraryAdd'
  video_ids TEXT,
  received_at TEXT NOT NULL
);
CREATE INDEX stremio_library_events_received ON stremio_library_events (received_at);
