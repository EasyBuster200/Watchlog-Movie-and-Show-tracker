// Home: Continue Watching (shows in progress), Airing Soon (the next episodes of tracked
// shows), Friends (their latest activity, online profiles with friends only), then Trending
// Shows and Trending Movies.
const HOME_ROW_LIMIT = 3;

async function loadTrendingRow(mediaType, containerId, context) {
  const container = document.getElementById(containerId);
  await loadPosterRow(
    container,
    page => fetchJson(`/api/tmdb/trending/${mediaType}/day?language=en-US&page=${page}`),
    raw => {
      const item = toStandardItem(raw, mediaType);
      const card = buildCard(item);
      attachStandardActions(card, item, context);
      return card;
    }
  );
}

async function loadContinueWatching() {
  const container = document.getElementById('continue-watching');
  container.innerHTML = '';
  container.appendChild(buildSkeletonMediaRow());
  try {
    const shows = await fetchJson('/api/watched/shows?includeStatus=true');
    // Only shows with aired episodes left that aren't dropped (localApi.js's computeShowStatus),
    // most recently watched first.
    const watching = shows
      .filter(s => s.status === 'watching')
      .sort(byLastActivity);

    container.innerHTML = '';
    if (watching.length === 0) {
      container.appendChild(el('p', 'empty-note', 'Nothing in progress. Mark an episode watched on any show to see it here.'));
      return;
    }
    watching.slice(0, HOME_ROW_LIMIT).forEach(show => {
      const progress = showProgressOf(show);
      container.appendChild(buildMediaRow({
        href: nextEpisodeUrl(show),
        title: show.title,
        meta: progress.next,
        imageSrc: thumbUrl(show.posterPath),
        progress: { watched: progress.watched, total: progress.total },
      }));
    });
  } catch (error) {
    console.error('Failed to load continue watching:', error);
    container.innerHTML = '';
    container.appendChild(el('p', 'empty-note', "Couldn't load your shows."));
  }
}

async function loadAiringSoon() {
  const container = document.getElementById('airing-soon');
  container.innerHTML = '';
  container.appendChild(buildSkeletonMediaRow());
  try {
    const shows = await fetchJson('/api/watched/shows/upcoming');
    container.innerHTML = '';
    if (!Array.isArray(shows) || shows.length === 0) {
      container.appendChild(el('p', 'empty-note', "No new episodes announced for the shows you're tracking."));
      return;
    }
    shows.slice(0, HOME_ROW_LIMIT).forEach(show => {
      const { seasonNumber, episodeNumber, airDate, name } = show.nextEpisode;
      container.appendChild(buildAiringRow({
        href: detailUrl(show),
        title: show.title,
        airDate,
        seasonNumber,
        episodeNumber,
        episodeName: name,
      }));
    });
  } catch (error) {
    console.error('Failed to load airing soon:', error);
    container.innerHTML = '';
    container.appendChild(el('p', 'empty-note', "Couldn't load upcoming episodes."));
  }
}

async function loadFriendsActivity() {
  const section = document.getElementById('friends-activity-section');
  if (!canAskAboutFriends(getActiveProfile())) return;
  section.hidden = false;
  const shown = await renderFriendActivity(document.getElementById('friends-activity'), { limit: HOME_ROW_LIMIT });
  if (shown === null) section.hidden = true;
}

// ---------- From Stremio (server/src/routes/stremio.js) ----------
// Decided with the user: with Stremio set to Check only or Always ask, what was finished or ticked
// in Stremio is listed here for 7 days. Always ask: Mark watched / Remove. Check only (already
// marked): Mark unwatched, which removes only what Stremio added, / Remove, which keeps it watched.
// A whole show ticked is one item. Shown only when there's something.

// One short line: a show's episode ("S2 · E3") or how many ("62 episodes"), and "ticked" for
// something ticked in Stremio (the section's name says where). A movie has just its title.
function stremioItemMeta(item) {
  const tick = item.kind === 'tick';
  if (item.mediaType === 'tv') {
    if (item.episodes === 1 && item.firstEpisode) return `S${item.firstEpisode[0]} · E${item.firstEpisode[1]}${tick ? ' · ticked' : ''}`;
    if (item.episodes) return `${item.episodes} episodes${tick ? ' ticked' : ''}`;
  }
  return tick ? 'Ticked' : '';
}

