// What the Stremio addon (routes/stremio.js, stremioCatalogs.js) needs to know about titles,
// kept in the imdb_tmdb table and shared by every account: Stremio speaks IMDb ids, Watchlog's
// records TMDB ids.
//
// - imdbToTmdb: an IMDb id -> its TMDB id and display fields, with TMDB's /find, once per title.
// - titleDetails: a TMDB id -> its IMDb id, display fields and, for a show, which episodes have
//   aired, with /movie/{id} or /tv/{id} (external_ids appended); shows are asked again after a
//   day (new episodes), movies after a month.
// TMDB is asked with the owner's token (TMDB_TOKEN), counted in the proxy's overall daily cap and
// paused by its switch, like notifications.js. When it can't be asked, TmdbLater is thrown and the
// caller tries again later.

import { rateLimit } from './auth.js';
import { getSettings } from './settings.js';

const TMDB_API = 'https://api.themoviedb.org/3';
const TMDB_TIMEOUT_MS = 8000;
const DAY_SECONDS = 24 * 60 * 60;
const DAY_MS = DAY_SECONDS * 1000;

export const TITLE_LIMITS = {
  notFoundRetryMs: 7 * DAY_MS,
  showDetailsMs: DAY_MS,
  movieDetailsMs: 30 * DAY_MS,
};

export class TmdbLater extends Error {}

// TMDB's answer to `path`, or null for a 404. Throws TmdbLater when it can't be asked now.
export async function askTmdb(env, path, { now = new Date(), fetchImpl = fetch } = {}) {
  const settings = await getSettings(env);
  if (String(env.TMDB_PROXY || 'on').toLowerCase() === 'off' || settings.tmdbProxy === 'off' || !env.TMDB_TOKEN) {
    throw new TmdbLater('TMDB is paused or not set up');
  }
  try {
    await rateLimit(env, 'tmdb:all', settings.tmdbDailyCap, DAY_SECONDS, now);
  } catch (error) {
    throw new TmdbLater('the daily TMDB cap is reached');
  }
  let response;
  try {
    response = await fetchImpl(`${TMDB_API}/${path}`, {
      headers: { accept: 'application/json', Authorization: `Bearer ${env.TMDB_TOKEN}` },
      signal: AbortSignal.timeout(TMDB_TIMEOUT_MS),
    });
  } catch (error) {
    throw new TmdbLater("couldn't reach TMDB");
  }
  if (response.status === 404) return null;
  if (!response.ok) throw new TmdbLater(`TMDB answered ${response.status}`);
  try {
    return await response.json();
  } catch (error) {
    throw new TmdbLater('TMDB sent something unreadable');
  }
}

// The fields a watched record or a Stremio row shows ({ title, year, releaseDate, posterPath,
// voteAverage }, as the app's standardItem.js).
export function tmdbSummary(raw, mediaType) {
  const releaseDate = (mediaType === 'movie' ? raw.release_date : raw.first_air_date) || null;
  return {
    title: raw.title || raw.name || raw.original_title || raw.original_name || null,
    year: releaseDate ? releaseDate.split('-')[0] : null,
    releaseDate,
    posterPath: raw.poster_path || null,
    voteAverage: typeof raw.vote_average === 'number' ? raw.vote_average : null,
  };
}

// A show's aired episodes, as stored: { seasons: [[season, episodeCount]], last: [season, episode] }
// from /tv/{id}'s seasons and last_episode_to_air (specials left out), as the app's
// airedEpisodeKeys does, so no season has to be fetched.
function airedFacts(show) {
  const last = show.last_episode_to_air;
  return {
    seasons: (show.seasons || [])
      .filter(s => s && s.season_number > 0 && s.episode_count > 0)
      .map(s => [s.season_number, s.episode_count]),
    last: last && last.season_number > 0 ? [last.season_number, last.episode_number] : null,
  };
}

// [[season, episode], ...] of every aired episode, from airedFacts.
export function airedEpisodes(facts) {
  if (!facts || !facts.last) return [];
  const [lastSeason, lastEpisode] = facts.last;
  const episodes = [];
  facts.seasons
    .filter(([season]) => season <= lastSeason)
    .sort((a, b) => a[0] - b[0])
    .forEach(([season, count]) => {
      const upTo = season === lastSeason ? Math.min(count, lastEpisode) : count;
      for (let episode = 1; episode <= upTo; episode++) episodes.push([season, episode]);
    });
  return episodes;
}

