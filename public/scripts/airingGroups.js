// What the phone's Airing Soon page shows (airing-soon.js), from the schedule route's episodes
// (GET /api/watched/shows/schedule?from=<this Monday>). No page or fetches here: tested in
// tests/airingGroups.test.js.

// A show's episodes of one season on one day are one item ("S2 · E1–E8 · 8 episodes").
function groupAiringEpisodes(episodes) {
  const groups = new Map();
  episodes.forEach(ep => {
    const key = `${ep.airDate}:${ep.tmdbId}:${ep.seasonNumber}`;
    if (!groups.has(key)) groups.set(key, { airDate: ep.airDate, tmdbId: ep.tmdbId, title: ep.title, seasonNumber: ep.seasonNumber, episodes: [] });
    groups.get(key).episodes.push(ep);
  });
  groups.forEach(group => group.episodes.sort((a, b) => a.episodeNumber - b.episodeNumber));
  return [...groups.values()];
}

// This week's Monday, as YYYY-MM-DD.
function airingWeekStart(now = new Date()) {
  return localDateString(new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7)));
}

// { nextUp, catchUp, thisWeek, nextWeek, later, upcoming }: lists of groups. nextUp is the first
// day from today on with episodes (watched ones included, so today's stay all day); catchUp is
// what aired since Monday and isn't watched; the rest go by Monday-to-Sunday weeks. `upcoming` is
// the number of episodes from today on.
function airingSections(episodes, now = new Date()) {
  const today = localDateString(now);
  const monday = airingWeekStart(now);
  const [y, m, d] = monday.split('-').map(Number);
  const nextMonday = localDateString(new Date(y, m - 1, d + 7));
  const mondayAfter = localDateString(new Date(y, m - 1, d + 14));

  const sorted = [...episodes].sort((a, b) => a.airDate.localeCompare(b.airDate));
  const ahead = sorted.filter(ep => ep.airDate >= today);
  const firstDay = ahead.length ? ahead[0].airDate : null;
  const rest = ahead.filter(ep => ep.airDate !== firstDay);
  return {
    nextUp: groupAiringEpisodes(ahead.filter(ep => ep.airDate === firstDay)),
    catchUp: groupAiringEpisodes(sorted.filter(ep => ep.airDate >= monday && ep.airDate < today && !ep.watched)),
    thisWeek: groupAiringEpisodes(rest.filter(ep => ep.airDate < nextMonday)),
    nextWeek: groupAiringEpisodes(rest.filter(ep => ep.airDate >= nextMonday && ep.airDate < mondayAfter)),
    later: groupAiringEpisodes(rest.filter(ep => ep.airDate >= mondayAfter)),
    upcoming: ahead.length,
  };
}

// "Premiere" (a season's first episode), "Finale" (its last, as TMDB marks it), or null.
function airingTag(ep) {
  if (ep.episodeNumber === 1) return 'Premiere';
  if (ep.episodeType === 'finale') return 'Finale';
  return null;
}

// "S2 · E1–E8 · 8 episodes"; only the numbers that are there: E1–E3 and E5 are "E1–E3, E5".
function airingRangeLabel(group) {
  const numbers = group.episodes.map(ep => ep.episodeNumber);
  const runs = [];
  numbers.forEach(n => {
    const run = runs[runs.length - 1];
    if (run && n === run[1] + 1) run[1] = n;
    else runs.push([n, n]);
  });
  const range = runs.map(([a, b]) => (a === b ? `E${a}` : `E${a}–E${b}`)).join(', ');
  return `S${group.seasonNumber} · ${range} · ${numbers.length} episodes`;
}
