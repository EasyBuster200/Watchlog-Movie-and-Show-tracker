// Profile: the profile card (name with the backup mark beside it, the about-me text, and the ⋯
// that opens Settings), the summary stats, then previews of watched and favourite movies and shows. Backups,
// notifications and account actions live in Settings (settings.js).

function renderHeader(user) {
  document.getElementById('profile-name').textContent = user.displayName;
  document.getElementById('profile-avatar').textContent = user.displayName.trim().charAt(0).toUpperCase();
  const about = document.getElementById('profile-about');
  about.addEventListener('click', editAbout);
  fillAbout(about, user);
}

// ---------- About me ----------
// A short text under the name, on both layouts: tapping it edits it (decided with the user).
// It syncs, goes into backups, and friends see it on friend.html.
function fillAbout(button, user) {
  button.textContent = user.about || 'Add something about you';
  button.classList.toggle('profile-about--empty', !user.about);
  button.setAttribute('aria-label', user.about ? `About you: ${user.about}. Edit` : 'Add something about you');
}

function editAbout() {
  const user = getActiveProfile();
  const { overlay, modal } = openDialog();
  const form = el('form', 'dialog-form');
  form.appendChild(el('h2', null, 'About you'));
  const field = el('div', 'tt-field');
  const input = document.createElement('textarea');
  input.className = 'fb-textarea';
  input.rows = 5;
  input.maxLength = ABOUT_MAX_LENGTH;
  input.value = user.about || '';
  input.placeholder = 'What you like to watch, say';
  input.setAttribute('aria-label', 'About you');
  const foot = el('div', 'tt-field__top');
  const count = el('span', 'tt-field__hint');
  foot.append(el('span', 'tt-field__hint', user.account ? 'Your friends can see this.' : 'Shown on your profile.'), count);
  const showCount = () => { count.textContent = `${input.value.length}/${ABOUT_MAX_LENGTH}`; };
  input.addEventListener('input', showCount);
  showCount();
  field.append(input, foot);
  form.appendChild(field);
  const actions = el('div', 'confirm-actions');
  const cancel = dialogButton('Cancel', 'secondary');
  const save = dialogButton('Save', 'primary');
  save.type = 'submit';
  actions.append(cancel, save);
  form.appendChild(actions);
  modal.appendChild(form);
  const close = () => overlay.remove();
  cancel.addEventListener('click', close);
  overlay.addEventListener('click', event => { if (event.target === overlay) close(); });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    close();
    if (cleanAbout(input.value) === (user.about || '')) return;
    const saved = setProfileAbout(user.id, input.value);
    document.querySelectorAll('button.profile-about').forEach(button => fillAbout(button, saved));
    await recordAboutChange();
  });
  input.focus();
}

// The last numbers first, then the fresh ones (media.js's fetchStatsWithSnapshot).
async function loadStats() {
  renderSkeletonStatTiles(document.getElementById('stats-grid'));
  if (webProfile) renderSkeletonStatTiles(webProfile.stats, { wide: false, className: 'web-profile__stat' });
  await fetchStatsWithSnapshot('/api/stats', stats => {
    renderStatTiles(document.getElementById('stats-grid'), stats, { layout: 'profile' });
    if (webProfile) fillWebStats(stats);
  });
}

// ---------- Laptops: the design's WebProfile ----------
// A header band (avatar, name with the backup mark, the about-me text, Export data and Settings, a
// stats strip, tabs to the full lists), then watch time per month and top genres side by side.
// The phone's card and stat tiles are .phone-only; the poster rows are shared.
let webProfile = null;

const WEB_PROFILE_TABS = [
  ['Overview', 'profile.html'],
  // The full statistics page (stats.html): the phone has it as Stats' See all.
  ['Stats', 'stats.html'],
  ['Movies', 'media-list.html?source=watched&type=movie'],
  ['Shows', 'media-list.html?source=watched&type=tv'],
  ['Favourites', 'media-list.html?source=favorites'],
  ['Lists', 'lists.html'],
];

