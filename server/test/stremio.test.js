// The Stremio addon (routes/stremio.js). Event sequences are shaped like what the spike recorded
// from real Stremio apps (16-21 December 2026): a first start with the previous episode's length
// (or 0 on Stremio Web), seek bursts, a pause just after the final stop, stops hours late.

import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { parsePlayerEvent, handlePlayerEvent, parseLibraryEvent, handleLibraryEvent, runStremioJobs, STREMIO_RULES } from '../src/routes/stremio.js';
import { CATALOG_LIMITS } from '../src/stremioCatalogs.js';
import { runCleanup } from '../src/cleanup.js';
import { createEnv, createCtx, ORIGIN, signupEmail } from './helpers.js';

const VAULT_KEY = Buffer.alloc(32, 7).toString('base64');
const MOVIE = { imdb: 'tt1517268', tmdbId: 346698, title: 'Barbie', release: '2023-07-19' };
const SHOW = { imdb: 'tt2861424', tmdbId: 60625, name: 'Rick and Morty' };

// A fake TMDB: /find for the titles above, and /movie/{id} and /tv/{id} with external_ids. Extra
// movies tt9000001.. are TMDB ids 1.. (id 13 has no IMDb id). The show has seasons 1 (10
// episodes) and 2 (10, of which 4 have aired) and specials. Counts the requests.
const SHOW_AIRED = 14;
function fakeTmdb() {
  const calls = [];
  const json = body => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  const movie = id => (id === MOVIE.tmdbId
    ? { id, title: MOVIE.title, release_date: MOVIE.release, poster_path: '/barbie.jpg', vote_average: 7, imdb_id: MOVIE.imdb }
    : { id, title: `Movie ${id}`, release_date: '2020-01-01', poster_path: `/m${id}.jpg`, vote_average: 6, imdb_id: id === 13 ? null : `tt${9000000 + id}` });
  const show = { id: SHOW.tmdbId, name: SHOW.name, first_air_date: '2013-12-02', poster_path: '/rm.jpg', vote_average: 8.7,
    seasons: [{ season_number: 0, episode_count: 3 }, { season_number: 1, episode_count: 10 }, { season_number: 2, episode_count: 10 }],
    last_episode_to_air: { season_number: 2, episode_number: 4 }, external_ids: { imdb_id: SHOW.imdb } };
  const fetchImpl = async url => {
    calls.push(String(url));
    const path = String(url).replace('https://api.themoviedb.org/3/', '');
    const find = /^find\/([^?]+)/.exec(path);
    if (find) {
      const body = { movie_results: [], tv_results: [] };
      if (find[1] === MOVIE.imdb) body.movie_results.push(movie(MOVIE.tmdbId));
      if (find[1] === SHOW.imdb) body.tv_results.push(show);
      return json(body);
    }
    const details = /^(movie|tv)\/(\d+)\?/.exec(path);
    if (details && details[1] === 'movie') { const m = movie(Number(details[2])); return json({ ...m, external_ids: { imdb_id: m.imdb_id } }); }
    if (details && Number(details[2]) === SHOW.tmdbId) return json(show);
    return new Response('{}', { status: 404 });
  };
  return { calls, fetchImpl };
}

function makeEnv(overrides = {}) {
  return createEnv({ TOKEN_ENCRYPTION_KEY: VAULT_KEY, TMDB_TOKEN: 'tmdb-test', ...overrides });
}

async function call(env, method, path, { token, headers = {} } = {}) {
  const all = { 'CF-Connecting-IP': '203.0.113.9', ...headers };
  if (token) all.Authorization = `Bearer ${token}`;
  const ctx = createCtx();
  const response = await worker.fetch(new Request(ORIGIN + path, { method, headers: all }), env, ctx);
  await Promise.all(ctx.waits);
  const text = await response.text();
  return { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : null };
}

