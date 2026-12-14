// Rewatches (decided with the user): watching a movie or an episode again. The first watch stays
// where it was; each later one is its own row (localApi.js, store `rewatches`), counted in stats
// and the recap, synced as its own record, and kept in backups. Shows being rewatched are
// "watching" again, with the rewatch's own progress.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp, daysFromNow } = require('./harness');

const plain = value => JSON.parse(JSON.stringify(value));
const DAY_MS = 24 * 60 * 60 * 1000;

function show(id, { counts = [3, 3], lastAired = [2, 3], status = 'Ended', runtime = 50 } = {}) {
  return {
    id, name: `Show ${id}`, status, episode_run_time: [runtime],
    number_of_episodes: counts.reduce((a, b) => a + b, 0),
    seasons: counts.map((c, i) => ({ season_number: i + 1, episode_count: c })),
    last_episode_to_air: { season_number: lastAired[0], episode_number: lastAired[1] },
    next_episode_to_air: null,
    genres: [{ id: 18, name: 'Drama' }],
  };
}

const ALL_6 = [[1, 1], [1, 2], [1, 3], [2, 1], [2, 2], [2, 3]];
const episodePath = (id, s, e) => `/api/watched/shows/${id}/season/${s}/episode/${e}`;

async function watchAll(app, id, episodes, at) {
  for (const [s, e] of episodes) {
    await app.put('watched_episodes', { key: `${id}:${s}:${e}`, showId: id, seasonNumber: s, episodeNumber: e, watchedAt: at });
  }
}

async function showStatus(app, id) {
  return (await app.api('GET', '/api/watched/shows?includeStatus=true')).body.find(s => s.tmdbId === id);
}

test('a movie: watch it again, the count goes up; mark unwatched removes only the latest', async () => {
  const app = createApp({ tmdb: { '/movie/550': { id: 550, title: 'Fight Club', runtime: 139 } } });
  assert.equal((await app.api('POST', '/api/watched/movies/550/again')).status, 409, 'not watched yet');
  assert.equal((await app.api('POST', '/api/watched/movies/550', { title: 'Fight Club' })).body.count, 1);
  assert.equal((await app.api('POST', '/api/watched/movies/550', { title: 'Fight Club' })).body.count, 1, 'marking it watched twice changes nothing');
  assert.equal((await app.api('POST', '/api/watched/movies/550/again')).body.count, 2);
  assert.equal((await app.api('POST', '/api/watched/movies/550/again')).body.count, 3);
  assert.deepEqual((await app.api('GET', '/api/watched/movies/counts')).body, { 550: 3 });
  const rewatches = plain(await app.getAll('rewatches'));
  assert.equal(rewatches.length, 2);
  assert.equal(rewatches[0].target, 'movie:550');
  assert.equal(rewatches[0].title, 'Fight Club', 'carries the display fields');

  assert.equal((await app.api('DELETE', '/api/watched/movies/550')).body.count, 2);
  assert.equal((await app.getAll('watched_movies')).length, 1, 'the first watch stays');
  assert.equal((await app.api('DELETE', '/api/watched/movies/550')).body.count, 1);
  assert.deepEqual((await app.api('GET', '/api/watched/movies/counts')).body, {}, 'counts list only 2 or more');
  assert.equal((await app.api('DELETE', '/api/watched/movies/550')).body.count, 0);
  assert.deepEqual((await app.api('GET', '/api/watched/movies')).body, []);
});

