// What the phone's Airing Soon page shows (airingGroups.js): the next day, what to catch up on, the
// weeks, and a show's episodes on one day as one item. 2026-12-23 is a Wednesday.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('./harness');

const ep = (tmdbId, airDate, episodeNumber, extra = {}) => ({ tmdbId, title: `Show ${tmdbId}`, seasonNumber: 1, episodeNumber, airDate, watched: false, ...extra });
const NOW = new Date(2026, 11, 23, 15);

function sectionsOf(episodes, now = NOW) {
  const sections = createApp().context.airingSections(episodes, now);
  const list = groups => Array.from(groups, g => `${g.tmdbId} ${g.airDate.slice(5)} ${Array.from(g.episodes, e => e.episodeNumber).join('+')}`);
  return Object.fromEntries(Object.entries(sections).map(([k, v]) => [k, typeof v === 'number' ? v : list(v)]));
}

test('today first, then this Monday-to-Sunday week, the next one, and later', () => {
  assert.deepEqual(sectionsOf([
    ep(5, '2027-01-04', 1), ep(1, '2026-12-23', 7), ep(2, '2026-12-23', 8, { watched: true }),
    ep(3, '2026-12-27', 1), ep(4, '2026-12-28', 2), ep(4, '2027-01-03', 3),
  ]), {
    nextUp: ['1 12-23 7', '2 12-23 8'], // a watched one stays all day
    catchUp: [],
    thisWeek: ['3 12-27 1'],
    nextWeek: ['4 12-28 2', '4 01-03 3'],
    later: ['5 01-04 1'],
    upcoming: 6,
  });
});

test('with nothing today, the next day with episodes is next up and is not listed again', () => {
  const s = sectionsOf([ep(1, '2026-12-30', 1), ep(2, '2026-12-31', 1)]);
  assert.deepEqual(s.nextUp, ['1 12-30 1']);
  assert.deepEqual(s.thisWeek, []);
  assert.deepEqual(s.nextWeek, ['2 12-31 1']);
});

test('to catch up: aired since Monday and not watched', () => {
  const s = sectionsOf([ep(1, '2026-12-20', 1), ep(1, '2026-12-21', 2), ep(2, '2026-12-22', 1, { watched: true }), ep(3, '2026-12-22', 4)]);
  assert.deepEqual(s.catchUp, ['1 12-21 2', '3 12-22 4']);
  assert.deepEqual(s.nextUp, []);
  assert.equal(s.upcoming, 0);
  // On a Sunday the week still starts on the Monday before; on a Monday, that day.
  assert.equal(createApp().context.airingWeekStart(new Date(2026, 11, 27, 23)), '2026-12-21');
  assert.equal(createApp().context.airingWeekStart(new Date(2026, 11, 28)), '2026-12-28');
});

test("a show's episodes of a season on one day are one item", () => {
  const { groupAiringEpisodes, airingRangeLabel } = createApp().context;
  const season = [3, 1, 2].map(n => ep(1, '2026-12-25', n));
  assert.deepEqual(sectionsOf([...season, ep(2, '2026-12-25', 1)]).nextUp, ['1 12-25 1+2+3', '2 12-25 1']);
  assert.equal(airingRangeLabel(groupAiringEpisodes(season)[0]), 'S1 · E1–E3 · 3 episodes');
  assert.equal(airingRangeLabel(groupAiringEpisodes([...season, ep(1, '2026-12-25', 5)])[0]), 'S1 · E1–E3, E5 · 4 episodes');
  // Only what's left to watch is in the catch-up item.
  assert.deepEqual(sectionsOf([ep(1, '2026-12-22', 1, { watched: true }), ep(1, '2026-12-22', 2), ep(1, '2026-12-22', 3)]).catchUp, ['1 12-22 2+3']);
});

test('premieres and finales', () => {
  const { airingTag } = createApp().context;
  assert.equal(airingTag(ep(1, '2026-12-25', 1)), 'Premiere');
  assert.equal(airingTag(ep(1, '2026-12-25', 8, { episodeType: 'finale' })), 'Finale');
  assert.equal(airingTag(ep(1, '2026-12-25', 4, { episodeType: 'standard' })), null);
});
