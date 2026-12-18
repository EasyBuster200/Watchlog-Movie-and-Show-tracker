// The watch timeline (decided with the user): what was watched, newest first, under a heading per
// day, a row per title: "4 episodes, up to S2 · E4" for a show's episodes that day (grouped like
// the friends feed), "Movie" for a movie, "Rewatched · …" for a rewatch. Profile shows the newest
// TIMELINE_PREVIEW items with See all (timeline.html, "Show more" loads older ones); a friend's
// page shows theirs when they share their activity and what they watch.
//
// Entries come from GET /api/timeline (your own, localApi.js) or GET /v1/friends/:id/timeline
// (serverApi.js's getFriendTimeline), both { entries: [{ mediaType, tmdbId, watchedAt, seasonNumber?,
// episodeNumber?, title?, posterPath?, rewatched? }], next }, newest first. Days are the device's
// own (local time).

const TIMELINE_PREVIEW = 10;
const TIMELINE_PAGE = 200;

function timelineDayKey(iso) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// [{ day: 'YYYY-MM-DD', items: [{ type: 'movie' | 'episodes', mediaType, tmdbId, at, rewatched,
//   title?, posterPath?, episodes?, first?, last? }] }], newest day first, newest item first.
function groupWatchTimeline(entries) {
  const days = new Map();
  for (const entry of entries || []) {
    if (!entry || !entry.watchedAt) continue;
    const day = timelineDayKey(entry.watchedAt);
    if (!days.has(day)) days.set(day, new Map());
    const items = days.get(day);
    const rewatched = Boolean(entry.rewatched);
    if (entry.mediaType === 'movie') {
      items.set(`movie:${entry.tmdbId}:${entry.watchedAt}:${rewatched}`, {
        type: 'movie', mediaType: 'movie', tmdbId: entry.tmdbId, at: entry.watchedAt, rewatched,
        title: entry.title || null, posterPath: entry.posterPath || null,
      });
      continue;
    }
    const key = `tv:${entry.tmdbId}:${rewatched}`;
    const ep = { season: entry.seasonNumber, episode: entry.episodeNumber };
    const order = e => e.season * 10000 + e.episode;
    const group = items.get(key);
    if (!group) {
      items.set(key, { type: 'episodes', mediaType: 'tv', tmdbId: entry.tmdbId, at: entry.watchedAt, rewatched, episodes: 1, first: ep, last: ep });
      continue;
    }
    group.episodes += 1;
    if (String(entry.watchedAt) > String(group.at)) group.at = entry.watchedAt;
    if (order(ep) < order(group.first)) group.first = ep;
    if (order(ep) > order(group.last)) group.last = ep;
  }
  return [...days.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([day, items]) => ({ day, items: [...items.values()].sort((a, b) => String(b.at).localeCompare(String(a.at))) }));
}

// The first `count` items, keeping their day headings.
function takeTimelineItems(days, count) {
  const out = [];
  let left = count;
  for (const day of days) {
    if (left <= 0) break;
    const items = day.items.slice(0, left);
    out.push({ day: day.day, items });
    left -= items.length;
  }
  return out;
}

function timelineItemCount(days) {
  return days.reduce((sum, day) => sum + day.items.length, 0);
}

// "Today", "Yesterday", "Mon 15 Dec" (with the year when it isn't this year).
function timelineDayLabel(day, now = new Date()) {
  const [y, m, d] = day.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round((today - date) / (24 * 60 * 60 * 1000));
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  const options = { weekday: 'short', day: 'numeric', month: 'short' };
  if (y !== now.getFullYear()) options.year = 'numeric';
  return date.toLocaleDateString(undefined, options);
}

// "Movie", "S2 · E4", "4 episodes, up to S2 · E4"; a rewatch starts with "Rewatched · ".
function timelineItemMeta(item) {
  const what = item.type === 'movie'
    ? 'Movie'
    : item.episodes === 1
      ? `S${item.last.season} · E${item.last.episode}`
      : `${item.episodes} episodes, up to S${item.last.season} · E${item.last.episode}`;
  return item.rewatched ? `Rewatched · ${what}` : what;
}

// A title and poster for a row: a movie's saved ones, else TMDB (through the fetch shim's cache),
// asked once per title per page (a binge is many rows of one show, and Show more redraws them all).
const timelineTitles = new Map();
function timelineTitle(item) {
  if (item.title) return Promise.resolve({ title: item.title, posterPath: item.posterPath || null });
  const key = `${item.mediaType}:${item.tmdbId}`;
  if (!timelineTitles.has(key)) timelineTitles.set(key, lookUpTimelineTitle(item));
  return timelineTitles.get(key);
}

async function lookUpTimelineTitle(item) {
  try {
    const response = await fetch(`/api/tmdb/${item.mediaType}/${item.tmdbId}?language=en-US`, { credentials: 'same-origin' });
    if (!response.ok) throw new Error(String(response.status));
    const standard = toStandardItem(await response.json(), item.mediaType);
    return { title: standard.title, posterPath: standard.posterPath };
  } catch (error) {
    return { title: item.mediaType === 'movie' ? 'A movie' : 'A show', posterPath: null };
  }
}

// Draws the days into `container` (replacing what's there). Shows open at their next season.
async function renderWatchTimeline(container, days, { emptyText = 'Nothing watched yet.' } = {}) {
  const infos = await Promise.all(days.map(day => Promise.all(day.items.map(timelineTitle))));
  container.replaceChildren();
  if (!days.length) {
    container.appendChild(el('p', 'empty-note', emptyText));
    return;
  }
  days.forEach((day, d) => {
    const block = el('div', 'timeline-day');
    block.appendChild(el('h3', 'timeline-day__label', timelineDayLabel(day.day)));
    const rows = el('div', 'media-rows');
    day.items.forEach((item, i) => {
      const info = infos[d][i];
      const href = item.type === 'episodes'
        ? `${detailUrl(item)}&season=${item.last.season}`
        : detailUrl(item);
      rows.appendChild(buildMediaRow({ href, title: info.title, meta: timelineItemMeta(item), imageSrc: thumbUrl(info.posterPath) }));
    });
    block.appendChild(rows);
    container.appendChild(block);
  });
}

// Placeholder rows while a timeline loads.
function renderTimelineSkeleton(container, rows = 3) {
  container.replaceChildren();
  for (let i = 0; i < rows; i++) container.appendChild(buildSkeletonMediaRow());
}

// Pages through a timeline: `fetchPage(offset)` resolves { entries, next }. load() adds the next
// page and resolves { days, hasMore } for everything loaded so far.
function createTimelineLoader(fetchPage) {
  const entries = [];
  let next = 0;
  return {
    async load() {
      if (next === null) return { days: groupWatchTimeline(entries), hasMore: false };
      const page = await fetchPage(next);
      entries.push(...(page.entries || []));
      next = page.next === undefined ? null : page.next;
      return { days: groupWatchTimeline(entries), hasMore: next !== null };
    },
  };
}

// Your own timeline's pages.
function ownTimelinePage(offset) {
  return fetchJson(`/api/timeline?offset=${offset}&limit=${TIMELINE_PAGE}`);
}
