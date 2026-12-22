// The watch timeline (Profile's and a friend's week card, timeline.html): GET /api/timeline's
// entries and paging (localApi.js), grouping them by day (watchTimeline.js's groupWatchTimeline),
// the rows' wording and the week summary.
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
  assert.equal(body.entries[0].watch, 2, 'a rewatch says which watch it is');
  assert.equal(body.entries[1].watch, undefined);
  await app.put('rewatches', { id: 'r3', target: 'movie:550', mediaType: 'movie', tmdbId: 550, watchedAt: '2026-12-07T20:00:00.000Z', title: 'Fight Club' });
  assert.deepEqual((await app.api('GET', '/api/timeline')).body.entries.slice(0, 2).map(e => e.watch), [3, 2]);

  const page = (await app.api('GET', '/api/timeline?offset=2&limit=2')).body;
  assert.deepEqual(page.entries.map(e => e.tmdbId), [550, 1399]);
  assert.equal(page.next, 4);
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
  assert.equal(app.run('timelineItemMeta(groupWatchTimeline(__entries)[0].items[0])'), 'S2 · E2–E3 · 2 episodes');
  assert.equal(app.run('timelineItemMeta(groupWatchTimeline(__entries)[0].items[1])'), 'Movie');
  assert.equal(app.run('timelineItemMeta(groupWatchTimeline(__entries)[0].items[1], 172)'), 'Movie · 2h 52m');
  assert.equal(app.run('timelineItemMeta(groupWatchTimeline(__entries)[0].items[2])'), 'S1 · E9');
  assert.equal(app.run('timelineDayCount(groupWatchTimeline(__entries)[0].items)'), '3 episodes · 1 movie');
  assert.equal(app.run('timelineItemCount(groupWatchTimeline(__entries))'), 4);
});

test('rows: episodes across seasons, and the rewatch pill with which watch it is', async () => {
  const app = createApp();
  const at = hour => new Date(2026, 11, 5, hour).toISOString();
  app.context.__entries = [
    { mediaType: 'tv', tmdbId: 1, seasonNumber: 2, episodeNumber: 1, watchedAt: at(22) },
    { mediaType: 'tv', tmdbId: 1, seasonNumber: 1, episodeNumber: 8, watchedAt: at(21) },
    { mediaType: 'movie', tmdbId: 550, watchedAt: at(20), rewatched: true, watch: 3 },
    { mediaType: 'tv', tmdbId: 2, seasonNumber: 1, episodeNumber: 2, watchedAt: at(19), rewatched: true, watch: 2 },
    { mediaType: 'tv', tmdbId: 2, seasonNumber: 1, episodeNumber: 1, watchedAt: at(18), rewatched: true, watch: 3 },
    { mediaType: 'movie', tmdbId: 551, watchedAt: at(17), rewatched: true },
  ];
  const item = i => `groupWatchTimeline(__entries)[0].items[${i}]`;
  assert.equal(app.run(`timelineItemMeta(${item(0)})`), 'S1 · E8 – S2 · E1 · 2 episodes');
  assert.equal(app.run(`timelineRewatchLabel(${item(0)})`), null);
  assert.equal(app.run(`timelineRewatchLabel(${item(1)})`), 'Rewatch · 3×');
  assert.equal(app.run(`timelineRewatchLabel(${item(2)})`), 'Rewatching · 3×', "a show's highest watch that day");
  assert.equal(app.run(`timelineRewatchLabel(${item(3)})`), 'Rewatch', 'no number when the entry has none');
  assert.equal(app.run('timelineDuration(860)'), '14h 20m');
  assert.equal(app.run('timelineDuration(45)'), '45m');
  assert.equal(app.run('timelineDuration(120)'), '2h');
});

