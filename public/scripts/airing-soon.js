// Airing Soon (opened from Home). Phones (decided with the user): the next day with episodes as
// large cards to swipe through, then what aired this week and isn't watched, then the rest by week
// (loadAiringSoonPage; what goes where is airingGroups.js). Data: GET /api/watched/shows/schedule
// (localApi.js), from this week's Monday.
// On laptops (isLaptopLayout) the page is the airing calendar instead (initCalendar, below);
// ?date=YYYY-MM-DD opens it on that day (Home's "+N more").

// Between a card's 300px still and the 1280px backdrop.
const NEXT_UP_IMAGE_BASE_URL = 'https://image.tmdb.org/t/p/w780';

function addDays(date, days) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

// ---------- The eye on an episode that's out (both layouts) ----------

// The show's watched episodes ({ 'season:episode': count }), asked when an eye is tapped.
async function airingWatchCounts(showId) {
  const res = await fetchJson(`/api/watched/shows/${showId}/episodes`).catch(() => null);
  const counts = new Map();
  ((res && res.episodes) || []).forEach(e => counts.set(`${e.seasonNumber}:${e.episodeNumber}`, e.count || 1));
  return counts;
}

// Marking an episode watched offers to mark every earlier one too (first watches only), as on a
// show's episodes page. `episodes` is the page's schedule, updated to match.
async function offerAiringCatchUp(ep, counts, episodes) {
  const show = await fetchJson(`/api/tmdb/tv/${ep.tmdbId}?language=en-US`).catch(() => null);
  if (!show) return;
  const before = [];
  (show.seasons || []).filter(s => s.season_number > 0).forEach(s => {
    const last = s.season_number < ep.seasonNumber ? s.episode_count : s.season_number === ep.seasonNumber ? ep.episodeNumber - 1 : 0;
    for (let n = 1; n <= last; n++) if (!counts.has(`${s.season_number}:${n}`)) before.push([s.season_number, n]);
  });
  if (!before.length) return;
  const ok = await confirmDialog({
    title: 'Catch up?',
    message: `You have ${calPlural(before.length, 'unwatched episode')} before this one. Mark ${before.length === 1 ? 'it' : 'them'} as watched too?`,
    confirmLabel: 'Mark watched',
    cancelLabel: 'No',
  });
  if (!ok) return;
  await Promise.all(before.map(([s, n]) => watchRequest(`/api/watched/shows/${ep.tmdbId}/season/${s}/episode/${n}`, 'POST')));
  const marked = new Set(before.map(([s, n]) => `${s}:${n}`));
  episodes.forEach(other => {
    if (other.tmdbId === ep.tmdbId && marked.has(`${other.seasonNumber}:${other.episodeNumber}`)) other.watched = true;
  });
}

// The eye: marks the episode (asking "Watched it again?" when it's already watched), then the
// catch-up question. onChange runs once `episodes` is up to date. eye.sync() redraws it.
function buildAiringEye(ep, episodes, onChange, extraClass = '') {
  const eye = buildToggle('eye', 'tr', `tt-toggle--watch ${extraClass}`);
  const name = `${ep.title} S${ep.seasonNumber} E${ep.episodeNumber}`;
  eye.sync = () => {
    eye.setOn(Boolean(ep.watched));
    eye.setAttribute('aria-label', `${ep.watched ? 'Unmark' : 'Mark'} ${name} as watched`);
  };
  eye.sync();
  eye.addEventListener('click', async () => {
    eye.disabled = true;
    try {
      const key = `${ep.seasonNumber}:${ep.episodeNumber}`;
      const counts = await airingWatchCounts(ep.tmdbId);
      const result = await toggleEpisodeWatch(ep.tmdbId, ep.seasonNumber, ep.episodeNumber, { count: counts.get(key) || 0, name });
      if (result) {
        ep.watched = result.count > 0;
        eye.sync();
        if (result.added) {
          counts.set(key, 1);
          await offerAiringCatchUp(ep, counts, episodes);
        }
        onChange();
      }
    } catch (error) {
      console.error('Could not change the episode:', error);
    }
    eye.disabled = false;
  });
  return eye;
}