let ipCount = 1;
async function person(env) {
  const ctx = createCtx();
  const response = await worker.fetch(new Request(`${ORIGIN}/v1/accounts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': `198.51.100.${ipCount++}` },
    body: JSON.stringify({ displayName: 'Duarte', deviceName: 'Phone', ...(await signupEmail(env)) }),
  }), env, ctx);
  const body = await response.json();
  assert.equal(response.status, 201);
  return { id: body.account.id, token: body.token };
}

function records(env, who, kind) {
  return env.DB.sqlite.prepare('SELECT record_key, data, deleted FROM sync_records WHERE account_id = ? AND kind = ? ORDER BY seq')
    .all(who.id, kind).map(r => ({ key: r.record_key, data: r.data ? JSON.parse(r.data) : null, deleted: r.deleted }));
}

let seq = 1000;
function putRecord(env, who, kind, key, data) {
  env.DB.sqlite.prepare('INSERT INTO sync_records (account_id, kind, record_key, data, deleted, updated_at, seq) VALUES (?, ?, ?, ?, 0, ?, ?)')
    .run(who.id, kind, key, JSON.stringify(data), '2026-12-01T00:00:00.000Z', seq++);
}

function plays(env, who) {
  return env.DB.sqlite.prepare('SELECT video_id, state, result, start_position, last_position, duration FROM stremio_plays WHERE account_id = ? ORDER BY id').all(who.id).map(r => ({ ...r }));
}

// Feeds events to handlePlayerEvent with a clock: [seconds after `start`, 'player/...' path].
async function feed(env, who, events, { start = Date.parse('2026-12-19T00:30:00Z'), fetchImpl } = {}) {
  for (const [seconds, path] of events) {
    const event = parsePlayerEvent(path);
    assert.ok(event, `parses ${path}`);
    await handlePlayerEvent(env, who.id, event, { now: new Date(start + seconds * 1000), fetchImpl });
  }
}

const ep = (season, episode, action, position, duration) => `player/series/${SHOW.imdb}:${season}:${episode}/action=${action}&currentTime=${position}&duration=${duration}.json`;
const mv = (action, position, duration) => `player/movie/${MOVIE.imdb}/action=${action}&currentTime=${position}&duration=${duration}.json`;

test('parsing: player events about IMDb titles only', () => {
  assert.deepEqual(parsePlayerEvent(ep(1, 3, 'stop', 1245914, 1315871)), {
    type: 'series', videoId: `${SHOW.imdb}:1:3`, imdbId: SHOW.imdb, season: 1, episode: 3, action: 'stop', position: 1245914, duration: 1315871,
  });
  assert.equal(parsePlayerEvent(mv('pause', 1834292, 10349130)).videoId, MOVIE.imdb);
  assert.equal(parsePlayerEvent('player/movie/kitsu:123/action=stop&currentTime=1&duration=2.json'), null, 'not an IMDb id');
  assert.equal(parsePlayerEvent(`player/series/${SHOW.imdb}/action=stop&currentTime=1&duration=2.json`), null, 'a show needs an episode');
  assert.equal(parsePlayerEvent(`player/movie/${MOVIE.imdb}:1:2/action=stop&currentTime=1&duration=2.json`), null, 'a movie has none');
  assert.equal(parsePlayerEvent(`player/movie/${MOVIE.imdb}/action=seek&currentTime=1&duration=2.json`), null);
  assert.equal(parsePlayerEvent('library/series/tt2861424/action=watched.json'), null);
  assert.equal(parsePlayerEvent(mv('start', 'abc', -5)).position, 0, 'nonsense numbers become 0');
});

test('the link: make, show again, install, replace, disconnect', async () => {
  const env = makeEnv();
  const me = await person(env);
  assert.deepEqual((await call(env, 'GET', '/v1/account/stremio', { token: me.token })).body, { connected: false });
  assert.equal((await call(env, 'GET', '/v1/account/stremio')).status, 401, 'signed in only');

  const made = (await call(env, 'POST', '/v1/account/stremio', { token: me.token })).body;
  assert.equal(made.connected, true);
  assert.match(made.manifestUrl, new RegExp(`^${ORIGIN}/v1/stremio/[A-Za-z0-9_-]{43}/manifest\\.json$`));
  assert.equal((await call(env, 'GET', '/v1/account/stremio', { token: me.token })).body.manifestUrl, made.manifestUrl, 'shown again');
  const stored = env.DB.sqlite.prepare('SELECT secret_hash, secret_encrypted FROM stremio_links').get();
  assert.ok(!made.manifestUrl.includes(stored.secret_hash) && !String(stored.secret_encrypted).includes(made.manifestUrl.split('/')[5]), 'the secret is never stored as it is');

  const path = new URL(made.manifestUrl).pathname;
  const manifest = await call(env, 'GET', path, { headers: { Origin: 'https://web.stremio.com' } });
  assert.equal(manifest.status, 200);
  assert.equal(manifest.headers.get('Access-Control-Allow-Origin'), '*', 'Stremio Web may call it');
  assert.deepEqual(manifest.body.resources, ['catalog', 'player', 'library']);
  assert.deepEqual(manifest.body.idPrefixes, ['tt']);
  assert.equal((await call(env, 'GET', path)).status, 200, 'the apps send no Origin');
  const preflight = await worker.fetch(new Request(ORIGIN + path, { method: 'OPTIONS', headers: { Origin: 'https://web.stremio.com' } }), env, createCtx());
  assert.equal(preflight.status, 204);
  assert.equal((await call(env, 'GET', '/v1/account/stremio', { token: me.token, headers: { Origin: 'https://web.stremio.com' } })).status, 403, 'only the addon addresses are open');

  assert.equal((await call(env, 'GET', '/v1/stremio/not-a-secret/manifest.json')).status, 404);
  assert.equal((await call(env, 'GET', `/v1/stremio/${'a'.repeat(43)}/manifest.json`)).status, 404);

  const replaced = (await call(env, 'POST', '/v1/account/stremio', { token: me.token })).body;
  assert.notEqual(replaced.manifestUrl, made.manifestUrl);
  assert.equal((await call(env, 'GET', path)).status, 404, 'a new link stops the old one');
  assert.equal((await call(env, 'DELETE', '/v1/account/stremio', { token: me.token })).status, 204);
  assert.equal((await call(env, 'GET', new URL(replaced.manifestUrl).pathname)).status, 404, 'disconnected');
  assert.deepEqual((await call(env, 'GET', '/v1/account/stremio', { token: me.token })).body, { connected: false });
});

test('without the encryption key the link is shown once', async () => {
  const env = makeEnv({ TOKEN_ENCRYPTION_KEY: undefined });
  const me = await person(env);
  const made = (await call(env, 'POST', '/v1/account/stremio', { token: me.token })).body;
  assert.ok(made.manifestUrl);
  assert.equal((await call(env, 'GET', '/v1/account/stremio', { token: me.token })).body.manifestUrl, null);
  assert.equal((await call(env, 'GET', new URL(made.manifestUrl).pathname)).status, 200, 'it still works');
});

test('a movie played to the end through the addon: marked watched, off the Watchlist, shown in Settings', async () => {
  const env = makeEnv();
  const me = await person(env);
  putRecord(env, me, 'list_item', `watchlist:movie:${MOVIE.tmdbId}`, { list: 'watchlist', mediaType: 'movie', tmdbId: MOVIE.tmdbId });
  const tmdb = fakeTmdb();
  const original = globalThis.fetch;
  globalThis.fetch = tmdb.fetchImpl;
  try {
    const { manifestUrl } = (await call(env, 'POST', '/v1/account/stremio', { token: me.token })).body;
    const base = new URL(manifestUrl).pathname.replace(/manifest\.json$/, '');
    const send = path => call(env, 'GET', base + path.replace(/:/g, '%3A'), { headers: { Origin: 'https://web.stremio.com' } });
    // Stremio Web: the first start has no length yet.
    for (const path of [mv('start', 0, 0), mv('start', 1826129, 10349130), mv('pause', 1834292, 10349130)]) {
      const reply = await send(path);
      assert.equal(reply.status, 200);
      assert.deepEqual(reply.body, {});
    }
    // The reply comes before the 30 seconds are up, so the play only has its first event; the
    // stop carries everything that matters.
    await send(mv('stop', 10358605, 10358720));
    await send(mv('pause', 10358605, 10358720)); // just after the stop: must not reopen it

    assert.deepEqual(records(env, me, 'watched_movie').map(r => r.key), [String(MOVIE.tmdbId)]);
    const [watched] = records(env, me, 'watched_movie');
    assert.equal(watched.data.title, MOVIE.title);
    assert.equal(watched.data.year, '2023');
    assert.equal(watched.data.posterPath, '/barbie.jpg');
    assert.ok(watched.data.watchedAt);
    assert.deepEqual(records(env, me, 'list_item'), [{ key: `watchlist:movie:${MOVIE.tmdbId}`, data: null, deleted: 1 }], 'off the Watchlist');
    assert.deepEqual(plays(env, me).map(p => [p.state, p.result]), [['done', 'watched']], 'one play');
    assert.equal(tmdb.calls.length, 1);

    const status = (await call(env, 'GET', '/v1/account/stremio', { token: me.token })).body;
    assert.ok(status.lastEventAt);
    assert.deepEqual(status.recent.map(r => [r.mediaType, r.title, r.rewatch]), [['movie', MOVIE.title, false]]);

    // The account syncs it like any other change.
    const ctx = createCtx();
    const synced = await (await worker.fetch(new Request(`${ORIGIN}/v1/sync`, {
      method: 'POST', headers: { Authorization: `Bearer ${me.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ since: 0 }),
    }), env, ctx)).json();
    assert.ok(synced.changes.some(c => c.kind === 'watched_movie' && c.key === String(MOVIE.tmdbId)));

    // Library events are answered too; unknown resources and rows aren't.
    assert.deepEqual((await send(`library/series/${SHOW.imdb}/action=unwatched.json`)).body, {});
    assert.equal((await send('catalog/movie/top.json')).status, 404);
    assert.equal((await send(`meta/movie/${MOVIE.imdb}.json`)).status, 404);
    assert.equal(records(env, me, 'watched_episode').length, 0);
  } finally {
    globalThis.fetch = original;
  }
});

