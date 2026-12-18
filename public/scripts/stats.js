// Stats (opened from Stats on Profile): the summary tiles, watch time per month, top genres and
// top actors. Each section loads on its own (GET /api/stats, /api/stats/details,
// /api/stats/actors), so a slow one - top actors needs a credits lookup per title the first
// time - doesn't hold up the rest. Each draws the last numbers first (media.js's
// fetchStatsWithSnapshot), then the fresh ones. Per-show progress lives on the watched shows page.

const TOP_GENRE_COUNT = 6;

function showSectionMessage(container, message) {
  container.innerHTML = '';
  container.appendChild(el('p', 'muted-note', message));
}

function renderMonthChart(monthly) {
  const chart = document.getElementById('month-chart');
  chart.innerHTML = '';
  chart.style.display = '';
  chart.style.height = '';
  if (monthly.every(m => m.minutes === 0)) {
    chart.style.display = 'block';
    chart.style.height = 'auto';
    showSectionMessage(chart, 'Nothing watched in the last 12 months yet.');
    return;
  }
  const hours = monthly.map(m => m.minutes / 60);
  const max = Math.max(...hours, 1);
  const peak = monthly[hours.indexOf(Math.max(...hours))];
  const peakDate = parseLocalDate(`${peak.month}-01`);
  chart.setAttribute('aria-label', `Bar chart of hours watched per month, peaking at ${Math.round(max)} hours in ${peakDate.toLocaleDateString(undefined, { month: 'long' })}`);

  // Laptops (the design's WebStats): taller bars and short month names ("Oct").
  const web = isLaptopLayout();
  const tallest = web ? 200 : 104;
  if (web) document.getElementById('month-note').textContent = 'Hours, last 12 months';
  monthly.forEach(({ month }, i) => {
    const date = parseLocalDate(`${month}-01`);
    const col = el('div', `month-bar${i === monthly.length - 1 ? ' month-bar--current' : ''}`);
    col.title = `${date.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}: ${Math.round(hours[i] * 10) / 10}h`;
    col.appendChild(el('span', 'month-bar__value', hours[i] ? String(Math.round(hours[i])) : ''));
    const fill = el('div', 'month-bar__fill');
    fill.style.height = `${Math.round((hours[i] / max) * tallest)}px`;
    col.appendChild(fill);
    col.appendChild(el('span', 'month-bar__label', date.toLocaleDateString(undefined, { month: web ? 'short' : 'narrow' })));
    chart.appendChild(col);
  });
}

function renderBarList(container, rows) {
  container.innerHTML = '';
  const max = Math.max(...rows.map(r => r.value), 1);
  rows.forEach(r => {
    const row = el('div', 'bar-row');
    row.appendChild(el('span', 'bar-row__label', r.label));
    const track = el('div', 'bar-row__track');
    const fill = el('div', 'bar-row__fill');
    fill.style.width = `${(r.value / max) * 100}%`;
    track.appendChild(fill);
    row.appendChild(track);
    row.appendChild(el('span', 'bar-row__value', String(r.value)));
    container.appendChild(row);
  });
}

async function loadDetails() {
  const genreEl = document.getElementById('genre-list');
  renderSkeletonBlock(document.getElementById('month-chart'));
  renderSkeletonLines(genreEl, 5);
  try {
    await fetchStatsWithSnapshot('/api/stats/details', details => {
      renderMonthChart(details.monthly);
      if (details.genres.length) {
        renderBarList(genreEl, details.genres.slice(0, TOP_GENRE_COUNT).map(g => ({ label: g.name, value: g.count })));
      } else {
        showSectionMessage(genreEl, 'Watch something to see your top genres.');
      }
    });
  } catch (error) {
    console.error('Failed to load stats details:', error);
    [genreEl, document.getElementById('month-chart')].forEach(c => showSectionMessage(c, "Couldn't load these stats."));
  }
}

async function loadActors() {
  const container = document.getElementById('actor-list');
  if (isLaptopLayout()) {
    container.replaceChildren();
    for (let i = 0; i < 6; i++) container.appendChild(buildSkeletonMediaRow());
  } else {
    renderSkeletonRow(container, 6);
  }
  try {
    await fetchStatsWithSnapshot('/api/stats/actors', actors => renderActors(container, actors));
  } catch (error) {
    console.error('Failed to load top actors:', error);
    showSectionMessage(container, "Couldn't load your top actors.");
  }
}

function renderActors(container, actors) {
  container.innerHTML = '';
  if (!actors.length) {
    showSectionMessage(container, 'Watch something to see your top actors.');
    return;
  }
  if (isLaptopLayout()) {
    // Laptops: a ranked list (1, the photo, the name, "9 titles"), each opening the person.
    container.className = 'web-actors';
    actors.slice(0, 6).forEach((actor, i) => {
      const row = el('a', 'web-actor');
      row.href = personUrl({ tmdbId: actor.id });
      row.appendChild(el('span', 'web-actor__rank', String(i + 1)));
      const face = el('span', 'web-actor__face');
      if (actor.profilePath) {
        const img = document.createElement('img');
        img.src = thumbUrl(actor.profilePath);
        img.alt = '';
        img.loading = 'lazy';
        face.appendChild(img);
      } else {
        face.textContent = titleInitials(actor.name);
      }
      face.setAttribute('aria-hidden', 'true');
      row.appendChild(face);
      row.appendChild(el('span', 'web-actor__name', actor.name));
      row.appendChild(el('span', 'web-actor__count', `${actor.count} title${actor.count === 1 ? '' : 's'}`));
      container.appendChild(row);
    });
    return;
  }
  actors.forEach(actor => container.appendChild(buildCastCard({
    tmdbId: actor.id,
    name: actor.name,
    role: `${actor.count} title${actor.count === 1 ? '' : 's'}`,
    profilePath: actor.profilePath,
  })));
}

async function loadSummary() {
  renderSkeletonStatTiles(document.getElementById('stats-grid'), { wide: !isLaptopLayout() });
  try {
    await fetchStatsWithSnapshot('/api/stats', renderSummary);
  } catch (error) {
    console.error('Failed to load stats:', error);
  }
}

function renderSummary(stats) {
  const grid = document.getElementById('stats-grid');
  if (isLaptopLayout()) {
    // Laptops: one strip of five, in the design's order.
    grid.innerHTML = '';
    [
      [stats.moviesWatched.toLocaleString(), 'Movies watched'],
      [stats.showsTracked.toLocaleString(), 'Shows tracked'],
      [stats.episodesWatched.toLocaleString(), 'Episodes watched'],
      [formatWatchTime(stats.totalWatchMinutes).replace('D', 'd'), 'Watch time'],
      [stats.favorites.toLocaleString(), 'Favourites'],
    ].forEach(([value, label]) => grid.appendChild(buildStatTile(value, label)));
    return;
  }
  renderStatTiles(grid, stats, { layout: 'stats' });
}

document.addEventListener('DOMContentLoaded', async () => {
  const user = await requireLogin();
  if (!user) return;
  loadSummary();
  loadDetails();
  loadActors();
});
