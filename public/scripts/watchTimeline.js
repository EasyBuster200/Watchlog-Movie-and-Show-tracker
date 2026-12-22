// The watch timeline (decided with the user), drawn as the design's Timeline (docs/design/README.md,
// "Timeline"):
// - Profile (and a friend's page) show one **week summary** card (renderTimelineWeek): "This week"
//   with the week's totals, one row of posters (each title watched since Monday once, newest
//   first) and "Last watched today: …". The whole card opens timeline.html.
// - timeline.html (renderWatchTimeline) lists everything watched, newest first: month headings,
//   then per day a heading with a count and a card with a row per title, a show's episodes that
//   day as one row ("S2 · E5–E6 · 2 episodes"), a movie as "Movie · 2h 52m", rewatches with a
//   "Rewatch · 2×" / "Rewatching · 2×" pill. "Show older" loads the next page.
//
// Entries come from GET /api/timeline (your own, localApi.js) or GET /v1/friends/:id/timeline
// (serverApi.js's getFriendTimeline), both { entries: [{ mediaType, tmdbId, watchedAt, seasonNumber?,
// episodeNumber?, title?, posterPath?, rewatched?, watch? }], next }, newest first; `watch` says
// which watch a rewatch is (2 for the first rewatch). Days are the device's own (local time).
// Titles, posters and runtimes the entries don't carry come from TMDB through the fetch shim's
// detail cache (timelineLookup), asked once per title per page.

const TIMELINE_PAGE = 200;
const TIMELINE_WEEK_POSTERS = 8; // phones, 36px
const TIMELINE_WEEK_POSTERS_LAPTOP = 14; // laptops, 56px

function timelineDayKey(iso) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function timelineDate(day) {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d);
}

// [{ day: 'YYYY-MM-DD', items: [{ type: 'movie' | 'episodes', mediaType, tmdbId, at, rewatched,
//   watch?, title?, posterPath?, episodes?, first?, last? }] }], newest day first, newest item
//   first. A show's episodes on one day are one item (rewatches apart), its `watch` the highest.
function groupWatchTimeline(entries) {
  const days = new Map();
  for (const entry of entries || []) {
    if (!entry || !entry.watchedAt) continue;
    const day = timelineDayKey(entry.watchedAt);
    if (!days.has(day)) days.set(day, new Map());
    const items = days.get(day);
    const rewatched = Boolean(entry.rewatched);
    const watch = rewatched && entry.watch ? Number(entry.watch) : null;
    if (entry.mediaType === 'movie') {
      items.set(`movie:${entry.tmdbId}:${entry.watchedAt}:${rewatched}`, {
        type: 'movie', mediaType: 'movie', tmdbId: entry.tmdbId, at: entry.watchedAt, rewatched, watch,
        title: entry.title || null, posterPath: entry.posterPath || null,
      });
      continue;
    }
    const key = `tv:${entry.tmdbId}:${rewatched}`;
    const ep = { season: entry.seasonNumber, episode: entry.episodeNumber };
    const order = e => e.season * 10000 + e.episode;
    const group = items.get(key);
    if (!group) {
      items.set(key, { type: 'episodes', mediaType: 'tv', tmdbId: entry.tmdbId, at: entry.watchedAt, rewatched, watch, episodes: 1, first: ep, last: ep });
      continue;
    }
    group.episodes += 1;
    if (String(entry.watchedAt) > String(group.at)) group.at = entry.watchedAt;
    if (order(ep) < order(group.first)) group.first = ep;
    if (order(ep) > order(group.last)) group.last = ep;
    if (watch && (!group.watch || watch > group.watch)) group.watch = watch;
  }
  return [...days.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([day, items]) => ({ day, items: [...items.values()].sort((a, b) => String(b.at).localeCompare(String(a.at))) }));
}

function timelineItemCount(days) {
  return days.reduce((sum, day) => sum + day.items.length, 0);
}

function timelinePlural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