// ---------- Phones ----------

// "Today", "Tomorrow", then "Fri 25 Dec" (with the year when it's most of a year away).
function airingDayLabel(airDate) {
  const days = daysUntil(airDate);
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  const options = { weekday: 'short', day: 'numeric', month: 'short' };
  if (days > 300) options.year = 'numeric';
  return parseLocalDate(airDate).toLocaleDateString(undefined, options);
}

// The episode in its season's list, highlighted (episodes.html); for several, the first unwatched.
function airingGroupUrl(group) {
  const target = group.episodes.find(ep => !ep.watched) || group.episodes[0];
  return `episodes.html?id=${encodeURIComponent(group.tmdbId)}&season=${group.seasonNumber}&episode=${target.episodeNumber}`;
}

// The "S2 · E7 · Low tide" line. In rows, a premiere or finale says so instead of its name.
function buildAiringEpisodeLine(group, className, { tag = false } = {}) {
  const line = el('span', className);
  const [ep] = group.episodes;
  if (group.episodes.length > 1) {
    line.textContent = airingRangeLabel(group);
  } else if (tag && airingTag(ep)) {
    line.append(`${episodeCode(ep.seasonNumber, ep.episodeNumber)} · `, el('span', 'air-tag', airingTag(ep)));
  } else {
    line.textContent = episodeCode(ep.seasonNumber, ep.episodeNumber, ep.name);
  }
  return line;
}

// The control for a group that's out: the eye for one episode; several have none (decided with the
// user: the season page marks those), just "Watched" once they all are.
function buildAiringControl(group, page, eyeClass, pillClass) {
  if (daysUntil(group.airDate) > 0) return null;
  let control;
  if (group.episodes.length === 1) {
    control = buildAiringEye(group.episodes[0], page.episodes, () => page.controls.forEach(c => c.sync()), eyeClass);
  } else {
    control = el('span', `tl-pill ${pillClass}`, 'Watched');
    control.sync = () => { control.hidden = !group.episodes.every(ep => ep.watched); };
    control.sync();
  }
  page.controls.push(control);
  return control;
}

// One large card of the next day with episodes.
function buildNextUpCard(group, page) {
  const card = el('article', 'air-next');
  const link = el('a', 'air-next__link');
  link.href = airingGroupUrl(group);
  const media = el('span', 'air-next__media');
  const [first] = group.episodes;
  const image = group.episodes.length === 1 && first.stillPath ? first.stillPath : first.backdropPath || first.stillPath;
  if (image) {
    const img = document.createElement('img');
    img.src = `${NEXT_UP_IMAGE_BASE_URL}${image}`;
    img.alt = '';
    media.appendChild(img);
  } else {
    media.appendChild(el('span', 'tt-poster__ph', titleInitials(group.title)));
  }
  const badges = el('span', 'air-next__badges');
  const day = airingDayLabel(group.airDate);
  badges.appendChild(el('span', 'air-next__badge air-next__badge--accent', day));
  const tag = group.episodes.length === 1 && airingTag(first);
  if (tag) badges.appendChild(el('span', 'air-next__badge', tag));
  media.appendChild(badges);
  link.appendChild(media);
  const text = el('span', 'air-next__text');
  text.appendChild(el('span', 'air-next__title', group.title));
  text.appendChild(buildAiringEpisodeLine(group, 'air-next__ep'));
  link.appendChild(text);
  card.appendChild(link);
  const control = buildAiringControl(group, page, '', 'air-next__watched');
  if (control) card.appendChild(control);
  return card;
}