test("a movie's watches, newest first; removing one, the first included", async () => {
  const app = createApp();
  await app.put('watched_movies', { tmdbId: 7, watchedAt: '2024-01-01T10:00:00.000Z', title: 'Seven' });
  await app.put('rewatches', { id: 'r1', target: 'movie:7', mediaType: 'movie', tmdbId: 7, watchedAt: '2025-01-01T10:00:00.000Z' });
  await app.put('rewatches', { id: 'r2', target: 'movie:7', mediaType: 'movie', tmdbId: 7, watchedAt: '2026-01-01T10:00:00.000Z' });
  const { watches } = (await app.api('GET', '/api/watched/movies/7/watches')).body;
  assert.deepEqual(watches.map(w => w.id), ['r2', 'r1', 'first']);

  // Removing the first watch: the oldest rewatch becomes the first.
  assert.equal((await app.api('DELETE', '/api/watched/movies/7/watches/first')).body.count, 2);
  const [first] = plain(await app.getAll('watched_movies'));
  assert.equal(first.watchedAt, '2025-01-01T10:00:00.000Z');
  assert.equal(first.title, 'Seven', 'keeps its display fields');
  assert.deepEqual(plain(await app.getAll('rewatches')).map(r => r.id), ['r2']);
  assert.equal((await app.api('DELETE', '/api/watched/movies/7/watches/r2')).body.count, 1);
  assert.equal((await app.api('DELETE', '/api/watched/movies/7/watches/first')).body.count, 0);
});

test('an episode: watch it again and its count shows on the show; unwatch removes the latest', async () => {
  const app = createApp({ tmdb: { '/tv/1': show(1) } });
  assert.equal((await app.api('POST', `${episodePath(1, 1, 1)}/again`)).status, 409);
  await app.api('POST', episodePath(1, 1, 1));
  assert.equal((await app.api('POST', `${episodePath(1, 1, 1)}/again`)).body.count, 2);
  const res = (await app.api('GET', '/api/watched/shows/1/episodes')).body;
  assert.deepEqual(res.episodes, [{ seasonNumber: 1, episodeNumber: 1, count: 2 }]);
  assert.equal((await app.api('DELETE', episodePath(1, 1, 1))).body.count, 1);
  assert.equal((await app.getAll('watched_episodes')).length, 1);
  assert.equal((await app.api('DELETE', episodePath(1, 1, 1))).body.count, 0);
  assert.equal((await app.getAll('watched_episodes')).length, 0);
});

test('rewatching a finished show makes it "watching" again, with the rewatch\'s progress and next episode', async () => {
  const app = createApp({ tmdb: { '/tv/1': show(1, { status: 'Ended' }) } });
  await watchAll(app, 1, ALL_6, daysFromNow(-200));
  assert.equal((await showStatus(app, 1)).status, 'completed');
  assert.equal((await showStatus(app, 1)).timesWatched, 1);

  for (const [s, e] of [[1, 1], [1, 2]]) await app.api('POST', `${episodePath(1, s, e)}/again`);
  const rewatching = await showStatus(app, 1);
  assert.equal(rewatching.status, 'watching');
  assert.deepEqual(rewatching.rewatch, { round: 2, watched: 2, aired: 6 });
  assert.deepEqual(rewatching.nextUnwatched, { seasonNumber: 1, episodeNumber: 3 });
  const page = (await app.api('GET', '/api/watched/shows/1/episodes')).body;
  assert.deepEqual(page.rewatch, { round: 2, watched: 2, aired: 6 }, "the show's page gets it too");

  // Finishing the rewatch: completed again, watched twice.
  for (const [s, e] of ALL_6.slice(2)) await app.api('POST', `${episodePath(1, s, e)}/again`);
  const done = await showStatus(app, 1);
  assert.equal(done.status, 'completed');
  assert.equal(done.timesWatched, 2);
  assert.equal(done.rewatch, undefined);
});

