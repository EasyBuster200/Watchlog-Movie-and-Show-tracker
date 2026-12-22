// Fetch shim: intercepts every `fetch('/api/...')` call the app already makes and serves it
// locally instead of a server, so the ~49 existing call sites across the app need zero changes.
// Must be the FIRST script tag on every page (before profiles.js/auth.js), so the patch is
// installed before any page-load-time fetch fires.
//
// Fully local now — every route below (lists/watched/favorites/stats/recommendations)
// is handled here against the active profile's IndexedDB, plus the TMDB passthrough
// (`/api/tmdb/*`). An offline profile calls TMDB directly using its own locally-stored API key
// (TMDB sends `access-control-allow-origin: *`, so this works from a browser/WebView with no
// server in between); a signed-in online profile goes through the Watchlog server's TMDB proxy
// instead, which uses the owner's token (tmdbAccess below). See route()/matchPath() below for
// the full list of handled paths.

const TMDB_BASE_URL = 'https://api.themoviedb.org/3';
const originalFetch = window.fetch.bind(window);

function jsonErrorResponse(message, status) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

// Caps how many TMDB requests are in flight across the whole app at once. Several routes below
// (watched/favorites/lists/stats/recommendations) enrich a whole batch of items in parallel -
// one TMDB request per item, sometimes two (a show's own details plus a season's episode list,
// per show, for the "new episodes" check) - and some of those batches are themselves fired in
// parallel with each other (profile.js's refreshAll loads all four Profile sections at once).
// That adds up to dozens of simultaneous requests from a single page load, which on a phone's
// real network is slow enough to look stuck, and/or trips TMDB's abuse-rate limiting. Routing
// every TMDB call (both this passthrough and fetchLocalTmdb below) through one shared queue
// caps actual network concurrency without any of those call sites needing to know about each
// other - they can still fire off as many Promise.all'd calls as they want, this just serializes
// how many are actually in flight at once.
const TMDB_MAX_CONCURRENT = 20;
const TMDB_TIMEOUT_MS = 10000;

let tmdbActiveCount = 0;
const tmdbQueue = [];

function runTmdbQueue() {
  while (tmdbActiveCount < TMDB_MAX_CONCURRENT && tmdbQueue.length > 0) {
    const job = tmdbQueue.shift();
    tmdbActiveCount++;
    job().finally(() => {
      tmdbActiveCount--;
      runTmdbQueue();
    });
  }
}