// A day's heading, in parts: { name: 'Today', date: 'Mon 21 Dec', relative: true } for today and
// yesterday, else { name: 'Sat', date: '19 Dec' } (with the year when it isn't this year).
function timelineDayParts(day, now = new Date()) {
  const date = timelineDate(day);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round((today - date) / (24 * 60 * 60 * 1000));
  const sameYear = date.getFullYear() === now.getFullYear();
  const dayMonth = date.toLocaleDateString(undefined, sameYear ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' });
  const weekday = date.toLocaleDateString(undefined, { weekday: 'short' });
  if (diff === 0 || diff === 1) return { name: diff === 0 ? 'Today' : 'Yesterday', date: `${weekday} ${dayMonth}`, relative: true, today: diff === 0 };
  return { name: weekday, date: dayMonth, relative: false, today: false };
}

// "Today · Mon 21 Dec", "Yesterday · Sun 20 Dec", "Sat 19 Dec".
function timelineDayLabel(day, now = new Date()) {
  const parts = timelineDayParts(day, now);
  return parts.relative ? `${parts.name} · ${parts.date}` : `${parts.name} ${parts.date}`;
}

// "December 2026".
function timelineMonthLabel(day) {
  return timelineDate(day).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
}

// "2 episodes · 1 movie" for a day's items.
function timelineDayCount(items) {
  const episodes = items.filter(i => i.type === 'episodes').reduce((sum, i) => sum + i.episodes, 0);
  const movies = items.filter(i => i.type === 'movie').length;
  return [episodes ? timelinePlural(episodes, 'episode') : null, movies ? timelinePlural(movies, 'movie') : null].filter(Boolean).join(' · ');
}

// "14h 20m", "45m", "2h".
function timelineDuration(minutes) {
  const total = Math.round(minutes || 0);
  const hours = Math.floor(total / 60);
  const mins = total % 60;
  if (!hours) return `${mins}m`;
  return mins ? `${hours}h ${mins}m` : `${hours}h`;
}

// "S2 · E4", "S2 · E5–E6 · 2 episodes", "S1 · E8 – S2 · E1 · 2 episodes"; a movie "Movie" or
// "Movie · 2h 52m" when its runtime is known.
function timelineItemMeta(item, runtime = null) {
  if (item.type === 'movie') return runtime ? `Movie · ${timelineDuration(runtime)}` : 'Movie';
  const { first, last } = item;
  if (item.episodes === 1) return `S${last.season} · E${last.episode}`;
  const range = first.season === last.season
    ? `S${first.season} · E${first.episode}–E${last.episode}`
    : `S${first.season} · E${first.episode} – S${last.season} · E${last.episode}`;
  return `${range} · ${timelinePlural(item.episodes, 'episode')}`;
}

// The rewatch pill: "Rewatch · 2×" for a movie, "Rewatching · 2×" for a show; null otherwise.
function timelineRewatchLabel(item) {
  if (!item.rewatched) return null;
  const word = item.type === 'movie' ? 'Rewatch' : 'Rewatching';
  return item.watch ? `${word} · ${item.watch}×` : word;
}

// ---------- Titles, posters and runtimes ----------

// { title, posterPath, runtime } for a title, from TMDB through the fetch shim (its 7-day detail
// cache), once per title per page (a binge is many rows of one show, and Show older redraws them
// all). A show's runtime is its usual episode length.
const timelineLookups = new Map();
function timelineLookup(mediaType, tmdbId) {
  const key = `${mediaType}:${tmdbId}`;
  if (!timelineLookups.has(key)) timelineLookups.set(key, lookUpTimelineTitle(mediaType, tmdbId));
  return timelineLookups.get(key);
}

const TIMELINE_EPISODE_MINUTES = 30; // like Stats (localApi.js's DEFAULT_EPISODE_RUNTIME_MINUTES)

async function lookUpTimelineTitle(mediaType, tmdbId) {
  try {
    const response = await fetch(`/api/tmdb/${mediaType}/${tmdbId}?language=en-US`, { credentials: 'same-origin' });
    if (!response.ok) throw new Error(String(response.status));
    const data = await response.json();
    const standard = toStandardItem(data, mediaType);
    const runtime = mediaType === 'movie'
      ? data.runtime || null
      : (data.episode_run_time && data.episode_run_time[0]) || TIMELINE_EPISODE_MINUTES;
    return { title: standard.title, posterPath: standard.posterPath, runtime };
  } catch (error) {
    return { title: mediaType === 'movie' ? 'A movie' : 'A show', posterPath: null, runtime: mediaType === 'movie' ? null : TIMELINE_EPISODE_MINUTES };
  }
}

// A row's title and poster: a movie's saved ones, else TMDB.
function timelineTitle(item) {
  if (item.title) return Promise.resolve({ title: item.title, posterPath: item.posterPath || null });
  return timelineLookup(item.mediaType, item.tmdbId);
}

function timelineItemHref(item) {
  return item.type === 'episodes' ? `${detailUrl(item)}&season=${item.last.season}` : detailUrl(item);
}

// ---------- The full timeline (timeline.html) ----------

function buildTimelineRow(item, info, runtime) {
  const row = el('a', 'tl-row');
  row.href = timelineItemHref(item);
  const poster = el('span', 'tl-row__poster');
  poster.appendChild(buildPosterArt(info.title, thumbUrl(info.posterPath)));
  row.appendChild(poster);
  const text = el('span', 'tl-row__text');
  text.appendChild(el('span', 'tl-row__title', info.title));
  text.appendChild(el('span', 'tl-row__meta', timelineItemMeta(item, runtime)));
  row.appendChild(text);
  const pill = timelineRewatchLabel(item);
  if (pill) row.appendChild(el('span', 'tl-pill', pill));
  return row;
}

function buildTimelineDayLabel(day, items) {
  const parts = timelineDayParts(day.day || day);
  const label = el('div', `tl-day__label${parts.today ? ' tl-day__label--today' : ''}`);
  const when = el('h3', 'tl-day__when');
  when.appendChild(el('span', 'tl-day__name', parts.name));
  when.appendChild(el('span', 'tl-day__sep', parts.relative ? ' · ' : ' '));
  when.appendChild(el('span', 'tl-day__date', parts.date));
  label.appendChild(when);
  label.appendChild(el('span', 'tl-day__count', timelineDayCount(items)));
  return label;
}

// Draws the days into `container` (replacing what's there): a month heading where the month
// changes, then each day's label beside (laptops) or over (phones) its card.
async function renderWatchTimeline(container, days, { emptyText = 'Nothing watched yet.' } = {}) {
  const infos = await Promise.all(days.map(day => Promise.all(day.items.map(timelineTitle))));
  const runtimes = await Promise.all(days.map(day => Promise.all(day.items.map(item => (item.type === 'movie'
    ? timelineLookup('movie', item.tmdbId).then(d => d.runtime)
    : null)))));
  container.replaceChildren();
  if (!days.length) {
    container.appendChild(el('p', 'empty-note', emptyText));
    return;
  }
  let month = null;
  days.forEach((day, d) => {
    const thisMonth = day.day.slice(0, 7);
    if (thisMonth !== month) {
      month = thisMonth;
      container.appendChild(el('h2', 'tl-month', timelineMonthLabel(day.day)));
    }
    const block = el('section', 'tl-day');
    block.appendChild(buildTimelineDayLabel(day, day.items));
    const card = el('div', 'tl-card');
    day.items.forEach((item, i) => card.appendChild(buildTimelineRow(item, infos[d][i], runtimes[d][i])));
    block.appendChild(card);
    container.appendChild(block);
  });
}

// Placeholder days while the timeline loads.
function renderTimelineSkeleton(container, dayCount = 3) {
  container.replaceChildren();
  for (let i = 0; i < dayCount; i++) {
    const block = el('div', 'tl-day');
    const label = el('div', 'tl-day__label');
    renderSkeletonLines(label, 1);
    block.appendChild(label);
    const card = el('div', 'tl-card');
    for (let r = 0; r < 2; r++) card.appendChild(buildSkeletonMediaRow());
    block.appendChild(card);
    container.appendChild(block);
  }
}

// Pages through a timeline: `fetchPage(offset)` resolves { entries, next }. load() adds the next
// page and resolves { days, hasMore } for everything loaded so far; `entries()` is what's loaded.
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
    entries: () => entries.slice(),
    hasMore: () => next !== null,
  };
}

