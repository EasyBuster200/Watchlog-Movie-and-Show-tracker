// Friends (roadmap Phase 7): usernames, search, requests, blocking, what friends may see, and a
// friend's library. Decided with the user (part 3): no friend codes; people find each other by
// @username or name search (every profile shows up) and by a share link (/u/<username>, which
// index.js sends to friends.html?add=<username>). A public profile's requests are accepted at
// once; a private one (the default) approves each, like Instagram. What friends see is one
// switch per thing (SHARE_KEYS).
//
//   GET    /v1/friends                       { username, profilePublic, share, friends, incoming, outgoing, blocked }
//   PUT    /v1/friends/username              { username }
//   PUT    /v1/friends/settings              { profilePublic?, share?: { watched, watchlist, lists, favorites, activity, titles } }
//   GET    /v1/friends/search?q=             { people: [{ id, displayName, username, profilePublic, relation }] }
//   GET    /v1/friends/people/:username      { person } (the share link)
//   POST   /v1/friends/requests              { accountId } or { username } -> { status: 'sent' | 'friends' }
//   POST   /v1/friends/requests/:id/accept   accept the request from account :id
//   DELETE /v1/friends/requests/:id          decline theirs, or cancel mine
//   DELETE /v1/friends/:id                   stop being friends
//   POST   /v1/friends/:id/block             block (also ends the friendship and any requests)
//   DELETE /v1/friends/blocks/:id            unblock
//   GET    /v1/friends/:id/library           what that friend shares, plus your taste match
//   GET    /v1/friends/title/:type/:id       which friends watched, favourited or saved a title
//   GET    /v1/friends/activity              what friends did in the last 30 days
//
// Every rule is checked here, never trusted from the app: only friends see a library, and only
// what its owner's switches share. Blocked accounts don't find each other (search, links,
// requests). Sync replies carry `friends: { incoming }` so every device can show a banner, and
// the other person's devices get a push (kind 'friends').

import { route, json, noContent, readJson, ApiError } from '../router.js';
import { requireAuth, rateLimit, nowIso, BURST_LIMITS } from '../auth.js';
import { notifyAccounts } from '../push.js';
import { USERNAME_PATTERN, RESERVED_USERNAMES, normalizeUsername, usernameAvailability, INVALID_USERNAME, USERNAME_TAKEN } from '../usernames.js';

export { USERNAME_PATTERN, normalizeUsername };

const DAY = 24 * 3600;
export const SHARE_KEYS = ['watched', 'watchlist', 'lists', 'favorites', 'activity', 'titles'];
const SHARE_COLUMNS = {
  watched: 'share_watched', watchlist: 'share_watchlist', lists: 'share_lists',
  favorites: 'share_favorites', activity: 'share_activity', titles: 'share_titles',
};
export const FRIEND_LIMITS = {
  requestsPerAccount: [30, DAY],
  // Changing a username: once a day (decided with the user); picking the first one doesn't count.
  usernameChangesPerAccount: [1, DAY],
  searchesPerMinute: [60, 60],
  maxFriends: 200,
};
export const SEARCH_LIMIT = 20;
const WATCHLIST_SYNC_ID = 'watchlist';

const limited = (env, key, [limit, seconds]) => rateLimit(env, key, limit, seconds);
const pair = (x, y) => (x < y ? [x, y] : [y, x]);
const NO_SUCH_USER = () => new ApiError(404, 'no_such_user', 'Nobody has that username.');
const NOT_FRIENDS = () => new ApiError(404, 'not_friends', "You're not friends with that account.");


const shareSelect = (alias = '') => SHARE_KEYS.map(k => `${alias}${SHARE_COLUMNS[k]} AS ${k}`).join(', ');

function shareJson(row) {
  const out = {};
  SHARE_KEYS.forEach(k => { out[k] = Boolean(row && row[k]); });
  return out;
}

export async function areFriends(env, x, y) {
  const [a, b] = pair(x, y);
  return Boolean(await env.DB.prepare('SELECT 1 FROM friendships WHERE account_a = ? AND account_b = ?').bind(a, b).first());
}

async function isBlockedEitherWay(env, x, y) {
  return Boolean(await env.DB.prepare('SELECT 1 FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)')
    .bind(x, y, y, x).first());
}

async function friendCount(env, id) {
  const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM friendships WHERE account_a = ? OR account_b = ?').bind(id, id).first();
  return row ? row.n : 0;
}

async function makeFriends(env, x, y) {
  if (await friendCount(env, x) >= FRIEND_LIMITS.maxFriends || await friendCount(env, y) >= FRIEND_LIMITS.maxFriends) {
    throw new ApiError(409, 'too_many_friends', `An account can have up to ${FRIEND_LIMITS.maxFriends} friends.`);
  }
  const [a, b] = pair(x, y);
  await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO friendships (account_a, account_b, created_at) VALUES (?, ?, ?)').bind(a, b, nowIso()),
    env.DB.prepare('DELETE FROM friend_requests WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)').bind(x, y, y, x),
  ]);
}

