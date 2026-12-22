// The Stremio addon (docs: the "Watchlog Stremio addon: design" doc). An online account makes a
// personal addon link in Settings and installs it in Stremio; Stremio then reports playback to
// it, and what's played to the end is marked watched in Watchlog, on every device after its
// next sync.
//
//   GET    /v1/account/stremio                    Settings: connected?, the link, last heard from, recent marks
//   POST   /v1/account/stremio                    makes the link (a new one replaces the old)
//   PUT    /v1/account/stremio { mode }           how finished plays and ticks are marked
//   DELETE /v1/account/stremio                    disconnects (the link stops working)
//   GET    /v1/account/stremio/items              Home's "From Stremio" items (Check only / Always ask)
//   POST   /v1/account/stremio/items/:id { action }  mark, undo or dismiss one
//   GET    /v1/stremio/<secret>/manifest.json     what Stremio installs
//   GET    /v1/stremio/<secret>/player/<type>/<videoId>/<extra>.json   a player event
//   GET    /v1/stremio/<secret>/library/<type>/<id>/<extra>.json      a library event (ticks, library adds)
//   GET    /v1/stremio/<secret>/catalog/<type>/<id>[/skip=N].json      a Watchlog row (stremioCatalogs.js)
//
// The addon protocol (Stremio addon SDK, docs/protocol.md): player events are start, pause and
// stop with currentTime and duration in milliseconds; Stremio sends each once and ignores the
// reply. Videos are IMDb ids: tt0903747 for a movie, tt0903747:2:5 for an episode.
//
// The rules (decided with the user; what the spike showed, 16-21 December 2026):
// - A play is one movie or episode from its first `start` to its `stop`. Only a start opens one,
//   so the pause Stremio sends just after the final stop doesn't reopen it.
// - On stop, 90% or more of the length (FINISHED_AT) marks it watched. Less leaves it "in
//   progress", and nothing is written: the person marks it in Watchlog if they did finish it.
// - A play with no stop is judged on its last position after QUIET_MS without events (the hourly
//   job, runStremioJobs).
// - Already watched: a rewatch is added only when the play started in the first 10%
//   (REWATCH_START_BEFORE), so finishing a play resumed the next morning isn't counted twice.
// - Watchlog only ever adds: nothing here deletes a watch.
// - The length used is the latest one above 0: the first start of an episode carries the
//   previous episode's, and Stremio Web's first start has 0.
// - Seeking sends bursts (about 40 events in 30 seconds), so a play's row is written at most every
//   WRITE_EVERY_MS, except for its first event and its stop.
// - Marking writes the same records a device would (routes/sync.js's kinds), with the server's
//   time, and takes the title off the Watchlist, as the app does.
//
// How it's marked (decided with the user), per account (stremio_links.mode):
// - 'auto': written, nothing else (links made before the setting existed).
// - 'check' (new connections): written, and listed on Home for 7 days with Mark unwatched, which
//   removes only what was written, and Remove, which just clears it from the list.
// - 'ask': plays and ticks wait on Home for 7 days; Mark watched writes them then, Remove drops
//   them. A whole show ticked is one item. Library adds are written in every mode.
//
// Every /v1/stremio/ address answers any origin (api.js's OPEN_PREFIXES): Stremio calls addons
// from its apps (no Origin) and from web.stremio.com.

import { route, json, noContent, readJson, ApiError } from '../router.js';
import { requireAuth, rateLimit, generateSessionToken, sha256 } from '../auth.js';
import { encryptToken, decryptToken, tokenVaultConfigured } from '../tokenVault.js';
import { storeSyncChanges, liveSyncRecord } from '../syncStore.js';
import { imdbToTmdb, titleDetails, airedEpisodes, TmdbLater } from '../stremioTitles.js';
import { manifestCatalogs, parseCatalogPath, catalogMetas } from '../stremioCatalogs.js';

export const STREMIO_RULES = {
  finishedAt: 0.9,
  rewatchStartBefore: 0.1,
  quietMs: 6 * 60 * 60 * 1000,
  writeEveryMs: 30 * 1000,
};
export const STREMIO_MODES = ['auto', 'check', 'ask'];
export const NEW_LINK_MODE = 'check';
export const STREMIO_ITEMS_DAYS = 7;