test('stopped before 90%: in progress, nothing written; a resumed play finishing later counts', async () => {
  const env = makeEnv();
  const me = await person(env);
  const tmdb = fakeTmdb();
  await feed(env, me, [
    [0, ep(1, 3, 'start', 668901, 1315858)], [1, ep(1, 3, 'pause', 669066, 1315858)], [2, ep(1, 3, 'start', 669066, 1315858)],
    [8, ep(1, 3, 'pause', 673986, 1315858)], [34, ep(1, 3, 'stop', 673986, 1315858)],
  ], { fetchImpl: tmdb.fetchImpl });
  assert.deepEqual(plays(env, me).map(p => p.state), ['in_progress']);
  assert.equal(records(env, me, 'watched_episode').length, 0);
  assert.equal(tmdb.calls.length, 0, 'TMDB is only asked about finished plays');

  // Days later, resumed at 72.6% (not the first 10%) and finished: still the first watch.
  await feed(env, me, [[0, ep(1, 3, 'start', 954678, 1315872)], [342, ep(1, 3, 'pause', 1245914, 1315871)], [342, ep(1, 3, 'stop', 1245914, 1315871)]],
    { start: Date.parse('2026-12-19T00:31:00Z'), fetchImpl: tmdb.fetchImpl });
  assert.deepEqual(records(env, me, 'watched_episode'), [{
    key: `${SHOW.tmdbId}:1:3`, deleted: 0,
    data: { showId: SHOW.tmdbId, seasonNumber: 1, episodeNumber: 3, watchedAt: '2026-12-19T00:36:42.000Z' },
  }]);
});

test('next episode: the first start carries the previous length, the stop sets it right', async () => {
  const env = makeEnv();
  const me = await person(env);
  const tmdb = fakeTmdb();
  await feed(env, me, [
    // Episode 4 starts with episode 3's length, then the right one arrives.
    [0, ep(1, 4, 'start', 1, 1315871)], [0, ep(1, 4, 'start', 1, 1315871)], [0, ep(1, 4, 'pause', 1, 1315871)],
    [13, ep(1, 4, 'start', 21868, 1265055)],
    // A seek burst: none of these may open a second play.
    [13, ep(1, 4, 'pause', 50050, 1265055)], [14, ep(1, 4, 'start', 60104, 1265055)], [14, ep(1, 4, 'pause', 100100, 1265055)],
    [2142, ep(1, 4, 'pause', 1164073, 1265055)], [2142, ep(1, 4, 'stop', 1164073, 1265055)],
    [2144, ep(1, 5, 'start', 1, 1265055)],
  ], { fetchImpl: tmdb.fetchImpl });
  assert.deepEqual(plays(env, me).map(p => [p.video_id, p.state, p.duration]), [
    [`${SHOW.imdb}:1:4`, 'done', 1265055],
    [`${SHOW.imdb}:1:5`, 'playing', 1265055],
  ]);
  assert.deepEqual(records(env, me, 'watched_episode').map(r => r.key), [`${SHOW.tmdbId}:1:4`], '92% counts');
  assert.equal(tmdb.calls.length, 1);
});

test('already watched: a rewatch only when the play started in the first 10%', async () => {
  const env = makeEnv();
  const me = await person(env);
  const tmdb = fakeTmdb();
  putRecord(env, me, 'watched_movie', String(MOVIE.tmdbId), { tmdbId: MOVIE.tmdbId, watchedAt: '2026-01-01T00:00:00.000Z' });
  putRecord(env, me, 'watched_episode', `${SHOW.tmdbId}:1:9`, { showId: SHOW.tmdbId, seasonNumber: 1, episodeNumber: 9, watchedAt: '2026-12-20T00:13:40.000Z' });

  await feed(env, me, [[0, mv('start', 0, 6843837)], [60, mv('pause', 3000000, 6843837)], [7000, mv('stop', 6800000, 6843837)]], { fetchImpl: tmdb.fetchImpl });
  // Resumed the next morning at 93% and finished: not counted twice.
  await feed(env, me, [[0, ep(1, 9, 'start', 1251841, 1340133)], [90, ep(1, 9, 'stop', 1337965, 1340133)]], { start: Date.parse('2026-12-20T09:14:18Z'), fetchImpl: tmdb.fetchImpl });

  const rewatches = records(env, me, 'rewatch');
  assert.equal(rewatches.length, 1);
  assert.equal(rewatches[0].data.target, `movie:${MOVIE.tmdbId}`);
  assert.equal(rewatches[0].data.mediaType, 'movie');
  assert.equal(rewatches[0].data.title, MOVIE.title);
  assert.deepEqual(plays(env, me).map(p => p.result), ['rewatch', 'already']);
  assert.equal(records(env, me, 'watched_movie').length, 1, 'the first watch is left alone');

  // An episode rewatch from the start.
  await feed(env, me, [[0, ep(1, 9, 'start', 1, 1340133)], [1300, ep(1, 9, 'stop', 1330000, 1340133)]], { start: Date.parse('2026-12-21T09:00:00Z'), fetchImpl: tmdb.fetchImpl });
  const episodeRewatch = records(env, me, 'rewatch')[1];
  assert.deepEqual({ ...episodeRewatch.data, watchedAt: null }, {
    target: `tv:${SHOW.tmdbId}:1:9`, mediaType: 'tv', tmdbId: SHOW.tmdbId, showId: SHOW.tmdbId, seasonNumber: 1, episodeNumber: 9, watchedAt: null,
  });
});

