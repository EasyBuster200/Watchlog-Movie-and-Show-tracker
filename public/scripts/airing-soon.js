// Airing Soon (opened from Home): a strip of upcoming days in the header (days with episodes
// show how many; tap one to jump to it), then every announced upcoming episode of every tracked
// show, in date order. Data: GET /api/watched/shows/schedule (localApi.js).
// On laptops (isLaptopLayout) the page is the airing calendar instead (initCalendar, below);
// ?date=YYYY-MM-DD opens it on that day (Home's "+N more").

const STRIP_MIN_DAYS = 14; // always show at least two weeks
const STRIP_MAX_DAYS = 120; // episodes further out are still listed, just not in the strip

function addDays(date, days) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

function countByDay(schedule) {
  const counts = new Map();
  schedule.forEach(ep => counts.set(ep.airDate, (counts.get(ep.airDate) || 0) + 1));
  return counts;
}

function selectStripDay(dateStr) {
  document.querySelectorAll('.week-day').forEach(btn => btn.classList.toggle('is-active', btn.dataset.date === dateStr));
}

function renderWeekStrip(counts, todayStr) {
  const strip = document.getElementById('week-strip');
  strip.innerHTML = '';
  const today = parseLocalDate(todayStr);
  const lastDate = [...counts.keys()].sort().pop();
  const span = lastDate ? Math.round((parseLocalDate(lastDate) - today) / 86400000) + 1 : 0;
  const days = Math.min(Math.max(span, STRIP_MIN_DAYS), STRIP_MAX_DAYS);

  for (let i = 0; i < days; i++) {
    const date = addDays(today, i);
    const dateStr = localDateString(date);
    const count = counts.get(dateStr) || 0;

    const btn = el('button', `week-day${i === 0 ? ' is-today' : ''}`);
    btn.type = 'button';
    btn.dataset.date = dateStr;
    btn.disabled = count === 0;
    btn.setAttribute('aria-label', `${date.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}: ${count} episode${count === 1 ? '' : 's'}`);
    // Month label on the first day and on each 1st, so the strip reads across months.
    btn.appendChild(el('span', 'week-day__month', i === 0 || date.getDate() === 1 ? date.toLocaleDateString(undefined, { month: 'short' }) : ''));
    btn.appendChild(el('span', 'week-day__dow', date.toLocaleDateString(undefined, { weekday: 'short' })));
    btn.appendChild(el('span', 'week-day__num', String(date.getDate())));
    btn.appendChild(el('span', 'week-day__count', count ? String(count) : ''));
    btn.addEventListener('click', () => {
      selectStripDay(dateStr);
      const target = document.querySelector(`#schedule-list [data-date="${dateStr}"]`);
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    strip.appendChild(btn);
  }
}

async function loadSchedule() {
  const emptyEl = document.getElementById('schedule-empty');
  const list = document.getElementById('schedule-list');
  const todayStr = localDateString(new Date());
  renderWeekStrip(new Map(), todayStr);
  for (let i = 0; i < 5; i++) list.appendChild(buildSkeletonMediaRow());

  try {
    const response = await fetch('/api/watched/shows/schedule', { credentials: 'same-origin' });
    const schedule = response.ok ? await response.json() : [];
    renderWeekStrip(countByDay(schedule), todayStr);
    list.innerHTML = '';
    document.getElementById('schedule-count').textContent =
      schedule.length ? `${schedule.length} upcoming episode${schedule.length === 1 ? '' : 's'}` : '';
    schedule.forEach(ep => list.appendChild(buildAiringRow({
      href: `detail.html?type=tv&id=${encodeURIComponent(ep.tmdbId)}`,
      title: ep.title,
      airDate: ep.airDate,
      seasonNumber: ep.seasonNumber,
      episodeNumber: ep.episodeNumber,
      episodeName: ep.name,
    })));
    if (schedule.length === 0) {
      emptyEl.textContent = "Nothing announced yet for the shows you're tracking.";
      emptyEl.hidden = false;
    } else {
      selectStripDay(schedule[0].airDate);
    }
  } catch (error) {
    console.error('Failed to load the schedule:', error);
    list.innerHTML = '';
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

function calTag(ep) {
  if (ep.episodeNumber === 1) return 'Premiere';
  if (ep.episodeType === 'finale') return 'Finale';
  return null;
}

// "Premiere", "Finale", "Today", "Aired", or "In 3 days".
function calWhen(ep, today) {
  const tag = calTag(ep);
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
      const state = ep.watched ? ' cal-chip--done' : ep.airDate < today ? ' cal-chip--todo' : calTag(ep) ? ' cal-chip--tag' : '';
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

// The show's watched episodes ({ 'season:episode': count }), asked when an eye is tapped.
async function calWatchCounts(showId) {
  const res = await fetchJson(`/api/watched/shows/${showId}/episodes`).catch(() => null);
  const counts = new Map();
  ((res && res.episodes) || []).forEach(e => counts.set(`${e.seasonNumber}:${e.episodeNumber}`, e.count || 1));
  return counts;
}

// Marking an episode watched offers to mark every earlier one too (first watches only), as on a
// show's episodes page.
async function calOfferCatchUp(ep, counts) {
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
  cal.episodes.forEach(other => {
    if (other.tmdbId === ep.tmdbId && marked.has(`${other.seasonNumber}:${other.episodeNumber}`)) other.watched = true;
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
  if (ep.airDate <= today) {
    const eye = buildToggle('eye', 'tr', 'tt-toggle--watch cal-row__eye');
    const name = `${ep.title} S${ep.seasonNumber} E${ep.episodeNumber}`;
    eye.setOn(Boolean(ep.watched));
    eye.setAttribute('aria-label', `${ep.watched ? 'Unmark' : 'Mark'} ${name} as watched`);
    eye.addEventListener('click', async () => {
      eye.disabled = true;
      try {
        const counts = await calWatchCounts(ep.tmdbId);
        const result = await toggleEpisodeWatch(ep.tmdbId, ep.seasonNumber, ep.episodeNumber, {
          count: counts.get(`${ep.seasonNumber}:${ep.episodeNumber}`) || 0,
          name,
        });
        if (result) {
          ep.watched = result.count > 0;
          if (result.added) {
            counts.set(`${ep.seasonNumber}:${ep.episodeNumber}`, 1);
            await calOfferCatchUp(ep, counts);
          }
          renderCalendar();
          return;
        }
      } catch (error) {
        console.error('Could not change the episode:', error);
      }
      eye.disabled = false;
    });
    row.appendChild(eye);
  }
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
  else loadSchedule();
});