export const STREMIO_LIMITS = {
  eventsPerDay: 3000,           // per account; a long evening of episodes is a few hundred
  settlePerRun: 50,             // quiet plays judged per hourly run
  lookupsPerRun: 10,            // TMDB requests per hourly run
  giveUpAfterMs: 3 * 24 * 60 * 60 * 1000,
  episodesPerTick: 2000,        // a whole show ticked watched
  recentShown: 5,
  keepPlaysDays: 14,
};

const CATALOG_CACHE_SECONDS = 60;
const DAY_SECONDS = 24 * 60 * 60;
const LINK_TOUCH_EVERY_MS = 10 * 60 * 1000;
const SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const VIDEO_PATTERN = /^(tt\d{1,10})(?::(\d{1,4}):(\d{1,5}))?$/;

const hashStremioSecret = secret => sha256(`stremio:${secret}`);

function addonBase(request) {
  return `${new URL(request.url).origin}/v1/stremio`;
}

export function manifestUrl(request, secret) {
  return `${addonBase(request)}/${secret}/manifest.json`;
}

// ---------- The link (Settings) ----------

async function linkFor(env, accountId) {
  return env.DB.prepare('SELECT * FROM stremio_links WHERE account_id = ?').bind(accountId).first();
}

async function linkStatus(env, request, account) {
  const link = await linkFor(env, account.id);
  if (!link) return { connected: false };
  let secret = null;
  if (link.secret_encrypted && tokenVaultConfigured(env)) {
    secret = await decryptToken(env, account.id, link.secret_encrypted).catch(() => null);
  }
  const { results } = await env.DB.prepare(
    `SELECT p.media_type, p.season, p.episode, p.result, p.settled_at, t.data
       FROM stremio_plays p LEFT JOIN imdb_tmdb t ON t.imdb_id = p.imdb_id
      WHERE p.account_id = ? AND p.result IN ('watched', 'rewatch')
      ORDER BY p.settled_at DESC LIMIT ?`
  ).bind(account.id, STREMIO_LIMITS.recentShown).all();
  return {
    connected: true,
    mode: STREMIO_MODES.includes(link.mode) ? link.mode : 'auto',
    createdAt: link.created_at,
    lastEventAt: link.last_event_at,
    manifestUrl: secret ? manifestUrl(request, secret) : null,
    recent: results.map(row => {
      const data = row.data ? JSON.parse(row.data) : {};
      return {
        mediaType: row.media_type === 'series' ? 'tv' : 'movie',
        title: data.title || null,
        seasonNumber: row.season,
        episodeNumber: row.episode,
        rewatch: row.result === 'rewatch',
        markedAt: row.settled_at,
      };
    }),
  };
}

route('GET', '/account/stremio', async ({ request, env }) => {
  const { account } = await requireAuth(request, env);
  return json(await linkStatus(env, request, account));
});

route('POST', '/account/stremio', async ({ request, env }) => {
  const { account } = await requireAuth(request, env);
  await rateLimit(env, `stremio-link:account:${account.id}`, 10, 3600);
  const secret = generateSessionToken();
  const encrypted = tokenVaultConfigured(env) ? await encryptToken(env, account.id, secret) : null;
  await env.DB.prepare(
    `INSERT INTO stremio_links (account_id, secret_hash, secret_encrypted, created_at, last_event_at, mode) VALUES (?, ?, ?, ?, NULL, ?)
     ON CONFLICT (account_id) DO UPDATE SET secret_hash = excluded.secret_hash, secret_encrypted = excluded.secret_encrypted,
       created_at = excluded.created_at, last_event_at = NULL`
  ).bind(account.id, await hashStremioSecret(secret), encrypted, new Date().toISOString(), NEW_LINK_MODE).run();
  // The link is always in this reply, even when the server can't keep a copy to show it again.
  return json({ ...(await linkStatus(env, request, account)), manifestUrl: manifestUrl(request, secret) });
});

// Changes how finished plays and ticks are marked. Items already listed keep their state.
route('PUT', '/account/stremio', async ({ request, env }) => {
  const { account } = await requireAuth(request, env);
  const body = await readJson(request);
  if (!STREMIO_MODES.includes(body.mode)) throw new ApiError(400, 'invalid_mode', 'Choose automatic, check only or always ask.');
  const changed = await env.DB.prepare('UPDATE stremio_links SET mode = ? WHERE account_id = ? RETURNING account_id').bind(body.mode, account.id).first();
  if (!changed) throw new ApiError(404, 'not_connected', 'Stremio isn\'t connected.');
  return json(await linkStatus(env, request, account));
});