test('seek bursts are written at most every 30 seconds; the stop always counts', async () => {
  const env = makeEnv();
  const me = await person(env);
  const writes = () => env.DB.sqlite.prepare('SELECT last_position, last_write_at FROM stremio_plays').get();
  await feed(env, me, [[0, ep(1, 9, 'start', 1, 1340133)], [10, ep(1, 9, 'pause', 30909, 1340133)], [11, ep(1, 9, 'start', 40909, 1340133)]]);
  assert.equal(writes().last_position, 1, 'within 30 seconds: not written');
  await feed(env, me, [[STREMIO_RULES.writeEveryMs / 1000 + 1, ep(1, 9, 'pause', 589252, 1340133)]]);
  assert.equal(writes().last_position, 589252);
});

test('no stop: judged on the last position after 6 quiet hours', async () => {
  const env = makeEnv();
  const me = await person(env);
  const tmdb = fakeTmdb();
  const start = Date.parse('2026-12-20T00:05:41Z');
  // Paused at 93.4%, then the phone went to sleep: no stop.
  await feed(env, me, [[0, ep(1, 9, 'start', 778486, 1340133)], [479, ep(1, 9, 'pause', 1251841, 1340133)]], { start });
  // And a movie stopped mid-way by a killed app, last seen at 40%.
  await feed(env, me, [[0, mv('start', 0, 6843837)], [2000, mv('pause', 2737534, 6843837)]], { start });

  const early = await runStremioJobs(env, { now: new Date(start + 5 * 3600 * 1000), fetchImpl: tmdb.fetchImpl });
  assert.equal(early.settled, 0, 'not yet');
  const later = await runStremioJobs(env, { now: new Date(start + 7 * 3600 * 1000), fetchImpl: tmdb.fetchImpl });
  assert.equal(later.settled, 2);
  assert.deepEqual(records(env, me, 'watched_episode').map(r => [r.key, r.data.watchedAt]), [[`${SHOW.tmdbId}:1:9`, '2026-12-20T00:13:40.000Z']], 'dated when it was last seen');
  assert.equal(records(env, me, 'watched_movie').length, 0);
  assert.deepEqual(plays(env, me).map(p => p.state), ['done', 'in_progress']);
});

test('TMDB paused: a finished play waits and is marked by the hourly job; no match is remembered', async () => {
  const env = makeEnv({ TMDB_TOKEN: undefined });
  const me = await person(env);
  const tmdb = fakeTmdb();
  const start = Date.parse('2026-12-21T00:00:00Z');
  await feed(env, me, [[0, mv('start', 0, 6843837)], [6000, mv('stop', 6843000, 6843837)]], { start, fetchImpl: tmdb.fetchImpl });
  assert.deepEqual(plays(env, me).map(p => p.state), ['finished']);
  assert.equal(tmdb.calls.length, 0);

  env.TMDB_TOKEN = 'tmdb-test';
  const run = await runStremioJobs(env, { now: new Date(start + 3600 * 1000), fetchImpl: tmdb.fetchImpl });
  assert.equal(run.marked, 1);
  assert.equal(records(env, me, 'watched_movie').length, 1);

  // A title TMDB doesn't know: marked as not found, and not asked again for a week.
  await feed(env, me, [[0, 'player/movie/tt0000001/action=start&currentTime=0&duration=100000.json'], [100, 'player/movie/tt0000001/action=stop&currentTime=99000&duration=100000.json']], { start, fetchImpl: tmdb.fetchImpl });
  await feed(env, me, [[200, 'player/movie/tt0000001/action=start&currentTime=0&duration=100000.json'], [300, 'player/movie/tt0000001/action=stop&currentTime=99000&duration=100000.json']], { start, fetchImpl: tmdb.fetchImpl });
  assert.deepEqual(plays(env, me).slice(1).map(p => p.result), ['not_found', 'not_found']);
  assert.equal(tmdb.calls.filter(u => u.includes('tt0000001')).length, 1);
});

test('a waiting play is given up after 3 days; cleanup removes old plays', async () => {
  const env = makeEnv({ TMDB_TOKEN: undefined });
  const me = await person(env);
  const start = Date.parse('2026-12-01T00:00:00Z');
  await feed(env, me, [[0, mv('start', 0, 6843837)], [6000, mv('stop', 6843000, 6843837)]], { start });
  await runStremioJobs(env, { now: new Date(start + 4 * 24 * 3600 * 1000) });
  assert.deepEqual(plays(env, me).map(p => p.result), ['gave_up']);
  await runCleanup(env, new Date(start + 20 * 24 * 3600 * 1000));
  assert.equal(plays(env, me).length, 0);
});

test('a suspended account\'s link stops working', async () => {
  const env = makeEnv();
  const me = await person(env);
  const { manifestUrl } = (await call(env, 'POST', '/v1/account/stremio', { token: me.token })).body;
  env.DB.sqlite.prepare("UPDATE accounts SET status = 'suspended' WHERE id = ?").run(me.id);
  assert.equal((await call(env, 'GET', new URL(manifestUrl).pathname)).status, 404);
});

// ---------- Part 2: library events and rows ----------