function later(ctx, promise) {
  const safe = promise.catch(error => console.error('Friend push failed', error && error.message ? error.message : error));
  if (ctx && ctx.waitUntil) ctx.waitUntil(safe); else return safe;
  return undefined;
}

// How I stand with each of `ids`: 'friends', 'requested' (I asked), 'incoming' (they asked) or 'none'.
async function relationsTo(env, me, ids) {
  if (!ids.length) return new Map();
  const [friends, mine, theirs] = await Promise.all([
    env.DB.prepare('SELECT CASE WHEN account_a = ? THEN account_b ELSE account_a END AS id FROM friendships WHERE account_a = ? OR account_b = ?').bind(me, me, me).all(),
    env.DB.prepare('SELECT to_id AS id FROM friend_requests WHERE from_id = ?').bind(me).all(),
    env.DB.prepare('SELECT from_id AS id FROM friend_requests WHERE to_id = ?').bind(me).all(),
  ]);
  const sets = [['friends', friends], ['requested', mine], ['incoming', theirs]].map(([k, r]) => [k, new Set(r.results.map(x => x.id))]);
  return new Map(ids.map(id => [id, (sets.find(([, s]) => s.has(id)) || ['none'])[0]]));
}

const PERSON_COLUMNS = "id, display_name AS displayName, username, profile_public AS profilePublic";
const personJson = (row, relation) => ({ id: row.id, displayName: row.displayName, username: row.username || null, profilePublic: Boolean(row.profilePublic), relation });

route('GET', '/friends', async ({ request, env }) => {
  const { account } = await requireAuth(request, env);
  const id = account.id;
  const [settings, friends, incoming, outgoing, blocked] = await Promise.all([
    env.DB.prepare(`SELECT username, profile_public AS profilePublic, ${shareSelect()} FROM accounts WHERE id = ?`).bind(id).first(),
    env.DB.prepare(
      `SELECT a.id, a.display_name AS displayName, a.username, f.created_at AS since FROM friendships f
         JOIN accounts a ON a.id = CASE WHEN f.account_a = ? THEN f.account_b ELSE f.account_a END
        WHERE (f.account_a = ? OR f.account_b = ?) AND a.status = 'active' ORDER BY a.display_name COLLATE NOCASE`
    ).bind(id, id, id).all(),
    env.DB.prepare(`SELECT a.id, a.display_name AS displayName, a.username, r.created_at AS at FROM friend_requests r JOIN accounts a ON a.id = r.from_id
                    WHERE r.to_id = ? AND a.status = 'active' ORDER BY r.created_at DESC`).bind(id).all(),
    env.DB.prepare(`SELECT a.id, a.display_name AS displayName, a.username, r.created_at AS at FROM friend_requests r JOIN accounts a ON a.id = r.to_id
                    WHERE r.from_id = ? ORDER BY r.created_at DESC`).bind(id).all(),
    env.DB.prepare(`SELECT a.id, a.display_name AS displayName, a.username, b.created_at AS at FROM blocks b JOIN accounts a ON a.id = b.blocked_id
                    WHERE b.blocker_id = ? ORDER BY b.created_at DESC`).bind(id).all(),
  ]);
  return json({
    username: (settings && settings.username) || null,
    profilePublic: Boolean(settings && settings.profilePublic),
    share: shareJson(settings),
    friends: friends.results,
    incoming: incoming.results,
    outgoing: outgoing.results,
    blocked: blocked.results,
  });
});

route('PUT', '/friends/username', async ({ request, env }) => {
  const { account } = await requireAuth(request, env);
  const body = await readJson(request);
  const check = await usernameAvailability(env, body.username, { exceptAccountId: account.id });
  if (check.reason === 'invalid') throw INVALID_USERNAME();
  if (!check.available) throw USERNAME_TAKEN();
  const username = check.username;
  const current = (await env.DB.prepare('SELECT username FROM accounts WHERE id = ?').bind(account.id).first() || {}).username || null;
  if (current === username) return json({ username });
  // A change (not the first pick) is once a day; a refused or unchanged name doesn't use it up.
  if (current) {
    try {
      await limited(env, `username:account:${account.id}`, FRIEND_LIMITS.usernameChangesPerAccount);
    } catch (error) {
      if (error && error.status === 429) {
        throw new ApiError(429, 'username_change_wait', 'You can change your username once a day. Try again tomorrow.', { retryAfter: error.extra && error.extra.retryAfter });
      }
      throw error;
    }
  }
  try {
    await env.DB.prepare('UPDATE accounts SET username = ? WHERE id = ?').bind(username, account.id).run();
  } catch (error) {
    if (/UNIQUE/i.test(String(error && error.message))) throw USERNAME_TAKEN();
    throw error;
  }
  return json({ username });
});