// Your own timeline's pages.
function ownTimelinePage(offset) {
  return fetchJson(`/api/timeline?offset=${offset}&limit=${TIMELINE_PAGE}`);
}

// ---------- The week summary (Profile, a friend's page) ----------

// Monday 00:00 of `now`'s week, local time.
function timelineWeekStart(now = new Date()) {
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  return monday;
}

// What the week card shows, from entries (newest first): this week's (since Monday) episode and
// movie counts and entries, and the titles to show (each once, newest first). With nothing this
// week, `empty` is true and the titles are those of the last day something was watched.
// `last` is the newest entry (or null when there's none at all).
function summarizeTimelineWeek(entries, now = new Date()) {
  const since = timelineWeekStart(now).getTime();
  const all = (entries || []).filter(e => e && e.watchedAt);
  const week = all.filter(e => new Date(e.watchedAt).getTime() >= since);
  const last = all[0] || null;
  const shown = week.length ? week : last ? all.filter(e => timelineDayKey(e.watchedAt) === timelineDayKey(last.watchedAt)) : [];
  const seen = new Set();
  const titles = [];
  shown.forEach(e => {
    const key = `${e.mediaType}:${e.tmdbId}`;
    if (seen.has(key)) return;
    seen.add(key);
    titles.push({ mediaType: e.mediaType, tmdbId: e.tmdbId, title: e.title || null, posterPath: e.posterPath || null });
  });
  return {
    empty: week.length === 0,
    episodes: week.filter(e => e.mediaType !== 'movie').length,
    movies: week.filter(e => e.mediaType === 'movie').length,
    week,
    titles,
    last,
  };
}

