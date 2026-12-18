// The watch timeline (Profile, timeline.html, a friend's page): GET /api/timeline's entries and
// paging (localApi.js), and grouping them by day (watchTimeline.js's groupWatchTimeline).
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('./harness');

const plain = value => JSON.parse(JSON.stringify(value));

test('the timeline lists every watch and rewatch, newest first, a page at a time', async () => {
  const app = createApp();
  await app.put('watched_movies', { tmdbId: 550, watchedAt: '2026-12-03T20:00:00.000Z', title: 'Fight Club', posterPath: '/fc.jpg' });
  await app.put('watched_episodes', { key: '1399:1:1', showId: 1399, seasonNumber: 1, episodeNumber: 1, watchedAt: '2026-12-01T20:00:00.000Z' });
  await app.put('watched_episodes', { key: '1399:1:2', showId: 1399, seasonNumber: 1, episodeNumber: 2, watchedAt: '2026-12-01T20:00:00.000Z' });
  await app.put('rewatches', { id: 'r1', target: 'movie:550', mediaType: 'movie', tmdbId: 550, watchedAt: '2026-12-05T20:00:00.000Z', title: 'Fight Club' });
  await app.put('rewatches', { id: 'r2', target: 'movie:999', mediaType: 'movie', tmdbId: 999, watchedAt: '2026-12-06T20:00:00.000Z' });

  const { body } = await app.api('GET', '/api/timeline');
  assert.deepEqual(body.entries.map(e => `${e.mediaType} ${e.tmdbId}${e.episodeNumber ? ` e${e.episodeNumber}` : ''}${e.rewatched ? ' again' : ''}`), [
    'movie 550 again', 'movie 550', 'tv 1399 e2', 'tv 1399 e1',
  ], 'a rewatch whose first watch is gone is left out; a catch-up lists later episodes first');
  assert.equal(body.entries[1].title, 'Fight Club');
  assert.equal(body.next, null);

  const page = (await app.api('GET', '/api/timeline?offset=1&limit=2')).body;
  assert.deepEqual(page.entries.map(e => e.tmdbId), [550, 1399]);
  assert.equal(page.next, 3);
});

test("grouped by day: a show's episodes that day are one item, a rewatch apart", async () => {
  const app = createApp();
  const at = (day, hour) => new Date(2026, 11, day, hour).toISOString(); // local time
  app.context.__entries = [
    { mediaType: 'tv', tmdbId: 1399, seasonNumber: 2, episodeNumber: 3, watchedAt: at(5, 22) },
    { mediaType: 'movie', tmdbId: 550, watchedAt: at(5, 21), title: 'Fight Club' },
    { mediaType: 'tv', tmdbId: 1399, seasonNumber: 2, episodeNumber: 2, watchedAt: at(5, 20) },
    { mediaType: 'tv', tmdbId: 1399, seasonNumber: 1, episodeNumber: 9, watchedAt: at(5, 19), rewatched: true },
    { mediaType: 'tv', tmdbId: 1399, seasonNumber: 2, episodeNumber: 1, watchedAt: at(4, 23) },
  ];
  const days = plain(app.run('groupWatchTimeline(__entries)'));
  assert.deepEqual(days.map(d => d.day), ['2026-12-05', '2026-12-04']);
  const first = days[0].items;
  assert.deepEqual(first.map(i => `${i.type} ${i.tmdbId}${i.rewatched ? ' again' : ''}`), ['episodes 1399', 'movie 550', 'episodes 1399 again']);
  assert.equal(first[0].episodes, 2);
  assert.deepEqual(first[0].last, { season: 2, episode: 3 });
  assert.equal(app.run('timelineItemMeta(groupWatchTimeline(__entries)[0].items[0])'), '2 episodes, up to S2 · E3');
  assert.equal(app.run('timelineItemMeta(groupWatchTimeline(__entries)[0].items[1])'), 'Movie');
  assert.equal(app.run('timelineItemMeta(groupWatchTimeline(__entries)[0].items[2])'), 'Rewatched · S1 · E9');

  // The newest N items, keeping their days.
  const two = plain(app.run('takeTimelineItems(groupWatchTimeline(__entries), 4)'));
  assert.deepEqual(two.map(d => d.items.length), [3, 1]);
  assert.equal(app.run('timelineItemCount(groupWatchTimeline(__entries))'), 4);
});

test('day headings: Today, Yesterday, then the date (with the year when it is another one)', async () => {
  const app = createApp();
  app.context.__now = new Date(2026, 11, 18, 12);
  assert.equal(app.run("timelineDayLabel('2026-12-18', __now)"), 'Today');
  assert.equal(app.run("timelineDayLabel('2026-12-17', __now)"), 'Yesterday');
  assert.doesNotMatch(app.run("timelineDayLabel('2026-12-10', __now)"), /2026/);
  assert.match(app.run("timelineDayLabel('2025-12-10', __now)"), /2025/);
});

test('the loader pages until there is no more', async () => {
  const app = createApp();
  app.context.__pages = { 0: { entries: [{ mediaType: 'movie', tmdbId: 1, watchedAt: '2026-12-02T10:00:00.000Z' }], next: 1 }, 1: { entries: [{ mediaType: 'movie', tmdbId: 2, watchedAt: '2026-11-02T10:00:00.000Z' }], next: null } };
  app.run('globalThis.__loader = createTimelineLoader(async offset => __pages[offset])');
  const first = plain(await app.run('__loader.load()'));
  assert.equal(first.hasMore, true);
  const second = plain(await app.run('__loader.load()'));
  assert.equal(second.hasMore, false);
  assert.equal(second.days.length, 2);
});