route('PUT', '/friends/settings', async ({ request, env, ctx }) => {
  const { account } = await requireAuth(request, env);
  const body = await readJson(request);
  const sets = [];
  const values = [];
  if (body.profilePublic !== undefined) {
    if (typeof body.profilePublic !== 'boolean') throw new ApiError(400, 'invalid_setting', 'profilePublic must be true or false.');
    sets.push('profile_public = ?');
    values.push(body.profilePublic ? 1 : 0);
  }
  if (body.share !== undefined) {
    if (!body.share || typeof body.share !== 'object') throw new ApiError(400, 'invalid_setting', 'share must be an object.');
    for (const [key, value] of Object.entries(body.share)) {
      if (!SHARE_KEYS.includes(key) || typeof value !== 'boolean') throw new ApiError(400, 'invalid_setting', `Unknown sharing switch: ${key}.`);
      sets.push(`${SHARE_COLUMNS[key]} = ?`);
      values.push(value ? 1 : 0);
    }
  }
  if (sets.length) await env.DB.prepare(`UPDATE accounts SET ${sets.join(', ')} WHERE id = ?`).bind(...values, account.id).run();

  // Going public answers everyone already waiting (a public profile has no requests).
  let accepted = 0;
  if (body.profilePublic === true) {
    const { results } = await env.DB.prepare('SELECT from_id AS id FROM friend_requests WHERE to_id = ?').bind(account.id).all();
    for (const row of results) {
      try {
        await makeFriends(env, account.id, row.id);
        accepted += 1;
      } catch (error) {
        if (error.code !== 'too_many_friends') throw error;
      }
    }
    if (accepted) {
      later(ctx, notifyAccounts(env, results.map(r => r.id), {
        title: `${account.displayName} accepted your friend request`,
        body: 'Open Watchlog to see what they watch.',
        url: '/friends.html',
        tag: 'friend-accepted',
      }, { kind: 'friends' }));
    }
  }
  const row = await env.DB.prepare(`SELECT profile_public AS profilePublic, ${shareSelect()} FROM accounts WHERE id = ?`).bind(account.id).first();
  return json({ profilePublic: Boolean(row.profilePublic), share: shareJson(row), accepted });
});

// Every active profile shows up (decided with the user), except blocked ones either way.
// Usernames match from the start, display names anywhere; an exact username comes first.
route('GET', '/friends/search', async ({ request, env }) => {
  const { account } = await requireAuth(request, env);
  await limited(env, `friend-search:account:${account.id}`, FRIEND_LIMITS.searchesPerMinute);
  const q = (new URL(request.url).searchParams.get('q') || '').trim().replace(/^@/, '').slice(0, 40);
  if (q.length < 2) return json({ people: [] });
  const like = q.toLowerCase().replace(/[\\%_]/g, c => `\\${c}`);
  const { results } = await env.DB.prepare(
    `SELECT ${PERSON_COLUMNS} FROM accounts
      WHERE status = 'active' AND id != ?
        AND (username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\')
        AND id NOT IN (SELECT blocked_id FROM blocks WHERE blocker_id = ?)
        AND id NOT IN (SELECT blocker_id FROM blocks WHERE blocked_id = ?)
      ORDER BY (COALESCE(username, '') = ?) DESC, (COALESCE(username, '') LIKE ? ESCAPE '\\') DESC, display_name COLLATE NOCASE
      LIMIT ?`
  ).bind(account.id, `${like}%`, `%${like}%`, account.id, account.id, q.toLowerCase(), `${like}%`, SEARCH_LIMIT).all();
  const relations = await relationsTo(env, account.id, results.map(r => r.id));
  return json({ people: results.map(r => personJson(r, relations.get(r.id))) });
});

async function personByUsername(env, me, input) {
  const username = normalizeUsername(input);
  if (!username) throw NO_SUCH_USER();
  const row = await env.DB.prepare(`SELECT ${PERSON_COLUMNS} FROM accounts WHERE username = ? AND status = 'active'`).bind(username).first();
  if (!row || await isBlockedEitherWay(env, me, row.id)) throw NO_SUCH_USER();
  return row;
}

route('GET', '/friends/people/:username', async ({ request, env, params }) => {
  const { account } = await requireAuth(request, env);
  const row = await personByUsername(env, account.id, params.username);
  if (row.id === account.id) return json({ person: personJson(row, 'self') });
  const relations = await relationsTo(env, account.id, [row.id]);
  return json({ person: personJson(row, relations.get(row.id)) });
});