route('DELETE', '/account/stremio', async ({ request, env }) => {
  const { account } = await requireAuth(request, env);
  await env.DB.prepare('DELETE FROM stremio_links WHERE account_id = ?').bind(account.id).run();
  return noContent();
});

// ---------- Player events ----------

const NOT_FOUND = () => new ApiError(404, 'not_found', 'There is nothing at this address.');

// The account a secret belongs to (an active one), or a 404, as for any unknown address.
async function accountForSecret(env, secret) {
  if (!SECRET_PATTERN.test(secret)) throw NOT_FOUND();
  const row = await env.DB.prepare(
    `SELECT l.account_id, l.last_event_at FROM stremio_links l JOIN accounts a ON a.id = l.account_id
      WHERE l.secret_hash = ? AND a.status = 'active'`
  ).bind(await hashStremioSecret(secret)).first();
  if (!row) throw NOT_FOUND();
  return row;
}

// 'player/series/tt0903747:2:5/action=stop&currentTime=1&duration=2.json' (already decoded by
// the router) -> its parts, or null for anything that isn't a player event about an IMDb title.
export function parsePlayerEvent(path) {
  const [resource, type, videoId, extraText, ...rest] = String(path).replace(/\.json$/, '').split('/');
  if (resource !== 'player' || rest.length || !['movie', 'series'].includes(type)) return null;
  const video = VIDEO_PATTERN.exec(videoId || '');
  if (!video || (type === 'series') !== Boolean(video[2])) return null;
  const extra = new URLSearchParams(extraText || '');
  const action = extra.get('action');
  if (!['start', 'pause', 'stop'].includes(action)) return null;
  const ms = name => {
    const value = Number(extra.get(name));
    return Number.isFinite(value) && value >= 0 ? Math.round(value) : 0;
  };
  return {
    type, videoId, imdbId: video[1],
    season: video[2] ? Number(video[2]) : null,
    episode: video[3] ? Number(video[3]) : null,
    action, position: ms('currentTime'), duration: ms('duration'),
  };
}

async function openPlay(env, accountId, videoId) {
  return env.DB.prepare("SELECT * FROM stremio_plays WHERE account_id = ? AND video_id = ? AND state = 'playing'")
    .bind(accountId, videoId).first();
}

// Applies one player event. Exported for the tests; `now` and `fetchImpl` stand in for the clock
// and TMDB there.
export async function handlePlayerEvent(env, accountId, event, { now = new Date(), fetchImpl = fetch } = {}) {
  const at = now.toISOString();
  let play = await openPlay(env, accountId, event.videoId);
  if (!play) {
    if (event.action !== 'start') return { ignored: true };
    await env.DB.prepare(
      `INSERT OR IGNORE INTO stremio_plays
         (account_id, video_id, media_type, imdb_id, season, episode, start_position, last_position, furthest_position, duration,
          started_at, last_event_at, last_write_at, state)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'playing')`
    ).bind(accountId, event.videoId, event.type, event.imdbId, event.season, event.episode, event.position, event.position,
      event.position, event.duration, at, at, at).run();
    return { opened: true };
  }

  const duration = event.duration > 0 ? event.duration : play.duration;
  const furthest = Math.max(play.furthest_position, event.position);
  if (event.action === 'stop') {
    return settlePlay(env, { ...play, last_position: event.position, furthest_position: furthest, duration, last_event_at: at }, { now, fetchImpl });
  }
  if (now.getTime() - Date.parse(play.last_write_at) < STREMIO_RULES.writeEveryMs) return { skipped: true };
  await env.DB.prepare(
    `UPDATE stremio_plays SET last_position = ?, furthest_position = MAX(furthest_position, ?), duration = ?, last_event_at = ?, last_write_at = ?
      WHERE id = ? AND state = 'playing'`
  ).bind(event.position, event.position, duration, at, at, play.id).run();
  return { updated: true };
}

// Ends a play at its last position: 90% or more is marked watched, less stays in progress.
async function settlePlay(env, play, { now, fetchImpl }) {
  const at = now.toISOString();
  const finished = play.duration > 0 && play.last_position / play.duration >= STREMIO_RULES.finishedAt;
  const claimed = await env.DB.prepare(
    `UPDATE stremio_plays SET last_position = ?, furthest_position = ?, duration = ?, last_event_at = ?, last_write_at = ?,
            state = ?, settled_at = ? WHERE id = ? AND state = 'playing' RETURNING id`
  ).bind(play.last_position, play.furthest_position, play.duration, play.last_event_at, at,
    finished ? 'finished' : 'in_progress', at, play.id).first();
  if (!claimed) return { settled: false };
  if (!finished) return { settled: true, state: 'in_progress' };
  return markPlay(env, { ...play, state: 'finished' }, { now, fetchImpl });
}