function stremioItemUrl(item) {
  if (item.mediaType === 'movie') return `detail.html?type=movie&id=${item.tmdbId}`;
  if (item.episodes === 1 && item.firstEpisode) return nextEpisodeUrl({ tmdbId: item.tmdbId, mediaType: 'tv', nextUnwatched: { seasonNumber: item.firstEpisode[0], episodeNumber: item.firstEpisode[1] } }, { laptop: isLaptopLayout() });
  return `detail.html?type=tv&id=${item.tmdbId}`;
}

function buildStremioItem(item, onAnswered) {
  const wrap = el('div', 'stremio-item');
  const link = el('a', 'stremio-item__link');
  link.href = stremioItemUrl(item);
  const title = item.title || 'Unknown title';
  if (item.posterPath) {
    const img = el('img', 'stremio-item__poster');
    img.src = `${THUMB_BASE_URL}${item.posterPath}`;
    img.alt = '';
    img.loading = 'lazy';
    link.appendChild(img);
  } else {
    link.appendChild(el('span', 'stremio-item__poster'));
  }
  const text = el('span', 'stremio-item__text');
  text.appendChild(el('span', 'stremio-item__title', title));
  const meta = stremioItemMeta(item);
  if (meta) text.appendChild(el('span', 'stremio-item__meta', ` · ${meta}`));
  text.title = meta ? `${title} · ${meta}` : title;
  link.appendChild(text);
  wrap.appendChild(link);
  const actions = el('div', 'stremio-item__actions');
  // Round icon buttons on phones, with their words on laptops (style.css).
  const choices = item.state === 'waiting'
    ? [['mark', 'Mark watched', 'primary', 'check'], ['dismiss', 'Remove', 'secondary', 'close']]
    : [['undo', 'Mark unwatched', 'secondary', 'eyeoff'], ['dismiss', 'Remove', 'secondary', 'close']];
  choices.forEach(([action, label, variant, icon]) => {
    const btn = el('button', `stremio-item__btn${variant === 'primary' ? ' stremio-item__btn--primary' : ''}`);
    btn.type = 'button';
    btn.setAttribute('aria-label', `${label}: ${title}`);
    btn.title = label;
    btn.insertAdjacentHTML('beforeend', ttIcon(icon, { size: 16, strokeWidth: 2.2 }));
    btn.appendChild(el('span', 'stremio-item__label', label));
    btn.addEventListener('click', async () => {
      actions.querySelectorAll('button').forEach(b => { b.disabled = true; });
      try {
        await answerStremioItem(getActiveProfile(), item.id, action);
        onAnswered(item);
        // The server wrote the change: fetch it, so this device shows it now.
        if (action !== 'dismiss' && typeof syncNow === 'function') syncNow().catch(() => {});
      } catch (err) {
        actions.querySelectorAll('button').forEach(b => { b.disabled = false; });
        await confirmDialog({ title: "Couldn't do that", message: err.message || 'Try again.', confirmLabel: 'OK', cancelLabel: null });
      }
    });
    actions.appendChild(btn);
  });
  wrap.appendChild(actions);
  return wrap;
}

// Up to STREMIO_HOME_SHOWN items show; with more, the first four and a fifth line, "Show all",
// that opens the rest (decided with the user).
const STREMIO_HOME_SHOWN = 5;

async function loadStremioItems() {
  const section = document.getElementById('stremio-section');
  const profile = getActiveProfile();
  if (!section || !profile || !profile.account || !isSignedIn(profile)) return;
  let data;
  try {
    data = await getStremioItems(profile);
  } catch (err) {
    return;
  }
  const list = document.getElementById('stremio-items');
  let items = data.items || [];
  let expanded = false;
  const draw = () => {
    list.innerHTML = '';
    const answered = done => {
      items = items.filter(other => other.id !== done.id);
      draw();
    };
    const folded = !expanded && items.length > STREMIO_HOME_SHOWN;
    (folded ? items.slice(0, STREMIO_HOME_SHOWN - 1) : items).forEach(item => list.appendChild(buildStremioItem(item, answered)));
    if (folded) {
      const more = el('button', 'stremio-item stremio-item--more', `Show all ${items.length}`);
      more.type = 'button';
      more.addEventListener('click', () => { expanded = true; draw(); });
      list.appendChild(more);
    }
    section.hidden = !items.length;
  };
  draw();
}