const lib = (type, id, extra) => `library/${type}/${id}/${extra}.json`;
async function library(env, who, path, { now = new Date('2026-12-22T20:00:00Z'), fetchImpl } = {}) {
  const event = parseLibraryEvent(path);
  assert.ok(event, `parses ${path}`);
  return handleLibraryEvent(env, who.id, event, { now, fetchImpl });
}

test('parsing library events: episode ids belong to the title; other actions refused', () => {
  assert.deepEqual(parseLibraryEvent(lib('series', SHOW.imdb, `action=watched&videoId=${SHOW.imdb}:1:1,${SHOW.imdb}:1:2,tt0000001:1:3`)),
    { type: 'series', imdbId: SHOW.imdb, action: 'watched', episodes: [[1, 1], [1, 2]] });
  assert.deepEqual(parseLibraryEvent(lib('movie', MOVIE.imdb, 'action=libraryAdd')).episodes, []);
  assert.equal(parseLibraryEvent(lib('movie', MOVIE.imdb, 'action=rate')), null);
  assert.equal(parseLibraryEvent(lib('series', `${SHOW.imdb}:1:1`, 'action=watched')), null, 'the id is the show');
  assert.equal(parseLibraryEvent(`player/movie/${MOVIE.imdb}/action=stop.json`), null);
});

test('ticking episodes watched: marks those not watched yet, no rewatches, off the Watchlist', async () => {
  const env = makeEnv();
  const me = await person(env);
  const tmdb = fakeTmdb();
  putRecord(env, me, 'watched_episode', `${SHOW.tmdbId}:1:1`, { showId: SHOW.tmdbId, seasonNumber: 1, episodeNumber: 1, watchedAt: '2026-12-01T00:00:00.000Z' });
  putRecord(env, me, 'list_item', `watchlist:tv:${SHOW.tmdbId}`, { list: 'watchlist', mediaType: 'tv', tmdbId: SHOW.tmdbId });
  const reply = await library(env, me, lib('series', SHOW.imdb, `action=watched&videoId=${SHOW.imdb}:1:1,${SHOW.imdb}:1:2,${SHOW.imdb}:1:3`), { fetchImpl: tmdb.fetchImpl });
  assert.deepEqual(reply, { result: 'watched', added: 2 });
  assert.deepEqual(records(env, me, 'watched_episode').map(r => r.key).sort(), [`${SHOW.tmdbId}:1:1`, `${SHOW.tmdbId}:1:2`, `${SHOW.tmdbId}:1:3`]);
  assert.equal(records(env, me, 'watched_episode').find(r => r.key === `${SHOW.tmdbId}:1:2`).data.watchedAt, '2026-12-22T20:00:00.000Z');
  assert.equal(records(env, me, 'watched_episode').find(r => r.key === `${SHOW.tmdbId}:1:1`).data.watchedAt, '2026-12-01T00:00:00.000Z', 'left alone');
  assert.deepEqual(records(env, me, 'list_item').filter(r => r.deleted).map(r => r.key), [`watchlist:tv:${SHOW.tmdbId}`]);
  assert.deepEqual(await library(env, me, lib('series', SHOW.imdb, `action=watched&videoId=${SHOW.imdb}:1:2`), { fetchImpl: tmdb.fetchImpl }),
    { result: 'already', added: 0 });
  assert.equal(records(env, me, 'rewatch').length, 0);
});

test('ticking a whole show marks every aired episode; a movie tick marks the movie', async () => {
  const env = makeEnv();
  const me = await person(env);
  const tmdb = fakeTmdb();
  await library(env, me, lib('series', SHOW.imdb, 'action=watched'), { fetchImpl: tmdb.fetchImpl });
  const keys = records(env, me, 'watched_episode').map(r => r.key);
  assert.equal(keys.length, SHOW_AIRED, 'seasons 1 and 2 up to the last aired episode, no specials');
  assert.ok(keys.includes(`${SHOW.tmdbId}:2:4`) && !keys.includes(`${SHOW.tmdbId}:2:5`) && !keys.some(k => k.includes(':0:')));

  await library(env, me, lib('movie', MOVIE.imdb, 'action=watched'), { fetchImpl: tmdb.fetchImpl });
  const [movie] = records(env, me, 'watched_movie');
  assert.equal(movie.key, String(MOVIE.tmdbId));
  assert.equal(movie.data.title, MOVIE.title);
});

test('unticking and removing in Stremio change nothing', async () => {
  const env = makeEnv();
  const me = await person(env);
  putRecord(env, me, 'watched_movie', String(MOVIE.tmdbId), { tmdbId: MOVIE.tmdbId, watchedAt: '2026-12-01T00:00:00.000Z' });
  const tmdb = fakeTmdb();
  assert.deepEqual(await library(env, me, lib('movie', MOVIE.imdb, 'action=unwatched'), { fetchImpl: tmdb.fetchImpl }), { result: 'ignored' });
  assert.deepEqual(await library(env, me, lib('movie', MOVIE.imdb, 'action=libraryRemove'), { fetchImpl: tmdb.fetchImpl }), { result: 'ignored' });
  assert.equal(records(env, me, 'watched_movie')[0].deleted, 0);
  assert.equal(tmdb.calls.length, 0);
});

test('library adds go on the "Stremio" list: made once, or an existing one reused', async () => {
  const env = makeEnv();
  const me = await person(env);
  const tmdb = fakeTmdb();
  await library(env, me, lib('movie', MOVIE.imdb, 'action=libraryAdd'), { fetchImpl: tmdb.fetchImpl });
  await library(env, me, lib('series', SHOW.imdb, 'action=libraryAdd'), { fetchImpl: tmdb.fetchImpl });
  assert.deepEqual(await library(env, me, lib('series', SHOW.imdb, 'action=libraryAdd'), { fetchImpl: tmdb.fetchImpl }), { result: 'already' });
  const lists = records(env, me, 'list');
  assert.equal(lists.length, 1);
  assert.equal(lists[0].data.name, 'Stremio');
  assert.deepEqual(records(env, me, 'list_item').map(r => r.key), [`${lists[0].key}:movie:${MOVIE.tmdbId}`, `${lists[0].key}:tv:${SHOW.tmdbId}`]);
  assert.equal(records(env, me, 'list_item')[0].data.list, lists[0].key);

  // Someone with their own list called "stremio" gets it used instead.
  const other = await person(env);
  putRecord(env, other, 'list', 'mine', { name: 'stremio', createdAt: '2026-01-01T00:00:00.000Z' });
  await library(env, other, lib('movie', MOVIE.imdb, 'action=libraryAdd'), { fetchImpl: tmdb.fetchImpl });
  assert.equal(records(env, other, 'list').length, 1);
  assert.deepEqual(records(env, other, 'list_item').map(r => r.key), [`mine:movie:${MOVIE.tmdbId}`]);
});