// ---------- Marking ----------

function change(kind, key, data, updatedAt) {
  return { kind, key, data: data ? JSON.stringify(data) : null, deleted: data ? 0 : 1, updatedAt };
}

const MAX_CHANGES_PER_WRITE = 200;

async function storeInPieces(env, accountId, changes) {
  for (let i = 0; i < changes.length; i += MAX_CHANGES_PER_WRITE) {
    await storeSyncChanges(env, accountId, changes.slice(i, i + MAX_CHANGES_PER_WRITE));
  }
}

// The records that mark a movie, or some episodes of a show, watched for the first time: the
// ones already watched are left alone, and the title leaves the Watchlist (the app's
// removeFromWatchlist). `episodes`: [[season, episode]] for a show. -> { changes, added }.
async function firstWatchChanges(env, accountId, { tv, tmdbId, episodes = [], summary = {}, watchedAt, at }) {
  const changes = [];
  if (tv) {
    const { results } = await env.DB.prepare(
      "SELECT record_key FROM sync_records WHERE account_id = ? AND kind = 'watched_episode' AND deleted = 0 AND record_key LIKE ?"
    ).bind(accountId, `${tmdbId}:%`).all();
    const watched = new Set(results.map(r => r.record_key));
    episodes.forEach(([season, episode]) => {
      const key = `${tmdbId}:${season}:${episode}`;
      if (watched.has(key)) return;
      watched.add(key);
      changes.push(change('watched_episode', key, { showId: tmdbId, seasonNumber: season, episodeNumber: episode, watchedAt }, at));
    });
  } else if (!(await liveSyncRecord(env, accountId, 'watched_movie', String(tmdbId)))) {
    changes.push(change('watched_movie', String(tmdbId), { tmdbId, watchedAt, ...summary }, at));
  }
  const added = changes.length;
  if (added) {
    const watchlistKey = `watchlist:${tv ? 'tv' : 'movie'}:${tmdbId}`;
    if (await liveSyncRecord(env, accountId, 'list_item', watchlistKey)) changes.push(change('list_item', watchlistKey, null, at));
  }
  return { changes, added };
}

// Writes what a finished play means for the account (a first watch, a rewatch, or nothing) and
// ends it. A play TMDB can't be asked about yet stays 'finished' for the next hourly run.
async function markPlay(env, play, { now, fetchImpl }) {
  const at = now.toISOString();
  const tv = play.media_type === 'series';
  let match;
  try {
    match = await imdbToTmdb(env, play.imdb_id, tv ? 'tv' : 'movie', { now, fetchImpl });
  } catch (error) {
    if (!(error instanceof TmdbLater)) throw error;
    if (now.getTime() - Date.parse(play.last_event_at) > STREMIO_LIMITS.giveUpAfterMs) return finishPlay(env, play, 'gave_up', at);
    return { settled: true, state: 'finished', waiting: error.message };
  }
  if (!match) return finishPlay(env, play, 'not_found', at);

  const tmdbId = Number(match.tmdbId);
  const startEarly = play.duration > 0 && play.start_position / play.duration < STREMIO_RULES.rewatchStartBefore;
  const what = {
    kind: 'play', tv, tmdbId, imdbId: play.imdb_id, episodes: tv ? [[play.season, play.episode]] : null,
    percent: play.duration > 0 ? Math.min(100, Math.round((play.last_position / play.duration) * 100)) : null,
    startEarly, watchedAt: play.last_event_at, summary: tv ? {} : pickSummary(match.data),
  };
  const { changes, result } = await watchChanges(env, play.account_id, what, at);
  if (result === 'already') return finishPlay(env, play, result, at);
  const mode = await accountMode(env, play.account_id);
  if (mode === 'ask') {
    await addItem(env, play.account_id, what, 'waiting', null, at);
    return finishPlay(env, play, 'asked', at);
  }
  await storeSyncChanges(env, play.account_id, changes);
  if (mode === 'check') await addItem(env, play.account_id, what, 'marked', writtenKeys(changes), at);
  return finishPlay(env, play, result, at);
}