test('a rewatch with nothing watched for 30 days goes back to completed / caught up; more episodes count separately', async () => {
  const app = createApp({ tmdb: { '/tv/1': show(1, { status: 'Returning Series' }) } });
  await watchAll(app, 1, ALL_6, daysFromNow(-200));
  await app.put('rewatches', { id: 'old', target: 'tv:1:1:1', mediaType: 'tv', tmdbId: 1, seasonNumber: 1, episodeNumber: 1, watchedAt: daysFromNow(-40) });
  const stalled = await showStatus(app, 1);
  assert.equal(stalled.status, 'caught_up');
  assert.equal(stalled.rewatch, undefined);

  // S1 E1-3 twice, the rest once: rewatching S1 E3 resumes it, still behind from S2 E1.
  await app.put('rewatches', { id: 'a', target: 'tv:1:1:2', mediaType: 'tv', tmdbId: 1, seasonNumber: 1, episodeNumber: 2, watchedAt: daysFromNow(-39) });
  await app.api('POST', `${episodePath(1, 1, 3)}/again`);
  const resumed = await showStatus(app, 1);
  assert.equal(resumed.status, 'watching');
  assert.deepEqual(resumed.rewatch, { round: 2, watched: 3, aired: 6 });
  assert.deepEqual(resumed.nextUnwatched, { seasonNumber: 2, episodeNumber: 1 });
});

test('a show not finished the first time keeps the first-watch rules; rewatches keep it from being dropped', async () => {
  const app = createApp({ tmdb: { '/tv/1': show(1, { status: 'Returning Series' }) } });
  await watchAll(app, 1, ALL_6.slice(0, 3), daysFromNow(-60));
  assert.equal((await showStatus(app, 1)).status, 'dropped');
  await app.api('POST', `${episodePath(1, 1, 1)}/again`);
  const s = await showStatus(app, 1);
  assert.equal(s.status, 'watching');
  assert.equal(s.rewatch, undefined);
  assert.deepEqual(s.nextUnwatched, { seasonNumber: 2, episodeNumber: 1 }, 'next is still the first-watch episode');
});

test('stats, watch time and the recap count every watch; rewatches without a first watch do not', async () => {
  const app = createApp({ tmdb: { '/movie/550': { id: 550, runtime: 100, genres: [{ id: 1, name: 'Thriller' }] }, '/tv/1': show(1, { runtime: 50 }) } });
  const now = new Date().toISOString();
  await app.put('watched_movies', { tmdbId: 550, watchedAt: now });
  await app.put('rewatches', { id: 'm1', target: 'movie:550', mediaType: 'movie', tmdbId: 550, watchedAt: now });
  await app.put('rewatches', { id: 'm2', target: 'movie:550', mediaType: 'movie', tmdbId: 550, watchedAt: now });
  await watchAll(app, 1, [[1, 1]], now);
  await app.put('rewatches', { id: 'e1', target: 'tv:1:1:1', mediaType: 'tv', tmdbId: 1, seasonNumber: 1, episodeNumber: 1, watchedAt: now });
  // An orphan: its first watch was removed on another device.
  await app.put('rewatches', { id: 'gone', target: 'movie:999', mediaType: 'movie', tmdbId: 999, watchedAt: now });

  const stats = (await app.api('GET', '/api/stats')).body;
  assert.equal(stats.moviesWatched, 3);
  assert.equal(stats.episodesWatched, 2);
  assert.equal(stats.showsTracked, 1);
  assert.equal(stats.totalWatchMinutes, 3 * 100 + 2 * 50);

  const details = (await app.api('GET', '/api/stats/details')).body;
  assert.equal(details.monthly[details.monthly.length - 1].minutes, 400);
  assert.deepEqual(details.genres.find(g => g.name === 'Thriller'), { name: 'Thriller', count: 3 }, 'a movie counts once per watch');
  assert.deepEqual(details.genres.find(g => g.name === 'Drama'), { name: 'Drama', count: 2 }, 'a show once per time through');

  const recap = (await app.api('GET', '/api/recap')).body;
  assert.equal(recap.movies, 3);
  assert.equal(recap.episodes, 2);
  assert.equal(recap.minutes, 400);
});