function buildAiringSoonRow(group, page, { caughtUp = false } = {}) {
  const row = el('div', 'tl-row');
  const link = el('a', 'air-row__link');
  link.href = airingGroupUrl(group);
  const poster = el('span', 'tl-row__poster');
  poster.setAttribute('aria-hidden', 'true');
  poster.appendChild(buildPosterArt(group.title, thumbUrl(group.episodes[0].posterPath)));
  link.appendChild(poster);
  const text = el('span', 'tl-row__text');
  text.appendChild(el('span', 'tl-row__title', group.title));
  text.appendChild(buildAiringEpisodeLine(group, 'tl-row__meta air-row__ep', { tag: true }));
  link.appendChild(text);
  const weekday = parseLocalDate(group.airDate).toLocaleDateString(undefined, { weekday: 'short' });
  link.appendChild(el('span', 'air-row__when', caughtUp ? weekday : airingDayLabel(group.airDate)));
  row.appendChild(link);
  const control = buildAiringControl(group, page, 'air-row__eye', '');
  if (control) row.appendChild(control);
  return row;
}

function buildAiringSection(title, groups, page, options) {
  const section = el('section', 'air-section');
  const head = el('div', 'tl-day__label');
  head.appendChild(el('h2', 'tl-day__when', title));
  head.appendChild(el('span', 'tl-day__count', calPlural(groups.reduce((n, g) => n + g.episodes.length, 0), 'episode')));
  section.appendChild(head);
  const card = el('div', 'tl-card');
  groups.forEach(group => card.appendChild(buildAiringSoonRow(group, page, options)));
  section.appendChild(card);
  return section;
}

function renderAiringSoon(box, episodes) {
  const sections = airingSections(episodes);
  const page = { episodes, controls: [] }; // controls: redrawn together, since a catch-up marks several
  box.replaceChildren();
  if (sections.nextUp.length) {
    const next = el('section', 'air-nextup');
    next.appendChild(el('h2', 'tt-sr', 'Next up'));
    const strip = el('div', `air-strip${sections.nextUp.length === 1 ? ' air-strip--one' : ''}`);
    sections.nextUp.forEach(group => strip.appendChild(buildNextUpCard(group, page)));
    next.appendChild(strip);
    box.appendChild(next);
  }
  if (sections.catchUp.length) box.appendChild(buildAiringSection('To catch up', sections.catchUp, page, { caughtUp: true }));
  if (sections.thisWeek.length) box.appendChild(buildAiringSection('This week', sections.thisWeek, page));
  if (sections.nextWeek.length) box.appendChild(buildAiringSection('Next week', sections.nextWeek, page));
  if (sections.later.length) box.appendChild(buildAiringSection('Later', sections.later, page));
  return sections;
}

function renderAiringSkeleton(box) {
  const card = el('div', 'air-next skeleton');
  card.setAttribute('aria-hidden', 'true');
  card.appendChild(el('div', 'air-next__media skeleton-shimmer'));
  const text = el('div', 'air-next__text');
  text.append(el('div', 'skeleton-line skeleton-shimmer'), el('div', 'skeleton-line short skeleton-shimmer'));
  card.appendChild(text);
  box.replaceChildren(card);
  for (let i = 0; i < 3; i++) box.appendChild(buildSkeletonMediaRow());
}

async function loadAiringSoonPage() {
  const box = document.getElementById('airing-list');
  const emptyEl = document.getElementById('airing-empty');
  renderAiringSkeleton(box);
  try {
    const episodes = await fetchJson(`/api/watched/shows/schedule?from=${airingWeekStart()}`);
    const { upcoming } = renderAiringSoon(box, episodes || []);
    document.getElementById('airing-count').textContent = upcoming ? `${upcoming} upcoming episode${upcoming === 1 ? '' : 's'}` : '';
    emptyEl.textContent = "Nothing announced yet for the shows you're tracking.";
    emptyEl.hidden = upcoming > 0;
  } catch (error) {
    console.error('Failed to load the schedule:', error);
    box.replaceChildren();
    emptyEl.textContent = "Couldn't load upcoming episodes. Check your connection and try again.";
    emptyEl.hidden = false;
  }
}