// ---------- Laptop (the design's browser Home) ----------
// A full-width "Up next for you" hero (the most recently watched show in progress: its next
// episode, its overview, the show's progress, Show details), Continue watching as four
// LandscapeCards, and "Airing this week" (renderWebWeek). Built only when the
// laptop layout applies (media.js's isLaptopLayout); the phone's Continue Watching and Airing
// Soon rows are hidden there by CSS (.phone-only).
const WEB_CONTINUE_LIMIT = 4;

function weekDays(now = new Date()) {
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(monday);
    d.setDate(monday.getDate() + i);
    return d;
  });
}

// The next episode's own details (title, runtime, overview, rating, still), from the season.
async function nextEpisodeFor(show) {
  const next = show.nextUnwatched;
  if (!next) return null;
  const season = await fetchJson(`/api/tmdb/tv/${show.tmdbId}/season/${next.seasonNumber}`).catch(() => null);
  const ep = season && (season.episodes || []).find(e => e.episode_number === next.episodeNumber);
  return { ...next, name: ep && ep.name, runtime: ep && ep.runtime, overview: ep && ep.overview, rating: ep && ep.vote_average, still: ep && ep.still_path };
}

function episodeLabel(ep) {
  const hasName = ep.name && !/^Episode\s+\d+$/i.test(ep.name.trim());
  return `S${ep.seasonNumber} · E${ep.episodeNumber}${hasName ? ` · ${ep.name}` : ''}`;
}

function showSeasonUrl(show, seasonNumber) {
  return `${detailUrl(show)}&season=${seasonNumber}`;
}

function webSection(title, linkLabel, href) {
  const section = el('section', 'web-wrap web-sec web-only');
  const head = el('div', 'tt-section');
  head.appendChild(el('h2', null, title));
  if (linkLabel) {
    const a = el('a', 'tt-link', linkLabel);
    a.href = href;
    head.appendChild(a);
  }
  section.appendChild(head);
  return section;
}

function renderWebHero(show, ep, details) {
  const hero = el('section', 'web-hero web-hero--home web-only');
  const bd = el('div', 'web-hero__bd');
  bd.setAttribute('aria-hidden', 'true');
  const backdrop = details && backdropUrl(details.backdrop_path);
  if (backdrop) bd.style.backgroundImage = `url('${backdrop}')`;
  hero.appendChild(bd);
  const wrap = el('div', 'web-wrap web-hero__in');
  const info = el('div', 'web-hero__info');
  info.appendChild(el('span', 'web-eyebrow', 'Up next for you'));
  info.appendChild(el('h1', 'web-hero__title', show.title));
  const meta = el('div', 'web-hero__meta');
  meta.appendChild(el('span', 'web-hero__strong', episodeLabel(ep)));
  if (ep.runtime) meta.appendChild(el('span', null, `${ep.runtime}m`));
  if (ep.rating) {
    const star = el('span', 'web-star');
    star.innerHTML = `${ratingStarSvg(16)}<span>${Number(ep.rating).toFixed(1)}</span>`;
    meta.appendChild(star);
  }
  info.appendChild(meta);
  const overview = (ep.overview && ep.overview.trim()) || (details && textOrEnglish(details, 'overview'));
  if (overview) info.appendChild(el('p', 'web-hero__overview', overview));
  const shown = showProgressOf(show);
  if (shown.total) {
    const progress = el('div', 'web-hero__progress');
    const barBox = el('div', 'web-hero__bar');
    barBox.appendChild(buildProgressBar(shown.watched, shown.total, `${show.title} progress`));
    progress.appendChild(barBox);
    progress.appendChild(document.createTextNode(`${show.rewatch ? `Rewatch ${show.rewatch.round} · ` : ''}${shown.watched} of ${shown.total} episodes`));
    info.appendChild(progress);
  }
  const actions = el('div', 'web-hero__actions');
  // One button (decided with the user): "Open episode" went to the same page.
  const more = el('a', 'tt-btn tt-btn--primary web-btn-lg', 'Show details');
  more.href = showSeasonUrl(show, ep.seasonNumber);
  actions.appendChild(more);
  info.appendChild(actions);
  wrap.appendChild(info);
  hero.appendChild(wrap);
  return hero;
}