function buildWebProfile(user) {
  const root = document.getElementById('web-profile');
  const inner = el('div', 'web-profile__in');
  const head = el('div', 'web-profile__head');
  head.appendChild(el('span', 'web-profile__avatar', user.displayName.trim().charAt(0).toUpperCase()));
  const titles = el('div', 'web-profile__titles');
  const title = el('div', 'web-profile__title');
  const backup = el('span', 'web-profile__backup');
  title.append(el('h2', 'web-profile__name', user.displayName), backup);
  const about = el('button', 'profile-about');
  about.type = 'button';
  about.addEventListener('click', editAbout);
  fillAbout(about, user);
  titles.append(title, about);
  head.appendChild(titles);

  const actions = el('div', 'web-profile__actions');
  const exportBtn = el('button', 'tt-btn tt-btn--secondary', 'Export data');
  exportBtn.type = 'button';
  exportBtn.addEventListener('click', async () => {
    exportBtn.disabled = true;
    try {
      if (await exportBackup(user)) renderAutoBackupStatus(user);
    } catch (error) {
      console.error('Backup export failed:', error);
      await confirmDialog({ title: 'Export failed', message: 'Something went wrong creating the backup file.', confirmLabel: 'OK', cancelLabel: 'Close' });
    }
    exportBtn.disabled = false;
  });
  const settings = el('a', 'tt-btn tt-btn--secondary', 'Settings');
  settings.href = 'settings.html';
  actions.append(exportBtn, settings);
  head.appendChild(actions);
  inner.appendChild(head);

  const stats = el('div', 'web-profile__stats');
  inner.appendChild(stats);

  const tabs = el('nav', 'web-profile__tabs');
  tabs.setAttribute('aria-label', 'Profile sections');
  WEB_PROFILE_TABS.forEach(([label, href], i) => {
    const a = el('a', i === 0 ? 'web-profile__tab web-profile__tab--on' : 'web-profile__tab', label);
    a.href = href;
    if (i === 0) a.setAttribute('aria-current', 'page');
    tabs.appendChild(a);
  });
  inner.appendChild(tabs);
  root.appendChild(inner);

  const charts = el('div', 'web-profile__charts web-only');
  const months = el('section', 'web-profile__card');
  const monthsHead = el('div', 'web-profile__card-head');
  const monthsAside = el('span', 'web-profile__card-aside');
  const allStats = el('a', 'tt-link', 'See all stats');
  allStats.href = 'stats.html';
  monthsAside.append(el('span', null, 'Hours, last 12 months'), allStats);
  monthsHead.append(el('h2', null, 'Watch time per month'), monthsAside);
  const chart = el('div', 'web-month-chart');
  chart.setAttribute('role', 'img');
  months.append(monthsHead, chart);
  const genres = el('section', 'web-profile__card');
  genres.appendChild(el('h2', null, 'Top genres'));
  const genreList = el('div', 'web-genres');
  genres.appendChild(genreList);
  charts.append(months, genres);
  root.after(charts);

  webProfile = { backup, stats, chart, genreList };
}

function fillWebStats(stats) {
  webProfile.stats.innerHTML = '';
  [
    [stats.moviesWatched, 'Movies'],
    [stats.showsTracked, 'Shows'],
    [stats.episodesWatched, 'Episodes'],
    [formatWatchTime(stats.totalWatchMinutes).replace('D', 'd'), 'Watch time'],
    [stats.favorites, 'Favourites'],
  ].forEach(([value, label]) => {
    const stat = el('div', 'web-profile__stat');
    stat.append(el('span', 'web-profile__stat-value', typeof value === 'number' ? value.toLocaleString() : value), el('span', null, label));
    webProfile.stats.appendChild(stat);
  });
}

function monthName(month, options) {
  return parseLocalDate(`${month}-01`).toLocaleDateString(undefined, options);
}

async function loadWebCharts() {
  const { chart, genreList } = webProfile;
  renderSkeletonBlock(chart);
  renderSkeletonLines(genreList, 5);
  try {
    await fetchStatsWithSnapshot('/api/stats/details', details => drawWebCharts(chart, genreList, details));
  } catch (error) {
    console.error('Failed to load stats details:', error);
    chart.innerHTML = '';
    chart.appendChild(el('p', 'muted-note', "Couldn't load these stats."));
  }
}