async function storeTitle(env, imdbId, mediaType, tmdbId, data, now, detailsAt = null) {
  await env.DB.prepare(
    `INSERT INTO imdb_tmdb (imdb_id, media_type, tmdb_id, data, fetched_at, details_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (imdb_id) DO UPDATE SET media_type = excluded.media_type, tmdb_id = excluded.tmdb_id, data = excluded.data,
       fetched_at = excluded.fetched_at, details_at = COALESCE(excluded.details_at, imdb_tmdb.details_at)`
  ).bind(imdbId, mediaType, tmdbId, data ? JSON.stringify(data) : null, now.toISOString(), detailsAt).run();
}

// { tmdbId, data } for an IMDb id, or null when TMDB has none.
export async function imdbToTmdb(env, imdbId, mediaType, { now = new Date(), fetchImpl = fetch } = {}) {
  const stored = await env.DB.prepare('SELECT * FROM imdb_tmdb WHERE imdb_id = ?').bind(imdbId).first();
  if (stored && stored.media_type === mediaType) {
    if (stored.tmdb_id) return { tmdbId: stored.tmdb_id, data: stored.data ? JSON.parse(stored.data) : {} };
    if (now.getTime() - Date.parse(stored.fetched_at) < TITLE_LIMITS.notFoundRetryMs) return null;
  }
  const found = await askTmdb(env, `find/${encodeURIComponent(imdbId)}?external_source=imdb_id`, { now, fetchImpl });
  const match = (((found && (mediaType === 'movie' ? found.movie_results : found.tv_results)) || [])[0]) || null;
  const data = match ? tmdbSummary(match, mediaType) : null;
  // Keep what an earlier details lookup stored (aired episodes) when /find only adds the summary.
  const kept = stored && stored.tmdb_id === (match && match.id) && stored.data ? JSON.parse(stored.data) : {};
  await storeTitle(env, imdbId, mediaType, match ? match.id : null, data ? { ...kept, ...data } : null, now);
  return match ? { tmdbId: match.id, data: { ...kept, ...data } } : null;
}

// What's stored for a TMDB id, or null if nothing (or nothing fresh enough for `maxAgeMs`).
export async function storedDetails(env, mediaType, tmdbId) {
  const row = await env.DB.prepare('SELECT * FROM imdb_tmdb WHERE media_type = ? AND tmdb_id = ? ORDER BY details_at DESC LIMIT 1')
    .bind(mediaType, tmdbId).first();
  if (!row) return null;
  return { imdbId: row.imdb_id.startsWith('tt') ? row.imdb_id : null, data: row.data ? JSON.parse(row.data) : {}, detailsAt: row.details_at };
}

export function detailsFresh(details, mediaType, now) {
  if (!details || !details.detailsAt) return false;
  const maxAge = mediaType === 'tv' ? TITLE_LIMITS.showDetailsMs : TITLE_LIMITS.movieDetailsMs;
  return now.getTime() - Date.parse(details.detailsAt) < maxAge;
}

// { imdbId (null when TMDB knows none), data } for a TMDB id: the display fields and, for a show,
// `aired` (airedFacts). Asks TMDB only when what's stored is missing or stale. Null when TMDB
// doesn't know the id.
export async function titleDetails(env, mediaType, tmdbId, { now = new Date(), fetchImpl = fetch } = {}) {
  const stored = await storedDetails(env, mediaType, tmdbId);
  if (detailsFresh(stored, mediaType, now)) return stored;
  const raw = await askTmdb(env, `${mediaType}/${Number(tmdbId)}?append_to_response=external_ids&language=en-US`, { now, fetchImpl });
  if (!raw) return null;
  const imdbId = (raw.external_ids && raw.external_ids.imdb_id) || raw.imdb_id || null;
  const data = { ...tmdbSummary(raw, mediaType), ...(mediaType === 'tv' ? { aired: airedFacts(raw) } : {}) };
  // A title with no IMDb id is remembered under a stand-in key, so it isn't asked about every time.
  const key = imdbId && /^tt\d+$/.test(imdbId) ? imdbId : `none:${mediaType}:${Number(tmdbId)}`;
  await storeTitle(env, key, mediaType, Number(tmdbId), data, now, now.toISOString());
  return { imdbId: key.startsWith('tt') ? key : null, data, detailsAt: now.toISOString() };
}