test('TMDB paused: library events wait for the hourly job, dated when they arrived', async () => {
  const env = makeEnv({ TMDB_TOKEN: undefined });
  const me = await person(env);
  const tmdb = fakeTmdb();
  const arrived = new Date('2026-12-22T20:00:00Z');
  assert.deepEqual(await library(env, me, lib('series', SHOW.imdb, `action=watched&videoId=${SHOW.imdb}:1:5`), { now: arrived, fetchImpl: tmdb.fetchImpl }), { result: 'waiting' });
  assert.deepEqual(await library(env, me, lib('movie', MOVIE.imdb, 'action=libraryAdd'), { now: arrived, fetchImpl: tmdb.fetchImpl }), { result: 'waiting' });
  env.TMDB_TOKEN = 'tmdb-test';
  const run = await runStremioJobs(env, { now: new Date(arrived.getTime() + 3600 * 1000), fetchImpl: tmdb.fetchImpl });
  assert.equal(run.library, 2);
  assert.deepEqual(records(env, me, 'watched_episode').map(r => [r.key, r.data.watchedAt]), [[`${SHOW.tmdbId}:1:5`, arrived.toISOString()]]);
  assert.equal(records(env, me, 'list_item').length, 1);
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM stremio_library_events').get().n, 0);
});

// Rows: what Stremio's catalog requests answer.
async function rows(env, who, type, id, { skip = 0, fetchImpl, now = new Date('2026-12-22T20:00:00Z') } = {}) {
  const { catalogMetas, parseCatalogPath } = await import('../src/stremioCatalogs.js');
  const request = parseCatalogPath(`catalog/${type}/${id}${skip ? `/skip=${skip}` : ''}.json`);
  assert.ok(request);
  return catalogMetas(env, who.id, request, { now, fetchImpl });
}

test('rows: the Watchlist newest first with posters; titles without an IMDb id left out; paging', async () => {
  const env = makeEnv();
  const me = await person(env);
  const tmdb = fakeTmdb();
  for (let id = 1; id <= 12; id++) {
    putRecord(env, me, 'list_item', `watchlist:movie:${id}`, { list: 'watchlist', mediaType: 'movie', tmdbId: id, addedAt: `2026-12-${String(id).padStart(2, '0')}T00:00:00.000Z` });
  }
  putRecord(env, me, 'list_item', 'watchlist:movie:13', { list: 'watchlist', mediaType: 'movie', tmdbId: 13, addedAt: '2026-12-20T00:00:00.000Z' });
  const metas = await rows(env, me, 'movie', 'watchlog-watchlist', { fetchImpl: tmdb.fetchImpl });
  assert.deepEqual(metas.slice(0, 2), [
    { id: 'tt9000012', type: 'movie', name: 'Movie 12', poster: 'https://image.tmdb.org/t/p/w342/m12.jpg', releaseInfo: '2020' },
    { id: 'tt9000011', type: 'movie', name: 'Movie 11', poster: 'https://image.tmdb.org/t/p/w342/m11.jpg', releaseInfo: '2020' },
  ]);
  assert.equal(metas.length, 12, 'no IMDb id: left out');
  const calls = tmdb.calls.length;
  await rows(env, me, 'movie', 'watchlog-watchlist', { fetchImpl: tmdb.fetchImpl });
  assert.equal(tmdb.calls.length, calls, 'looked up once');
  assert.deepEqual((await rows(env, me, 'series', 'watchlog-watchlist', { fetchImpl: tmdb.fetchImpl })), [], 'no shows on it');
  assert.equal(CATALOG_LIMITS.pageSize, 100);
});

test('rows: at most a few new lookups per request; the rest fill in on later loads', async () => {
  const env = makeEnv();
  const me = await person(env);
  const tmdb = fakeTmdb();
  const count = CATALOG_LIMITS.lookupsPerRequest + 5;
  for (let id = 100; id < 100 + count; id++) putRecord(env, me, 'list_item', `watchlist:movie:${id}`, { list: 'watchlist', mediaType: 'movie', tmdbId: id, addedAt: '2026-12-01T00:00:00.000Z' });
  assert.equal((await rows(env, me, 'movie', 'watchlog-watchlist', { fetchImpl: tmdb.fetchImpl })).length, CATALOG_LIMITS.lookupsPerRequest);
  assert.equal((await rows(env, me, 'movie', 'watchlog-watchlist', { fetchImpl: tmdb.fetchImpl })).length, count);
});

test('rows: Keep watching has shows watched lately with aired episodes left', async () => {
  const env = makeEnv();
  const me = await person(env);
  const tmdb = fakeTmdb();
  putRecord(env, me, 'watched_episode', `${SHOW.tmdbId}:1:1`, { showId: SHOW.tmdbId, seasonNumber: 1, episodeNumber: 1, watchedAt: '2026-12-20T00:00:00.000Z' });
  assert.deepEqual((await rows(env, me, 'series', 'watchlog-keep-watching', { fetchImpl: tmdb.fetchImpl })).map(m => [m.id, m.name]), [[SHOW.imdb, SHOW.name]]);
  assert.deepEqual(await rows(env, me, 'movie', 'watchlog-keep-watching', { fetchImpl: tmdb.fetchImpl }), [], 'shows only');

  // Every aired episode watched: caught up, not in the row.
  for (const [s, n] of [[1, 10], [2, 4]]) {
    for (let e = 1; e <= n; e++) {
      if (s === 1 && e === 1) continue;
      putRecord(env, me, 'watched_episode', `${SHOW.tmdbId}:${s}:${e}`, { showId: SHOW.tmdbId, seasonNumber: s, episodeNumber: e, watchedAt: '2026-12-21T00:00:00.000Z' });
    }
  }
  assert.deepEqual(await rows(env, me, 'series', 'watchlog-keep-watching', { fetchImpl: tmdb.fetchImpl }), []);
  // Nothing watched for 30 days: not in it either.
  const old = await person(env);
  putRecord(env, old, 'watched_episode', `${SHOW.tmdbId}:1:1`, { showId: SHOW.tmdbId, seasonNumber: 1, episodeNumber: 1, watchedAt: '2026-10-01T00:00:00.000Z' });
  assert.deepEqual(await rows(env, old, 'series', 'watchlog-keep-watching', { fetchImpl: tmdb.fetchImpl }), []);
});