function drawWebCharts(chart, genreList, details) {
  const hours = details.monthly.map(m => m.minutes / 60);
  const max = Math.max(...hours, 1);
  chart.innerHTML = '';
  if (hours.every(h => h === 0)) {
    chart.appendChild(el('p', 'muted-note', 'Nothing watched in the last 12 months yet.'));
  } else {
    const peak = details.monthly[hours.indexOf(Math.max(...hours))];
    chart.setAttribute('aria-label', `Bar chart of hours watched per month, peaking at ${Math.round(max)} hours in ${monthName(peak.month, { month: 'long' })}`);
    details.monthly.forEach(({ month }, i) => {
      const col = el('div', i === hours.length - 1 ? 'web-month web-month--current' : 'web-month');
      col.title = `${monthName(month, { month: 'long', year: 'numeric' })}: ${Math.round(hours[i] * 10) / 10}h`;
      col.appendChild(el('span', 'web-month__value', String(Math.round(hours[i]))));
      const fill = el('div', 'web-month__fill');
      fill.style.height = `${Math.round((hours[i] / max) * 170)}px`;
      col.appendChild(fill);
      col.appendChild(el('span', 'web-month__label', monthName(month, { month: 'short' })));
      chart.appendChild(col);
    });
  }
  genreList.innerHTML = '';
  const top = details.genres.slice(0, 5);
  if (!top.length) genreList.appendChild(el('p', 'muted-note', 'Watch something to see your top genres.'));
  const most = Math.max(...top.map(g => g.count), 1);
  top.forEach(g => {
    const row = el('div', 'web-genre');
    const track = el('div', 'web-genre__track');
    const fill = el('div', 'web-genre__fill');
    fill.style.width = `${(g.count / most) * 100}%`;
    track.appendChild(fill);
    row.append(el('span', 'web-genre__name', g.name), track, el('span', 'web-genre__count', String(g.count)));
    genreList.appendChild(row);
  });
}

// Each preview shows at most this many. Watched Shows costs a TMDB lookup per show (it needs
// live episode counts), so the previews ask the API for only this many (?limit=).
const WATCHED_PREVIEW_LIMIT = 8;

// The favourite rows show the ones the person picked (Edit, up to FEATURED_FAVORITES on each),
// in their order, or the newest when none are picked (decided with the user).
const FEATURED_FAVORITES = 7;

const MEDIA_SECTIONS = [
  { url: '/api/watched/movies/details', containerId: 'watched-movies-container', empty: 'No watched movies yet.' },
  { url: '/api/favorites/movies', containerId: 'favorite-movies-container', empty: 'No favourite movies yet.', featured: 'movie' },
  { url: '/api/watched/shows', containerId: 'watched-shows-container', empty: 'No shows tracked yet.', showProgress: true },
  { url: '/api/favorites/tv', containerId: 'favorite-shows-container', empty: 'No favourite shows yet.', featured: 'tv' },
];

let actionContext = null;

async function renderSection(section) {
  const container = document.getElementById(section.containerId);
  if (section.showProgress && !container.children.length) renderSkeletonRow(container, 3);

  const query = section.featured ? `featured=true&limit=${FEATURED_FAVORITES}` : `limit=${WATCHED_PREVIEW_LIMIT}`;
  const items = await fetchJson(`${section.url}?${query}`);
  container.innerHTML = '';
  if (section.featured) {
    const editBtn = document.querySelector(`.favorite-edit[data-featured="${section.featured}"]`);
    if (editBtn) editBtn.hidden = items.length === 0;
  }
  if (items.length === 0) {
    container.appendChild(el('p', 'empty-note', section.empty));
    return;
  }
  items.forEach(item => {
    const card = buildCard(item);
    if (section.showProgress && item.total != null) addCardDetail(card, `${item.watched}/${item.total} episodes watched`);
    attachStandardActions(card, item, actionContext, { onChange: refreshAll });
    container.appendChild(card);
  });
}