route('POST', '/friends/requests', async ({ request, env, ctx }) => {
  const { account } = await requireAuth(request, env);
  await limited(env, `friend-request:account:${account.id}`, FRIEND_LIMITS.requestsPerAccount);
  await limited(env, `friend-request:account:${account.id}:minute`, BURST_LIMITS.friendRequestsPerMinute);
  const body = await readJson(request);
  let target;
  if (body.username !== undefined) {
    target = await personByUsername(env, account.id, body.username);
  } else {
    target = typeof body.accountId === 'string'
      ? await env.DB.prepare(`SELECT ${PERSON_COLUMNS} FROM accounts WHERE id = ? AND status = 'active'`).bind(body.accountId).first()
      : null;
    if (!target || await isBlockedEitherWay(env, account.id, target.id)) throw new ApiError(404, 'no_such_user', 'That account no longer exists.');
  }
  if (target.id === account.id) throw new ApiError(400, 'own_account', "That's you.");
  const friend = { id: target.id, displayName: target.displayName, username: target.username || null };
  if (await areFriends(env, account.id, target.id)) throw new ApiError(409, 'already_friends', `You're already friends with ${target.displayName}.`);

  // They already asked me, or their profile is public: friends right away.
  const theirs = await env.DB.prepare('SELECT 1 FROM friend_requests WHERE from_id = ? AND to_id = ?').bind(target.id, account.id).first();
  if (theirs || target.profilePublic) {
    await makeFriends(env, account.id, target.id);
    if (!theirs) {
      later(ctx, notifyAccounts(env, [target.id], {
        title: `${account.displayName} added you as a friend`,
        body: 'Your profile is public, so they were added straight away.',
        url: '/friends.html',
        tag: 'friend-added',
      }, { kind: 'friends' }));
    }
    return json({ status: 'friends', friend });
  }
  await env.DB.prepare('INSERT OR IGNORE INTO friend_requests (from_id, to_id, created_at) VALUES (?, ?, ?)').bind(account.id, target.id, nowIso()).run();
  later(ctx, notifyAccounts(env, [target.id], {
    title: `${account.displayName} wants to be friends`,
    body: 'Open Watchlog to accept or decline.',
    url: '/friends.html',
    tag: 'friend-requests',
  }, { kind: 'friends' }));
  return json({ status: 'sent', friend }, 201);
});

route('POST', '/friends/requests/:id/accept', async ({ request, env, params }) => {
  const { account } = await requireAuth(request, env);
  const pending = await env.DB.prepare('SELECT 1 FROM friend_requests WHERE from_id = ? AND to_id = ?').bind(params.id, account.id).first();
  if (!pending) throw new ApiError(404, 'no_request', 'That request was cancelled or already answered.');
  await makeFriends(env, account.id, params.id);
  return noContent();
});

route('DELETE', '/friends/requests/:id', async ({ request, env, params }) => {
  const { account } = await requireAuth(request, env);
  await env.DB.prepare('DELETE FROM friend_requests WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)')
    .bind(params.id, account.id, account.id, params.id).run();
  return noContent();
});

route('DELETE', '/friends/blocks/:id', async ({ request, env, params }) => {
  const { account } = await requireAuth(request, env);
  await env.DB.prepare('DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?').bind(account.id, params.id).run();
  return noContent();
});

route('DELETE', '/friends/:id', async ({ request, env, params }) => {
  const { account } = await requireAuth(request, env);
  const [a, b] = pair(account.id, params.id);
  await env.DB.prepare('DELETE FROM friendships WHERE account_a = ? AND account_b = ?').bind(a, b).run();
  return noContent();
});

route('POST', '/friends/:id/block', async ({ request, env, params }) => {
  const { account } = await requireAuth(request, env);
  if (params.id === account.id) throw new ApiError(400, 'own_account', "You can't block yourself.");
  const exists = await env.DB.prepare('SELECT 1 FROM accounts WHERE id = ?').bind(params.id).first();
  if (!exists) throw new ApiError(404, 'not_found', 'That account no longer exists.');
  const [a, b] = pair(account.id, params.id);
  await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)').bind(account.id, params.id, nowIso()),
    env.DB.prepare('DELETE FROM friendships WHERE account_a = ? AND account_b = ?').bind(a, b),
    env.DB.prepare('DELETE FROM friend_requests WHERE (from_id = ? AND to_id = ?) OR (from_id = ? AND to_id = ?)').bind(account.id, params.id, params.id, account.id),
  ]);
  return noContent();
});

const ABOUT_MAX_LENGTH = 150; // the app's limit (profiles.js)