// The records marking `what` watched would write now: a first watch, a rewatch (a play that
// started in the first 10% of something already watched; never a tick), or nothing ('already').
async function watchChanges(env, accountId, what, at) {
  const first = await firstWatchChanges(env, accountId, {
    tv: what.tv, tmdbId: what.tmdbId, episodes: what.episodes || [], summary: what.summary || {}, watchedAt: what.watchedAt, at,
  });
  if (first.added) return { changes: first.changes, result: 'watched', added: first.added };
  if (what.kind === 'play' && what.startEarly) {
    const [season, episode] = what.tv ? what.episodes[0] : [];
    return {
      changes: [change('rewatch', crypto.randomUUID(), what.tv
        ? { target: `tv:${what.tmdbId}:${season}:${episode}`, mediaType: 'tv', tmdbId: what.tmdbId, showId: what.tmdbId, seasonNumber: season, episodeNumber: episode, watchedAt: what.watchedAt }
        : { target: `movie:${what.tmdbId}`, mediaType: 'movie', tmdbId: what.tmdbId, watchedAt: what.watchedAt, ...(what.summary || {}) }, at)],
      result: 'rewatch',
      added: 1,
    };
  }
  return { changes: [], result: 'already', added: 0 };
}

// The watches a change list writes, which Mark unwatched may later remove (not the Watchlist removal).
function writtenKeys(changes) {
  return changes.filter(c => !c.deleted && ['watched_movie', 'watched_episode', 'rewatch'].includes(c.kind)).map(c => ({ kind: c.kind, key: c.key }));
}

async function accountMode(env, accountId) {
  const row = await env.DB.prepare('SELECT mode FROM stremio_links WHERE account_id = ?').bind(accountId).first();
  return row && STREMIO_MODES.includes(row.mode) ? row.mode : 'auto';
}