// "today", "yesterday", "on Monday" (this past week), "on Mon 14 Dec".
function timelineLastWhen(iso, now = new Date()) {
  const day = timelineDayKey(iso);
  const date = timelineDate(day);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round((today - date) / (24 * 60 * 60 * 1000));
  if (diff === 0) return 'today';
  if (diff === 1) return 'yesterday';
  if (diff < 7) return `on ${date.toLocaleDateString(undefined, { weekday: 'long' })}`;
  return `on ${timelineDayLabel(day, now)}`;
}

// Loads entries until the page reaches back past this week's Monday (most weeks: one page).
async function loadTimelineWeek(loader, now = new Date()) {
  const since = timelineWeekStart(now).getTime();
  await loader.load();
  for (;;) {
    const entries = loader.entries();
    const oldest = entries[entries.length - 1];
    if (!loader.hasMore() || !oldest || new Date(oldest.watchedAt).getTime() < since) return entries;
    await loader.load();
  }
}

// The card's three lines, skeleton first; `fetchPage` as for createTimelineLoader. `href` opens
// the full timeline.
async function renderTimelineWeek(container, fetchPage, { href = 'timeline.html', emptyText = 'Nothing watched yet. Mark a movie or an episode watched and it shows up here.' } = {}) {
  const card = el('a', 'week-card');
  card.href = href;
  const top = el('span', 'week-card__top');
  const heading = el('span', 'week-card__title', 'This week');
  const totals = el('span', 'week-card__totals', ' ');
  top.append(heading, totals);
  const posters = el('span', 'week-card__posters');
  const lastLine = el('span', 'week-card__last', ' ');
  card.append(top, posters, lastLine);
  const max = isLaptopLayout() ? TIMELINE_WEEK_POSTERS_LAPTOP : TIMELINE_WEEK_POSTERS;
  for (let i = 0; i < Math.min(max, 6); i++) posters.appendChild(el('span', 'week-card__poster skeleton-shimmer'));
  container.replaceChildren(card);

  const entries = await loadTimelineWeek(createTimelineLoader(fetchPage));
  const summary = summarizeTimelineWeek(entries);
  if (!summary.last) {
    container.replaceChildren(el('p', 'empty-note', emptyText));
    return;
  }
  const titles = summary.titles.slice(0, max);
  const [infos, minutes] = await Promise.all([
    Promise.all(titles.map(t => (t.title ? { title: t.title, posterPath: t.posterPath } : timelineLookup(t.mediaType, t.tmdbId)))),
    Promise.all(summary.week.map(e => timelineLookup(e.mediaType, e.tmdbId).then(d => d.runtime || 0))),
  ]);
  if (summary.empty) {
    heading.textContent = 'Nothing watched this week';
    totals.textContent = '';
  } else {
    totals.textContent = [
      summary.episodes ? timelinePlural(summary.episodes, 'episode') : null,
      summary.movies ? timelinePlural(summary.movies, 'movie') : null,
      timelineDuration(minutes.reduce((a, b) => a + b, 0)),
    ].filter(Boolean).join(' · ');
  }
  posters.replaceChildren();
  titles.forEach((t, i) => {
    const slot = el('span', 'week-card__poster');
    slot.title = infos[i].title;
    slot.appendChild(buildPosterArt(infos[i].title, thumbUrl(infos[i].posterPath)));
    posters.appendChild(slot);
  });
  const last = summary.last;
  const lastInfo = last.mediaType === 'movie' && last.title ? { title: last.title } : await timelineLookup(last.mediaType, last.tmdbId);
  const what = last.mediaType === 'movie' ? lastInfo.title : `${lastInfo.title} S${last.seasonNumber} · E${last.episodeNumber}`;
  lastLine.textContent = `Last watched ${timelineLastWhen(last.watchedAt)}: ${what}`;
  const titleList = infos.map(info => info.title).join(', ');
  card.setAttribute('aria-label', `${heading.textContent}${totals.textContent ? `: ${totals.textContent}` : ''}. ${titleList}. ${lastLine.textContent}. Open the timeline`);
}