test('the manifest has a row per list and type; list rows are the account\'s own', async () => {
  const env = makeEnv();
  const me = await person(env);
  const tmdb = fakeTmdb();
  putRecord(env, me, 'list', 'faves', { name: 'Faves', createdAt: '2026-01-01T00:00:00.000Z' });
  putRecord(env, me, 'list', 'empty', { name: 'Empty', createdAt: '2026-01-01T00:00:00.000Z' });
  putRecord(env, me, 'list_item', 'faves:movie:1', { list: 'faves', mediaType: 'movie', tmdbId: 1, addedAt: '2026-12-01T00:00:00.000Z' });
  putRecord(env, me, 'list_item', `faves:tv:${SHOW.tmdbId}`, { list: 'faves', mediaType: 'tv', tmdbId: SHOW.tmdbId, addedAt: '2026-12-02T00:00:00.000Z' });
  const { manifestUrl } = (await call(env, 'POST', '/v1/account/stremio', { token: me.token })).body;
  const manifest = (await call(env, 'GET', new URL(manifestUrl).pathname)).body;
  assert.equal(manifest.version, '1.1.0');
  assert.deepEqual(manifest.catalogs.map(c => [c.type, c.id, c.name]), [
    ['movie', 'watchlog-watchlist', 'Watchlog: Watchlist'],
    ['series', 'watchlog-watchlist', 'Watchlog: Watchlist'],
    ['series', 'watchlog-keep-watching', 'Watchlog: Keep watching'],
    ['movie', 'watchlog-list-faves', 'Watchlog: Faves'],
    ['series', 'watchlog-list-faves', 'Watchlog: Faves'],
  ]);
  assert.deepEqual((await rows(env, me, 'series', 'watchlog-list-faves', { fetchImpl: tmdb.fetchImpl })).map(m => m.id), [SHOW.imdb]);
  const stranger = await person(env);
  assert.deepEqual(await rows(env, stranger, 'series', 'watchlog-list-faves', { fetchImpl: tmdb.fetchImpl }), [], 'another account sees nothing');

  // Through the addon's address, with Stremio's paging extra.
  const original = globalThis.fetch;
  globalThis.fetch = tmdb.fetchImpl;
  try {
    const base = new URL(manifestUrl).pathname.replace(/manifest\.json$/, '');
    const reply = await call(env, 'GET', `${base}catalog/movie/watchlog-list-faves.json`, { headers: { Origin: 'https://web.stremio.com' } });
    assert.equal(reply.status, 200);
    assert.equal(reply.headers.get('Access-Control-Allow-Origin'), '*');
    assert.deepEqual(reply.body.metas.map(m => m.id), ['tt9000001']);
    assert.ok(reply.body.cacheMaxAge > 0);
    assert.deepEqual((await call(env, 'GET', `${base}catalog/movie/watchlog-list-faves/skip=100.json`)).body.metas, []);
    assert.equal((await call(env, 'GET', `${base}catalog/movie/../x.json`)).status, 404);
  } finally {
    globalThis.fetch = original;
  }
});

// ---------- How plays and ticks are marked: Automatic, Check only, Always ask ----------