test('reset deletes rewatches too; backups keep them, and older backups without them still restore', async () => {
  const app = createApp();
  await app.api('POST', '/api/watched/movies/5', { title: 'Five' });
  await app.api('POST', '/api/watched/movies/5/again');
  const backup = await app.call('buildBackupPayload', app.run('getActiveProfile()'));
  assert.equal(backup.data.rewatches.length, 1);
  assert.equal(await app.call('isValidBackupPayload', backup), true);
  const older = plain(backup);
  delete older.data.rewatches;
  assert.equal(await app.call('isValidBackupPayload', older), true, 'a backup from before rewatches is still valid');

  app.context.__backup = backup;
  const restored = await app.run("restoreBackup(__backup, { displayName: 'Copy', tmdbApiKey: 'k' })");
  app.run(`setActiveProfileId('${restored.id}')`);
  assert.equal((await app.getAll('rewatches')).length, 1);
  app.context.__older = older;
  await app.run("restoreBackup(__older, { displayName: 'Older', tmdbApiKey: 'k' })");

  assert.equal((await app.api('POST', '/api/reset')).status, 200);
  assert.equal((await app.getAll('rewatches')).length, 0);
});

// ---------- Sync: two devices adding rewatches offline both keep theirs ----------

function createSyncServer() {
  const records = new Map();
  let seq = 0;
  function handler(method, path, { body }) {
    for (const c of body.changes || []) {
      const id = `${c.kind}|${c.key}`;
      const stored = records.get(id);
      seq++;
      if (!stored || c.updatedAt > stored.updatedAt) records.set(id, { kind: c.kind, key: c.key, data: c.deleted ? null : c.data, deleted: Boolean(c.deleted), updatedAt: c.updatedAt, seq });
    }
    const newer = [...records.values()].filter(r => r.seq > body.since).sort((a, b) => a.seq - b.seq);
    return { body: { cursor: newer.length ? newer[newer.length - 1].seq : body.since, changes: newer.map(({ seq: _s, ...c }) => c), more: false, accepted: (body.changes || []).length, serverTime: new Date().toISOString() } };
  }
  return { handler, records };
}

let sessions = 0;
function device(server) {
  const app = createApp({ server: server.handler });
  const id = app.run('getActiveProfileId()');
  sessions++;
  app.run(`linkProfileToAccount('${id}', { account: { id: 'acc-1', displayName: 'Ana' }, session: { id: 's-${sessions}' }, token: 'tok' })`);
  return app;
}

test('rewatches added on two devices both reach both; removing one removes it everywhere', async () => {
  const server = createSyncServer();
  const phone = device(server);
  const laptop = device(server);
  await phone.api('POST', '/api/watched/movies/550', { title: 'Fight Club' });
  await phone.api('POST', episodePath(1, 1, 1));
  await phone.call('syncNow');
  await laptop.call('syncNow');

  // Both watch again while offline from each other.
  await phone.api('POST', '/api/watched/movies/550/again');
  await laptop.api('POST', '/api/watched/movies/550/again');
  await laptop.api('POST', `${episodePath(1, 1, 1)}/again`);
  await phone.call('syncNow');
  await laptop.call('syncNow');
  await phone.call('syncNow');
  for (const app of [phone, laptop]) {
    assert.deepEqual((await app.api('GET', '/api/watched/movies/counts')).body, { 550: 3 });
    assert.equal((await app.api('GET', '/api/watched/shows/1/episodes')).body.episodes[0].count, 2);
  }
  const record = [...server.records.values()].find(r => r.kind === 'rewatch' && r.data && r.data.mediaType === 'tv');
  assert.deepEqual({ ...record.data, target: undefined, watchedAt: undefined }, { target: undefined, mediaType: 'tv', tmdbId: 1, showId: 1, seasonNumber: 1, episodeNumber: 1, watchedAt: undefined });

  assert.equal((await laptop.api('DELETE', '/api/watched/movies/550')).body.count, 2);
  await laptop.call('syncNow');
  await phone.call('syncNow');
  assert.deepEqual((await phone.api('GET', '/api/watched/movies/counts')).body, { 550: 2 });
});