// A friend's library, as much as their switches share. Kept small for the free plan's CPU:
// watched episodes come back as one row per show (a count and the last time), worked out by D1.
route('GET', '/friends/:id/library', async ({ request, env, params }) => {
  const { account } = await requireAuth(request, env);
  const friend = await env.DB.prepare(`SELECT id, display_name AS displayName, username, ${shareSelect()},
      (SELECT json_extract(data, '$.text') FROM sync_records WHERE account_id = accounts.id AND kind = 'about' AND record_key = 'about' AND deleted = 0) AS about
    FROM accounts WHERE id = ? AND status = 'active'`)
    .bind(params.id).first();
  if (!friend || friend.id === account.id || !(await areFriends(env, account.id, friend.id))) throw NOT_FRIENDS();
  const share = shareJson(friend);
  const reply = {
    // The about-me text has no switch of its own (decided with the user): every friend sees it.
    friend: {
      id: friend.id, displayName: friend.displayName, username: friend.username || null,
      ...(friend.about ? { about: String(friend.about).slice(0, ABOUT_MAX_LENGTH) } : {}),
    },
    shares: { watched: share.watched, watchlist: share.watchlist, lists: share.lists, favorites: share.favorites },
  };
  const id = friend.id;
  const summary = `json_extract(data, '$.title') AS title, json_extract(data, '$.year') AS year,
    json_extract(data, '$.releaseDate') AS releaseDate, json_extract(data, '$.posterPath') AS posterPath,
    json_extract(data, '$.voteAverage') AS voteAverage`;
  const none = { results: [] };
  const [favorites, lists, items, movies, shows] = await Promise.all([
    share.favorites ? env.DB.prepare(`SELECT json_extract(data, '$.mediaType') AS mediaType, CAST(json_extract(data, '$.tmdbId') AS INTEGER) AS tmdbId,
                           json_extract(data, '$.favoritedAt') AS favoritedAt, json_extract(data, '$.featured') AS featured, ${summary}
                      FROM sync_records WHERE account_id = ? AND kind = 'favorite' AND deleted = 0
                     ORDER BY featured IS NULL, featured, favoritedAt DESC`).bind(id).all() : none,
    share.lists ? env.DB.prepare(`SELECT record_key AS syncId, json_extract(data, '$.name') AS name, json_extract(data, '$.createdAt') AS createdAt
                      FROM sync_records WHERE account_id = ? AND kind = 'list' AND deleted = 0 ORDER BY createdAt`).bind(id).all() : none,
    share.lists || share.watchlist ? env.DB.prepare(`SELECT json_extract(data, '$.list') AS list, json_extract(data, '$.mediaType') AS mediaType,
                           CAST(json_extract(data, '$.tmdbId') AS INTEGER) AS tmdbId, json_extract(data, '$.addedAt') AS addedAt
                      FROM sync_records WHERE account_id = ? AND kind = 'list_item' AND deleted = 0 ORDER BY addedAt DESC`).bind(id).all() : none,
    share.watched ? env.DB.prepare(`SELECT CAST(record_key AS INTEGER) AS tmdbId, json_extract(data, '$.watchedAt') AS watchedAt, ${summary}
                      FROM sync_records WHERE account_id = ? AND kind = 'watched_movie' AND deleted = 0 ORDER BY watchedAt DESC`).bind(id).all() : none,
    share.watched ? env.DB.prepare(`SELECT CAST(json_extract(data, '$.showId') AS INTEGER) AS tmdbId, COUNT(*) AS episodes,
                           MAX(json_extract(data, '$.watchedAt')) AS lastWatchedAt
                      FROM sync_records WHERE account_id = ? AND kind = 'watched_episode' AND deleted = 0
                     GROUP BY tmdbId ORDER BY lastWatchedAt DESC`).bind(id).all() : none,
  ]);
  if (share.favorites) reply.favorites = favorites.results;
  if (share.lists) reply.lists = lists.results.map(list => ({ ...list, items: items.results.filter(i => i.list === list.syncId).map(({ list: _l, ...i }) => i) }));
  if (share.watchlist) reply.watchlist = items.results.filter(i => i.list === WATCHLIST_SYNC_ID).map(({ list: _l, ...i }) => i);
  if (share.watched) {
    reply.movies = movies.results;
    reply.shows = shows.results;
    reply.tasteMatch = await tasteMatch(env, account.id, friend.id, movies.results, shows.results);
  }
  return json(reply);
});