async function connect(env, who, mode) {
  const made = (await call(env, 'POST', '/v1/account/stremio', { token: who.token })).body;
  if (mode) {
    const ctx = createCtx();
    const reply = await worker.fetch(new Request(`${ORIGIN}/v1/account/stremio`, {
      method: 'PUT', headers: { Authorization: `Bearer ${who.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ mode }),
    }), env, ctx);
    assert.equal(reply.status, 200);
    assert.equal((await reply.json()).mode, mode);
  }
  return made;
}
const items = (env, who) => call(env, 'GET', '/v1/account/stremio/items', { token: who.token }).then(r => r.body);
async function answer(env, who, id, action) {
  const ctx = createCtx();
  const reply = await worker.fetch(new Request(`${ORIGIN}/v1/account/stremio/items/${id}`, {
    method: 'POST', headers: { Authorization: `Bearer ${who.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ action }),
  }), env, ctx);
  return { status: reply.status, body: await reply.json() };
}
const finishMovie = (env, who, tmdb, start = Date.parse('2026-12-22T18:00:00Z')) =>
  feed(env, who, [[0, mv('start', 0, 6843837)], [6000, mv('stop', 6843000, 6843837)]], { start, fetchImpl: tmdb.fetchImpl });

test('modes: new connections start on Check only; a new link keeps the mode; links from before stay Automatic', async () => {
  const env = makeEnv();
  const me = await person(env);
  assert.equal((await connect(env, me)).mode, 'check');
  await connect(env, me, 'ask');
  assert.equal((await call(env, 'POST', '/v1/account/stremio', { token: me.token })).body.mode, 'ask', 'New link keeps it');
  const bad = await worker.fetch(new Request(`${ORIGIN}/v1/account/stremio`, {
    method: 'PUT', headers: { Authorization: `Bearer ${me.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'sometimes' }),
  }), env, createCtx());
  assert.equal(bad.status, 400);
  // A link made before the setting (the column's default).
  env.DB.sqlite.prepare("UPDATE stremio_links SET mode = 'auto' WHERE account_id = ?").run(me.id);
  assert.equal((await call(env, 'GET', '/v1/account/stremio', { token: me.token })).body.mode, 'auto');
});

test('Automatic: marked, nothing listed', async () => {
  const env = makeEnv();
  const me = await person(env);
  await connect(env, me, 'auto');
  await finishMovie(env, me, fakeTmdb());
  assert.equal(records(env, me, 'watched_movie').length, 1);
  assert.deepEqual((await items(env, me)).items, []);
});

test('Check only: marked and listed; Mark unwatched removes only what it wrote; Remove keeps it', async () => {
  const env = makeEnv();
  const me = await person(env);
  const tmdb = fakeTmdb();
  await connect(env, me, 'check');
  putRecord(env, me, 'list_item', `watchlist:movie:${MOVIE.tmdbId}`, { list: 'watchlist', mediaType: 'movie', tmdbId: MOVIE.tmdbId });
  await finishMovie(env, me, tmdb);
  const { mode, items: [item] } = await items(env, me);
  assert.equal(mode, 'check');
  assert.deepEqual({ ...item, id: null, watchedAt: null }, {
    id: null, kind: 'play', state: 'marked', mediaType: 'movie', tmdbId: MOVIE.tmdbId, title: MOVIE.title, posterPath: '/barbie.jpg', year: '2023',
    episodes: null, firstEpisode: null, lastEpisode: null, percent: 100, watchedAt: null,
  });
  assert.equal((await answer(env, me, item.id, 'mark')).status, 400, 'already marked');
  assert.deepEqual((await answer(env, me, item.id, 'undo')).body, { result: 'unwatched' });
  assert.equal(records(env, me, 'watched_movie')[0].deleted, 1);
  assert.equal(records(env, me, 'list_item')[0].deleted, 1, 'it stays off the Watchlist');
  assert.deepEqual((await items(env, me)).items, [], 'answered');
  assert.equal((await answer(env, me, item.id, 'undo')).status, 404, 'only once');

  // A tick in Check only: Remove just clears it.
  await library(env, me, lib('series', SHOW.imdb, `action=watched&videoId=${SHOW.imdb}:1:1,${SHOW.imdb}:1:2`), { fetchImpl: tmdb.fetchImpl });
  const tick = (await items(env, me)).items[0];
  assert.deepEqual([tick.kind, tick.episodes, tick.firstEpisode, tick.lastEpisode], ['tick', 2, [1, 1], [1, 2]]);
  assert.deepEqual((await answer(env, me, tick.id, 'dismiss')).body, { result: 'dismissed' });
  assert.equal(records(env, me, 'watched_episode').filter(r => !r.deleted).length, 2);
});

test('Check only: Mark unwatched on a rewatch removes that rewatch, not the first watch', async () => {
  const env = makeEnv();
  const me = await person(env);
  await connect(env, me, 'check');
  putRecord(env, me, 'watched_movie', String(MOVIE.tmdbId), { tmdbId: MOVIE.tmdbId, watchedAt: '2026-01-01T00:00:00.000Z' });
  await finishMovie(env, me, fakeTmdb());
  const [item] = (await items(env, me)).items;
  await answer(env, me, item.id, 'undo');
  assert.equal(records(env, me, 'rewatch')[0].deleted, 1);
  assert.equal(records(env, me, 'watched_movie')[0].deleted, 0);
});

test('Always ask: plays and ticks wait; Mark watched writes them, dated when watched; Remove drops them', async () => {
  const env = makeEnv();
  const me = await person(env);
  const tmdb = fakeTmdb();
  await connect(env, me, 'ask');
  await finishMovie(env, me, tmdb);
  assert.equal(records(env, me, 'watched_movie').length, 0, 'nothing written yet');
  // A whole show ticked: one item for every aired episode not watched yet.
  putRecord(env, me, 'watched_episode', `${SHOW.tmdbId}:1:1`, { showId: SHOW.tmdbId, seasonNumber: 1, episodeNumber: 1, watchedAt: '2026-12-01T00:00:00.000Z' });
  await library(env, me, lib('series', SHOW.imdb, 'action=watched'), { fetchImpl: tmdb.fetchImpl });
  assert.equal(records(env, me, 'watched_episode').length, 1);
  // Library adds aren't asked about.
  await library(env, me, lib('movie', MOVIE.imdb, 'action=libraryAdd'), { fetchImpl: tmdb.fetchImpl });
  assert.equal(records(env, me, 'list_item').length, 1);

  const listed = (await items(env, me)).items;
  assert.deepEqual(listed.map(i => [i.kind, i.state, i.mediaType, i.episodes]), [['tick', 'waiting', 'tv', SHOW_AIRED - 1], ['play', 'waiting', 'movie', null]]);
  assert.equal((await answer(env, me, listed[0].id, 'undo')).status, 400, 'nothing to undo yet');
  assert.deepEqual((await answer(env, me, listed[0].id, 'mark')).body, { result: 'watched' });
  assert.equal(records(env, me, 'watched_episode').length, SHOW_AIRED);
  assert.deepEqual((await answer(env, me, listed[1].id, 'mark')).body, { result: 'watched' });
  const [movie] = records(env, me, 'watched_movie');
  assert.equal(movie.data.watchedAt, '2026-12-22T19:40:00.000Z', 'when it was watched, not when answered');
  assert.equal(movie.data.title, MOVIE.title);

  // Played again from the start and answered: a rewatch. Remove on another: nothing written.
  await finishMovie(env, me, tmdb, Date.parse('2026-12-23T18:00:00Z'));
  await finishMovie(env, me, tmdb, Date.parse('2026-12-24T18:00:00Z'));
  const [later, earlier] = (await items(env, me)).items;
  assert.deepEqual((await answer(env, me, earlier.id, 'mark')).body, { result: 'rewatch' });
  assert.deepEqual((await answer(env, me, later.id, 'dismiss')).body, { result: 'dismissed' });
  assert.equal(records(env, me, 'rewatch').length, 1);
});

test('items: only the account\'s own, for 7 days; cleanup removes them', async () => {
  const env = makeEnv();
  const me = await person(env);
  const stranger = await person(env);
  await connect(env, me, 'ask');
  await finishMovie(env, me, fakeTmdb());
  const [item] = (await items(env, me)).items;
  assert.deepEqual((await items(env, stranger)).items, []);
  assert.equal((await answer(env, stranger, item.id, 'mark')).status, 404);
  env.DB.sqlite.prepare("UPDATE stremio_items SET created_at = '2026-01-01T00:00:00.000Z'").run();
  assert.deepEqual((await items(env, me)).items, [], 'older than 7 days');
  assert.equal((await answer(env, me, item.id, 'mark')).status, 404);
  await runCleanup(env, new Date());
  assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM stremio_items').get().n, 0);
});
