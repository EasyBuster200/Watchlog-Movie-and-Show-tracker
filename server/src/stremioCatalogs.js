// The Watchlog rows the addon adds to Stremio's home screen and Discover (routes/stremio.js):
// the Watchlist (movies, shows), Keep watching, and one row per list. Built from what the account
// has synced (sync_records), so they match the person's devices after their next sync.
//
// Stremio keeps the manifest it got at install and doesn't ask for it again, so the rows (one
// per list) are those of the moment the addon was installed; installing the same link again
// replaces it in place (Settings says so). The rows' contents are always current.
//
// Stremio needs IMDb ids, a name and a poster for each title; the records only have TMDB ids, so
// each title is looked up once (stremioTitles.js's titleDetails, kept in imdb_tmdb), at most
// CATALOG_LIMITS.lookupsPerRequest per request, for the free plan's limits. A title not looked up
// yet is left out and appears on a later load; one with no IMDb id can't appear in Stremio.

import { titleDetails, storedDetails, detailsFresh, airedEpisodes, TmdbLater } from './stremioTitles.js';

export const CATALOG_LIMITS = { pageSize: 100, lookupsPerRequest: 15, lists: 20, keepWatchingDays: 30 };
const IMAGE_BASE = 'https://image.tmdb.org/t/p/w342';
const WATCHLIST = 'watchlist';
const DAY_MS = 24 * 60 * 60 * 1000;

const stremioType = mediaType => (mediaType === 'movie' ? 'movie' : 'series');
const mediaTypeOf = type => (type === 'movie' ? 'movie' : 'tv');

// The account's own lists that have something in them: [{ syncId, name, movie, tv }] (counts).
async function listsWithItems(env, accountId) {
  const { results } = await env.DB.prepare(
    `SELECT l.record_key AS sync_id, json_extract(l.data, '$.name') AS name,
            SUM(json_extract(i.data, '$.mediaType') = 'movie') AS movie, SUM(json_extract(i.data, '$.mediaType') = 'tv') AS tv
       FROM sync_records l
       JOIN sync_records i ON i.account_id = l.account_id AND i.kind = 'list_item' AND i.deleted = 0 AND json_extract(i.data, '$.list') = l.record_key
      WHERE l.account_id = ? AND l.kind = 'list' AND l.deleted = 0
      GROUP BY l.record_key ORDER BY lower(json_extract(l.data, '$.name')) LIMIT ?`
  ).bind(accountId, CATALOG_LIMITS.lists).all();
  return results.map(r => ({ syncId: r.sync_id, name: r.name || 'A list', movie: r.movie || 0, tv: r.tv || 0 }));
}

// The manifest's catalogs for this account.
export async function manifestCatalogs(env, accountId) {
  const extra = [{ name: 'skip', isRequired: false }];
  const catalogs = [
    { type: 'movie', id: 'watchlog-watchlist', name: 'Watchlog: Watchlist', extra },
    { type: 'series', id: 'watchlog-watchlist', name: 'Watchlog: Watchlist', extra },
    { type: 'series', id: 'watchlog-keep-watching', name: 'Watchlog: Keep watching', extra },
  ];
  for (const list of await listsWithItems(env, accountId)) {
    ['movie', 'tv'].forEach(mediaType => {
      if (list[mediaType]) catalogs.push({ type: stremioType(mediaType), id: `watchlog-list-${list.syncId}`, name: `Watchlog: ${list.name}`, extra });
    });
  }
  return catalogs;
}

// 'catalog/movie/watchlog-watchlist/skip=100.json' -> { type, id, skip }, or null.
export function parseCatalogPath(path) {
  const [resource, type, id, extraText, ...rest] = String(path).replace(/\.json$/, '').split('/');
  if (resource !== 'catalog' || rest.length || !['movie', 'series'].includes(type) || !/^watchlog-[A-Za-z0-9_-]{1,80}$/.test(id || '')) return null;
  const skip = Number(new URLSearchParams(extraText || '').get('skip') || 0);
  return { type, id, skip: Number.isInteger(skip) && skip >= 0 ? skip : 0 };
}