// A friend's watch history (their timeline, decided with the user): every first watch and rewatch,
// newest first, a page at a time (?offset=&limit=, at most TIMELINE_LIMIT). Only for friends who
// share both their activity and what they watch (`share_activity` and `share_watched`), else
// 403 not_shared. Grouped on the device (watchTimeline.js), like your own. A rewatch carries
// `watch`: which watch of that movie or episode it is (2 for the first rewatch), for the
// timeline's "Rewatch · 2×" pill.
export const TIMELINE_LIMIT = 200;
route('GET', '/friends/:id/timeline', async ({ request, env, params }) => {
  const { account } = await requireAuth(request, env);
  const friend = await env.DB.prepare(`SELECT id, share_activity, share_watched FROM accounts WHERE id = ? AND status = 'active'`)
    .bind(params.id).first();
  if (!friend || friend.id === account.id || !(await areFriends(env, account.id, friend.id))) throw NOT_FRIENDS();
  if (!friend.share_activity || !friend.share_watched) throw new ApiError(403, 'not_shared', "They don't share what they watch.");
  const url = new URL(request.url);
  const offset = Math.max(0, Math.floor(Number(url.searchParams.get('offset')) || 0));
  const limit = Math.min(TIMELINE_LIMIT, Math.max(1, Math.floor(Number(url.searchParams.get('limit')) || TIMELINE_LIMIT)));
  const { results } = await env.DB.prepare(
    `SELECT s.kind, s.record_key AS key, s.data,
            CASE WHEN s.kind = 'rewatch' THEN 1 + (
              SELECT COUNT(*) FROM sync_records r
               WHERE r.account_id = s.account_id AND r.kind = 'rewatch' AND r.deleted = 0
                 AND json_extract(r.data, '$.mediaType') IS json_extract(s.data, '$.mediaType')
                 AND json_extract(r.data, '$.tmdbId') IS json_extract(s.data, '$.tmdbId')
                 AND json_extract(r.data, '$.seasonNumber') IS json_extract(s.data, '$.seasonNumber')
                 AND json_extract(r.data, '$.episodeNumber') IS json_extract(s.data, '$.episodeNumber')
                 AND (json_extract(r.data, '$.watchedAt') < json_extract(s.data, '$.watchedAt')
                   OR (json_extract(r.data, '$.watchedAt') = json_extract(s.data, '$.watchedAt') AND r.record_key <= s.record_key))
            ) END AS watch
       FROM sync_records s
      WHERE s.account_id = ? AND s.deleted = 0 AND s.kind IN ('watched_movie', 'watched_episode', 'rewatch')
        AND json_extract(s.data, '$.watchedAt') IS NOT NULL
      ORDER BY json_extract(s.data, '$.watchedAt') DESC, s.kind, s.record_key DESC LIMIT ? OFFSET ?`
  ).bind(friend.id, limit + 1, offset).all();
  const entries = results.slice(0, limit).map(r => {
    const data = JSON.parse(r.data);
    const movie = r.kind === 'watched_movie' || (r.kind === 'rewatch' && data.mediaType === 'movie');
    const entry = movie
      ? { mediaType: 'movie', tmdbId: Number(r.kind === 'watched_movie' ? r.key : data.tmdbId), watchedAt: data.watchedAt, title: data.title || null, posterPath: data.posterPath || null }
      : { mediaType: 'tv', tmdbId: Number(r.kind === 'rewatch' ? data.tmdbId : data.showId), seasonNumber: Number(data.seasonNumber), episodeNumber: Number(data.episodeNumber), watchedAt: data.watchedAt };
    if (r.kind === 'rewatch') {
      entry.rewatched = true;
      entry.watch = Number(r.watch);
    }
    return entry;
  });
  return json({ entries, next: results.length > limit ? offset + limit : null });
});

// ---------- Step 2: friends on a title, the activity feed, taste match ----------
// Each follows the friend's switches: `titles` and `activity` decide whether they appear at all,
// then `watched`, `watchlist`, `lists` and `favorites` what of theirs is shown.

export const ACTIVITY_DAYS = 30;
export const ACTIVITY_LIMIT = 100;
export const TASTE_MIN_TITLES = 3;
const TASTE_TITLES = 20;

// My friends with their switches, those with `gate` on. Plain `?`s (the id three times),
// since an account's friends come from both columns of `friendships`.
const sharingFriends = gate => `SELECT a.id, a.display_name AS displayName, a.share_watched AS sw, a.share_watchlist AS swl,
       a.share_lists AS sl, a.share_favorites AS sf FROM friendships f
  JOIN accounts a ON a.id = CASE WHEN f.account_a = ? THEN f.account_b ELSE f.account_a END
  WHERE (f.account_a = ? OR f.account_b = ?) AND a.status = 'active' AND a.${gate} = 1`;