test('the week summary: since Monday, each title once, or the last day something was watched', async () => {
  const app = createApp();
  app.context.__now = new Date(2026, 11, 22, 21); // a Tuesday
  const at = (day, hour) => new Date(2026, 11, day, hour).toISOString();
  app.context.__entries = [
    { mediaType: 'tv', tmdbId: 1, seasonNumber: 2, episodeNumber: 6, watchedAt: at(22, 20) },
    { mediaType: 'movie', tmdbId: 550, watchedAt: at(22, 18), title: 'Fight Club', rewatched: true, watch: 2 },
    { mediaType: 'tv', tmdbId: 1, seasonNumber: 2, episodeNumber: 5, watchedAt: at(21, 20) },
    { mediaType: 'tv', tmdbId: 2, seasonNumber: 1, episodeNumber: 1, watchedAt: at(21, 0) },
    { mediaType: 'tv', tmdbId: 3, seasonNumber: 1, episodeNumber: 1, watchedAt: at(20, 23) },
  ];
  const week = plain(app.run('summarizeTimelineWeek(__entries, __now)'));
  assert.equal(week.empty, false);
  assert.equal(week.episodes, 3, 'Sunday night is last week');
  assert.equal(week.movies, 1);
  assert.deepEqual(week.titles.map(t => `${t.mediaType}:${t.tmdbId}`), ['tv:1', 'movie:550', 'tv:2']);
  assert.equal(week.last.episodeNumber, 6);
  assert.equal(app.run('timelineLastWhen(__entries[0].watchedAt, __now)'), 'today');
  assert.equal(app.run('timelineLastWhen(__entries[2].watchedAt, __now)'), 'yesterday');

  app.context.__old = [
    { mediaType: 'tv', tmdbId: 3, seasonNumber: 1, episodeNumber: 2, watchedAt: at(14, 22) },
    { mediaType: 'movie', tmdbId: 9, watchedAt: at(14, 20) },
    { mediaType: 'tv', tmdbId: 3, seasonNumber: 1, episodeNumber: 1, watchedAt: at(14, 19) },
    { mediaType: 'movie', tmdbId: 8, watchedAt: at(10, 20) },
  ];
  const quiet = plain(app.run('summarizeTimelineWeek(__old, __now)'));
  assert.equal(quiet.empty, true);
  assert.equal(quiet.episodes, 0);
  assert.deepEqual(quiet.titles.map(t => t.tmdbId), [3, 9], "the last day's titles");
  assert.match(app.run('timelineLastWhen(__old[0].watchedAt, __now)'), /^on .*14/);
  assert.equal(plain(app.run('summarizeTimelineWeek([], __now)')).last, null);
});

test('the week loader pages back past Monday', async () => {
  const app = createApp();
  app.context.__now = new Date(2026, 11, 22, 21);
  const at = day => new Date(2026, 11, day, 20).toISOString();
  app.context.__pages = {
    0: { entries: [{ mediaType: 'movie', tmdbId: 1, watchedAt: at(22) }], next: 1 },
    1: { entries: [{ mediaType: 'movie', tmdbId: 2, watchedAt: at(21) }], next: 2 },
    2: { entries: [{ mediaType: 'movie', tmdbId: 3, watchedAt: at(18) }], next: 3 },
    3: { entries: [{ mediaType: 'movie', tmdbId: 4, watchedAt: at(10) }], next: null },
  };
  const entries = plain(await app.run('loadTimelineWeek(createTimelineLoader(async offset => __pages[offset]), __now)'));
  assert.deepEqual(entries.map(e => e.tmdbId), [1, 2, 3], 'stops once a page reaches last week');
});

test('day headings: Today and Yesterday with the date, then the date (with the year when it is another one)', async () => {
  const app = createApp();
  app.context.__now = new Date(2026, 11, 18, 12);
  assert.match(app.run("timelineDayLabel('2026-12-18', __now)"), /^Today · .*18/);
  assert.match(app.run("timelineDayLabel('2026-12-17', __now)"), /^Yesterday · .*17/);
  assert.equal(plain(app.run("timelineDayParts('2026-12-18', __now)")).today, true);
  assert.doesNotMatch(app.run("timelineDayLabel('2026-12-10', __now)"), /2026|Today|Yesterday/);
  assert.match(app.run("timelineDayLabel('2025-12-10', __now)"), /2025/);
  assert.match(app.run("timelineMonthLabel('2026-12-10')"), /2026/);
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