async function renderWebContinue(main, watching) {
  const section = webSection('Continue watching', 'See all', 'media-list.html?source=watched&type=tv&filter=watching');
  const grid = el('div', 'web-land-grid');
  section.appendChild(grid);
  main.insertBefore(section, main.querySelector('.home-continue'));
  if (!watching.length) {
    grid.appendChild(el('p', 'empty-note', 'Nothing in progress. Mark an episode watched on any show to see it here.'));
    return;
  }
  const shows = watching.slice(0, WEB_CONTINUE_LIMIT);
  const [episodes, details] = await Promise.all([
    Promise.all(shows.map(nextEpisodeFor)),
    Promise.all(shows.map(s => fetchJson(`/api/tmdb/tv/${s.tmdbId}`).catch(() => null))),
  ]);
  shows.forEach((show, i) => {
    const ep = episodes[i];
    const still = (details[i] && backdropUrl(details[i].backdrop_path)) || (ep && ep.still ? stillUrl(ep.still) : null);
    const progress = showProgressOf(show);
    grid.appendChild(buildLandscapeCard({
      href: nextEpisodeUrl(show, { laptop: true }),
      title: show.title,
      meta: ep ? `${show.rewatch ? 'Rewatch · ' : ''}${episodeLabel(ep)}` : null,
      image: still,
      badge: show.rewatch ? 'Rewatching' : show.hasNewEpisodes ? 'New' : null,
      watched: progress.watched,
      total: progress.total,
    }));
  });
  // The hero takes the first show in progress, with its backdrop.
  if (episodes[0]) document.body.insertBefore(renderWebHero(shows[0], episodes[0], details[0]), main);
}

// "Airing this week" (the design's Airing schedule): this week's episodes of tracked shows, Monday
// to Sunday, showing only days that have any. Aired episodes stay until they're watched, with the
// eye toggle on the still; ones already watched aren't shown. A day with more than
// AIR_DAY_MAX cards shows AIR_DAY_MAX - 1 and a "+N more" tile that opens that day in the airing
// calendar (airing-soon.html?date=); the section's "Full calendar" opens it on today. TMDB has dates but no air times,
// so badges say Today / Premiere / Finale / Aired <day> rather than a time.
const AIR_DAY_MAX = 3;

function airBadge(ep, { aired, isToday, dayName }) {
  if (aired) return { badge: `Aired ${dayName}`, tone: 'muted' };
  const tag = ep.episodeNumber === 1 ? 'Premiere' : ep.episodeType === 'finale' ? 'Finale' : null;
  if (tag) return { badge: isToday ? `${tag} · Today` : tag, tone: 'accent' };
  return isToday ? { badge: 'Today', tone: 'accent' } : { badge: null, tone: null };
}

// The week strip's eye. Watched episodes leave the strip, so this only ever marks a first watch
// or, on one still shown, removes it again (no rewatch prompt here).
async function setEpisodeWatched(ep, on) {
  const response = await fetch(`/api/watched/shows/${ep.tmdbId}/season/${ep.seasonNumber}/episode/${ep.episodeNumber}`, { method: on ? 'POST' : 'DELETE' });
  if (!response.ok) throw new Error(`Episode update failed (${response.status})`);
  return on;
}