// Taste match: how much two people's watched titles (movies, and shows with any watched
// episode) overlap, as a percentage: shared / sqrt(mine × theirs), so a short library next to a
// long one isn't 100% just because it's all in there. Null until both have TASTE_MIN_TITLES.
async function tasteMatch(env, me, friendId, theirMovies, theirShows) {
  const showIds = `SELECT DISTINCT json_extract(data, '$.showId') AS id FROM sync_records WHERE account_id = ? AND kind = 'watched_episode' AND deleted = 0`;
  const [mine, sharedMovies, sharedShows] = await Promise.all([
    env.DB.prepare(`SELECT (SELECT COUNT(*) FROM sync_records WHERE account_id = ? AND kind = 'watched_movie' AND deleted = 0) AS movies,
                           (SELECT COUNT(*) FROM (${showIds})) AS shows`).bind(me, me).first(),
    env.DB.prepare(`SELECT t.record_key AS k FROM sync_records t
                      JOIN sync_records m ON m.account_id = ? AND m.kind = 'watched_movie' AND m.deleted = 0 AND m.record_key = t.record_key
                     WHERE t.account_id = ? AND t.kind = 'watched_movie' AND t.deleted = 0`).bind(me, friendId).all(),
    env.DB.prepare(`${showIds} INTERSECT ${showIds}`).bind(me, friendId).all(),
  ]);
  const myCount = (mine ? mine.movies + mine.shows : 0);
  const theirCount = theirMovies.length + theirShows.length;
  const movieKeys = new Set(sharedMovies.results.map(r => Number(r.k)));
  const showKeys = new Set(sharedShows.results.map(r => Number(r.id)));
  const shared = movieKeys.size + showKeys.size;
  const percent = myCount >= TASTE_MIN_TITLES && theirCount >= TASTE_MIN_TITLES
    ? Math.min(100, Math.round((100 * shared) / Math.sqrt(myCount * theirCount)))
    : null;
  // The titles you've both watched, most recently watched by them first.
  const titles = [
    ...theirMovies.filter(m => movieKeys.has(m.tmdbId)).map(m => ({ ...m, mediaType: 'movie', at: m.watchedAt })),
    ...theirShows.filter(s => showKeys.has(s.tmdbId)).map(s => ({ mediaType: 'tv', tmdbId: s.tmdbId, at: s.lastWatchedAt })),
  ].sort((a, b) => String(b.at || '').localeCompare(String(a.at || ''))).slice(0, TASTE_TITLES);
  return { percent, shared, mine: myCount, theirs: theirCount, titles };
}

// Which friends watched, favourited or saved one title: "2 friends watched this", "Ana is on S3E4".
route('GET', '/friends/title/:type/:id', async ({ request, env, params }) => {
  const { account } = await requireAuth(request, env);
  const type = params.type;
  const tmdbId = Number(params.id);
  if (!['movie', 'tv'].includes(type) || !Number.isInteger(tmdbId) || tmdbId <= 0) throw new ApiError(400, 'invalid_title', 'That title is not valid.');
  const me = account.id;
  // One correlated subquery per fact, each on sync_records' primary key (account, kind, key).
  // Episode keys are "<show>:<season>:<episode>", so a key range finds one show's episodes
  // (";" sorts right after ":"); specials (season 0) don't count.
  const one = (kind, expr, extra = '') => `(SELECT ${expr} FROM sync_records r WHERE r.account_id = f.id AND r.kind = '${kind}' AND r.deleted = 0 ${extra})`;
  const episodeRange = "AND r.record_key >= ? AND r.record_key < ? AND json_extract(r.data, '$.seasonNumber') > 0";
  const watchedCols = type === 'movie'
    ? `${one('watched_movie', "json_extract(r.data, '$.watchedAt')", 'AND r.record_key = ?')} AS watchedAt, NULL AS episodes, NULL AS latest`
    : `${one('watched_episode', "MAX(json_extract(r.data, '$.watchedAt'))", episodeRange)} AS watchedAt,
       ${one('watched_episode', 'COUNT(*)', episodeRange)} AS episodes,
       ${one('watched_episode', "MAX(json_extract(r.data, '$.seasonNumber') * 10000 + json_extract(r.data, '$.episodeNumber'))", episodeRange)} AS latest`;
  const range = [`${tmdbId}:`, `${tmdbId};`];
  const watchedParams = type === 'movie' ? [String(tmdbId)] : [...range, ...range, ...range];
  const rows = await env.DB.prepare(
    `SELECT f.id, f.displayName, f.sw, f.swl, f.sf, ${watchedCols},
            ${one('favorite', '1', 'AND r.record_key = ?')} AS favorite,
            ${one('list_item', '1', 'AND r.record_key = ?')} AS watchlist
       FROM (${sharingFriends('share_titles')}) f`
  ).bind(...watchedParams, `${type}:${tmdbId}`, `${WATCHLIST_SYNC_ID}:${type}:${tmdbId}`, me, me, me).all();
  const friends = [];
  for (const row of rows.results) {
    const entry = { id: row.id, displayName: row.displayName };
    if (row.sw && row.watchedAt) {
      entry.watchedAt = row.watchedAt;
      if (type === 'tv') {
        entry.episodes = row.episodes;
        entry.latest = { season: Math.floor(row.latest / 10000), episode: row.latest % 10000 };
      }
    }
    if (row.sf && row.favorite) entry.favorite = true;
    if (row.swl && row.watchlist) entry.watchlist = true;
    if (entry.watchedAt || entry.favorite || entry.watchlist) friends.push(entry);
  }
  friends.sort((a, b) => String(b.watchedAt || '').localeCompare(String(a.watchedAt || '')) || a.displayName.localeCompare(b.displayName));
  return json({ friends });
});