function queueTmdbRequest(job) {
  return new Promise(resolve => {
    tmdbQueue.push(() => job().then(resolve));
    runTmdbQueue();
  });
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function tmdbFetchWithTimeout(url, headers) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TMDB_TIMEOUT_MS);
  try {
    return await originalFetch(url, { headers, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

// TMDB's `adult` flag (on movie/tv objects specifically) marks actual pornographic content,
// not just mature-rated mainstream movies/shows (an R-rated horror film is never adult:true) -
// so filtering on it removes the former without touching the latter. Applied to the top-level
// `results` array (search/discover/trending/upcoming/recommendations) and a collection's
// `parts` array, both always movie/tv objects. `cast`/`crew` arrays appear in two different
// shapes depending on the request - a movie/show's own credits (person objects, no media_type,
// whose own `adult` field means something entirely different - their known-for work, not this
// request's content) versus a person's combined_credits (movie/tv objects, each with a real
// media_type and a real adult flag for that title). Filtering only entries that actually carry
// media_type distinguishes the two without needing to know which endpoint this came from.
function stripAdultItems(data) {
  if (data && Array.isArray(data.results)) {
    data.results = data.results.filter(item => !(item && item.adult));
  }
  if (data && Array.isArray(data.parts)) {
    data.parts = data.parts.filter(item => !(item && item.adult));
  }
  if (data && Array.isArray(data.cast)) {
    data.cast = data.cast.filter(item => !(item && item.media_type && item.adult));
  }
  if (data && Array.isArray(data.crew)) {
    data.crew = data.crew.filter(item => !(item && item.media_type && item.adult));
  }
  return data;
}

// Settings > Language: TMDB returns titles, overviews and episode names in the profile's
// language. Pages ask for language=en-US (or nothing); for any other language this replaces it.
// Trailers are kept findable: videos come in that language, English, or none. English profiles
// get the path back unchanged.
function localizeTmdbPath(pathWithQuery, profile = getActiveProfile()) {
  const language = profileLanguage(profile);
  if (language === DEFAULT_TMDB_LANGUAGE) return pathWithQuery;
  const [path, query = ''] = pathWithQuery.split('?');
  const params = new URLSearchParams(query);
  params.set('language', language);
  if ((params.get('append_to_response') || '').includes('videos') || /\/videos$/.test(path)) {
    params.set('include_video_language', `${language.split('-')[0]},en,null`);
  }
  return `${path}?${params.toString()}`;
}

// Where a profile's TMDB requests go. An online profile that's signed in uses the Watchlog
// server's proxy (/v1/tmdb, the owner's TMDB token; serverApi.js gives the address), unless the
// owner made it use its own token (account.tmdbMode 'own', serverApi.js); an offline profile,
// or an own-token account, calls TMDB directly with its token. Both take the same
// `Authorization: Bearer` header. Null when the profile has neither.
function tmdbAccess(profile) {
  if (!profile) return null;
  const ownToken = Boolean(profile.account && profile.account.tmdbMode === 'own');
  if (profile.account && profile.account.sessionToken && !ownToken && typeof serverBaseUrl === 'function') {
    return { base: `${serverBaseUrl()}/v1/tmdb`, token: profile.account.sessionToken, viaServer: true };
  }
  if (profile.tmdbApiKey) return { base: TMDB_BASE_URL, token: profile.tmdbApiKey, viaServer: false };
  return null;
}

// The proxy said this device is signed out: forget the session, so Settings and the profile
// picker offer to sign in again (serverApi.js's accountRequest does the same).
// A 403 means the owner switched this account to its own TMDB token (server/src/routes/tmdb.js):
// the next page load asks for it (auth.js).
function noteProxySignedOut(profile, response) {
  if ((response.status !== 401 && response.status !== 403) || typeof updateProfile !== 'function') return;
  const current = getProfiles().find(p => p.id === profile.id);
  if (!current || !current.account) return;
  if (response.status === 401) updateProfile(profile.id, { account: { ...current.account, sessionToken: null } });
  else updateProfile(profile.id, { account: { ...current.account, tmdbMode: 'own' } });
}

async function handleTmdbPassthrough(pathname, search) {
  const profile = getActiveProfile();
  const access = tmdbAccess(profile);
  if (!access) {
    return jsonErrorResponse('No TMDB API key configured for this profile', 401);
  }

  const tmdbPath = pathname.slice('/api/tmdb'.length);
  const url = `${access.base}${localizeTmdbPath(`${tmdbPath}${search}`, profile)}`;

  return queueTmdbRequest(async () => {
    try {
      const response = await tmdbFetchWithTimeout(url, {
        accept: 'application/json',
        Authorization: `Bearer ${access.token}`,
      });
      if (access.viaServer) noteProxySignedOut(profile, response);
      if (!response.ok) return response;
      return jsonResponse(stripAdultItems(await response.json()), response.status);
    } catch (error) {
      return jsonErrorResponse('Failed to reach TMDB', 502);
    }
  });
}

// --- Local data routes (lists/watched/favorites/stats/recommendations) ---
// A tiny router: register (method, pattern, handler), match by segment count + literal parts,
// ':name' segments become params. If nothing matches, the caller falls through to the real
// network fetch — that's how routes not ported yet keep working against the old server.

class NoActiveProfileError extends Error {}

const routes = [];

function route(method, pattern, handler) {
  routes.push({ method, pattern, handler });
}

function matchPath(pattern, pathname) {
  const patternParts = pattern.split('/').filter(Boolean);
  const pathParts = pathname.split('/').filter(Boolean);
  if (patternParts.length !== pathParts.length) return null;
  const params = {};
  for (let i = 0; i < patternParts.length; i++) {
    const part = patternParts[i];
    if (part.startsWith(':')) {
      params[part.slice(1)] = decodeURIComponent(pathParts[i]);
    } else if (part !== pathParts[i]) {
      return null;
    }
  }
  return params;
}

async function dispatchLocalApi(method, pathname, searchParams, getBody) {
  for (const r of routes) {
    if (r.method !== method) continue;
    const params = matchPath(r.pattern, pathname);
    if (!params) continue;
    try {
      return { handled: true, response: await r.handler(params, searchParams, getBody) };
    } catch (error) {
      if (error instanceof NoActiveProfileError) {
        return { handled: true, response: jsonErrorResponse('Not authenticated', 401) };
      }
      console.error('Local API handler error:', error);
      return { handled: true, response: jsonErrorResponse('Internal error', 500) };
    }
  }
  return { handled: false };
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

let dbPromise = null;

async function getDb() {
  const profile = getActiveProfile();
  if (!profile) throw new NoActiveProfileError('No active profile');
  if (!dbPromise) dbPromise = openProfileDb(profile.id);
  return dbPromise;
}

const TMDB_MAX_RETRIES = 2;

// A movie/show's core details (runtime, episode count, poster, title...) barely ever change,
// but they were being re-fetched from TMDB on every single page load that needed them - often
// several times over for the *same* item within one Profile load alone (e.g. /api/stats needs
// a watched movie's runtime, /api/watched/movies/details needs that same movie's title/poster,
// each hitting /movie/{id} separately). Caching /movie/{id} and /tv/{id} responses in IndexedDB
// (the 'tmdb_cache' store - see localDb.js) turns every repeat lookup, across routes and across
// page loads, into an instant local read instead of a network round trip. Deliberately NOT
// applied to sub-resources like /tv/{id}/season/{n} (used for new-episode detection, which
// needs to stay fresh) or one-off calls like /search or /discover.
const TMDB_DETAIL_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
// Also covers a title's cast lists (/credits, /aggregate_credits), which the Stats page's top
// actors need one of per watched title and which change just as rarely.
const TMDB_DETAIL_PATH_RE = /^\/(movie|tv)\/(\d+)(\/credits|\/aggregate_credits)?$/;

// A cached show's `next_episode_to_air` goes stale the moment that episode airs - kept for the
// full TTL, Airing Soon and the new-episode notifications (notifications.js) would keep showing
// an already-aired episode and miss the one after it. So a show whose "next" episode is now in
// the past counts as expired regardless of age (one refetch per aired episode).
function isTmdbDetailCacheEntryFresh(entry, now = new Date()) {
  if (!entry || now.getTime() - entry.fetchedAt >= TMDB_DETAIL_CACHE_TTL_MS) return false;
  const next = entry.data && entry.data.next_episode_to_air;
  if (next && next.air_date && next.air_date < localDateString(now)) return false;
  return true;
}

// The tmdb_cache key for a detail path, or null when the path isn't cached. Cached per
// language, so switching language doesn't keep serving the old one's titles.
function tmdbDetailCacheKey(tmdbPath, profile) {
  const detailMatch = tmdbPath.match(TMDB_DETAIL_PATH_RE);
  if (!detailMatch) return null;
  const language = profileLanguage(profile);
  const languageSuffix = language === DEFAULT_TMDB_LANGUAGE ? '' : `@${language}`;
  return `${detailMatch[1]}:${detailMatch[2]}${detailMatch[3] || ''}${languageSuffix}`;
}

async function readTmdbDetailCacheEntry(cacheKey) {
  try {
    return (await dbGet(await getDb(), 'tmdb_cache', cacheKey)) || null;
  } catch (error) {
    return null;
  }
}

async function readTmdbDetailCache(cacheKey) {
  const entry = await readTmdbDetailCacheEntry(cacheKey);
  return isTmdbDetailCacheEntryFresh(entry) ? entry.data : null;
}

// A title's cast list, cut down to what Stats' top actors reads (the top-billed cast's id, name,
// photo and billing): a show's /aggregate_credits can be hundreds of KB, read back on every visit.
function topBilledCredits(data) {
  const cast = ((data && data.cast) || [])
    .filter(person => (person.order ?? Infinity) < STATS_ACTOR_BILLING_CUTOFF)
    .map(person => ({ id: person.id, name: person.name, profile_path: person.profile_path || null, order: person.order }));
  return { id: data && data.id, cast };
}

// The Stats routes (decided with the user): a title's runtime, genres and top cast barely change,
// so they use a saved answer however old it is, and only titles never looked up before wait for
// TMDB. Otherwise every saved title expires 7 days after it was saved - for most people the same
// day, as they were saved on the first visit - and a running show whenever an episode airs, so
// Stats sometimes asked TMDB about the whole history at once. An old answer is refreshed in the
// background after the page has what it needs, at most STATS_REFRESHES_PER_PAGE per page load.
// Other pages (Airing Soon, notifications, the detail page) keep the strict freshness rule.
const STATS_REFRESHES_PER_PAGE = 30;
let statsRefreshDelayMs = 3000; // tests shorten it
let statsRefreshesLeft = STATS_REFRESHES_PER_PAGE;
const statsRefreshQueued = new Set();

async function fetchLocalTmdbForStats(tmdbPath) {
  const cacheKey = tmdbDetailCacheKey(tmdbPath, getActiveProfile());
  const entry = cacheKey ? await readTmdbDetailCacheEntry(cacheKey) : null;
  if (!entry || !entry.data) return fetchLocalTmdb(tmdbPath);
  if (!isTmdbDetailCacheEntryFresh(entry) && statsRefreshesLeft > 0 && !statsRefreshQueued.has(tmdbPath)) {
    statsRefreshesLeft--;
    statsRefreshQueued.add(tmdbPath);
    setTimeout(() => fetchLocalTmdb(tmdbPath).catch(() => null), statsRefreshDelayMs);
  }
  return entry.data;
}

// Fire-and-forget - a cache write failing (e.g. a full-ish IndexedDB) shouldn't break the
// request that triggered it, which already has its data either way.
function writeTmdbDetailCache(cacheKey, data) {
  getDb()
    .then(db => dbPut(db, 'tmdb_cache', { key: cacheKey, data, fetchedAt: Date.now() }))
    .catch(() => {});
}

// Two routes can both want the exact same not-yet-cached path at the same moment (e.g.
// /api/stats and /api/watched/movies/details both need a just-watched movie's /movie/{id} the
// first time it's ever seen, before writeTmdbDetailCache has had a chance to persist it) -
// without this, both would independently miss the cache and fire their own network request.
// Sharing the in-flight promise instead means only the first caller actually hits the network;
// everyone else asking for the same path while it's still pending gets the same result.
const inFlightTmdbRequests = new Map();

function fetchLocalTmdb(tmdbPath) {
  if (inFlightTmdbRequests.has(tmdbPath)) return inFlightTmdbRequests.get(tmdbPath);
  const promise = fetchLocalTmdbUncached(tmdbPath).finally(() => inFlightTmdbRequests.delete(tmdbPath));
  inFlightTmdbRequests.set(tmdbPath, promise);
  return promise;
}

// Mirrors server/tmdbClient.js's fetchTmdb — a direct TMDB call using the active profile's own
// key instead of a server-side token. Returns null on any failure, same as the server version.
// Retries transient failures (rate-limited, server error, timeout) a couple of times before
// giving up - this is specifically what enriched item summaries (fetchLocalMediaSummary below)
// fall back to a blank "Unknown" card for, so a request that would've succeeded on a second try
// no longer permanently loses that item's poster/title/rating.
async function fetchLocalTmdbUncached(tmdbPath) {
  const profile = getActiveProfile();
  const access = tmdbAccess(profile);
  if (!access) return null;

  const cacheKey = tmdbDetailCacheKey(tmdbPath, profile);
  const isCredits = /\/(credits|aggregate_credits)$/.test(tmdbPath);
  if (cacheKey) {
    const cached = await readTmdbDetailCache(cacheKey);
    if (cached) return cached;
  }

  const result = await queueTmdbRequest(async () => {
    const url = `${access.base}${localizeTmdbPath(tmdbPath, profile)}`;
    const headers = { accept: 'application/json', Authorization: `Bearer ${access.token}` };
    for (let attempt = 0; attempt <= TMDB_MAX_RETRIES; attempt++) {
      const isLastAttempt = attempt === TMDB_MAX_RETRIES;
      try {
        const response = await tmdbFetchWithTimeout(url, headers);
        if (access.viaServer) noteProxySignedOut(profile, response);
        if (response.ok) return stripAdultItems(await response.json());
        // 429 (rate-limited) and 5xx are worth retrying; 404/401/etc are not.
        if (isLastAttempt || (response.status !== 429 && response.status < 500)) return null;
      } catch (error) {
        if (isLastAttempt) return null;
      }
      await sleep(400 * (attempt + 1));
    }
    return null;
  });

  const stored = isCredits && result ? topBilledCredits(result) : result;
  if (cacheKey && stored) writeTmdbDetailCache(cacheKey, stored);
  return stored;
}

// Shared by fetchLocalMediaSummary and any route that already has the raw TMDB object for
// other reasons (e.g. /api/watched/shows needs the full show for its episode count) - fetching
// it twice, once here and once for the summary, would double the request count for no reason.
function summaryFromTmdbData(tmdbId, mediaType, data) {
  if (!data) return unknownStandardItem(tmdbId, mediaType);
  return { ...toStandardItem(data, mediaType), tmdbId };
}

// Mirrors server/tmdbClient.js's fetchMediaSummary — same "standard item shape" contract.
async function fetchLocalMediaSummary(tmdbId, mediaType) {
  const data = await fetchLocalTmdb(`/${mediaType}/${tmdbId}`);
  return summaryFromTmdbData(tmdbId, mediaType, data);
}

// Reads a watched_movies/favorites row's own denormalized display fields if it has them
// (the common case now - written at POST time via standardItem.js's pickSummaryFields), with
// no TMDB call at all. Rows written
// before this existed (or by an import feature since removed, which had no summary data at
// that point), fall back to a live fetch and get backfilled so every later read is instant
// too. A failed fetch's "Unknown" placeholder is deliberately NOT persisted, so it stays
// retryable next time instead of getting stuck that way permanently.
async function summaryFromRowOrFetch(db, storeName, row, mediaType) {
  if (row.title !== undefined) {
    return { tmdbId: row.tmdbId, mediaType, ...pickSummaryFields(row) };
  }

  const data = await fetchLocalTmdb(`/${mediaType}/${row.tmdbId}`);
  const summary = summaryFromTmdbData(row.tmdbId, mediaType, data);
  if (data) {
    await dbPut(db, storeName, { ...row, ...pickSummaryFields(summary) });
  }
  return summary;
}

// Mirrors server/newEpisodes.js's computeNewEpisodeSeasons exactly, minus the SQL-row shape
// (watchedRows here are {seasonNumber, episodeNumber} objects, not season_number/episode_number).
async function computeNewEpisodeSeasons({ tmdbId, watchedRows, lastWatchedAt, show }) {
  if (!lastWatchedAt || watchedRows.length === 0) {
    return { hasNewEpisodes: false, newSeasonNumbers: [] };
  }

  const watchedSet = new Set(watchedRows.map(r => `${r.seasonNumber}:${r.episodeNumber}`));
  const maxWatchedSeason = Math.max(...watchedRows.map(r => r.seasonNumber));
  const candidateSeasons = (show.seasons || []).filter(
    s => s.season_number > 0 && s.season_number >= maxWatchedSeason
  );

  const seasonData = await Promise.all(
    candidateSeasons.map(s => fetchLocalTmdb(`/tv/${tmdbId}/season/${s.season_number}`))
  );

  const now = new Date();
  const lastWatched = new Date(lastWatchedAt);
  const newSeasonNumbers = [];

  candidateSeasons.forEach((s, i) => {
    const episodes = (seasonData[i] && seasonData[i].episodes) || [];
    const hasNew = episodes.some(ep =>
      !isUnreleased(ep.air_date, now) &&
      new Date(ep.air_date) > lastWatched &&
      !watchedSet.has(`${s.season_number}:${ep.episode_number}`)
    );
    if (hasNew) newSeasonNumbers.push(s.season_number);
  });

  return { hasNewEpisodes: newSeasonNumbers.length > 0, newSeasonNumbers };
}

// One entry per show with its watched-episode count (first watches) and its episodes' rewatches,
// most recently active first (a rewatch counts). `lastWatchedAt` is the newest first watch (the
// "New" episode check compares air dates with it); `lastActivityAt` includes rewatches.
async function groupWatchedShows(db) {
  const [episodes, rewatches] = await Promise.all([dbGetAll(db, 'watched_episodes'), dbGetAll(db, 'rewatches')]);
  const byShow = new Map();
  episodes.forEach(ep => {
    const entry = byShow.get(ep.showId) || { showId: ep.showId, watchedCount: 0, lastWatchedAt: null, lastActivityAt: null, rows: [], rewatchRows: [] };
    entry.watchedCount += 1;
    entry.rows.push(ep);
    if (!entry.lastWatchedAt || ep.watchedAt > entry.lastWatchedAt) entry.lastWatchedAt = ep.watchedAt;
    byShow.set(ep.showId, entry);
  });
  rewatches.filter(r => r.mediaType === 'tv').forEach(r => {
    const entry = byShow.get(r.tmdbId);
    if (entry) entry.rewatchRows.push(r);
  });
  byShow.forEach(entry => {
    entry.lastActivityAt = [entry.lastWatchedAt, ...entry.rewatchRows.map(r => r.watchedAt)].filter(Boolean).sort().pop() || null;
  });
  return [...byShow.values()].sort((a, b) => (b.lastActivityAt || '').localeCompare(a.lastActivityAt || ''));
}

function toListDto(list, itemCount) {
  return { id: list.id, name: list.name, is_default: list.isDefault ? 1 : 0, item_count: itemCount };
}

async function findList(db, listId) {
  return dbGet(db, 'lists', Number(listId));
}

// Watched titles never stay on the Watchlist (decided with the user): a movie leaves it when
// it's marked watched, a show when any of its episodes is, and neither can be added back.
// Custom lists aren't affected. localDb.js's pruneWatchedFromWatchlist sweeps older data.
async function isTitleWatched(db, tmdbId, mediaType) {
  if (mediaType === 'movie') return !!(await dbGet(db, 'watched_movies', Number(tmdbId)));
  return (await dbGetAllByIndex(db, 'watched_episodes', 'showId', Number(tmdbId))).length > 0;
}

async function removeFromWatchlist(db, tmdbId, mediaType) {
  const watchlist = (await dbGetAll(db, 'lists')).find(l => l.isDefault);
  if (!watchlist) return;
  const items = await dbGetAllByIndex(db, 'list_items', 'listId', watchlist.id);
  const match = items.find(i => i.tmdbId === Number(tmdbId) && i.mediaType === mediaType);
  if (!match) return;
  await dbDelete(db, 'list_items', match.id);
  await recordSyncChanges(db, [syncTombstone('list_item', listItemSyncKey(watchlist.syncId, mediaType, Number(tmdbId)))]);
}

// ---------- Rewatches (decided with the user) ----------
// Watching a movie or an episode again: the first watch stays in watched_movies /
// watched_episodes, and each later one is its own row in `rewatches` (localDb.js v6), synced as
// its own record (kind 'rewatch'), so two devices adding rewatches both keep theirs. A watch
// count is the first watch plus its rewatches. Rewatches whose first watch is gone (removed on
// another device) don't count anywhere. A rewatch is always dated now. "Mark unwatched" removes
// only the latest watch.

function rewatchTarget(mediaType, tmdbId, seasonNumber, episodeNumber) {
  return mediaType === 'movie' ? `movie:${Number(tmdbId)}` : `tv:${Number(tmdbId)}:${Number(seasonNumber)}:${Number(episodeNumber)}`;
}

function rewatchesOf(db, target) {
  return dbGetAllByIndex(db, 'rewatches', 'target', target);
}

const newestWatchFirst = (a, b) => (b.watchedAt || '').localeCompare(a.watchedAt || '');

async function addRewatch(db, fields) {
  const row = {
    id: newSyncId(),
    target: rewatchTarget(fields.mediaType, fields.tmdbId, fields.seasonNumber, fields.episodeNumber),
    watchedAt: new Date().toISOString(),
    ...fields,
  };
  await dbPut(db, 'rewatches', row);
  await recordSyncChanges(db, [syncRecordForRewatch(row)]);
  return row;
}

async function deleteRewatch(db, row) {
  await dbDelete(db, 'rewatches', row.id);
  await recordSyncChanges(db, [syncTombstone('rewatch', row.id)]);
}

// target -> number of rewatches, counting only targets in `firstTargets` (a Set).
function countRewatches(rows, firstTargets) {
  const counts = new Map();
  rows.forEach(r => { if (firstTargets.has(r.target)) counts.set(r.target, (counts.get(r.target) || 0) + 1); });
  return counts;
}

async function movieWatchCount(db, tmdbId) {
  if (!(await dbGet(db, 'watched_movies', Number(tmdbId)))) return 0;
  return 1 + (await rewatchesOf(db, rewatchTarget('movie', tmdbId))).length;
}

async function episodeWatchCount(db, key, target) {
  if (!(await dbGet(db, 'watched_episodes', key))) return 0;
  return 1 + (await rewatchesOf(db, target)).length;
}

route('GET', '/api/lists', async () => {
  const db = await getDb();
  const [lists, items] = await Promise.all([dbGetAll(db, 'lists'), dbGetAll(db, 'list_items')]);
  const counts = new Map();
  const latest = new Map();
  items.forEach(item => {
    counts.set(item.listId, (counts.get(item.listId) || 0) + 1);
    if (item.addedAt && (!latest.has(item.listId) || item.addedAt > latest.get(item.listId))) latest.set(item.listId, item.addedAt);
  });
  const sorted = lists.slice().sort((a, b) => {
    if (Boolean(a.isDefault) !== Boolean(b.isDefault)) return a.isDefault ? -1 : 1;
    return a.createdAt.localeCompare(b.createdAt);
  });
  // updated_at: the newest addition, else when the list was made ("Updated 2 days ago").
  return jsonResponse(sorted.map(l => ({ ...toListDto(l, counts.get(l.id) || 0), updated_at: latest.get(l.id) || l.createdAt || null })));
});

route('POST', '/api/lists', async (params, searchParams, getBody) => {
  const body = await getBody();
  const name = ((body && body.name) || '').trim();
  if (!name) return jsonResponse({ error: 'name is required' }, 400);

  const db = await getDb();
  const lists = await dbGetAll(db, 'lists');
  if (lists.some(l => l.name === name)) {
    return jsonResponse({ error: 'You already have a list with that name' }, 409);
  }
  const list = { name, isDefault: false, syncId: newSyncId(), createdAt: new Date().toISOString() };
  const id = await dbAdd(db, 'lists', list);
  await recordSyncChanges(db, [syncRecordForList(list)]);
  return jsonResponse({ id, name, is_default: 0, item_count: 0 }, 201);
});

route('GET', '/api/lists/membership/:mediaType/:tmdbId', async ({ mediaType, tmdbId }) => {
  const db = await getDb();
  const items = await dbGetAll(db, 'list_items');
  const id = Number(tmdbId);
  const listIds = items.filter(i => i.tmdbId === id && i.mediaType === mediaType).map(i => i.listId);
  return jsonResponse({ listIds, watched: await isTitleWatched(db, id, mediaType) });
});

// Rename a list (the laptop list page's Rename). The Watchlist keeps its name.
route('PATCH', '/api/lists/:listId', async ({ listId }, searchParams, getBody) => {
  const body = await getBody();
  const name = ((body && body.name) || '').trim();
  if (!name) return jsonResponse({ error: 'name is required' }, 400);
  const db = await getDb();
  const list = await findList(db, listId);
  if (!list) return jsonResponse({ error: 'List not found' }, 404);
  if (list.isDefault) return jsonResponse({ error: "The Watchlist can't be renamed" }, 400);
  const lists = await dbGetAll(db, 'lists');
  if (lists.some(l => l.id !== list.id && l.name.toLowerCase() === name.toLowerCase())) {
    return jsonResponse({ error: 'You already have a list with that name' }, 409);
  }
  const renamed = { ...list, name };
  await dbPut(db, 'lists', renamed);
  await recordSyncChanges(db, [syncRecordForList(renamed)]);
  return jsonResponse({ id: list.id, name });
});

route('DELETE', '/api/lists/:listId', async ({ listId }) => {
  const db = await getDb();
  const list = await findList(db, listId);
  if (!list) return jsonResponse({ error: 'List not found' }, 404);
  if (list.isDefault) return jsonResponse({ error: 'Cannot delete the default Bookmarks list' }, 400);

  const items = await dbGetAllByIndex(db, 'list_items', 'listId', list.id);
  await Promise.all(items.map(item => dbDelete(db, 'list_items', item.id)));
  await dbDelete(db, 'lists', list.id);
  await recordSyncChanges(db, [
    ...items.map(item => syncTombstone('list_item', listItemSyncKey(list.syncId, item.mediaType, item.tmdbId))),
    syncTombstone('list', list.syncId),
  ]);
  return jsonResponse({});
});

route('GET', '/api/lists/:listId/items', async ({ listId }) => {
  const db = await getDb();
  const list = await findList(db, listId);
  if (!list) return jsonResponse({ error: 'List not found' }, 404);

  const items = await dbGetAllByIndex(db, 'list_items', 'listId', list.id);
  items.sort((a, b) => b.addedAt.localeCompare(a.addedAt));
  const enriched = await Promise.all(items.map(item => fetchLocalMediaSummary(item.tmdbId, item.mediaType)));
  return jsonResponse(enriched);
});

route('POST', '/api/lists/:listId/items', async ({ listId }, searchParams, getBody) => {
  const db = await getDb();
  const list = await findList(db, listId);
  if (!list) return jsonResponse({ error: 'List not found' }, 404);

  const body = await getBody();
  const tmdbId = body && Number(body.tmdbId);
  const mediaType = body && body.mediaType;
  if (!tmdbId || !['movie', 'tv'].includes(mediaType)) {
    return jsonResponse({ error: 'tmdbId and mediaType (movie|tv) are required' }, 400);
  }
  if (list.isDefault && await isTitleWatched(db, tmdbId, mediaType)) {
    return jsonResponse({ error: "You've already watched this, so it can't go on the Watchlist" }, 409);
  }

  try {
    const item = { listId: list.id, tmdbId, mediaType, addedAt: new Date().toISOString() };
    await dbAdd(db, 'list_items', item);
    await recordSyncChanges(db, [syncRecordForListItem(item, list)]);
  } catch (error) {
    // Already in the list — matches the server's INSERT OR IGNORE semantics.
  }
  return jsonResponse({}, 201);
});

route('DELETE', '/api/lists/:listId/items/:tmdbId/:mediaType', async ({ listId, tmdbId, mediaType }) => {
  const db = await getDb();
  const list = await findList(db, listId);
  const items = await dbGetAllByIndex(db, 'list_items', 'listId', Number(listId));
  const match = items.find(i => i.tmdbId === Number(tmdbId) && i.mediaType === mediaType);
  if (match) {
    await dbDelete(db, 'list_items', match.id);
    if (list) await recordSyncChanges(db, [syncTombstone('list_item', listItemSyncKey(list.syncId, mediaType, Number(tmdbId)))]);
  }
  return jsonResponse({});
});

route('POST', '/api/watched/movies/:tmdbId', async ({ tmdbId }, searchParams, getBody) => {
  const db = await getDb();
  // Already watched: a second "mark watched" (a page that hadn't caught up) changes nothing.
  // Watching it again is POST .../again.
  if (await dbGet(db, 'watched_movies', Number(tmdbId))) return jsonResponse({ count: await movieWatchCount(db, tmdbId) });
  // The client already has the standard item shape in hand when this fires (it's the card
  // being clicked) - storing its display fields here means the Watched Movies preview on the
  // Profile page can render straight from IndexedDB later, no TMDB round trip per item. Body
  // is optional (older rows and restored backups may lack these fields); summaryFromRowOrFetch
  // below fills it in lazily for rows that arrive without it.
  const body = (await getBody()) || {};
  const row = {
    tmdbId: Number(tmdbId),
    watchedAt: new Date().toISOString(),
    ...pickSummaryFields(body),
  };
  await dbPut(db, 'watched_movies', row);
  await recordSyncChanges(db, [syncRecordForMovie(row)]);
  await removeFromWatchlist(db, tmdbId, 'movie');
  return jsonResponse({ count: 1 });
});

// Watched it again: a rewatch dated now. Resolves the new count.
route('POST', '/api/watched/movies/:tmdbId/again', async ({ tmdbId }) => {
  const db = await getDb();
  const first = await dbGet(db, 'watched_movies', Number(tmdbId));
  if (!first) return jsonResponse({ error: "This movie isn't marked watched yet" }, 409);
  await addRewatch(db, { mediaType: 'movie', tmdbId: Number(tmdbId), ...pickSummaryFields(first) });
  return jsonResponse({ count: await movieWatchCount(db, tmdbId) });
});

// Mark unwatched: removes only the latest watch (a rewatch if there is one). Resolves the count left.
route('DELETE', '/api/watched/movies/:tmdbId', async ({ tmdbId }) => {
  const db = await getDb();
  const rewatches = (await rewatchesOf(db, rewatchTarget('movie', tmdbId))).sort(newestWatchFirst);
  if (rewatches.length) {
    await deleteRewatch(db, rewatches[0]);
  } else {
    await dbDelete(db, 'watched_movies', Number(tmdbId));
    await recordSyncChanges(db, [syncTombstone('watched_movie', Number(tmdbId))]);
  }
  return jsonResponse({ count: await movieWatchCount(db, tmdbId) });
});

// Every watch of a movie, newest first: { watches: [{ id, watchedAt }] }. The first watch's id is
// 'first'. The movie page lists them.
route('GET', '/api/watched/movies/:tmdbId/watches', async ({ tmdbId }) => {
  const db = await getDb();
  const first = await dbGet(db, 'watched_movies', Number(tmdbId));
  if (!first) return jsonResponse({ watches: [] });
  const rewatches = await rewatchesOf(db, rewatchTarget('movie', tmdbId));
  const watches = [{ id: 'first', watchedAt: first.watchedAt }, ...rewatches.map(r => ({ id: r.id, watchedAt: r.watchedAt }))];
  return jsonResponse({ watches: watches.sort(newestWatchFirst) });
});

// Removes one watch from the movie page's list. Removing the first watch while there are
// rewatches makes the oldest rewatch the first one, so the count drops by one either way.
route('DELETE', '/api/watched/movies/:tmdbId/watches/:watchId', async ({ tmdbId, watchId }) => {
  const db = await getDb();
  const first = await dbGet(db, 'watched_movies', Number(tmdbId));
  const rewatches = (await rewatchesOf(db, rewatchTarget('movie', tmdbId))).sort(newestWatchFirst);
  if (watchId === 'first') {
    if (!first) return jsonResponse({ count: 0 });
    const oldest = rewatches[rewatches.length - 1];
    if (oldest) {
      const promoted = { ...first, watchedAt: oldest.watchedAt };
      await dbPut(db, 'watched_movies', promoted);
      await recordSyncChanges(db, [syncRecordForMovie(promoted)]);
      await deleteRewatch(db, oldest);
    } else {
      await dbDelete(db, 'watched_movies', Number(tmdbId));
      await recordSyncChanges(db, [syncTombstone('watched_movie', Number(tmdbId))]);
    }
  } else {
    const row = rewatches.find(r => r.id === watchId);
    if (row) await deleteRewatch(db, row);
  }
  return jsonResponse({ count: await movieWatchCount(db, tmdbId) });
});

route('GET', '/api/watched/movies', async () => {
  const db = await getDb();
  const rows = await dbGetAll(db, 'watched_movies');
  rows.sort((a, b) => b.watchedAt.localeCompare(a.watchedAt));
  return jsonResponse(rows.map(r => r.tmdbId));
});

// Movies watched more than once: { <tmdbId>: count } (2 or more), for the "3×" on posters.
route('GET', '/api/watched/movies/counts', async () => {
  const db = await getDb();
  const [movies, rewatches] = await Promise.all([dbGetAll(db, 'watched_movies'), dbGetAll(db, 'rewatches')]);
  const counts = countRewatches(rewatches, new Set(movies.map(m => rewatchTarget('movie', m.tmdbId))));
  const result = {};
  counts.forEach((n, target) => { result[target.slice('movie:'.length)] = n + 1; });
  return jsonResponse(result);
});

// `limit`, if given, caps how many items get enriched with a TMDB request - profile.js's
// preview sections only ever display WATCHED_PREVIEW_LIMIT of these, so enriching the rest
// (someone's whole watch history, potentially hundreds of items) was pure wasted work that
// media-list.html's "see all" page (which omits `limit`, wanting the true full list) doesn't
// need duplicated here.
function applyLimit(rows, searchParams) {
  const limit = Number(searchParams.get('limit'));
  return limit > 0 ? rows.slice(0, limit) : rows;
}

route('GET', '/api/watched/movies/details', async (params, searchParams) => {
  const db = await getDb();
  const rows = await dbGetAll(db, 'watched_movies');
  rows.sort((a, b) => b.watchedAt.localeCompare(a.watchedAt));
  const enriched = await Promise.all(
    applyLimit(rows, searchParams).map(r => summaryFromRowOrFetch(db, 'watched_movies', r, 'movie'))
  );
  return jsonResponse(enriched);
});

// --- Show status: watching / caught_up / completed / dropped -----------------------------------
//
// - caught_up: every aired episode watched, show still running (on a break, or between
//   episodes). Not in Keep Watching; shows up in Airing Soon once a date is announced.
// - completed: every episode watched and TMDB marks the show Ended/Canceled.
// - watching: has aired episodes you haven't watched, and isn't dropped.
// - dropped: has unwatched aired episodes and nothing watched for SHOW_DROP_AFTER_MS, counted
//   from whichever is later - your last watched episode, or the release of the oldest episode
//   you haven't watched. So a show returning from a long break gets a fresh 30 days, and one
//   you've stopped following leaves Keep Watching (it stays in Airing Soon/notifications).
// - unknown: the TMDB lookup failed.
//
// Rewatches (decided with the user): once every aired episode has been watched, watching some of
// them again makes the show 'watching' again, as a rewatch: `rewatch: { round, watched, aired }`
// (round 2 = the second time through; `watched` = aired episodes watched that many times) and
// `nextUnwatched` is the first aired episode behind. When every aired episode reaches the round,
// or nothing has been rewatched for SHOW_DROP_AFTER_MS, the show is completed / caught up again.
// `timesWatched`: how many times every aired episode has been watched (1 for a first watch).
const SHOW_DROP_AFTER_MS = 30 * 24 * 60 * 60 * 1000;
const SHOW_ENDED_STATUSES = ['Ended', 'Canceled'];

// Every aired regular episode as 'season:episode', in order, derived from the show's own
// last_episode_to_air + per-season episode counts - no season fetches needed. Specials
// (season 0) never count.
function airedEpisodeKeys(show) {
  const last = show && show.last_episode_to_air;
  if (!last || !last.season_number) return [];
  const keys = [];
  (show.seasons || [])
    .filter(s => s.season_number > 0 && s.season_number <= last.season_number)
    .sort((a, b) => a.season_number - b.season_number)
    .forEach(s => {
      const count = s.season_number === last.season_number ? last.episode_number : s.episode_count;
      for (let e = 1; e <= count; e++) keys.push(`${s.season_number}:${e}`);
    });
  return keys;
}

async function computeShowStatus({ showId, show, watchedRows, rewatchRows = [], lastWatchedAt, now = new Date() }) {
  if (!show) return { status: 'unknown', airedCount: null, unwatchedCount: null };

  const watchedSet = new Set(watchedRows.map(r => `${r.seasonNumber}:${r.episodeNumber}`));
  const aired = airedEpisodeKeys(show);
  const unwatched = aired.filter(key => !watchedSet.has(key));
  const counts = { airedCount: aired.length, unwatchedCount: unwatched.length };
  const toEpisode = key => {
    const [seasonNumber, episodeNumber] = key.split(':').map(Number);
    return { seasonNumber, episodeNumber };
  };
  // The first aired episode not yet watched - Home's Continue Watching shows it as "Next".
  if (unwatched.length) counts.nextUnwatched = toEpisode(unwatched[0]);

  // Times each aired episode was watched (its first watch plus rewatches).
  const times = new Map(aired.map(key => [key, watchedSet.has(key) ? 1 : 0]));
  rewatchRows.forEach(r => {
    const key = `${r.seasonNumber}:${r.episodeNumber}`;
    if (times.get(key) > 0) times.set(key, times.get(key) + 1);
  });
  const lastRewatchAt = rewatchRows.map(r => r.watchedAt).filter(Boolean).sort().pop() || null;

  if (unwatched.length === 0) {
    const done = SHOW_ENDED_STATUSES.includes(show.status) ? 'completed' : 'caught_up';
    const values = [...times.values()];
    const round = values.length ? Math.max(...values) : 1;
    const behind = aired.filter(key => times.get(key) < round);
    if (round >= 2 && behind.length && lastRewatchAt && now.getTime() - Date.parse(lastRewatchAt) < SHOW_DROP_AFTER_MS) {
      return {
        status: 'watching', ...counts,
        nextUnwatched: toEpisode(behind[0]),
        rewatch: { round, watched: aired.length - behind.length, aired: aired.length },
        timesWatched: round - 1,
      };
    }
    return { status: done, ...counts, timesWatched: values.length ? Math.min(...values) : 1 };
  }

  // Not finished the first time: today's rules. A rewatch of earlier episodes still counts as
  // watching it, so it isn't dropped meanwhile.
  const lastActivityAt = [lastWatchedAt, lastRewatchAt].filter(Boolean).sort().pop();
  const lastWatchedMs = lastActivityAt ? Date.parse(lastActivityAt) : 0;
  if (now.getTime() - lastWatchedMs < SHOW_DROP_AFTER_MS) return { status: 'watching', ...counts };

  // Only now is the oldest unwatched episode's air date needed - one season fetch, and only for
  // shows that haven't been watched in 30+ days.
  const [season, episode] = unwatched[0].split(':').map(Number);
  const seasonData = await fetchLocalTmdb(`/tv/${showId}/season/${season}`);
  const oldest = seasonData && (seasonData.episodes || []).find(ep => ep.episode_number === episode);
  const releasedMs = oldest && oldest.air_date ? Date.parse(oldest.air_date) : 0;
  const since = Math.max(lastWatchedMs, releasedMs);
  return { status: now.getTime() - since >= SHOW_DROP_AFTER_MS ? 'dropped' : 'watching', ...counts };
}

route('GET', '/api/watched/shows', async (params, searchParams) => {
  const db = await getDb();
  const includeNew = searchParams.get('includeNewEpisodes') === 'true';
  const includeStatus = searchParams.get('includeStatus') === 'true';
  const groups = applyLimit(await groupWatchedShows(db), searchParams);

  const enriched = await Promise.all(groups.map(async group => {
    const show = await fetchLocalTmdb(`/tv/${group.showId}`);
    const summary = summaryFromTmdbData(group.showId, 'tv', show);
    const total = show ? show.number_of_episodes : null;
    const watched = group.watchedCount;

    let hasNewEpisodes = false;
    if (includeNew && total != null && watched < total) {
      ({ hasNewEpisodes } = await computeNewEpisodeSeasons({
        tmdbId: group.showId,
        watchedRows: group.rows,
        lastWatchedAt: group.lastWatchedAt,
        show,
      }));
    }

    const status = includeStatus
      ? await computeShowStatus({ showId: group.showId, show, watchedRows: group.rows, rewatchRows: group.rewatchRows, lastWatchedAt: group.lastWatchedAt })
      : {};

    return { ...summary, watched, total, hasNewEpisodes, lastWatchedAt: group.lastWatchedAt, lastActivityAt: group.lastActivityAt, ...status };
  }));

  return jsonResponse(enriched);
});

route('POST', '/api/watched/shows/:tmdbId/season/:seasonNumber/episode/:episodeNumber', async ({ tmdbId, seasonNumber, episodeNumber }) => {
  const db = await getDb();
  const showId = Number(tmdbId);
  const season = Number(seasonNumber);
  const episode = Number(episodeNumber);
  const key = `${showId}:${season}:${episode}`;
  // Already watched: nothing changes (watching it again is POST .../again).
  if (await dbGet(db, 'watched_episodes', key)) {
    return jsonResponse({ count: await episodeWatchCount(db, key, rewatchTarget('tv', showId, season, episode)) });
  }
  const row = {
    key,
    showId,
    seasonNumber: season,
    episodeNumber: episode,
    watchedAt: new Date().toISOString(),
  };
  await dbPut(db, 'watched_episodes', row);
  await recordSyncChanges(db, [syncRecordForEpisode(row)]);
  await removeFromWatchlist(db, showId, 'tv');
  return jsonResponse({ count: 1 });
});

// Watched this episode again: a rewatch dated now. Resolves the new count.
route('POST', '/api/watched/shows/:tmdbId/season/:seasonNumber/episode/:episodeNumber/again', async ({ tmdbId, seasonNumber, episodeNumber }) => {
  const db = await getDb();
  const showId = Number(tmdbId);
  const season = Number(seasonNumber);
  const episode = Number(episodeNumber);
  const key = `${showId}:${season}:${episode}`;
  if (!(await dbGet(db, 'watched_episodes', key))) return jsonResponse({ error: "This episode isn't marked watched yet" }, 409);
  await addRewatch(db, { mediaType: 'tv', tmdbId: showId, seasonNumber: season, episodeNumber: episode });
  return jsonResponse({ count: await episodeWatchCount(db, key, rewatchTarget('tv', showId, season, episode)) });
});

// Mark unwatched: removes only the latest watch. Resolves the count left.
route('DELETE', '/api/watched/shows/:tmdbId/season/:seasonNumber/episode/:episodeNumber', async ({ tmdbId, seasonNumber, episodeNumber }) => {
  const db = await getDb();
  const key = `${Number(tmdbId)}:${Number(seasonNumber)}:${Number(episodeNumber)}`;
  const target = rewatchTarget('tv', tmdbId, seasonNumber, episodeNumber);
  const rewatches = (await rewatchesOf(db, target)).sort(newestWatchFirst);
  if (rewatches.length) {
    await deleteRewatch(db, rewatches[0]);
  } else {
    await dbDelete(db, 'watched_episodes', key);
    await recordSyncChanges(db, [syncTombstone('watched_episode', key)]);
  }
  return jsonResponse({ count: await episodeWatchCount(db, key, target) });
});

// A show's watched episodes, each with its `count` (watches), plus the show's status fields
// from computeShowStatus (`status`, `rewatch`, `timesWatched`, ...) for its page's progress.
route('GET', '/api/watched/shows/:tmdbId/episodes', async ({ tmdbId }) => {
  const db = await getDb();
  const showId = Number(tmdbId);
  const [watchedRows, rewatchRows] = await Promise.all([
    dbGetAllByIndex(db, 'watched_episodes', 'showId', showId),
    dbGetAllByIndex(db, 'rewatches', 'title', ['tv', showId]),
  ]);
  const lastWatchedAt = watchedRows.reduce((max, r) => (!max || r.watchedAt > max ? r.watchedAt : max), null);
  const rewatchCounts = countRewatches(rewatchRows, new Set(watchedRows.map(r => rewatchTarget('tv', showId, r.seasonNumber, r.episodeNumber))));

  let newSeasonNumbers = [];
  let status = {};
  if (lastWatchedAt) {
    const show = await fetchLocalTmdb(`/tv/${showId}`);
    if (show) {
      ({ newSeasonNumbers } = await computeNewEpisodeSeasons({ tmdbId: showId, watchedRows, lastWatchedAt, show }));
      status = await computeShowStatus({ showId, show, watchedRows, rewatchRows, lastWatchedAt });
    }
  }

  return jsonResponse({
    episodes: watchedRows.map(r => ({
      seasonNumber: r.seasonNumber,
      episodeNumber: r.episodeNumber,
      count: 1 + (rewatchCounts.get(rewatchTarget('tv', showId, r.seasonNumber, r.episodeNumber)) || 0),
    })),
    lastWatchedAt,
    newSeasonNumbers,
    ...status,
  });
});

const UPCOMING_LIMIT = 20;

route('GET', '/api/watched/shows/upcoming', async () => {
  const db = await getDb();
  const groups = await groupWatchedShows(db);

  const enriched = await Promise.all(groups.map(async group => {
    const show = await fetchLocalTmdb(`/tv/${group.showId}`);
    if (!show || !show.next_episode_to_air) return null;
    const next = show.next_episode_to_air;
    return {
      ...summaryFromTmdbData(group.showId, 'tv', show),
      nextEpisode: {
        seasonNumber: next.season_number,
        episodeNumber: next.episode_number,
        name: next.name,
        airDate: next.air_date,
      },
    };
  }));

  const upcoming = enriched
    .filter(Boolean)
    .sort((a, b) => (a.nextEpisode.airDate < b.nextEpisode.airDate ? -1 : 1))
    .slice(0, UPCOMING_LIMIT);

  return jsonResponse(upcoming);
});

// Every announced, not-yet-aired episode of every tracked show (dropped ones included), for the
// Airing Soon page (airing-soon.html). Starts from each show's next_episode_to_air and reads that
// season plus any later announced seasons, so a season's whole schedule is listed - not just the
// next episode. Today's episodes count as upcoming. Sorted by air date, then show title.
// ?from=YYYY-MM-DD starts the list earlier than today (the laptop Home's week strip asks for
// this Monday); without it, today onward. Days before today come from the same seasons, plus the
// last aired episode's season when that episode aired on or after `from` (so a finale earlier
// this week is there even when nothing else is announced). Each episode says whether it's
// `watched` and its TMDB `episodeType` ('finale', 'mid_season', ...), for the week strip's
// badges and eye toggles. ?to=YYYY-MM-DD (with or without from; the laptop airing calendar
// asks for a whole month grid) lists only episodes up to that day, and reads every season airing
// in the range instead (seasonsAiringBetween), so past months fill in too.
route('GET', '/api/watched/shows/schedule', async (params, searchParams) => {
  const db = await getDb();
  const groups = await groupWatchedShows(db);
  const isDay = v => Boolean(v) && /^\d{4}-\d{2}-\d{2}$/.test(v);
  const requested = searchParams && searchParams.get('from');
  const today = isDay(requested) ? requested : localDateString(new Date());
  const toParam = searchParams && searchParams.get('to');
  const until = isDay(toParam) && toParam >= today ? toParam : null;

  const perShow = await Promise.all(groups.map(async group => {
    const show = await fetchLocalTmdb(`/tv/${group.showId}`);
    if (!show) return [];
    const next = show.next_episode_to_air;
    const last = show.last_episode_to_air;
    const watchedKeys = new Set(group.rows.map(r => r.key));
    let seasonNumbers;
    if (until) {
      seasonNumbers = seasonsAiringBetween(show, today, until);
      if (!seasonNumbers.length) return [];
    } else {
      const recentLast = requested && last && last.air_date && last.air_date >= today ? last : null;
      if (!next && !recentLast) return [];
      const fromSeason = Math.min(...[next, recentLast].filter(Boolean).map(e => e.season_number));
      seasonNumbers = (show.seasons || [])
        .map(s => s.season_number)
        .filter(n => n >= fromSeason);
      if (!seasonNumbers.includes(fromSeason)) seasonNumbers.push(fromSeason);
    }

    const seasons = await Promise.all(seasonNumbers.map(n => fetchLocalTmdb(`/tv/${group.showId}/season/${n}`)));
    const summary = { ...summaryFromTmdbData(group.showId, 'tv', show), backdropPath: show.backdrop_path || null };
    const episodes = [];
    seasons.forEach((season, i) => {
      ((season && season.episodes) || []).forEach(ep => {
        if (!ep.air_date || ep.air_date < today || (until && ep.air_date > until)) return;
        episodes.push({
          ...summary,
          seasonNumber: seasonNumbers[i],
          episodeNumber: ep.episode_number,
          name: ep.name,
          airDate: ep.air_date,
          stillPath: ep.still_path || null,
          episodeType: ep.episode_type || null,
          watched: watchedKeys.has(`${group.showId}:${seasonNumbers[i]}:${ep.episode_number}`),
        });
      });
    });

    // Fallback: TMDB sometimes lists next_episode_to_air before the season's episode list has it.
    const listed = next && episodes.some(e => e.seasonNumber === next.season_number && e.episodeNumber === next.episode_number);
    if (next && !listed && next.air_date && next.air_date >= today && (!until || next.air_date <= until)) {
      episodes.push({
        ...summary,
        seasonNumber: next.season_number,
        episodeNumber: next.episode_number,
        name: next.name,
        airDate: next.air_date,
        stillPath: next.still_path || null,
        episodeType: next.episode_type || null,
        watched: false,
      });
    }
    return episodes;
  }));

  const schedule = perShow
    .flat()
    .sort((a, b) => a.airDate.localeCompare(b.airDate)
      || a.title.localeCompare(b.title)
      || a.seasonNumber - b.seasonNumber
      || a.episodeNumber - b.episodeNumber);
  return jsonResponse(schedule);
});

// The seasons of a show (specials left out) with episodes that can air between `from` and `to`
// (YYYY-MM-DD, inclusive), for the schedule's ?to=: a season runs from its own air date until the
// next season's, and an undated season only counts when it holds the next episode.
function seasonsAiringBetween(show, from, to) {
  const next = show.next_episode_to_air;
  const seasons = (show.seasons || [])
    .filter(s => s.season_number > 0)
    .sort((a, b) => a.season_number - b.season_number);
  const numbers = [];
  seasons.forEach((season, i) => {
    const start = season.air_date;
    const following = seasons.slice(i + 1).find(s => s.air_date);
    const end = following ? following.air_date : null;
    if (!start) {
      if (next && next.season_number === season.season_number) numbers.push(season.season_number);
      return;
    }
    if (start <= to && (!end || end > from)) numbers.push(season.season_number);
  });
  if (next && next.air_date && next.air_date >= from && next.air_date <= to && !numbers.includes(next.season_number)) {
    numbers.push(next.season_number);
  }
  return numbers;
}

function mediaKey(mediaType, tmdbId) {
  return `${mediaType}:${Number(tmdbId)}`;
}

function invalidMediaType(mediaType) {
  return !['movie', 'tv'].includes(mediaType);
}

// The favourites picked for Profile (decided with the user: up to this many per type, in the
// person's order; friends see them first too).
const FEATURED_FAVORITES_MAX = 7;

// Newest first. ?featured=true: only the picked ones, in their order, or, when none are picked,
// the newest (Profile's rows). Each item carries favoritedAt (the see-all page mixes movies and
// shows by it) and featured (its place, or null).
async function enrichedFavorites(db, mediaType, searchParams) {
  let rows = (await dbGetAllByIndex(db, 'favorites', 'mediaType', mediaType))
    .sort((a, b) => String(b.favoritedAt || '').localeCompare(String(a.favoritedAt || '')));
  if (searchParams.get('featured') === 'true') {
    const featured = rows.filter(r => r.featured).sort((a, b) => a.featured - b.featured);
    if (featured.length) rows = featured;
  }
  return Promise.all(
    applyLimit(rows, searchParams).map(async r => ({
      ...(await summaryFromRowOrFetch(db, 'favorites', r, mediaType)),
      favoritedAt: r.favoritedAt || null,
      featured: r.featured || null,
    }))
  );
}

// Picks the favourites shown on Profile: { ids: [tmdbId, ...] } in order, at most
// FEATURED_FAVORITES_MAX; an empty list goes back to the newest. Only changed rows sync.
route('PUT', '/api/favorites/:mediaType/featured', async ({ mediaType }, searchParams, getBody) => {
  if (invalidMediaType(mediaType)) return jsonResponse({ error: 'mediaType must be movie or tv' }, 400);
  const body = (await getBody()) || {};
  const ids = Array.isArray(body.ids) ? [...new Set(body.ids.map(Number))].filter(Number.isInteger) : null;
  if (!ids) return jsonResponse({ error: 'ids must be a list of TMDB ids' }, 400);
  if (ids.length > FEATURED_FAVORITES_MAX) return jsonResponse({ error: `Pick at most ${FEATURED_FAVORITES_MAX}.` }, 400);
  const db = await getDb();
  const rows = await dbGetAllByIndex(db, 'favorites', 'mediaType', mediaType);
  const changed = [];
  for (const row of rows) {
    const place = ids.indexOf(row.tmdbId) + 1 || null;
    if ((row.featured || null) === place) continue;
    const next = { ...row, featured: place };
    if (!place) delete next.featured;
    await dbPut(db, 'favorites', next);
    changed.push(syncRecordForFavorite(next));
  }
  if (changed.length) await recordSyncChanges(db, changed);
  return jsonResponse({ featured: ids.filter(id => rows.some(r => r.tmdbId === id)) });
});

route('GET', '/api/favorites/ids', async () => {
  const db = await getDb();
  const rows = await dbGetAll(db, 'favorites');
  return jsonResponse({
    movie: rows.filter(r => r.mediaType === 'movie').map(r => r.tmdbId),
    tv: rows.filter(r => r.mediaType === 'tv').map(r => r.tmdbId),
  });
});

route('GET', '/api/favorites/movies', async (params, searchParams) => jsonResponse(await enrichedFavorites(await getDb(), 'movie', searchParams)));
route('GET', '/api/favorites/tv', async (params, searchParams) => jsonResponse(await enrichedFavorites(await getDb(), 'tv', searchParams)));

route('POST', '/api/favorites/:mediaType/:tmdbId', async ({ mediaType, tmdbId }, searchParams, getBody) => {
  if (invalidMediaType(mediaType)) return jsonResponse({ error: 'mediaType must be movie or tv' }, 400);
  const db = await getDb();
  // See the matching comment on the watched-movies POST route above - same denormalize-at-write
  // pattern, so Favorite Movies/Favorite Shows can render from IndexedDB with no TMDB call.
  const body = (await getBody()) || {};
  const row = {
    key: mediaKey(mediaType, tmdbId),
    mediaType,
    tmdbId: Number(tmdbId),
    favoritedAt: new Date().toISOString(),
    ...pickSummaryFields(body),
  };
  await dbPut(db, 'favorites', row);
  await recordSyncChanges(db, [syncRecordForFavorite(row)]);
  return jsonResponse({});
});

route('DELETE', '/api/favorites/:mediaType/:tmdbId', async ({ mediaType, tmdbId }) => {
  if (invalidMediaType(mediaType)) return jsonResponse({ error: 'mediaType must be movie or tv' }, 400);
  const db = await getDb();
  await dbDelete(db, 'favorites', mediaKey(mediaType, tmdbId));
  await recordSyncChanges(db, [syncTombstone('favorite', mediaKey(mediaType, tmdbId))]);
  return jsonResponse({});
});

const DEFAULT_EPISODE_RUNTIME_MINUTES = 30;

// Every watch, first watches and rewatches together (decided with the user: stats, watch time
// and the weekly recap count rewatches). Rewatches whose first watch is gone are left out.
// Resolves { movies, episodes }: one entry per watch ({ tmdbId, watchedAt } / { showId,
// seasonNumber, episodeNumber, watchedAt }), plus the first-watch rows themselves.
async function allWatches(db) {
  const [watchedMovies, watchedEpisodes, rewatches] = await Promise.all([
    dbGetAll(db, 'watched_movies'),
    dbGetAll(db, 'watched_episodes'),
    dbGetAll(db, 'rewatches'),
  ]);
  const movieIds = new Set(watchedMovies.map(m => m.tmdbId));
  const episodeKeys = new Set(watchedEpisodes.map(e => e.key));
  const movies = [...watchedMovies];
  const episodes = [...watchedEpisodes];
  rewatches.forEach(r => {
    if (r.mediaType === 'movie' && movieIds.has(r.tmdbId)) movies.push({ tmdbId: r.tmdbId, watchedAt: r.watchedAt });
    if (r.mediaType === 'tv' && episodeKeys.has(`${r.tmdbId}:${r.seasonNumber}:${r.episodeNumber}`)) {
      episodes.push({ showId: r.tmdbId, seasonNumber: r.seasonNumber, episodeNumber: r.episodeNumber, watchedAt: r.watchedAt });
    }
  });
  return { movies, episodes, watchedMovies, watchedEpisodes };
}

// Your watch history, newest first (Profile's timeline and timeline.html, decided with the user):
// every first watch and rewatch as an entry, a page at a time (?offset=&limit=, at most
// TIMELINE_PAGE_MAX). Movies carry their saved title and poster; shows are looked up by the page.
// A rewatch carries `watch`, which watch of that movie or episode it is (2 for the first rewatch).
// Grouping (per day, a show's episodes per day) is watchTimeline.js's groupWatchTimeline, shared
// with a friend's timeline from the server. Rewatches whose first watch is gone are left out.
const TIMELINE_PAGE_MAX = 500;
route('GET', '/api/timeline', async (params, searchParams) => {
  const db = await getDb();
  const [movies, episodes, rewatches] = await Promise.all([
    dbGetAll(db, 'watched_movies'),
    dbGetAll(db, 'watched_episodes'),
    dbGetAll(db, 'rewatches'),
  ]);
  const movieIds = new Set(movies.map(m => m.tmdbId));
  const episodeKeys = new Set(episodes.map(e => e.key));
  // Which watch a rewatch is: 2 for the first rewatch of that movie or episode, 3 for the next...
  const byTarget = new Map();
  rewatches.forEach(r => {
    if (!byTarget.has(r.target)) byTarget.set(r.target, []);
    byTarget.get(r.target).push(r);
  });
  const watchNumber = r => 1 + byTarget.get(r.target).filter(o => String(o.watchedAt) < String(r.watchedAt)
    || (String(o.watchedAt) === String(r.watchedAt) && String(o.id) <= String(r.id))).length;
  const entries = [
    ...movies.map(m => ({ mediaType: 'movie', tmdbId: m.tmdbId, watchedAt: m.watchedAt, title: m.title || null, posterPath: m.posterPath || null })),
    ...episodes.map(e => ({ mediaType: 'tv', tmdbId: e.showId, seasonNumber: e.seasonNumber, episodeNumber: e.episodeNumber, watchedAt: e.watchedAt })),
    ...rewatches
      .filter(r => (r.mediaType === 'movie' ? movieIds.has(r.tmdbId) : episodeKeys.has(`${r.tmdbId}:${r.seasonNumber}:${r.episodeNumber}`)))
      .map(r => (r.mediaType === 'movie'
        ? { mediaType: 'movie', tmdbId: r.tmdbId, watchedAt: r.watchedAt, title: r.title || null, posterPath: r.posterPath || null, rewatched: true, watch: watchNumber(r) }
        : { mediaType: 'tv', tmdbId: r.tmdbId, seasonNumber: r.seasonNumber, episodeNumber: r.episodeNumber, watchedAt: r.watchedAt, rewatched: true, watch: watchNumber(r) })),
  ].filter(e => e.watchedAt).sort(compareTimelineEntries);
  const offset = Math.max(0, Number(searchParams.get('offset')) || 0);
  const limit = Math.min(TIMELINE_PAGE_MAX, Math.max(1, Number(searchParams.get('limit')) || 200));
  const page = entries.slice(offset, offset + limit);
  return jsonResponse({ entries: page, next: offset + limit < entries.length ? offset + limit : null });
});

// Newest first; within the same moment (a catch-up marks many at once), later episodes first.
function compareTimelineEntries(a, b) {
  return String(b.watchedAt).localeCompare(String(a.watchedAt))
    || (b.tmdbId - a.tmdbId)
    || ((b.seasonNumber || 0) - (a.seasonNumber || 0))
    || ((b.episodeNumber || 0) - (a.episodeNumber || 0));
}

// How many times each title counts in Top genres / Top actors: a movie once per watch, a show
// once per time through (its highest episode watch count).
function titleWeights(movies, episodes) {
  const movieWeights = new Map();
  movies.forEach(m => movieWeights.set(m.tmdbId, (movieWeights.get(m.tmdbId) || 0) + 1));
  const perEpisode = new Map();
  episodes.forEach(e => {
    const key = `${e.showId}:${e.seasonNumber}:${e.episodeNumber}`;
    perEpisode.set(key, (perEpisode.get(key) || 0) + 1);
  });
  const showWeights = new Map();
  perEpisode.forEach((n, key) => {
    const showId = Number(key.split(':')[0]);
    showWeights.set(showId, Math.max(showWeights.get(showId) || 0, n));
  });
  return { movieWeights, showWeights };
}

route('GET', '/api/stats', async () => {
  const db = await getDb();
  const [{ movies: watchedMovies, episodes }, favorites] = await Promise.all([allWatches(db), dbGetAll(db, 'favorites')]);

  const episodeCountsByShow = new Map();
  episodes.forEach(ep => episodeCountsByShow.set(ep.showId, (episodeCountsByShow.get(ep.showId) || 0) + 1));

  // One lookup per movie (the cache would share them anyway), counted once per watch.
  const movieIdList = [...new Set(watchedMovies.map(row => row.tmdbId))];
  const [movieRuntimeById, showRuntimes] = await Promise.all([
    Promise.all(movieIdList.map(id => fetchLocalTmdbForStats(`/movie/${id}`).then(data => [id, (data && data.runtime) || 0]))).then(entries => new Map(entries)),
    Promise.all([...episodeCountsByShow.entries()].map(async ([showId, count]) => {
      const show = await fetchLocalTmdbForStats(`/tv/${showId}`);
      const episodeRuntime = (show && show.episode_run_time && show.episode_run_time[0]) || DEFAULT_EPISODE_RUNTIME_MINUTES;
      return episodeRuntime * count;
    })),
  ]);

  const movieRuntimes = watchedMovies.map(row => movieRuntimeById.get(row.tmdbId) || 0);
  const totalWatchMinutes = [...movieRuntimes, ...showRuntimes].reduce((sum, minutes) => sum + minutes, 0);

  return jsonResponse({
    moviesWatched: watchedMovies.length,
    showsTracked: episodeCountsByShow.size,
    episodesWatched: episodes.length,
    favorites: favorites.length,
    totalWatchMinutes,
  });
});

// --- Stats page (stats.html) ---------------------------------------------------------------------

const STATS_MONTHS = 12;
const STATS_TOP_GENRES = 8;
const STATS_TOP_ACTORS = 10;
const STATS_ACTOR_BILLING_CUTOFF = 10; // only a title's top-billed cast counts toward top actors

function monthKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

function lastMonthKeys(now, count) {
  const keys = [];
  for (let i = count - 1; i >= 0; i--) keys.push(monthKey(new Date(now.getFullYear(), now.getMonth() - i, 1)));
  return keys;
}

// Watch time per month (last 12 months), top genres (by number of watched titles, movies and
// shows together; rewatches count again, titleWeights).
route('GET', '/api/stats/details', async () => {
  const db = await getDb();
  const { movies: watchedMovies, episodes } = await allWatches(db);
  const { movieWeights, showWeights } = titleWeights(watchedMovies, episodes);

  const showIds = [...showWeights.keys()];
  const movieIdList = [...movieWeights.keys()];
  const [movieData, shows] = await Promise.all([
    Promise.all(movieIdList.map(id => fetchLocalTmdbForStats(`/movie/${id}`))),
    Promise.all(showIds.map(id => fetchLocalTmdbForStats(`/tv/${id}`))),
  ]);
  const movieById = new Map(movieIdList.map((id, i) => [id, movieData[i]]));
  const movies = watchedMovies.map(row => movieById.get(row.tmdbId));
  const showById = new Map(showIds.map((id, i) => [id, shows[i]]));

  const months = lastMonthKeys(new Date(), STATS_MONTHS);
  const minutesByMonth = new Map(months.map(m => [m, 0]));
  const addMinutes = (iso, minutes) => {
    const key = iso && monthKey(new Date(iso));
    if (minutesByMonth.has(key)) minutesByMonth.set(key, minutesByMonth.get(key) + minutes);
  };
  watchedMovies.forEach((row, i) => addMinutes(row.watchedAt, (movies[i] && movies[i].runtime) || 0));
  episodes.forEach(ep => {
    const show = showById.get(ep.showId);
    addMinutes(ep.watchedAt, (show && show.episode_run_time && show.episode_run_time[0]) || DEFAULT_EPISODE_RUNTIME_MINUTES);
  });

  const genreCounts = new Map();
  const weighted = [
    ...movieIdList.map((id, i) => [movieData[i], movieWeights.get(id)]),
    ...showIds.map((id, i) => [shows[i], showWeights.get(id)]),
  ];
  weighted.forEach(([data, weight]) => {
    ((data && data.genres) || []).forEach(g => genreCounts.set(g.name, (genreCounts.get(g.name) || 0) + weight));
  });
  const genres = [...genreCounts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, STATS_TOP_GENRES);

  return jsonResponse({
    monthly: months.map(month => ({ month, minutes: minutesByMonth.get(month) })),
    genres,
  });
});

// Actors who appear most across watched movies and shows (top-billed cast only), counted once
// per title, and again for each rewatch (titleWeights). One credits lookup per title, cached
// like details.
route('GET', '/api/stats/actors', async () => {
  const db = await getDb();
  const { movies: watchedMovies, episodes } = await allWatches(db);
  const { movieWeights, showWeights } = titleWeights(watchedMovies, episodes);
  const titles = [
    ...[...movieWeights].map(([id, weight]) => [`/movie/${id}/credits`, weight]),
    ...[...showWeights].map(([id, weight]) => [`/tv/${id}/aggregate_credits`, weight]),
  ];
  const credits = await Promise.all(titles.map(([path]) => fetchLocalTmdbForStats(path)));

  const actors = new Map();
  credits.forEach((data, i) => {
    const weight = titles[i][1];
    const topBilled = ((data && data.cast) || [])
      .filter(person => (person.order ?? Infinity) < STATS_ACTOR_BILLING_CUTOFF);
    const seen = new Set();
    topBilled.forEach(person => {
      if (seen.has(person.id)) return;
      seen.add(person.id);
      const entry = actors.get(person.id) || { id: person.id, name: person.name, profilePath: person.profile_path || null, count: 0 };
      entry.count += weight;
      actors.set(person.id, entry);
    });
  });

  return jsonResponse([...actors.values()]
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, STATS_TOP_ACTORS));
});

const SEED_COUNT = 5;
const REC_PAGE_SIZE = 20;

// Seeding + ranking is the expensive part (one TMDB /recommendations call per seed), but its
// result only depends on watched/list state as of when the row first loaded - re-deriving it on
// every "load more" page click would repeat the same handful of TMDB requests for a ranked pool
// that hasn't changed. Cached in memory per mediaType for the rest of this page's session (a
// fresh page load - including switching profiles, which always redirects/reloads - naturally
// starts over, so this never needs explicit invalidation).
const recommendationPoolCache = new Map();

async function buildRecommendationPool(mediaType) {
  const db = await getDb();

  const [watchedMovies, episodeGroups, listItems] = await Promise.all([
    dbGetAll(db, 'watched_movies'),
    groupWatchedShows(db),
    dbGetAll(db, 'list_items'),
  ]);

  const watchedRows = mediaType === 'movie'
    ? watchedMovies.map(r => ({ tmdbId: r.tmdbId, ts: r.watchedAt }))
    : episodeGroups.map(g => ({ tmdbId: g.showId, ts: g.lastWatchedAt }));
  const listRows = listItems.filter(i => i.mediaType === mediaType).map(i => ({ tmdbId: i.tmdbId, ts: i.addedAt }));

  const latestTsById = new Map();
  [...watchedRows, ...listRows].forEach(row => {
    const existing = latestTsById.get(row.tmdbId);
    if (!existing || row.ts > existing) latestTsById.set(row.tmdbId, row.ts);
  });

  const excludeIds = new Set(latestTsById.keys());
  const seeds = [...latestTsById.entries()]
    .sort((a, b) => (a[1] < b[1] ? 1 : -1))
    .slice(0, SEED_COUNT)
    .map(([tmdbId]) => tmdbId);

  if (seeds.length === 0) return { seedCount: 0, ranked: [] };

  const recommendationLists = await Promise.all(
    seeds.map(tmdbId => fetchLocalTmdb(`/${mediaType}/${tmdbId}/recommendations`))
  );

  const merged = new Map();
  recommendationLists.forEach(data => {
    const results = (data && data.results) || [];
    const seenInThisSeed = new Set();
    results.forEach(raw => {
      if (seenInThisSeed.has(raw.id)) return;
      seenInThisSeed.add(raw.id);
      if (excludeIds.has(raw.id) || seeds.includes(raw.id)) return;

      const existing = merged.get(raw.id);
      if (existing) {
        existing.matchCount += 1;
      } else {
        merged.set(raw.id, { raw, matchCount: 1 });
      }
    });
  });

  const ranked = [...merged.values()]
    .sort((a, b) => {
      if (b.matchCount !== a.matchCount) return b.matchCount - a.matchCount;
      const aScore = a.raw.popularity ?? a.raw.vote_count ?? 0;
      const bScore = b.raw.popularity ?? b.raw.vote_count ?? 0;
      return bScore - aScore;
    })
    .map(({ raw }) => raw);

  return { seedCount: seeds.length, ranked };
}

route('GET', '/api/recommendations/:mediaType', async ({ mediaType }, searchParams) => {
  if (invalidMediaType(mediaType)) return jsonResponse({ error: 'mediaType must be movie or tv' }, 400);
  const page = Math.max(1, Number(searchParams.get('page')) || 1);

  let pool = recommendationPoolCache.get(mediaType);
  if (!pool) {
    pool = await buildRecommendationPool(mediaType);
    recommendationPoolCache.set(mediaType, pool);
  }

  const { seedCount, ranked } = pool;
  if (seedCount === 0) return jsonResponse({ seedCount: 0, items: [], page: 1, totalPages: 1 });

  const totalPages = Math.max(1, Math.ceil(ranked.length / REC_PAGE_SIZE));
  const items = ranked
    .slice((page - 1) * REC_PAGE_SIZE, page * REC_PAGE_SIZE)
    // genreIds lets the laptop browse view filter the Recommended tab by genre.
    .map(raw => ({ ...toStandardItem(raw, mediaType), genreIds: raw.genre_ids || [] }));

  return jsonResponse({ seedCount, items, page, totalPages });
});

// --- Settings-driven routes: release reminders, weekly recap, reset ---

// A movie's release date in a region, from TMDB's /movie/{id}/release_dates: the earliest
// theatrical one (types 2 limited, 3 wide), else the earliest digital one (type 4). null when
// the region has neither. Returns 'YYYY-MM-DD'.
const THEATRICAL_RELEASE_TYPES = [2, 3];
const DIGITAL_RELEASE_TYPE = 4;
function regionalReleaseDate(releaseDates, region) {
  const entry = ((releaseDates && releaseDates.results) || []).find(r => r.iso_3166_1 === region);
  if (!entry) return null;
  const earliest = types => (entry.release_dates || [])
    .filter(d => types.includes(d.type) && d.release_date)
    .map(d => d.release_date.slice(0, 10))
    .sort()[0] || null;
  const theatrical = earliest(THEATRICAL_RELEASE_TYPES);
  if (theatrical) return { date: theatrical, kind: 'theatrical' };
  const digital = earliest([DIGITAL_RELEASE_TYPE]);
  return digital ? { date: digital, kind: 'digital' } : null;
}

// Movies on the Watchlist that come out today or later in the profile's region - what
// notifications.js schedules release reminders for. Movies with no date for the region are
// left out.
route('GET', '/api/watchlist/releases', async () => {
  const db = await getDb();
  const lists = await dbGetAll(db, 'lists');
  const watchlist = lists.find(l => l.isDefault);
  if (!watchlist) return jsonResponse([]);
  const movies = (await dbGetAllByIndex(db, 'list_items', 'listId', watchlist.id)).filter(i => i.mediaType === 'movie');
  const region = profileRegion();
  const today = localDateString(new Date());

  const releases = await Promise.all(movies.map(async row => {
    const [details, dates] = await Promise.all([
      fetchLocalTmdb(`/movie/${row.tmdbId}`),
      fetchLocalTmdb(`/movie/${row.tmdbId}/release_dates`),
    ]);
    const release = regionalReleaseDate(dates, region);
    if (!release || release.date < today) return null;
    return { ...summaryFromTmdbData(row.tmdbId, 'movie', details), releaseDate: release.date, releaseKind: release.kind, region };
  }));
  return jsonResponse(releases.filter(Boolean).sort((a, b) => a.releaseDate.localeCompare(b.releaseDate)));
});

const RECAP_DAYS = 7;
const RECAP_DAY_MS = 24 * 60 * 60 * 1000;

// The weekly recap notification's numbers, for the week ending at `?at=` (ISO; default now):
// episodes and movies watched in the 7 days before it, their watch time, and how many episodes
// of tracked shows air in the 7 days after it.
route('GET', '/api/recap', async (params, searchParams) => {
  const at = searchParams.get('at') ? new Date(searchParams.get('at')) : new Date();
  const from = new Date(at.getTime() - RECAP_DAYS * RECAP_DAY_MS);
  const inWeek = iso => iso && new Date(iso) >= from && new Date(iso) <= at;

  const db = await getDb();
  const { movies: watchedMovies, episodes } = await allWatches(db);
  const weekMovies = watchedMovies.filter(row => inWeek(row.watchedAt));
  const weekEpisodes = episodes.filter(ep => inWeek(ep.watchedAt));

  const showIds = [...new Set(weekEpisodes.map(ep => ep.showId))];
  const [movies, shows] = await Promise.all([
    Promise.all(weekMovies.map(row => fetchLocalTmdb(`/movie/${row.tmdbId}`))),
    Promise.all(showIds.map(id => fetchLocalTmdb(`/tv/${id}`))),
  ]);
  const showById = new Map(showIds.map((id, i) => [id, shows[i]]));
  let minutes = movies.reduce((sum, m) => sum + ((m && m.runtime) || 0), 0);
  weekEpisodes.forEach(ep => {
    const show = showById.get(ep.showId);
    minutes += (show && show.episode_run_time && show.episode_run_time[0]) || DEFAULT_EPISODE_RUNTIME_MINUTES;
  });

  const scheduleResponse = await window.fetch('/api/watched/shows/schedule');
  const schedule = scheduleResponse.ok ? await scheduleResponse.json() : [];
  const startDay = localDateString(at);
  const endDay = localDateString(new Date(at.getTime() + RECAP_DAYS * RECAP_DAY_MS));
  const upcomingEpisodes = schedule.filter(ep => ep.airDate > startDay && ep.airDate <= endDay).length;

  return jsonResponse({ episodes: weekEpisodes.length, movies: weekMovies.length, minutes, upcomingEpisodes });
});

// Settings > Reset all data: empties this profile's library (watched, lists and the Watchlist's
// contents, favourites) but keeps the profile, its token and settings. The Watchlist
// itself is recreated empty. The TMDB cache is left alone - it isn't the user's data.
// On an online profile every record is deleted on the account too, so the library is empty on
// every signed-in device (decided with the user); Settings syncs first, so that covers
// everything the account has.
const LIBRARY_STORES = ['lists', 'list_items', 'watched_movies', 'watched_episodes', 'favorites', 'rewatches'];
route('POST', '/api/reset', async () => {
  const db = await getDb();
  const [lists, items, movies, episodes, favorites, rewatches] = await Promise.all(LIBRARY_STORES.map(store => dbGetAll(db, store)));
  const listById = new Map(lists.map(l => [l.id, l]));
  const tombstones = [
    ...items.filter(i => listById.has(i.listId)).map(i => syncTombstone('list_item', listItemSyncKey(listById.get(i.listId).syncId, i.mediaType, i.tmdbId))),
    ...lists.filter(l => !l.isDefault).map(l => syncTombstone('list', l.syncId)),
    ...movies.map(m => syncTombstone('watched_movie', m.tmdbId)),
    ...episodes.map(e => syncTombstone('watched_episode', e.key)),
    ...favorites.map(f => syncTombstone('favorite', f.key)),
    ...rewatches.map(r => syncTombstone('rewatch', r.id)),
  ];
  await new Promise((resolve, reject) => {
    const tx = db.transaction(LIBRARY_STORES, 'readwrite');
    LIBRARY_STORES.forEach(store => tx.objectStore(store).clear());
    tx.objectStore('lists').add(newWatchlistRow());
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
  await recordSyncChanges(db, tombstones);
  recommendationPoolCache.clear();
  return jsonResponse({ ok: true });
});

function getRequestBody(init) {
  if (!init || !init.body) return null;
  try {
    return JSON.parse(init.body);
  } catch (error) {
    return null;
  }
}

window.fetch = async function shimmedFetch(input, init) {
  const url = new URL(typeof input === 'string' ? input : input.url, window.location.origin);

  if (url.pathname.startsWith('/api/tmdb/')) {
    return handleTmdbPassthrough(url.pathname, url.search);
  }

  if (url.pathname.startsWith('/api/')) {
    const method = ((init && init.method) || 'GET').toUpperCase();
    const result = await dispatchLocalApi(method, url.pathname, url.searchParams, async () => getRequestBody(init));
    if (result.handled) return result.response;
  }

  return originalFetch(input, init);
};