async function addItem(env, accountId, what, state, written, at) {
  await env.DB.prepare(
    `INSERT INTO stremio_items (account_id, kind, media_type, tmdb_id, imdb_id, episodes, percent, start_early, watched_at, state, written, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(accountId, what.kind, what.tv ? 'tv' : 'movie', what.tmdbId, what.imdbId, what.episodes ? JSON.stringify(what.episodes) : null,
    what.percent ?? null, what.startEarly ? 1 : 0, what.watchedAt, state, written ? JSON.stringify(written) : null, at).run();
}

// Only the display fields a watched record carries (stored title data may hold more).
function pickSummary(data = {}) {
  const { title, year, releaseDate, posterPath, voteAverage } = data || {};
  return { title: title || null, year: year || null, releaseDate: releaseDate || null, posterPath: posterPath || null, voteAverage: voteAverage ?? null };
}

async function finishPlay(env, play, result, at) {
  await env.DB.prepare("UPDATE stremio_plays SET state = 'done', result = ?, settled_at = ? WHERE id = ? AND state = 'finished'")
    .bind(result, at, play.id).run();
  return { settled: true, state: 'done', result };
}

// ---------- Library events (decided with the user) ----------
// - watched: ticked in Stremio. Episodes named in videoId are marked watched; a show ticked as a
//   whole (no videoId) marks every aired episode, as Stremio does; a movie is marked watched.
//   Nothing already watched changes, and a tick never adds a rewatch.
// - libraryAdd: the title goes on the account's "Stremio" list, made the first time it's needed
//   (a list already called that, whatever the case, is used).
// - unwatched, libraryRemove: nothing. Watchlog only ever adds; removing is done in the app.
// An event TMDB can't be asked about yet is kept (stremio_library_events) for the hourly job.

export const STREMIO_LIST_NAME = 'Stremio';

// 'library/series/tt0903747/action=watched&videoId=tt0903747:1:1,tt0903747:1:2.json' -> its
// parts, or null for anything that isn't a library event about an IMDb title.
export function parseLibraryEvent(path) {
  const [resource, type, id, extraText, ...rest] = String(path).replace(/\.json$/, '').split('/');
  if (resource !== 'library' || rest.length || !['movie', 'series'].includes(type) || !/^tt\d{1,10}$/.test(id || '')) return null;
  const extra = new URLSearchParams(extraText || '');
  const action = extra.get('action');
  if (!['watched', 'unwatched', 'libraryAdd', 'libraryRemove'].includes(action)) return null;
  const episodes = [];
  extra.getAll('videoId').flatMap(v => v.split(',')).forEach(videoId => {
    const video = VIDEO_PATTERN.exec(videoId.trim());
    if (video && video[1] === id && video[2]) episodes.push([Number(video[2]), Number(video[3])]);
  });
  return { type, imdbId: id, action, episodes };
}

async function stremioListSyncId(env, accountId, at) {
  const found = await env.DB.prepare(
    `SELECT record_key FROM sync_records WHERE account_id = ? AND kind = 'list' AND deleted = 0
        AND lower(json_extract(data, '$.name')) = lower(?) ORDER BY seq LIMIT 1`
  ).bind(accountId, STREMIO_LIST_NAME).first();
  if (found) return { syncId: found.record_key, changes: [] };
  const syncId = crypto.randomUUID();
  return { syncId, changes: [change('list', syncId, { name: STREMIO_LIST_NAME, createdAt: at }, at)] };
}

// Applies one library event. Throws TmdbLater when TMDB can't be asked now.
async function applyLibraryEvent(env, accountId, event, { now, fetchImpl, receivedAt }) {
  if (event.action !== 'watched' && event.action !== 'libraryAdd') return { result: 'ignored' };
  const at = now.toISOString();
  const tv = event.type === 'series';
  const mediaType = tv ? 'tv' : 'movie';
  const match = await imdbToTmdb(env, event.imdbId, mediaType, { now, fetchImpl });
  if (!match) return { result: 'not_found' };
  const tmdbId = Number(match.tmdbId);

  if (event.action === 'libraryAdd') {
    const list = await stremioListSyncId(env, accountId, at);
    const itemKey = `${list.syncId}:${mediaType}:${tmdbId}`;
    if (await liveSyncRecord(env, accountId, 'list_item', itemKey)) return { result: 'already' };
    await storeSyncChanges(env, accountId, [
      ...list.changes,
      change('list_item', itemKey, { list: list.syncId, mediaType, tmdbId, addedAt: receivedAt }, at),
    ]);
    return { result: 'listed' };
  }

  let episodes = event.episodes;
  if (tv && !episodes.length) {
    const details = await titleDetails(env, 'tv', tmdbId, { now, fetchImpl });
    episodes = airedEpisodes(details && details.data.aired).slice(0, STREMIO_LIMITS.episodesPerTick);
  }
  const what = { kind: 'tick', tv, tmdbId, imdbId: event.imdbId, episodes: tv ? episodes : null, watchedAt: receivedAt, summary: tv ? {} : pickSummary(match.data) };
  const { changes, added } = await watchChanges(env, accountId, what, at);
  if (!added) return { result: 'already', added: 0 };
  const mode = await accountMode(env, accountId);
  // The item lists only what wasn't watched yet.
  const listed = { ...what, episodes: tv ? changes.filter(c => c.kind === 'watched_episode').map(c => c.key.split(':').slice(1).map(Number)) : null };
  if (mode === 'ask') {
    await addItem(env, accountId, listed, 'waiting', null, at);
    return { result: 'asked', added };
  }
  await storeInPieces(env, accountId, changes);
  if (mode === 'check') await addItem(env, accountId, listed, 'marked', writtenKeys(changes), at);
  return { result: 'watched', added };
}

// Applies a library event, or keeps it for the hourly job when TMDB can't be asked yet.
export async function handleLibraryEvent(env, accountId, event, { now = new Date(), fetchImpl = fetch } = {}) {
  try {
    return await applyLibraryEvent(env, accountId, event, { now, fetchImpl, receivedAt: now.toISOString() });
  } catch (error) {
    if (!(error instanceof TmdbLater)) throw error;
    await env.DB.prepare(
      'INSERT INTO stremio_library_events (account_id, media_type, imdb_id, action, video_ids, received_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).bind(accountId, event.type, event.imdbId, event.action,
      event.episodes.length ? event.episodes.map(([s, e]) => `${s}:${e}`).join(',') : null, now.toISOString()).run();
    return { result: 'waiting' };
  }
}

// ---------- Home's "From Stremio" items (Check only, Always ask) ----------

function itemJson(row) {
  const data = row.data ? JSON.parse(row.data) : {};
  const episodes = row.episodes ? JSON.parse(row.episodes) : null;
  return {
    id: row.id,
    kind: row.kind,
    state: row.state,
    mediaType: row.media_type,
    tmdbId: row.tmdb_id,
    title: data.title || null,
    posterPath: data.posterPath || null,
    year: data.year || null,
    episodes: episodes ? episodes.length : null,
    firstEpisode: episodes && episodes.length ? episodes[0] : null,
    lastEpisode: episodes && episodes.length ? episodes[episodes.length - 1] : null,
    percent: row.percent,
    watchedAt: row.watched_at,
  };
}

const itemsSince = now => new Date(now.getTime() - STREMIO_ITEMS_DAYS * 24 * 60 * 60 * 1000).toISOString();

route('GET', '/account/stremio/items', async ({ request, env }) => {
  const { account } = await requireAuth(request, env);
  const { results } = await env.DB.prepare(
    `SELECT i.*, t.data FROM stremio_items i LEFT JOIN imdb_tmdb t ON t.imdb_id = i.imdb_id
      WHERE i.account_id = ? AND i.state IN ('waiting', 'marked') AND i.created_at >= ?
      ORDER BY i.created_at DESC, i.id DESC LIMIT 50`
  ).bind(account.id, itemsSince(new Date())).all();
  return json({ mode: await accountMode(env, account.id), items: results.map(itemJson) });
});

// action: 'mark' (an Always ask item: write it now), 'undo' (a Check only item: remove only the
// watches it wrote) or 'dismiss' (Remove: just clear it from the list).
route('POST', '/account/stremio/items/:id', async ({ request, env, params }) => {
  const { account } = await requireAuth(request, env);
  const body = await readJson(request);
  const now = new Date();
  const at = now.toISOString();
  const item = await env.DB.prepare(
    "SELECT * FROM stremio_items WHERE id = ? AND account_id = ? AND state IN ('waiting', 'marked') AND created_at >= ?"
  ).bind(Number(params.id), account.id, itemsSince(now)).first();
  if (!item) throw new ApiError(404, 'not_found', 'That is no longer waiting.');
  const action = body.action;
  if (!(action === 'dismiss' || (action === 'mark' && item.state === 'waiting') || (action === 'undo' && item.state === 'marked'))) {
    throw new ApiError(400, 'invalid_action', 'That can\'t be done to this item.');
  }
  // Claimed first, so two taps (or two devices) can't apply it twice.
  const claimed = await env.DB.prepare("UPDATE stremio_items SET state = 'done', answered_at = ? WHERE id = ? AND state = ? RETURNING id")
    .bind(at, item.id, item.state).first();
  if (!claimed) throw new ApiError(404, 'not_found', 'That is no longer waiting.');
  let result = 'dismissed';
  if (action === 'mark') {
    const stored = await env.DB.prepare('SELECT data FROM imdb_tmdb WHERE imdb_id = ?').bind(item.imdb_id).first();
    const what = {
      kind: item.kind, tv: item.media_type === 'tv', tmdbId: item.tmdb_id, imdbId: item.imdb_id,
      episodes: item.episodes ? JSON.parse(item.episodes) : null, startEarly: Boolean(item.start_early), watchedAt: item.watched_at,
      summary: item.media_type === 'tv' ? {} : pickSummary(stored && stored.data ? JSON.parse(stored.data) : {}),
    };
    const { changes, result: marked } = await watchChanges(env, account.id, what, at);
    await storeInPieces(env, account.id, changes);
    result = marked;
  } else if (action === 'undo') {
    const changes = [];
    for (const { kind, key } of JSON.parse(item.written || '[]')) {
      const row = await env.DB.prepare('SELECT updated_at FROM sync_records WHERE account_id = ? AND kind = ? AND record_key = ? AND deleted = 0')
        .bind(account.id, kind, key).first();
      if (!row) continue;
      // Newest wins in sync: the removal is dated after the record, so it always takes effect.
      const when = new Date(Math.max(now.getTime(), Date.parse(row.updated_at) + 1)).toISOString();
      changes.push(change(kind, key, null, when));
    }
    await storeInPieces(env, account.id, changes);
    result = 'unwatched';
  }
  return json({ result });
});

// ---------- The routes Stremio calls ----------

export async function stremioManifest(env, request, accountId) {
  return {
    id: 'com.watchlogtracker.stremio',
    version: '1.1.0',
    name: 'Watchlog',
    description: 'Marks what you watch in Stremio as watched in Watchlog, and shows your Watchlog lists in Stremio.',
    logo: `${new URL(request.url).origin}/images/icon-192.png`,
    resources: ['catalog', 'player', 'library'],
    types: ['movie', 'series'],
    idPrefixes: ['tt'],
    catalogs: await manifestCatalogs(env, accountId),
    behaviorHints: { configurable: false },
  };
}

route('GET', '/stremio/:secret/manifest.json', async ({ request, env, params }) => {
  const link = await accountForSecret(env, params.secret);
  return json(await stremioManifest(env, request, link.account_id));
});

route('GET', '/stremio/:secret/*', async ({ request, env, params }) => {
  const link = await accountForSecret(env, params.secret);
  const now = new Date();
  const resource = String(params.path).split('/')[0];
  if (!['player', 'library', 'catalog'].includes(resource)) throw NOT_FOUND();
  await rateLimit(env, `stremio:account:${link.account_id}`, STREMIO_LIMITS.eventsPerDay, DAY_SECONDS, now);
  if (resource === 'catalog') {
    const catalog = parseCatalogPath(params.path);
    if (!catalog) throw NOT_FOUND();
    return json({ metas: await catalogMetas(env, link.account_id, catalog, { now }), cacheMaxAge: CATALOG_CACHE_SECONDS });
  }
  if (!link.last_event_at || now.getTime() - Date.parse(link.last_event_at) >= LINK_TOUCH_EVERY_MS) {
    await env.DB.prepare('UPDATE stremio_links SET last_event_at = ? WHERE account_id = ?').bind(now.toISOString(), link.account_id).run();
  }
  if (resource === 'player') {
    const event = parsePlayerEvent(params.path);
    if (event) await handlePlayerEvent(env, link.account_id, event, { now });
  } else {
    const event = parseLibraryEvent(params.path);
    if (event) await handleLibraryEvent(env, link.account_id, event, { now });
  }
  return json({});
});

// ---------- The hourly job (index.js) ----------

// Judges plays that went quiet without a stop, marks finished plays and library events TMDB
// couldn't be asked about before. Bounded per run, like notifications.js, for the free plan's limits.
export async function runStremioJobs(env, { now = new Date(), fetchImpl = fetch } = {}) {
  const quietBefore = new Date(now.getTime() - STREMIO_RULES.quietMs).toISOString();
  const { results: quiet } = await env.DB.prepare(
    "SELECT * FROM stremio_plays WHERE state = 'playing' AND last_event_at < ? ORDER BY last_event_at LIMIT ?"
  ).bind(quietBefore, STREMIO_LIMITS.settlePerRun).all();
  let settled = 0;
  let lookups = 0;
  for (const play of quiet) {
    if (lookups >= STREMIO_LIMITS.lookupsPerRun) break;
    const outcome = await settlePlay(env, play, { now, fetchImpl });
    if (outcome.settled) settled++;
    if (outcome.result || outcome.waiting) lookups++;
  }
  const { results: waiting } = await env.DB.prepare(
    "SELECT * FROM stremio_plays WHERE state = 'finished' ORDER BY last_event_at LIMIT ?"
  ).bind(Math.max(0, STREMIO_LIMITS.lookupsPerRun - lookups)).all();
  let marked = 0;
  for (const play of waiting) {
    lookups++;
    const outcome = await markPlay(env, play, { now, fetchImpl });
    if (outcome.result) marked++;
  }

  const giveUpBefore = new Date(now.getTime() - STREMIO_LIMITS.giveUpAfterMs).toISOString();
  await env.DB.prepare('DELETE FROM stremio_library_events WHERE received_at < ?').bind(giveUpBefore).run();
  const { results: kept } = await env.DB.prepare('SELECT * FROM stremio_library_events ORDER BY id LIMIT ?')
    .bind(Math.max(0, STREMIO_LIMITS.lookupsPerRun - lookups)).all();
  let library = 0;
  for (const row of kept) {
    const event = {
      type: row.media_type, imdbId: row.imdb_id, action: row.action,
      episodes: row.video_ids ? row.video_ids.split(',').map(pair => pair.split(':').map(Number)) : [],
    };
    try {
      await applyLibraryEvent(env, row.account_id, event, { now, fetchImpl, receivedAt: row.received_at });
    } catch (error) {
      if (error instanceof TmdbLater) break;
      throw error;
    }
    await env.DB.prepare('DELETE FROM stremio_library_events WHERE id = ?').bind(row.id).run();
    library++;
  }
  return { quiet: quiet.length, settled, retried: waiting.length, marked, library };
}