// What friends did lately (ACTIVITY_DAYS), newest first, at most ACTIVITY_LIMIT items. Episodes
// are grouped per friend, show and day ("Ana watched 3 episodes of Severance"). Rewatches show
// too (decided with the user), as their own items with `rewatched: true` (episodes grouped
// apart from first watches). Times are the
// records' own (watchedAt, favoritedAt, addedAt), so an imported history doesn't flood the feed.
route('GET', '/friends/activity', async ({ request, env }) => {
  const { account } = await requireAuth(request, env);
  const me = account.id;
  const since = new Date(Date.now() - ACTIVITY_DAYS * 24 * 3600 * 1000).toISOString();
  const friendsSql = sharingFriends('share_activity');
  const [episodes, others] = await Promise.all([
    env.DB.prepare(
      `SELECT f.id AS friendId, f.displayName, CAST(json_extract(r.data, '$.showId') AS INTEGER) AS tmdbId,
              r.kind = 'rewatch' AS rewatched,
              substr(json_extract(r.data, '$.watchedAt'), 1, 10) AS day, COUNT(*) AS episodes,
              MAX(json_extract(r.data, '$.watchedAt')) AS at,
              MIN(json_extract(r.data, '$.seasonNumber') * 10000 + json_extract(r.data, '$.episodeNumber')) AS first,
              MAX(json_extract(r.data, '$.seasonNumber') * 10000 + json_extract(r.data, '$.episodeNumber')) AS last
         FROM (${friendsSql}) f JOIN sync_records r ON r.account_id = f.id
        WHERE f.sw = 1 AND r.deleted = 0
          AND (r.kind = 'watched_episode' OR (r.kind = 'rewatch' AND json_extract(r.data, '$.mediaType') = 'tv'))
          AND r.updated_at >= ? AND json_extract(r.data, '$.watchedAt') >= ?
        GROUP BY f.id, tmdbId, day, rewatched ORDER BY at DESC LIMIT ?`
    ).bind(me, me, me, since, since, ACTIVITY_LIMIT).all(),
    env.DB.prepare(
      `SELECT f.id AS friendId, f.displayName, r.kind, r.data,
              COALESCE(json_extract(r.data, '$.watchedAt'), json_extract(r.data, '$.favoritedAt'), json_extract(r.data, '$.addedAt')) AS at,
              json_extract(l.data, '$.name') AS listName
         FROM (${friendsSql}) f JOIN sync_records r ON r.account_id = f.id
         LEFT JOIN sync_records l ON l.account_id = r.account_id AND l.kind = 'list' AND l.deleted = 0
                                 AND l.record_key = json_extract(r.data, '$.list')
        WHERE r.deleted = 0 AND r.updated_at >= ?
          AND (   ((r.kind = 'watched_movie' OR (r.kind = 'rewatch' AND json_extract(r.data, '$.mediaType') = 'movie')) AND f.sw = 1)
               OR (r.kind = 'favorite' AND f.sf = 1)
               OR (r.kind = 'list_item' AND json_extract(r.data, '$.list') = '${WATCHLIST_SYNC_ID}' AND f.swl = 1)
               OR (r.kind = 'list_item' AND l.record_key IS NOT NULL AND f.sl = 1))
          AND COALESCE(json_extract(r.data, '$.watchedAt'), json_extract(r.data, '$.favoritedAt'), json_extract(r.data, '$.addedAt')) >= ?
        ORDER BY at DESC LIMIT ?`
    ).bind(me, me, me, since, since, ACTIVITY_LIMIT).all(),
  ]);
  const ep = n => ({ season: Math.floor(n / 10000), episode: n % 10000 });
  const items = [
    ...episodes.results.map(r => ({
      type: 'episodes', friend: { id: r.friendId, displayName: r.displayName }, at: r.at,
      mediaType: 'tv', tmdbId: r.tmdbId, episodes: r.episodes, first: ep(r.first), last: ep(r.last),
      ...(r.rewatched ? { rewatched: true } : {}),
    })),
    ...others.results.map(r => {
      const data = JSON.parse(r.data);
      const item = {
        type: r.kind === 'watched_movie' || r.kind === 'rewatch' ? 'watched' : r.kind === 'favorite' ? 'favorite' : r.listName ? 'list' : 'watchlist',
        friend: { id: r.friendId, displayName: r.displayName }, at: r.at,
        mediaType: r.kind === 'watched_movie' || r.kind === 'rewatch' ? 'movie' : data.mediaType, tmdbId: Number(data.tmdbId),
      };
      if (r.kind === 'rewatch') item.rewatched = true;
      if (r.listName) item.listName = r.listName;
      for (const field of ['title', 'year', 'releaseDate', 'posterPath', 'voteAverage']) if (data[field] != null) item[field] = data[field];
      return item;
    }),
  ].sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, ACTIVITY_LIMIT);
  return json({ items, days: ACTIVITY_DAYS });
});