// TMDB ids on a list (the Watchlist is the list 'watchlist'), newest added first.
async function listTitleIds(env, accountId, listSyncId, mediaType, skip) {
  const { results } = await env.DB.prepare(
    `SELECT json_extract(data, '$.tmdbId') AS tmdb_id FROM sync_records
      WHERE account_id = ? AND kind = 'list_item' AND deleted = 0
        AND json_extract(data, '$.list') = ? AND json_extract(data, '$.mediaType') = ?
      ORDER BY json_extract(data, '$.addedAt') DESC LIMIT ? OFFSET ?`
  ).bind(accountId, listSyncId, mediaType, CATALOG_LIMITS.pageSize, skip).all();
  return results.map(r => Number(r.tmdb_id)).filter(Boolean);
}

// Looks titles up, within the request's budget. -> Map tmdbId -> details (or null when unknown).
async function detailsFor(env, mediaType, tmdbIds, { now, fetchImpl, needFresh = false }) {
  const found = new Map();
  let lookups = 0;
  let tmdbAvailable = true;
  for (const tmdbId of tmdbIds) {
    const stored = await storedDetails(env, mediaType, tmdbId);
    const usable = stored && stored.detailsAt && (!needFresh || detailsFresh(stored, mediaType, now));
    if (usable || !tmdbAvailable || lookups >= CATALOG_LIMITS.lookupsPerRequest) {
      if (stored && stored.detailsAt) found.set(tmdbId, stored);
      continue;
    }
    lookups++;
    try {
      found.set(tmdbId, await titleDetails(env, mediaType, tmdbId, { now, fetchImpl }));
    } catch (error) {
      if (!(error instanceof TmdbLater)) throw error;
      tmdbAvailable = false;
      if (stored && stored.detailsAt) found.set(tmdbId, stored);
    }
  }
  return found;
}

function metaFor(details, type) {
  if (!details || !details.imdbId) return null;
  const data = details.data || {};
  const meta = { id: details.imdbId, type, name: data.title || 'Untitled' };
  if (data.posterPath) meta.poster = `${IMAGE_BASE}${data.posterPath}`;
  if (data.year) meta.releaseInfo = String(data.year);
  return meta;
}

// Shows watched in the last 30 days with aired episodes not watched yet, most recent first.
async function keepWatching(env, accountId, skip, { now, fetchImpl }) {
  const since = new Date(now.getTime() - CATALOG_LIMITS.keepWatchingDays * DAY_MS).toISOString();
  const { results: recent } = await env.DB.prepare(
    `SELECT json_extract(data, '$.showId') AS show_id, MAX(json_extract(data, '$.watchedAt')) AS last
       FROM sync_records WHERE account_id = ? AND kind = 'watched_episode' AND deleted = 0
      GROUP BY show_id HAVING last >= ? ORDER BY last DESC LIMIT 100`
  ).bind(accountId, since).all();
  const showIds = recent.map(r => Number(r.show_id)).filter(Boolean);
  if (!showIds.length) return [];
  const { results: watchedRows } = await env.DB.prepare(
    "SELECT record_key FROM sync_records WHERE account_id = ? AND kind = 'watched_episode' AND deleted = 0"
  ).bind(accountId).all();
  const watched = new Set(watchedRows.map(r => r.record_key));
  const details = await detailsFor(env, 'tv', showIds, { now, fetchImpl, needFresh: true });
  return showIds
    .filter(showId => {
      const show = details.get(showId);
      if (!show) return false;
      return airedEpisodes(show.data.aired).some(([s, e]) => !watched.has(`${showId}:${s}:${e}`));
    })
    .slice(skip, skip + CATALOG_LIMITS.pageSize)
    .map(showId => details.get(showId));
}

// { metas } for one catalog request.
export async function catalogMetas(env, accountId, request, { now = new Date(), fetchImpl = fetch } = {}) {
  const mediaType = mediaTypeOf(request.type);
  if (request.id === 'watchlog-keep-watching') {
    if (request.type !== 'series') return [];
    return (await keepWatching(env, accountId, request.skip, { now, fetchImpl })).map(d => metaFor(d, 'series')).filter(Boolean);
  }
  let listSyncId;
  if (request.id === 'watchlog-watchlist') listSyncId = WATCHLIST;
  else if (request.id.startsWith('watchlog-list-')) listSyncId = request.id.slice('watchlog-list-'.length);
  else return [];
  const ids = await listTitleIds(env, accountId, listSyncId, mediaType, request.skip);
  const details = await detailsFor(env, mediaType, ids, { now, fetchImpl });
  return ids.map(id => metaFor(details.get(id), request.type)).filter(Boolean);
}