// ---------- Laptops: the airing calendar (the design's WebCalendar) ----------
// A Monday-first month grid of the tracked shows' episodes, past ones included (the schedule
// route's ?from=&to=), each day with up to CAL_DAY_CHIPS show chips; a side card lists the
// selected day's episodes, with the eye on aired ones (the rewatch question and the catch-up
// prompt, as on a show's episodes), and the next CAL_NEXT_COUNT after that day. "Not watched"
// hides watched episodes everywhere. TMDB has air dates but no times, so there are no times.
const CAL_DAY_CHIPS = 3;
const CAL_NEXT_COUNT = 5;
const CAL_LOOKAHEAD_DAYS = 42; // past the grid, so "Coming up next" has something after a late day
const CAL_FILTERS = [{ id: 'all', label: 'All episodes' }, { id: 'todo', label: 'Not watched' }];

const cal = {
  month: null, // the 1st of the month shown
  selected: null, // YYYY-MM-DD
  filter: 'all',
  episodes: [], // the schedule for the grid plus CAL_LOOKAHEAD_DAYS
  loaded: false,
  request: 0,
};

function calToday() {
  return localDateString(new Date());
}

function calGridDays(month) {
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const start = addDays(first, -((first.getDay() + 6) % 7));
  const daysInMonth = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const weeks = Math.ceil((((first.getDay() + 6) % 7) + daysInMonth) / 7);
  return Array.from({ length: weeks * 7 }, (_, i) => addDays(start, i));
}

function calPlural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function calVisible(ep) {
  return cal.filter === 'all' || !ep.watched;
}

function calEpisodesOn(day) {
  return cal.episodes.filter(ep => ep.airDate === day && calVisible(ep));
}

// "Premiere", "Finale", "Today", "Aired", or "In 3 days".
function calWhen(ep, today) {
  const tag = airingTag(ep);
  if (ep.airDate === today) return tag ? `${tag} · Today` : 'Today';
  if (tag) return tag;
  return ep.airDate < today ? 'Aired' : relativeAirLabel(ep.airDate);
}

function calLongDate(day) {
  return parseLocalDate(day).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
}

function calShortDate(day) {
  return parseLocalDate(day).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
}

