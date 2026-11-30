-- Friends, part 3 (server/src/routes/friends.js). Decided with the user: friend codes are gone;
-- people find each other by @username or name search, and by a share link (/u/<username>).
-- Every profile shows up in search. A public profile's friend requests are accepted at once; a
-- private one (the default) approves each. What friends see is one switch per thing.

-- The @username: 3-20 of a-z 0-9 _ . (lower case), unique. NULL until the person picks one.
ALTER TABLE accounts ADD COLUMN username TEXT;
CREATE UNIQUE INDEX accounts_username ON accounts(username);

ALTER TABLE accounts ADD COLUMN profile_public INTEGER NOT NULL DEFAULT 0;

-- What friends see, one switch each (1 = shared). They replace share_level, carried over below:
-- 'everything' shares all; 'lists' shared lists and favourites; 'nothing' shared none.
ALTER TABLE accounts ADD COLUMN share_watched INTEGER NOT NULL DEFAULT 1;    -- watched movies and episodes
ALTER TABLE accounts ADD COLUMN share_watchlist INTEGER NOT NULL DEFAULT 1;  -- the Watchlist
ALTER TABLE accounts ADD COLUMN share_lists INTEGER NOT NULL DEFAULT 1;      -- their own lists
ALTER TABLE accounts ADD COLUMN share_favorites INTEGER NOT NULL DEFAULT 1;  -- favourites
ALTER TABLE accounts ADD COLUMN share_activity INTEGER NOT NULL DEFAULT 1;   -- appear in friends' activity feed
ALTER TABLE accounts ADD COLUMN share_titles INTEGER NOT NULL DEFAULT 1;     -- appear on title pages ("friends who watched")

UPDATE accounts SET share_watched = 0, share_watchlist = 0 WHERE share_level = 'lists';
UPDATE accounts SET share_watched = 0, share_watchlist = 0, share_lists = 0, share_favorites = 0, share_activity = 0, share_titles = 0
  WHERE share_level = 'nothing';

-- Friend codes are retired (the columns stay; SQLite can't drop an indexed column simply).
UPDATE accounts SET friend_code = NULL;

-- Name search: display names are matched with LIKE, so an index on the lower-case name helps
-- the prefix case; usernames use the unique index above.
CREATE INDEX accounts_display_name ON accounts(display_name COLLATE NOCASE);