async function renderWebWeek(main) {
  const section = webSection('Airing this week', 'Full calendar', 'airing-soon.html');
  const head = section.querySelector('.tt-section');
  const summary = el('span', 'web-sec__summary');
  head.insertBefore(summary, head.querySelector('.tt-link'));
  const strip = el('div', 'web-air');
  section.appendChild(strip);
  main.insertBefore(section, main.querySelector('.home-airing'));
  const days = weekDays();
  let schedule = [];
  try {
    schedule = await fetchJson(`/api/watched/shows/schedule?from=${localDateString(days[0])}`);
  } catch (error) {
    console.error('Failed to load this week:', error);
  }
  const today = localDateString(new Date());
  const weekEnd = localDateString(days[6]);
  const week = (schedule || []).filter(ep => ep.airDate <= weekEnd);
  const updateSummary = () => {
    const upcoming = week.filter(ep => ep.airDate >= today).length;
    const todo = week.filter(ep => ep.airDate < today && !ep.watched).length;
    if (!week.length) summary.textContent = '';
    else summary.textContent = `${upcoming} still to air · ${todo ? `${todo} to catch up` : 'all caught up'}`;
  };

  days.forEach(day => {
    const key = localDateString(day);
    const isToday = key === today;
    const aired = key < today;
    const eps = week.filter(ep => ep.airDate === key && (!aired || !ep.watched));
    if (!eps.length) return;
    const dayName = day.toLocaleDateString(undefined, { weekday: 'short' });
    const shortDate = `${dayName} ${day.getDate()}`;
    const col = el('div', `web-airday${isToday ? ' web-airday--today' : ''}`);
    const h = el('div', 'web-airday__h');
    h.appendChild(el('span', 'web-airday__label', isToday ? 'Today' : shortDate));
    h.appendChild(el('span', 'web-airday__sub', isToday ? shortDate : aired ? 'Aired' : `${eps.length} episode${eps.length === 1 ? '' : 's'}`));
    col.appendChild(h);
    const row = el('div', 'web-airday__eps');
    const busy = eps.length > AIR_DAY_MAX;
    const shown = busy ? eps.slice(0, AIR_DAY_MAX - 1) : eps;
    shown.forEach(ep => {
      const { badge, tone } = airBadge(ep, { aired, isToday, dayName });
      row.appendChild(buildAiringCard({
        href: showSeasonUrl(ep, ep.seasonNumber),
        show: ep.title,
        episode: episodeLabel(ep),
        badge,
        badgeTone: tone,
        image: stillUrl(ep.stillPath) || backdropUrl(ep.backdropPath),
        aired,
        watched: false,
        onToggle: async on => {
          const next = await setEpisodeWatched(ep, on);
          ep.watched = next;
          updateSummary();
          return next;
        },
      }));
    });
    if (busy) {
      const rest = eps.slice(AIR_DAY_MAX - 1);
      const more = el('a', 'web-airmore');
      more.href = `airing-soon.html?date=${key}`; // the calendar, on that day
      const names = rest.map(ep => ep.title).join(', ');
      more.setAttribute('aria-label', `${rest.length} more on ${shortDate}: ${names}`);
      more.appendChild(el('span', 'web-airmore__n', `+${rest.length}`));
      more.appendChild(el('span', 'web-airmore__names', names));
      row.appendChild(more);
    }
    col.appendChild(row);
    strip.appendChild(col);
  });
  if (!strip.children.length) strip.appendChild(el('p', 'empty-note', 'Nothing airing this week from the shows you watch.'));
  updateSummary();
}

async function renderWebHome() {
  const main = document.querySelector('main');
  let watching = [];
  try {
    const shows = await fetchJson('/api/watched/shows?includeStatus=true');
    watching = shows
      .filter(s => s.status === 'watching')
      .sort(byLastActivity);
  } catch (error) {
    console.error('Failed to load shows for the laptop Home:', error);
  }
  renderWebContinue(main, watching);
  renderWebWeek(main);
}

document.addEventListener('DOMContentLoaded', async () => {
  if (isLaptopLayout()) renderWebHome();
  loadContinueWatching();
  loadAiringSoon();
  loadStremioItems();
  loadFriendsActivity();
  const context = await fetchStandardActionContext();
  loadTrendingRow('tv', 'trending-shows', context);
  loadTrendingRow('movie', 'trending-movies', context);
});