// ---------- Picking the favourites shown on Profile ----------
// A dialog: "On your profile" (the picks, in order, with up / down / remove) over every other
// favourite of that type (tap to add, while fewer than FEATURED_FAVORITES are picked). Save
// sends the order (PUT /api/favorites/:type/featured), which syncs, so friends see it too.
async function editFeaturedFavorites(mediaType) {
  const all = await fetchJson(`/api/favorites/${mediaType === 'tv' ? 'tv' : 'movies'}`);
  if (!all.length) return;
  let picked = all.filter(i => i.featured).sort((a, b) => a.featured - b.featured).map(i => i.tmdbId);
  const byId = new Map(all.map(i => [i.tmdbId, i]));
  const noun = mediaType === 'tv' ? 'shows' : 'movies';

  const { overlay, modal } = openDialog();
  modal.classList.add('featured-picker');
  modal.appendChild(el('h2', null, `Favourite ${noun} on your profile`));
  modal.appendChild(el('p', null, `Pick up to ${FEATURED_FAVORITES}. They show in this order, to you and your friends. Pick none to show your newest.`));
  const body = el('div', 'featured-picker__body');
  modal.appendChild(body);

  function itemRow(item, extra) {
    const row = el('div', 'featured-picker__row');
    const thumb = el('div', 'featured-picker__thumb');
    thumb.appendChild(buildPosterArt(item.title, posterUrl(item.posterPath)));
    row.appendChild(thumb);
    const text = el('div', 'featured-picker__text');
    text.appendChild(el('span', 'featured-picker__title', item.title));
    if (item.year) text.appendChild(el('span', 'featured-picker__meta', String(item.year)));
    row.appendChild(text);
    extra(row);
    return row;
  }
  function iconButton(icon, label, onClick, disabled = false) {
    const b = el('button', 'tt-btn tt-btn--ghost tt-btn--icon featured-picker__btn');
    b.type = 'button';
    b.innerHTML = ttIcon(icon, { size: 18 });
    b.setAttribute('aria-label', label);
    b.disabled = disabled;
    b.addEventListener('click', onClick);
    return b;
  }
  const move = (index, by) => {
    const next = picked.slice();
    [next[index], next[index + by]] = [next[index + by], next[index]];
    picked = next;
    draw();
  };

  function draw() {
    body.innerHTML = '';
    body.appendChild(el('h3', 'featured-picker__label', `On your profile · ${picked.length}/${FEATURED_FAVORITES}`));
    if (!picked.length) body.appendChild(el('p', 'featured-picker__empty', `None picked: your newest ${noun} show.`));
    picked.forEach((id, index) => {
      const item = byId.get(id);
      body.appendChild(itemRow(item, row => {
        row.prepend(el('span', 'featured-picker__place', String(index + 1)));
        row.appendChild(iconButton('chevron-up', `Move ${item.title} up`, () => move(index, -1), index === 0));
        row.appendChild(iconButton('chevron-down', `Move ${item.title} down`, () => move(index, 1), index === picked.length - 1));
        row.appendChild(iconButton('close', `Take ${item.title} off your profile`, () => { picked = picked.filter(p => p !== id); draw(); }));
      }));
    });
    const rest = all.filter(i => !picked.includes(i.tmdbId));
    if (rest.length) {
      body.appendChild(el('h3', 'featured-picker__label', `Your favourite ${noun}`));
      const full = picked.length >= FEATURED_FAVORITES;
      rest.forEach(item => {
        body.appendChild(itemRow(item, row => {
          row.appendChild(iconButton('plus', `Show ${item.title} on your profile`, () => { picked = [...picked, item.tmdbId]; draw(); }, full));
        }));
      });
    }
  }
  draw();

  const actions = el('div', 'confirm-actions');
  const cancel = dialogButton('Cancel', 'secondary');
  const save = dialogButton('Save', 'primary');
  actions.append(cancel, save);
  modal.appendChild(actions);
  const close = () => overlay.remove();
  cancel.addEventListener('click', close);
  overlay.addEventListener('click', event => { if (event.target === overlay) close(); });
  save.addEventListener('click', async () => {
    save.disabled = true;
    const response = await fetch(`/api/favorites/${mediaType}/featured`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: picked }),
    });
    if (!response.ok) {
      save.disabled = false;
      return;
    }
    close();
    MEDIA_SECTIONS.filter(s => s.featured === mediaType).forEach(renderSection);
  });
}

// The timeline's newest TIMELINE_PREVIEW items (watchTimeline.js), See all opening the rest.
async function loadTimeline() {
  const container = document.getElementById('profile-timeline');
  if (!container.children.length) renderTimelineSkeleton(container);
  try {
    const { days } = await createTimelineLoader(ownTimelinePage).load();
    await renderWatchTimeline(container, takeTimelineItems(days, TIMELINE_PREVIEW), {
      emptyText: 'Nothing watched yet. Mark a movie or an episode watched and it shows up here.',
    });
  } catch (error) {
    console.error('Failed to load the timeline:', error);
    container.replaceChildren(el('p', 'empty-note', "Couldn't load your timeline."));
  }
}

// A watched/favourite toggle here can change what belongs in every section and the stats.
async function refreshAll() {
  await Promise.all([loadStats(), loadTimeline(), ...MEDIA_SECTIONS.map(renderSection)]);
}