function renderCalControls() {
  const box = document.getElementById('cal-controls');
  box.replaceChildren();
  const seg = el('div', 'tt-seg cal-seg');
  seg.setAttribute('role', 'group');
  seg.setAttribute('aria-label', 'Show');
  CAL_FILTERS.forEach(option => {
    const b = el('button', `tt-seg__item${option.id === cal.filter ? ' tt-seg__item--on' : ''}`, option.label);
    b.type = 'button';
    b.setAttribute('aria-pressed', option.id === cal.filter ? 'true' : 'false');
    b.addEventListener('click', () => {
      if (cal.filter === option.id) return;
      cal.filter = option.id;
      renderCalControls();
      renderCalendar();
    });
    seg.appendChild(b);
  });
  box.appendChild(seg);

  const nav = el('div', 'cal-nav');
  const today = el('button', 'cal-today', 'Today');
  today.type = 'button';
  today.addEventListener('click', () => {
    const now = new Date();
    showCalMonth(new Date(now.getFullYear(), now.getMonth(), 1), calToday());
  });
  const arrow = (dir, label, icon) => {
    const b = el('button', 'cal-btn');
    b.type = 'button';
    b.setAttribute('aria-label', label);
    b.innerHTML = ttIcon(icon, { size: 16, strokeWidth: 2 });
    b.addEventListener('click', () => {
      const next = new Date(cal.month.getFullYear(), cal.month.getMonth() + dir, 1);
      const today = calToday();
      const inMonth = today.slice(0, 7) === localDateString(next).slice(0, 7);
      showCalMonth(next, inMonth ? today : localDateString(next));
    });
    return b;
  };
  const label = el('span', 'cal-month', cal.month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' }));
  label.setAttribute('aria-live', 'polite');
  nav.append(today, arrow(-1, 'Previous month', 'chevron-left'), label, arrow(1, 'Next month', 'chevron'));
  box.appendChild(nav);
}

function renderCalLead() {
  const lead = document.getElementById('cal-lead');
  if (!cal.loaded) {
    lead.textContent = ' ';
    return;
  }
  const monthKey = localDateString(cal.month).slice(0, 7);
  const today = calToday();
  const inMonth = cal.episodes.filter(ep => ep.airDate.slice(0, 7) === monthKey);
  const todo = inMonth.filter(ep => ep.airDate < today && !ep.watched).length;
  const shows = new Set(inMonth.map(ep => ep.tmdbId)).size;
  if (!shows) {
    lead.textContent = 'None of your shows air this month';
    return;
  }
  const parts = [];
  if (todo) parts.push(`${calPlural(todo, 'aired episode')} to catch up`);
  parts.push(`${calPlural(shows, 'show')} airing`);
  lead.textContent = parts.join(' · ');
}

function renderCalGrid() {
  const grid = document.getElementById('cal-grid');
  grid.replaceChildren();
  grid.setAttribute('aria-label', cal.month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' }));
  const days = calGridDays(cal.month);
  days.slice(0, 7).forEach(d => grid.appendChild(el('div', 'cal-dow', d.toLocaleDateString(undefined, { weekday: 'short' }))));
  const today = calToday();
  days.forEach(date => {
    const key = localDateString(date);
    const out = date.getMonth() !== cal.month.getMonth();
    const eps = cal.loaded ? calEpisodesOn(key) : [];
    const day = el('button', `cal-day${out ? ' cal-day--out' : ''}${key === cal.selected ? ' cal-day--sel' : ''}`);
    day.type = 'button';
    day.dataset.date = key;
    day.setAttribute('aria-pressed', key === cal.selected ? 'true' : 'false');
    day.setAttribute('aria-label', `${calLongDate(key)}${key === today ? ', today' : ''}: ${eps.length ? eps.map(ep => ep.title).join(', ') : 'no episodes'}`);
    day.appendChild(el('span', `cal-day__num${key === today ? ' cal-day__num--today' : ''}`, String(date.getDate())));
    const busy = eps.length > CAL_DAY_CHIPS;
    (busy ? eps.slice(0, CAL_DAY_CHIPS - 1) : eps).forEach(ep => {
      const state = ep.watched ? ' cal-chip--done' : ep.airDate < today ? ' cal-chip--todo' : airingTag(ep) ? ' cal-chip--tag' : '';
      const chip = el('span', `cal-chip${state}`);
      chip.title = `${ep.title} · S${ep.seasonNumber} · E${ep.episodeNumber}`;
      chip.appendChild(el('span', null, ep.title));
      day.appendChild(chip);
    });
    if (busy) day.appendChild(el('span', 'cal-more', `+${eps.length - (CAL_DAY_CHIPS - 1)} more`));
    day.addEventListener('click', () => {
      cal.selected = key;
      grid.querySelectorAll('.cal-day').forEach(b => {
        const on = b.dataset.date === key;
        b.classList.toggle('cal-day--sel', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      renderCalSide();
    });
    grid.appendChild(day);
  });
}

function buildCalRow(ep, today) {
  const row = el('div', `cal-row${ep.airDate < today && !ep.watched ? ' cal-row--todo' : ''}`);
  const href = `detail.html?type=tv&id=${encodeURIComponent(ep.tmdbId)}&season=${ep.seasonNumber}&episode=${ep.episodeNumber}`;
  const poster = el('a', 'cal-row__poster');
  poster.href = href;
  poster.tabIndex = -1;
  poster.setAttribute('aria-hidden', 'true');
  poster.appendChild(buildPosterArt(ep.title, thumbUrl(ep.posterPath)));
  row.appendChild(poster);
  const text = el('div', 'cal-row__text');
  const title = el('a', 'cal-row__title', ep.title);
  title.href = href;
  text.appendChild(title);
  text.appendChild(el('span', 'cal-row__ep', episodeCode(ep.seasonNumber, ep.episodeNumber, ep.name)));
  text.appendChild(el('span', 'cal-row__when', calWhen(ep, today)));
  row.appendChild(text);
  if (ep.airDate <= today) row.appendChild(buildAiringEye(ep, cal.episodes, renderCalendar, 'cal-row__eye'));
  return row;
}

function renderCalSide() {
  const dayCard = document.getElementById('cal-day');
  const next = document.getElementById('cal-next');
  const today = calToday();
  const head = el('div', 'cal-card__head');
  head.appendChild(el('h2', null, cal.selected === today ? `Today · ${calLongDate(cal.selected)}` : calLongDate(cal.selected)));
  const sub = el('span', 'cal-card__sub', ' ');
  head.appendChild(sub);
  dayCard.replaceChildren(head);
  next.replaceChildren(el('h2', null, 'Coming up next'));
  if (!cal.loaded) {
    const lines = el('div');
    renderSkeletonLines(lines, 2);
    dayCard.appendChild(lines);
    return;
  }
  const eps = calEpisodesOn(cal.selected);
  sub.textContent = eps.length ? calPlural(eps.length, 'episode') : 'No episodes';
  if (!eps.length) {
    dayCard.appendChild(el('p', 'cal-card__empty', cal.filter === 'todo' ? 'Nothing left to watch this day.' : 'None of your shows air this day.'));
  }
  eps.forEach(ep => dayCard.appendChild(buildCalRow(ep, today)));

  const after = cal.episodes.filter(ep => ep.airDate > cal.selected && calVisible(ep)).slice(0, CAL_NEXT_COUNT);
  if (!after.length) next.appendChild(el('p', 'cal-card__empty', 'Nothing else announced yet.'));
  after.forEach(ep => {
    const row = el('a', 'cal-next__row');
    row.href = `detail.html?type=tv&id=${encodeURIComponent(ep.tmdbId)}&season=${ep.seasonNumber}&episode=${ep.episodeNumber}`;
    const what = el('span', 'cal-next__what', ep.title);
    what.appendChild(el('span', 'cal-next__ep', ` S${ep.seasonNumber} · E${ep.episodeNumber}`));
    row.appendChild(what);
    row.appendChild(el('span', 'cal-next__when', calShortDate(ep.airDate)));
    next.appendChild(row);
  });
}

function renderCalendar() {
  renderCalLead();
  renderCalGrid();
  renderCalSide();
}

async function showCalMonth(month, selected) {
  cal.month = month;
  cal.selected = selected;
  cal.loaded = false;
  const request = ++cal.request;
  renderCalControls();
  renderCalendar();
  const days = calGridDays(month);
  const from = localDateString(days[0]);
  const to = localDateString(addDays(days[days.length - 1], CAL_LOOKAHEAD_DAYS));
  let episodes = [];
  try {
    episodes = await fetchJson(`/api/watched/shows/schedule?from=${from}&to=${to}`);
  } catch (error) {
    console.error('Failed to load the calendar:', error);
    if (request === cal.request) document.getElementById('cal-lead').textContent = "Couldn't load your shows' episodes. Check your connection and try again.";
    return;
  }
  if (request !== cal.request) return; // a later month was asked for meanwhile
  cal.episodes = episodes || [];
  cal.loaded = true;
  renderCalendar();
}

function initCalendar() {
  document.title = 'Airing calendar';
  const asked = new URLSearchParams(window.location.search).get('date');
  const selected = asked && /^\d{4}-\d{2}-\d{2}$/.test(asked) ? asked : calToday();
  const day = parseLocalDate(selected);
  showCalMonth(new Date(day.getFullYear(), day.getMonth(), 1), selected);
}

document.addEventListener('DOMContentLoaded', async () => {
  const user = await requireLogin();
  if (!user) return;
  if (isLaptopLayout()) initCalendar();
  else loadAiringSoonPage();
});