// The backup state: a green tick or a red × (decided with the user: no words beside it), with
// the last backup and where it went, or what went wrong, in its tooltip / tap.
function showBackupStatus(title, detail, { warning = false } = {}) {
  if (webProfile) {
    webProfile.backup.innerHTML = '';
    webProfile.backup.classList.toggle('is-warning', warning);
    // Just the state, as a round mark (decided with the user): green tick backed up, red × not.
    // The words stay in the tooltip and for screen readers.
    const icon = el('span', 'web-profile__backup-icon');
    icon.innerHTML = ttIcon(warning ? 'close' : 'check', { size: 14 });
    webProfile.backup.appendChild(icon);
    const label = detail ? `${title}. ${detail}` : title;
    webProfile.backup.title = label;
    webProfile.backup.setAttribute('role', 'img');
    webProfile.backup.setAttribute('aria-label', label);
  }
  // Phones: the same mark beside the name; no hover on a phone, so tapping it says what it means.
  const mark = document.getElementById('backup-status');
  mark.hidden = false;
  mark.classList.toggle('is-warning', warning);
  mark.innerHTML = ttIcon(warning ? 'close' : 'check', { size: 14, strokeWidth: 2.6 });
  mark.setAttribute('aria-label', detail ? `${title}. ${detail}` : title);
  mark.onclick = () => confirmDialog({ title, message: detail || title, confirmLabel: 'OK', cancelLabel: null });
}

function formatBackupDate(iso) {
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

// The web app (iPhone) has no automatic backup, and the browser's storage is the only copy of
// the library, so remind people to export one every BACKUP_REMINDER_AFTER_DAYS (backup.js).
function renderWebBackupReminder(user) {
  const days = daysSinceBackupExport(user.id);
  const where = 'Export one in Settings > Export data.';
  if (days === null) {
    showBackupStatus('No backup yet', `Your library is only stored in this browser. ${where}`, { warning: true });
  } else if (days >= BACKUP_REMINDER_AFTER_DAYS) {
    showBackupStatus(`Last backup ${days} days ago`, `Time for a new one. ${where}`, { warning: true });
  } else {
    showBackupStatus(`Backed up ${formatBackupDate(getLastBackupExport(user.id))}`, 'Exported from this browser');
  }
}

// The weekly auto-backup (autoBackup.js, Android only): when it last ran and where the file
// is, or anything that needs attention (a failed write, an older file it couldn't delete, or
// auto-backup being switched off in Settings).
function renderAutoBackupStatus(user) {
  // An online profile's library is saved to its account (sync.js), so no backup reminders.
  if (user.account) {
    if (isSignedIn(user)) showBackupStatus('Saved to your online account', 'Synced with your other devices');
    else showBackupStatus('Signed out', "Changes on this device aren't saved online until you sign in again (Settings).", { warning: true });
    return;
  }
  if (!isNativeApp()) {
    renderWebBackupReminder(user);
    return;
  }
  const info = getAutoBackupInfo(user.id);
  if (!getProfilePrefs(user).autoBackup) {
    showBackupStatus('Auto-backup is off', info && info.savedAt ? `Last saved ${formatBackupDate(info.savedAt)}. Turn it on in Settings.` : 'Turn it on in Settings.', { warning: true });
    return;
  }
  if (info && info.lastError) {
    showBackupStatus('Last auto-backup failed', info.lastError, { warning: true });
    return;
  }
  if (info && info.undeleted && info.undeleted.length) {
    showBackupStatus(
      `Backed up ${formatBackupDate(info.savedAt)}`,
      `Couldn't delete the older backup ${info.undeleted.map(p => `Documents/${p}`).join(', ')}. You can delete it yourself.`,
      { warning: true }
    );
    return;
  }
  if (info && info.savedAt) {
    showBackupStatus(`Backed up ${formatBackupDate(info.savedAt)}`, `Documents/${info.path}`);
  } else {
    showBackupStatus('Weekly backups are on', 'The first one is saved to Documents/Watchlog shortly.');
  }
}

document.addEventListener('DOMContentLoaded', async () => {
  const user = await requireLogin();
  if (!user) return;

  renderHeader(user);
  if (isLaptopLayout()) {
    buildWebProfile(user);
    loadWebCharts();
  }
  renderAutoBackupStatus(user);
  document.querySelectorAll('.favorite-edit').forEach(btn => btn.addEventListener('click', () => editFeaturedFavorites(btn.dataset.featured)));
  // The page-load run (autoBackup.js) may finish after this renders - refresh once it has.
  if (isNativeApp()) {
    setTimeout(async () => {
      await runAutoBackups();
      renderAutoBackupStatus(user);
    }, AUTO_BACKUP_START_DELAY_MS + 500);
  }

  actionContext = await fetchStandardActionContext();
  refreshAll();
});
