// The shared component library: every page builds its UI from these DOM builders, so the
// look stays one design system (styles/style.css's tt-* classes, from docs/design). Page
// scripts only decide what data goes where.

const IMAGE_BASE_URL = 'https://image.tmdb.org/t/p/w500';
const BACKDROP_BASE_URL = 'https://image.tmdb.org/t/p/w1280';
const PROFILE_BASE_URL = 'https://image.tmdb.org/t/p/w185';
const STILL_BASE_URL = 'https://image.tmdb.org/t/p/w300';
const THUMB_BASE_URL = 'https://image.tmdb.org/t/p/w154';

function posterUrl(posterPath) {
  return posterPath ? IMAGE_BASE_URL + posterPath : null;
}

function thumbUrl(posterPath) {
  return posterPath ? THUMB_BASE_URL + posterPath : null;
}

function backdropUrl(backdropPath) {
  return backdropPath ? BACKDROP_BASE_URL + backdropPath : null;
}

function profileUrl(profilePath) {
  return profilePath ? PROFILE_BASE_URL + profilePath : null;
}

function stillUrl(stillPath) {
  return stillPath ? STILL_BASE_URL + stillPath : null;
}

// The profile's region (Settings > Region, else guessed from the phone's locale), used to bias
// "Popular" rows toward content from there. See profiles.js's profileRegion.
function getUserRegion() {
  return profileRegion();
}

// Coming Soon (the Movies row and its see-all page): TMDB's upcoming movies for the profile's
// region that aren't out there yet. /movie/upcoming itself is mostly movies already released
// (its window starts weeks back), and dropping those page by page left pages of 1-3 movies. So
// this takes the window's end from /movie/upcoming and asks /discover/movie for the same
// theatrical releases (types 2|3) from tomorrow to then, in the region: every page is full.
let comingSoonEndPromise = null;
function fetchComingSoonPage(page) {
  const region = getUserRegion();
  if (!comingSoonEndPromise) {
    comingSoonEndPromise = fetchJson(`/api/tmdb/movie/upcoming?language=en-US&region=${region}&page=1`)
      .then(d => (d.dates && d.dates.maximum) || null)
      .catch(() => null);
  }
  return comingSoonEndPromise.then(end => {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const latest = new Date();
    latest.setDate(latest.getDate() + 35);
    const params = new URLSearchParams({
      language: 'en-US',
      region,
      with_release_type: '2|3',
      'release_date.gte': localDateString(tomorrow),
      'release_date.lte': end || localDateString(latest),
      sort_by: 'popularity.desc',
      page: String(page),
    });
    return fetchJson(`/api/tmdb/discover/movie?${params}`);
  });
}

function detailUrl(item) {
  return `detail.html?type=${item.mediaType}&id=${item.tmdbId}`;
}

function personUrl(item) {
  return `person.html?id=${item.tmdbId}`;
}

// ---------- Icons ----------

// Line icons from the design system (24x24, stroked). `filled` fills the shape, used for a
// toggle that's on.
const TT_ICON_PATHS = {
  home: ['M3 10.5L12 3l9 7.5V20a1 1 0 0 1-1 1h-5.5v-6h-5v6H4a1 1 0 0 1-1-1z'],
  bookmark: ['M6 3.5h12v17l-6-4.5-6 4.5z'],
  folder: ['M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2h8.5A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z'],
  film: ['M4.5 3.5h15v17h-15z', 'M8.5 3.5v17', 'M15.5 3.5v17', 'M4.5 8h4', 'M4.5 16h4', 'M15.5 8h4', 'M15.5 16h4'],
  tv: ['M3 7.5h18v12H3z', 'M8 3l4 4.5L16 3'],
  user: ['M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z', 'M4.5 20.5a7.5 7.5 0 0 1 15 0'],
  // Not in the design system's set: two people, drawn the same way, for the Friends tab.
  users: ['M9 11.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z', 'M2.5 20.5a6.5 6.5 0 0 1 13 0', 'M15.5 4.6a3.5 3.5 0 0 1 0 6.8', 'M17.5 14.3a6.5 6.5 0 0 1 4 6.2'],
  eye: ['M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z', 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z'],
  heart: ['M12 20s-7.5-4.6-9.2-9.4A4.6 4.6 0 0 1 12 7.2a4.6 4.6 0 0 1 9.2 3.4C19.5 15.4 12 20 12 20z'],
  search: ['M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z', 'M20.5 20.5l-4.5-4.5'],
  back: ['M19 12H5', 'M11 6l-6 6 6 6'],
  check: ['M5 12.5l4.5 4.5L19 7.5'],
  star: ['M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.8l-5.2 2.8 1-5.8-4.3-4.1 5.9-.8z'],
  chevron: ['M9 6l6 6-6 6'],
  'chevron-left': ['M15 6l-6 6 6 6'],
  'chevron-up': ['M6 15l6-6 6 6'],
  'chevron-down': ['M6 9l6 6 6-6'],
  play: ['M7 4.5v15l12-7.5z'],
  close: ['M6 6l12 12', 'M18 6L6 18'],
  plus: ['M12 5v14', 'M5 12h14'],
  more: ['M10.5 12a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0z', 'M3.5 12a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0z', 'M17.5 12a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0z'],
  cloud: ['M7 18.5h10.5a4 4 0 0 0 .6-7.95A6 6 0 0 0 6.6 9.1 4.75 4.75 0 0 0 7 18.5z', 'M9.5 13.5l2 2 3.5-3.5'],
  sliders: ['M4 7h10', 'M18 7h2', 'M16 5v4', 'M4 17h4', 'M12 17h8', 'M10 15v4'],
  sort: ['M7 4v16', 'M3.5 7.5L7 4l3.5 3.5', 'M17 20V4', 'M13.5 16.5L17 20l3.5-3.5'],
  down: ['M6 9l6 6 6-6'],
  eyeoff: ['M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z', 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M4 4l16 16'],
  mail: ['M3.5 6h17v12h-17z', 'M3.5 7l8.5 6.5L20.5 7'],
  lock: ['M5.5 11h13v9.5h-13z', 'M8.5 11V8a3.5 3.5 0 0 1 7 0v3'],
  // Not in the design system's set; drawn in its style for "Copy" (two overlapping sheets).
  copy: ['M9 9h11v11H9z', 'M15 9V4H4v11h5'],
  clock: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M12 7v5l3 2'],
  bell: ['M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15z', 'M10 20.5a2 2 0 0 0 4 0'],
  shield: ['M12 3l7.5 3v5.5c0 4.5-3.2 8-7.5 9.5-4.3-1.5-7.5-5-7.5-9.5V6z'],
  calendar: ['M4 6.5h16v14H4z', 'M4 10.5h16', 'M8 3.5v4', 'M16 3.5v4'],
};

function ttIcon(name, { size = 24, filled = false, strokeWidth = 1.8 } = {}) {
  const paths = (TT_ICON_PATHS[name] || []).map((d, i) => {
    // A filled eye keeps a visible pupil: the inner circle is cut out in the page colour.
    const cut = filled && name === 'eye' && i === 1;
    return `<path d="${d}"${cut ? ' fill="var(--bg-page)" stroke="var(--bg-page)"' : ''}></path>`;
  }).join('');
  return `<svg class="tt-icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="${filled ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}

// The TMDB star next to a title's rating.
function ratingStarSvg(size = 16) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="var(--rating)" stroke="var(--rating)" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><path d="${TT_ICON_PATHS.star[0]}"></path></svg>`;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

// ---------- Bottom nav ----------

const NAV_ITEMS = [
  { id: 'home', icon: 'home', label: 'Home', href: 'main.html' },
  { id: 'watchlist', icon: 'bookmark', label: 'Watchlist', href: 'bookmarks.html' },
  { id: 'lists', icon: 'folder', label: 'Lists', href: 'lists.html' },
  { id: 'movies', icon: 'film', label: 'Movies', href: 'movies.html' },
  { id: 'shows', icon: 'tv', label: 'Shows', href: 'shows.html' },
  // Friends took Profile's place (decided with the user); Profile is the avatar at the top right
  // of each tab's page (addPhoneProfileButton), as in the laptop TopNav.
  { id: 'friends', icon: 'users', label: 'Friends', href: 'friends.html' },
];

// The Android app always keeps the phone layout, even on a large tablet: style.css's laptop
// rules only apply without this class. (Capacitor's bridge is there before any page script.)
function markNativeApp() {
  const native = Boolean(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  document.documentElement.classList.toggle('is-native', native);
}

// The laptop layout's test, the same as style.css's laptop block: a wide window with a mouse or
// trackpad, in a browser (never the Android app). Pages build their laptop-only parts only when
// it matches, so phones don't fetch what they won't show.
const LAPTOP_QUERY = '(min-width: 1024px) and (hover: hover) and (pointer: fine)';

function isLaptopLayout() {
  const native = Boolean(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  return !native && Boolean(window.matchMedia && window.matchMedia(LAPTOP_QUERY).matches);
}

// The design's LandscapeCard (laptops): a 16:9 still with an optional badge ("New"), a play
// button on hover and a progress bar along the bottom, then the title and a meta line.
function buildLandscapeCard({ href, title, meta = null, image = null, badge = null, watched = 0, total = 0 }) {
  const card = el(href ? 'a' : 'div', 'tt-land');
  if (href) card.href = href;
  const still = el('span', 'tt-land__still');
  if (image) {
    const img = document.createElement('img');
    img.src = image;
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = 'async';
    still.appendChild(img);
  } else {
    still.appendChild(el('span', 'tt-poster__ph', titleInitials(title)));
  }
  if (badge) still.appendChild(el('span', 'tt-land__badge', badge));
  const play = el('span', 'tt-land__play');
  play.setAttribute('aria-hidden', 'true');
  play.innerHTML = ttIcon('play', { size: 18, filled: true });
  still.appendChild(play);
  if (total > 0) {
    const bar = el('span', 'tt-land__bar');
    const fill = el('span');
    fill.style.width = `${Math.round(100 * Math.min(watched, total) / total)}%`;
    bar.appendChild(fill);
    still.appendChild(bar);
  }
  card.appendChild(still);
  card.appendChild(el('span', 'tt-land__title', title));
  if (meta) card.appendChild(el('span', 'tt-land__meta', meta));
  return card;
}

// The design's AiringCard (laptops, Home's Airing this week): a 16:9 still with a badge
// ("Today", "Premiere", "Aired Mon"), then the show, the episode and an optional "when" line.
// `aired` adds the round eye toggle in the still's top-right corner; an aired, unwatched episode
// gets an accent-mark line under its still. onToggle(next) does the work and resolves the new
// state (or throws, leaving it as it was).
function buildAiringCard({ href, show, episode, when = null, badge = null, badgeTone = null, image = null, aired = false, watched = false, onToggle } = {}) {
  const card = el('div', 'tt-acard');
  const media = el('div', 'tt-acard__media');
  const still = el(href ? 'a' : 'div', 'tt-acard__still');
  if (href) {
    still.href = href;
    still.tabIndex = -1;
    still.setAttribute('aria-hidden', 'true');
  }
  if (image) {
    const img = document.createElement('img');
    img.src = image;
    img.alt = '';
    img.loading = 'lazy';
    img.decoding = 'async';
    still.appendChild(img);
  } else {
    still.appendChild(el('span', 'tt-poster__ph', titleInitials(show)));
  }
  if (badge) still.appendChild(el('span', `tt-acard__badge${badgeTone ? ` tt-acard__badge--${badgeTone}` : ''}`, badge));
  media.appendChild(still);
  let isWatched = watched;
  const setState = on => {
    isWatched = on;
    card.classList.toggle('tt-acard--todo', aired && !on);
    if (toggle) {
      toggle.setOn(on);
      toggle.setAttribute('aria-label', `${on ? 'Unmark' : 'Mark'} ${show} ${episode} as watched`);
    }
  };
  const toggle = aired ? buildToggle('eye', 'tr', 'tt-toggle--watch') : null;
  if (toggle) {
    media.appendChild(toggle);
    toggle.addEventListener('click', async () => {
      if (!onToggle) return setState(!isWatched);
      toggle.disabled = true;
      try {
        setState(await onToggle(!isWatched));
      } catch (error) {
        console.error('Could not change the episode:', error);
      }
      toggle.disabled = false;
    });
  }
  setState(watched);
  card.appendChild(media);
  const link = el(href ? 'a' : 'div', 'tt-acard__link');
  if (href) link.href = href;
  link.appendChild(el('span', 'tt-acard__show', show));
  link.appendChild(el('span', 'tt-acard__ep', episode));
  if (when) link.appendChild(el('span', 'tt-acard__when', when));
  card.appendChild(link);
  card.isWatched = () => isWatched;
  return card;
}

// The design's EpisodeRow (laptops, the show page's season tabs): still with "E5", title, date
// and runtime, synopsis, and a "Mark watched" / "Watched" pill. onToggle() does the work and
// resolves the new state; an unaired episode's pill is disabled and dashed ("Coming soon", the
// design's EpisodeRow `upcoming`).
// `count`: times watched (rewatches, decided with the user), shown from 2 on ("Watched 2×").
// `onToggle` resolves the new state: { watched, count }, a plain boolean, or null (cancelled).
function buildEpisodeRow(episode, { watched = false, count = watched ? 1 : 0, isNew = false, onToggle } = {}) {
  const unreleased = isUnreleased(episode.air_date);
  const hasRealTitle = episode.name && !/^Episode\s+\d+$/i.test(episode.name.trim());
  const row = el('article', 'tt-eprow');
  const still = el('div', 'tt-eprow__still');
  if (episode.still_path) {
    const img = document.createElement('img');
    img.src = stillUrl(episode.still_path);
    img.alt = '';
    img.loading = 'lazy';
    still.appendChild(img);
  }
  still.appendChild(el('span', 'tt-eprow__num', `E${episode.episode_number}`));
  row.appendChild(still);

  const body = el('div', 'tt-eprow__body');
  const head = el('div', 'tt-eprow__head');
  head.appendChild(el('span', 'tt-eprow__title', hasRealTitle ? episode.name : (unreleased ? 'Coming soon' : `Episode ${episode.episode_number}`)));
  const date = episode.air_date ? parseLocalDate(episode.air_date).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : null;
  const meta = [date, episode.runtime ? `${episode.runtime}m` : null].filter(Boolean).join(' • ');
  if (meta) head.appendChild(el('span', 'tt-eprow__meta', meta));
  if (isNew) head.appendChild(el('span', 'new-pill', 'New'));
  body.appendChild(head);
  if (episode.overview && episode.overview.trim()) body.appendChild(el('p', 'tt-eprow__text', episode.overview));
  row.appendChild(body);

  const check = el('button', 'tt-eprow__check');
  check.type = 'button';
  let current = { watched, count };
  const setOn = (on, n = on ? Math.max(1, current.count) : 0) => {
    current = { watched: on, count: n };
    row.classList.toggle('tt-eprow--watched', on);
    check.classList.toggle('tt-eprow__check--on', on);
    check.setAttribute('aria-pressed', on ? 'true' : 'false');
    check.setAttribute('aria-label', on
      ? `Episode ${episode.episode_number}, watched${n >= 2 ? ` ${n} times` : ''}: watch again or mark unwatched`
      : `Mark episode ${episode.episode_number} as watched`);
    check.innerHTML = ttIcon('eye', { size: 18, filled: on });
    check.appendChild(document.createTextNode(on ? `Watched${n >= 2 ? ` ${n}×` : ''}` : 'Mark watched'));
  };
  setOn(watched, count);
  if (unreleased) {
    check.disabled = true;
    check.classList.add('tt-eprow__check--upcoming');
    check.setAttribute('aria-label', `Episode ${episode.episode_number} has not aired yet`);
    check.innerHTML = '';
    check.appendChild(document.createTextNode('Coming soon'));
  } else if (onToggle) {
    check.addEventListener('click', async () => {
      check.disabled = true;
      const next = await onToggle(current);
      if (next && typeof next === 'object') setOn(next.watched, next.count);
      else if (typeof next === 'boolean') setOn(next);
      check.disabled = false;
    });
  }
  row.setWatched = setOn;
  row.appendChild(check);
  return row;
}

// ---------- Browser shell (laptops; style.css shows it only there) ----------
// The design's browser layout: TopNav across the top, SiteFooter at the bottom, breadcrumbs
// instead of back buttons, and poster rows seven across with prev/next arrows. Built on every
// page that has a bottom nav (renderBottomNav calls renderBrowserShell), so the header's current
// section always matches the bottom bar's. On phones, tablets and in the Android app all of it
// stays hidden and the page is unchanged.

const BROWSER_SECTIONS = {
  home: { label: 'Home', href: 'main.html' },
  watchlist: { label: 'Watchlist', href: 'bookmarks.html' },
  lists: { label: 'Lists', href: 'lists.html' },
  movies: { label: 'Movies', href: 'movies.html' },
  shows: { label: 'Shows', href: 'shows.html' },
  friends: { label: 'Friends', href: 'friends.html' },
  profile: { label: 'Profile', href: 'profile.html' },
};

function brandMark(tag, className) {
  const brand = el(tag, className);
  const mark = el('span', 'tt-sidenav__mark');
  mark.setAttribute('aria-hidden', 'true');
  mark.innerHTML = ttIcon('play', { size: 14, filled: true });
  brand.appendChild(mark);
  brand.appendChild(document.createTextNode('Watchlog'));
  return brand;
}

// TopNav: wordmark, Home / Watchlist / Lists / Movies / Shows (the current one underlined), a
// 300px search ("/" focuses it; Enter opens the search page) and the avatar for Profile.
function buildTopNav(active) {
  const header = el('header', 'tt-topnav');
  const inner = el('div', 'tt-topnav__in');
  const brand = brandMark('a', 'tt-topnav__brand');
  brand.href = 'main.html';
  inner.appendChild(brand);

  const links = el('nav', 'tt-topnav__links');
  links.setAttribute('aria-label', 'Main');
  NAV_ITEMS.forEach(item => {
    const on = item.id === active;
    const link = el('a', `tt-topnav__link${on ? ' tt-topnav__link--on' : ''}`, item.label);
    link.href = item.href;
    if (on) link.setAttribute('aria-current', 'page');
    links.appendChild(link);
  });
  inner.appendChild(links);

  const end = el('div', 'tt-topnav__end');
  const form = el('form', 'tt-topnav__form');
  form.setAttribute('role', 'search');
  const field = el('label', 'tt-topnav__search');
  field.innerHTML = ttIcon('search', { size: 18 });
  const input = document.createElement('input');
  input.type = 'search';
  input.id = 'topnav-search';
  input.placeholder = 'Search movies, shows, people';
  input.setAttribute('aria-label', 'Search');
  input.autocomplete = 'off';
  const current = new URLSearchParams(window.location.search).get('q');
  if (current && /search(\.html)?$/.test(window.location.pathname)) input.value = current;
  field.appendChild(input);
  const kbd = el('kbd', null, '/');
  kbd.setAttribute('aria-hidden', 'true');
  field.appendChild(kbd);
  form.appendChild(field);
  form.addEventListener('submit', event => {
    event.preventDefault();
    const q = input.value.trim();
    if (q) window.location.href = `search.html?q=${encodeURIComponent(q)}`;
  });
  end.appendChild(form);

  const profile = typeof getActiveProfile === 'function' ? getActiveProfile() : null;
  const name = profile ? profile.displayName.trim() : '';
  const me = el('a', `tt-topnav__me${active === 'profile' ? ' tt-topnav__me--on' : ''}`);
  me.href = 'profile.html';
  me.setAttribute('aria-label', name ? `${name}, profile` : 'Profile');
  me.appendChild(el('span', 'tt-sidenav__avatar', name ? name.charAt(0).toUpperCase() : ''));
  if (!name) me.querySelector('span').innerHTML = ttIcon('user', { size: 18 });
  end.appendChild(me);
  inner.appendChild(end);
  header.appendChild(inner);
  return header;
}

// SiteFooter: about blurb, Browse / Account / About columns, and the TMDB credit with TMDB's own
// logo file. The design's About column has Privacy, Terms and Contact; the app has About
// Watchlog (which covers your data), What's new, Send feedback and Licences instead. "Export data" downloads the backup right away
// (backup.js's exportBackup) on pages that load backup.js, else it opens Settings.
async function exportFromFooter(button) {
  button.disabled = true;
  try {
    const profile = await getCurrentUser();
    if (profile) await exportBackup(profile);
  } catch (error) {
    console.error('Backup export failed:', error);
    await confirmDialog({ title: 'Export failed', message: 'Something went wrong creating the backup file.', confirmLabel: 'OK', cancelLabel: 'Close' });
  }
  button.disabled = false;
}

function buildSiteFooter() {
  const footer = el('footer', 'tt-footer');
  const inner = el('div', 'tt-footer__in');
  const top = el('div', 'tt-footer__top');
  const about = el('div', 'tt-footer__about');
  about.appendChild(brandMark('span', 'tt-topnav__brand'));
  about.appendChild(el('p', null, 'Track every show and movie you watch, on your phone and in the browser.'));
  top.appendChild(about);
  const column = (title, items) => {
    const col = el('div', 'tt-footer__col');
    col.appendChild(el('span', 'tt-footer__h', title));
    items.forEach(([label, href, onClick]) => {
      if (onClick) {
        const button = el('button', 'tt-footer__a tt-footer__btn', label);
        button.type = 'button';
        button.addEventListener('click', () => onClick(button));
        col.appendChild(button);
        return;
      }
      const a = el('a', 'tt-footer__a', label);
      a.href = href;
      col.appendChild(a);
    });
    return col;
  };
  top.appendChild(column('Browse', [['Movies', 'movies.html'], ['Shows', 'shows.html'], ['Watchlist', 'bookmarks.html'], ['Lists', 'lists.html']]));
  top.appendChild(column('Account', [['Profile', 'profile.html'], ['Settings', 'settings.html'], typeof exportBackup === 'function' ? ['Export data', null, exportFromFooter] : ['Export data', 'settings.html'], ['Switch profile', 'login.html']]));
  top.appendChild(column('About', [['About Watchlog', 'about.html'], ["What's new", 'news.html'], ['Send feedback', 'feedback.html'], ['Licences', 'licences.html']]));
  inner.appendChild(top);

  const tmdb = el('div', 'tt-footer__tmdb');
  const logo = el('a', 'tt-footer__logo');
  logo.href = 'https://www.themoviedb.org/';
  logo.target = '_blank';
  logo.rel = 'noopener noreferrer';
  const img = document.createElement('img');
  img.src = 'images/tmdb-logo.svg';
  img.alt = 'TMDB';
  logo.appendChild(img);
  tmdb.appendChild(logo);
  const credit = el('p', null, 'This app uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB. Each profile uses its own TMDB API key. Get a free one at ');
  const link = el('a', null, 'themoviedb.org');
  link.href = 'https://www.themoviedb.org/';
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  credit.appendChild(link);
  credit.appendChild(document.createTextNode('.'));
  tmdb.appendChild(credit);
  inner.appendChild(tmdb);
  footer.appendChild(inner);
  return footer;
}

// Breadcrumbs replace the back button in the browser: the section, then this page (its <h1>,
// else the document title), with Home first on catalogue pages (Movies, Shows, search), as
// drawn ("Home / Shows / Harbour Lights", "Profile / Settings"). Put where the back button's
// row is; the back button itself is hidden on laptops.
function pageTitleForCrumbs() {
  const h1 = document.querySelector('main h1');
  const text = h1 ? h1.textContent.trim() : '';
  return text || document.title.replace(/\s*[·|-]\s*Watchlog$/, '').trim();
}

function renderBreadcrumbs(active) {
  const back = document.querySelector('[data-back]');
  if (!back) return;
  // Pages that change their section later (detail, see-all) render again: start over.
  const old = document.querySelector('.tt-crumbs');
  if (old) old.remove();
  const trail = [];
  const section = BROWSER_SECTIONS[active];
  // A tab's own page (Friends, reached by a back button on phones) needs no trail to itself.
  if (section && !back.dataset.crumb && pageTitleForCrumbs() === section.label) return;
  if (!section || active === 'movies' || active === 'shows') trail.push(BROWSER_SECTIONS.home);
  if (section && active !== 'home') trail.push(section);
  // A page under another page (Admin, under Settings) names its parent on the back button.
  if (back.dataset.crumb) trail.splice(0, trail.length, { label: back.dataset.crumb, href: back.dataset.back });

  const crumbs = el('nav', 'tt-crumbs');
  crumbs.setAttribute('aria-label', 'Breadcrumb');
  trail.forEach(step => {
    const a = el('a', null, step.label);
    a.href = step.href;
    crumbs.appendChild(a);
    crumbs.appendChild(el('span', 'tt-crumbs__sep', '/'));
  });
  const here = el('span', 'tt-crumbs__here');
  here.setAttribute('aria-current', 'page');
  crumbs.appendChild(here);
  const setHere = () => { here.textContent = pageTitleForCrumbs(); };
  setHere();
  // Detail pages fill their title once TMDB answers.
  const h1 = document.querySelector('main h1');
  if (h1) new MutationObserver(setHere).observe(h1, { childList: true, characterData: true, subtree: true });

  const slot = document.querySelector('[data-crumbs-slot]');
  if (slot) {
    slot.appendChild(crumbs);
    return;
  }
  const host = back.parentElement;
  if (host.classList.contains('detail-hero') || getComputedStyle(back).position === 'absolute') {
    crumbs.classList.add('tt-crumbs--over');
    host.insertBefore(crumbs, back);
  } else if (host.tagName === 'MAIN') {
    // A back button straight inside <main> (the actor page): keep the trail in the content column.
    host.insertBefore(crumbs, back);
  } else {
    host.parentElement.insertBefore(crumbs, host);
  }
}

// Seven posters at a time, with prev/next arrows on the right of the row's section title
// (after "See all"). The row scrolls by a page; an arrow greys out at its end.
function addPosterRowArrows(row) {
  // Rows that become wrapping grids on laptops (the Watchlist) don't page.
  if (!row || row.dataset.arrows || row.hasAttribute('data-laptop-grid')) return;
  const head = row.previousElementSibling;
  if (!head || !head.classList.contains('tt-section')) return;
  row.dataset.arrows = '1';
  const arrows = el('div', 'tt-arrows');
  const make = (dir, label, icon) => {
    const b = el('button', 'tt-arrow');
    b.type = 'button';
    b.setAttribute('aria-label', label);
    b.innerHTML = ttIcon(icon, { size: 16, strokeWidth: 2 });
    b.addEventListener('click', () => {
      if (b.getAttribute('aria-disabled') === 'true') return;
      row.scrollBy({ left: dir * (row.clientWidth + 20), behavior: 'smooth' });
    });
    arrows.appendChild(b);
    return b;
  };
  const prev = make(-1, 'Previous', 'chevron-left');
  const next = make(1, 'Next', 'chevron');
  const sync = () => {
    prev.setAttribute('aria-disabled', row.scrollLeft <= 2 ? 'true' : 'false');
    next.setAttribute('aria-disabled', row.scrollLeft + row.clientWidth >= row.scrollWidth - 2 ? 'true' : 'false');
  };
  row.addEventListener('scroll', sync, { passive: true });
  new MutationObserver(sync).observe(row, { childList: true });
  window.addEventListener('resize', sync);
  sync();
  head.appendChild(arrows);
}

function renderBrowserShell(active) {
  if (!document.querySelector('header.tt-topnav')) {
    document.body.insertBefore(buildTopNav(active), document.body.firstChild);
    document.body.appendChild(buildSiteFooter());
    document.body.classList.add('has-shell');
    // "/" jumps to the search field (not while typing somewhere).
    document.addEventListener('keydown', event => {
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
      const t = event.target;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      const search = document.getElementById('topnav-search');
      if (search && search.offsetParent) {
        event.preventDefault();
        search.focus();
      }
    });
  } else {
    const old = document.querySelector('header.tt-topnav');
    old.replaceWith(buildTopNav(active));
  }
  renderBreadcrumbs(active);
  document.querySelectorAll('.poster-row, .cast-row').forEach(addPosterRowArrows);
}

// Phones (and the Android app): the profile avatar at the top right of each tab's own page,
// to the right of its search bar (Home, Watchlist, Movies, Shows) or its title (Lists,
// Friends). Laptops have the TopNav's avatar instead, so it's .phone-only.
function addPhoneProfileButton(active) {
  if (document.querySelector('.phone-me')) return;
  const item = NAV_ITEMS.find(i => i.id === active);
  const page = window.location.pathname.split('/').pop().replace(/\.html$/, '') || 'index';
  if (!item || item.href.replace(/\.html$/, '') !== page) return;
  const main = document.querySelector('main');
  if (!main) return;
  const profile = typeof getActiveProfile === 'function' ? getActiveProfile() : null;
  const name = profile && profile.displayName ? profile.displayName.trim() : '';
  const me = el('a', 'phone-me phone-only');
  me.href = 'profile.html';
  me.setAttribute('aria-label', name ? `${name}, profile` : 'Profile');
  if (name) me.textContent = name.charAt(0).toUpperCase();
  else me.innerHTML = ttIcon('user', { size: 20 });
  const search = main.querySelector('.search-bar');
  if (search) {
    const bar = el('div', 'phone-topbar');
    search.parentNode.insertBefore(bar, search);
    bar.append(search, me);
    return;
  }
  const titleRow = main.querySelector('.title-row');
  if (titleRow) titleRow.appendChild(me);
}

// Every page has an empty <nav class="tt-nav" data-active="..."> - filled in here so the six
// icons are defined once. It also builds the laptop shell (top bar, footer, breadcrumbs) to match.
function renderBottomNav(nav) {
  const active = nav.dataset.active;
  renderBrowserShell(active);
  addPhoneProfileButton(active);
  nav.setAttribute('aria-label', 'Main');
  nav.innerHTML = '';
  NAV_ITEMS.forEach(item => {
    const on = item.id === active;
    const link = el('a', `tt-nav__item${on ? ' tt-nav__item--on' : ''}`);
    link.href = item.href;
    link.setAttribute('aria-label', item.label);
    if (on) link.setAttribute('aria-current', 'page');
    link.innerHTML = ttIcon(item.icon, { size: 24, strokeWidth: on ? 2 : 1.8 });
    nav.appendChild(link);
  });
}

// A back button (any element with data-back="<fallback page>"): history back, or the
// fallback when there's no history (opened from a notification, say). The fallback is read on
// click, so a page script can point it somewhere more specific once it knows.
function initBackButton(button) {
  if (!button) return;
  button.addEventListener('click', () => {
    if (window.history.length > 1) window.history.back();
    else window.location.href = button.dataset.back || 'main.html';
  });
}

document.addEventListener('DOMContentLoaded', () => {
  markNativeApp();
  document.querySelectorAll('nav.tt-nav[data-active]').forEach(renderBottomNav);
  document.querySelectorAll('[data-back]').forEach(initBackButton);
});

// ---------- Small building blocks ----------

function titleInitials(title) {
  return String(title || '')
    .split(/\s+/)
    .filter(word => /[A-Za-z0-9]/.test(word.charAt(0)))
    .slice(0, 2)
    .map(word => word.charAt(0).toUpperCase())
    .join('');
}

// Poster art: the image, or the title's initials on a plain tile when there's no poster.
function buildPosterArt(title, imageSrc, { lazy = true } = {}) {
  const art = el('div', 'tt-poster__art');
  if (imageSrc) {
    const img = document.createElement('img');
    img.src = imageSrc;
    img.alt = `${title} poster`;
    if (lazy) img.loading = 'lazy';
    art.appendChild(img);
  } else {
    const ph = el('div', 'tt-poster__ph', titleInitials(title));
    ph.setAttribute('aria-hidden', 'true');
    art.appendChild(ph);
  }
  return art;
}

function buildProgressBar(value, max, label = 'Progress') {
  const bar = el('div', 'tt-progress');
  bar.setAttribute('role', 'progressbar');
  bar.setAttribute('aria-label', label);
  const fill = el('div', 'tt-progress__fill');
  bar.appendChild(fill);
  bar.setProgress = (v, m) => {
    const pct = m > 0 ? Math.max(0, Math.min(100, (v / m) * 100)) : 0;
    fill.style.width = `${pct}%`;
    bar.setAttribute('aria-valuemin', '0');
    bar.setAttribute('aria-valuemax', String(m || 0));
    bar.setAttribute('aria-valuenow', String(v || 0));
  };
  bar.setProgress(value, max);
  return bar;
}

function buildChip(label, { selected = false, count = null, check = false, onClick } = {}) {
  const chip = el('button', `tt-chip${selected ? ' tt-chip--on' : ''}`);
  chip.type = 'button';
  chip.setAttribute('aria-pressed', selected ? 'true' : 'false');
  if (check && selected) chip.insertAdjacentHTML('beforeend', ttIcon('check', { size: 16, strokeWidth: 2.2 }));
  chip.appendChild(document.createTextNode(label));
  if (count != null) chip.appendChild(el('span', 'tt-chip__count', String(count)));
  if (onClick) chip.addEventListener('click', onClick);
  return chip;
}

// The design's TextField: a label (with an optional element on its right, e.g. a link), a 48px
// box with an optional leading icon, and a helper or error line. type 'password' adds a
// show/hide button. Returns the wrapper; `.input` is the <input>, `.setError(msg)` shows an
// error (null clears it).
let ttFieldCount = 0;
function buildTextField({ label, type = 'text', placeholder = '', value = '', icon = null, helper = '', aside = null, autocomplete = null, name = null, required = false, maxLength = null, inputMode = null } = {}) {
  ttFieldCount += 1;
  const id = `tt-field-${ttFieldCount}`;
  const field = el('div', 'tt-field');
  const top = el('div', 'tt-field__top');
  const labelEl = el('label', 'tt-field__label', label);
  labelEl.htmlFor = id;
  top.appendChild(labelEl);
  if (aside) top.appendChild(aside);
  field.appendChild(top);

  const box = el('div', 'tt-field__box');
  if (icon) box.insertAdjacentHTML('beforeend', ttIcon(icon, { size: 18 }));
  const input = document.createElement('input');
  input.id = id;
  input.type = type;
  input.placeholder = placeholder;
  input.value = value;
  input.required = required;
  if (autocomplete) input.autocomplete = autocomplete;
  if (name) input.name = name;
  if (maxLength) input.maxLength = maxLength;
  if (inputMode) input.inputMode = inputMode;
  box.appendChild(input);
  if (type === 'password') {
    const reveal = el('button', 'tt-field__reveal');
    reveal.type = 'button';
    const sync = shown => {
      input.type = shown ? 'text' : 'password';
      reveal.setAttribute('aria-pressed', shown ? 'true' : 'false');
      reveal.setAttribute('aria-label', `${shown ? 'Hide' : 'Show'} ${label.toLowerCase()}`);
      reveal.innerHTML = ttIcon(shown ? 'eyeoff' : 'eye', { size: 18 });
    };
    reveal.addEventListener('click', () => sync(input.type === 'password'));
    sync(false);
    box.appendChild(reveal);
  }
  field.appendChild(box);

  const hint = el('span', 'tt-field__hint', helper);
  hint.id = `${id}-hint`;
  hint.hidden = !helper;
  field.appendChild(hint);
  input.setAttribute('aria-describedby', hint.id);

  field.input = input;
  field.setError = message => {
    field.classList.toggle('tt-field--error', !!message);
    input.setAttribute('aria-invalid', message ? 'true' : 'false');
    hint.textContent = message || helper;
    hint.hidden = !message && !helper;
  };
  return field;
}

// The design's BrowseHeader: an optional title, a one-line summary of what's applied, a sort
// icon (a small menu that applies at once) and a filter icon (a bottom sheet with segmented
// choices for `single` sections - the first option means "no filter" - and a two-column
// checklist for `multi` ones, applied with "Show results"; a dot marks active filters).
// Options are { id, label, summary? } (label may carry a count, e.g. "Shows 12"; summary is the
// text used in the summary line). onChange({ sort, values }) fires when the sort changes or the
// sheet is applied. Returns { el, update(next), state }: update() takes any of title /
// sortOptions / sort / sections / values / summary, e.g. once genres have loaded.
function createBrowseHeader({ title = null, level = 2, sortOptions = [], sort = null, sections = [], values = {}, summary = null, onChange } = {}) {
  const st = { title, level, sortOptions, sections, summary, sort: sort || (sortOptions[0] && sortOptions[0].id), values: {}, open: null, draft: null };
  const defaultFor = sec => (sec.kind === 'multi' ? [] : sec.options[0] && sec.options[0].id);
  const isActive = (sec, v) => (sec.kind === 'multi' ? (v || []).length > 0 : v != null && v !== defaultFor(sec));
  const labelOf = (sec, id) => {
    const o = sec.options.find(x => x.id === id);
    return o ? (o.summary || o.label) : String(id);
  };
  const setValues = vals => {
    st.values = {};
    st.sections.forEach(sec => { st.values[sec.id] = vals[sec.id] != null ? vals[sec.id] : defaultFor(sec); });
  };
  setValues(values);

  const root = el('div', 'tt-bh');
  // The sheet is drawn into its own layer on <body>: inside a sticky header it would be trapped
  // in the header's stacking context, under the bottom nav.
  const layer = el('div', 'tt-bh-layer');
  const emit = () => { if (onChange) onChange({ sort: st.sort, values: { ...st.values } }); };
  const checkMark = () => `<span class="tt-menu__check">${ttIcon('check', { size: 16, strokeWidth: 2.4 })}</span>`;

  function outside(event) {
    const actions = root.querySelector('.tt-bh__actions');
    if (st.open === 'sort' && actions && !actions.contains(event.target)) close();
  }
  function close() {
    st.open = null;
    document.removeEventListener('click', outside, true);
    document.body.classList.remove('sheet-open');
    layer.remove();
    render();
  }

  function renderSheet() {
    const scrim = el('div', 'tt-scrim');
    scrim.addEventListener('click', close);
    const sheet = el('div', 'tt-sheet tt-sheet--bottom');
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-label', 'Filters');
    sheet.appendChild(el('span', 'tt-sheet__handle'));
    const head = el('div', 'tt-sheet__head');
    head.appendChild(el('span', 'tt-sheet__title', 'Filters'));
    const clear = el('button', 'tt-link', 'Clear all');
    clear.type = 'button';
    clear.addEventListener('click', () => {
      st.sections.forEach(sec => { st.draft[sec.id] = defaultFor(sec); });
      render();
    });
    head.appendChild(clear);
    sheet.appendChild(head);

    const body = el('div', 'tt-sheet__body');
    st.sections.forEach(sec => {
      const v = st.draft[sec.id];
      const section = el('div', 'tt-sheet__section');
      section.appendChild(el('span', 'tt-filter-label', sec.label));
      const multi = sec.kind === 'multi';
      const group = el('div', multi ? 'tt-sheet__checks' : 'tt-seg');
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', sec.label);
      sec.options.forEach(o => {
        const on = multi ? (v || []).includes(o.id) : v === o.id;
        const cls = multi ? `tt-menu__item${on ? ' tt-menu__item--on' : ''}` : `tt-seg__item${on ? ' tt-seg__item--on' : ''}`;
        const b = el('button', cls, o.label);
        b.type = 'button';
        if (multi) {
          b.setAttribute('role', 'checkbox');
          b.setAttribute('aria-checked', on ? 'true' : 'false');
          b.insertAdjacentHTML('beforeend', checkMark());
        } else {
          b.setAttribute('aria-pressed', on ? 'true' : 'false');
        }
        b.addEventListener('click', () => {
          st.draft[sec.id] = multi ? (on ? v.filter(x => x !== o.id) : [...(v || []), o.id]) : o.id;
          render();
        });
        group.appendChild(b);
      });
      section.appendChild(group);
      body.appendChild(section);
    });
    sheet.appendChild(body);

    const apply = el('button', 'tt-btn tt-btn--primary', 'Show results');
    apply.type = 'button';
    apply.addEventListener('click', () => {
      st.values = { ...st.draft };
      close();
      emit();
    });
    sheet.appendChild(apply);
    return [scrim, sheet];
  }

  function render() {
    const scroll = layer.querySelector('.tt-sheet__body');
    const scrollTop = scroll ? scroll.scrollTop : 0;
    root.innerHTML = '';
    const row = el('div', 'tt-bh__row');
    const text = el('div', 'tt-bh__text');
    if (st.title) text.appendChild(el(st.level === 1 ? 'h1' : 'h2', 'tt-bh__title', st.title));
    const parts = [];
    const sortOpt = st.sortOptions.find(o => o.id === st.sort);
    if (sortOpt) parts.push(sortOpt.summary || sortOpt.label);
    st.sections.forEach(sec => {
      const v = st.values[sec.id];
      if (sec.kind === 'multi') { if ((v || []).length) parts.push(v.map(id => labelOf(sec, id)).join(', ')); }
      else if (isActive(sec, v)) parts.push(labelOf(sec, v));
    });
    // With no sort and nothing filtered, name the default choice ("All") rather than nothing.
    if (!parts.length && st.sections[0]) parts.push(labelOf(st.sections[0], st.values[st.sections[0].id]));
    text.appendChild(el('span', 'tt-bh__summary', st.summary || parts.join(' · ')));
    row.appendChild(text);

    const actions = el('div', 'tt-bh__actions');
    if (st.sortOptions.length) {
      const sortBtn = el('button', `tt-iconbtn${st.open === 'sort' ? ' tt-iconbtn--open' : ''}`);
      sortBtn.type = 'button';
      sortBtn.setAttribute('aria-label', `Sort: ${sortOpt ? sortOpt.label : ''}`);
      sortBtn.setAttribute('aria-haspopup', 'menu');
      sortBtn.setAttribute('aria-expanded', st.open === 'sort' ? 'true' : 'false');
      sortBtn.innerHTML = ttIcon('sort', { size: 18 });
      sortBtn.addEventListener('click', () => {
        if (st.open === 'sort') { close(); return; }
        st.open = 'sort';
        render();
        document.addEventListener('click', outside, true);
      });
      actions.appendChild(sortBtn);
    }
    const activeCount = st.sections.reduce((n, sec) => {
      const v = st.values[sec.id];
      return n + (sec.kind === 'multi' ? (v || []).length : (isActive(sec, v) ? 1 : 0));
    }, 0);
    if (st.sections.length) {
      const filterBtn = el('button', 'tt-iconbtn');
      filterBtn.type = 'button';
      filterBtn.setAttribute('aria-label', activeCount ? `Filters, ${activeCount} active` : 'Filters');
      filterBtn.setAttribute('aria-haspopup', 'dialog');
      filterBtn.setAttribute('aria-expanded', st.open === 'sheet' ? 'true' : 'false');
      filterBtn.innerHTML = ttIcon('sliders', { size: 18 });
      if (activeCount) filterBtn.appendChild(el('span', 'tt-iconbtn__dot'));
      filterBtn.addEventListener('click', () => {
        st.draft = JSON.parse(JSON.stringify(st.values));
        st.open = 'sheet';
        document.body.classList.add('sheet-open');
        render();
      });
      actions.appendChild(filterBtn);
    }
    if (st.open === 'sort') {
      const menu = el('div', 'tt-menu');
      menu.setAttribute('role', 'menu');
      st.sortOptions.forEach(o => {
        const on = o.id === st.sort;
        const item = el('button', `tt-menu__item${on ? ' tt-menu__item--on' : ''}`, o.label);
        item.type = 'button';
        item.setAttribute('role', 'menuitemradio');
        item.setAttribute('aria-checked', on ? 'true' : 'false');
        item.insertAdjacentHTML('beforeend', checkMark());
        item.addEventListener('click', () => {
          st.sort = o.id;
          close();
          emit();
        });
        menu.appendChild(item);
      });
      actions.appendChild(menu);
    }
    row.appendChild(actions);
    root.appendChild(row);
    layer.innerHTML = '';
    if (st.open === 'sheet') {
      renderSheet().forEach(n => layer.appendChild(n));
      if (!layer.isConnected) document.body.appendChild(layer);
      const body = layer.querySelector('.tt-sheet__body');
      if (body) body.scrollTop = scrollTop;
    }
  }

  render();
  return {
    el: root,
    update(next = {}) {
      ['title', 'sortOptions', 'summary'].forEach(k => { if (k in next) st[k] = next[k]; });
      if ('sort' in next) st.sort = next.sort;
      if ('sections' in next) {
        st.sections = next.sections;
        setValues(next.values || st.values);
      } else if ('values' in next) {
        setValues(next.values);
      }
      if (st.draft) st.sections.forEach(sec => { if (!(sec.id in st.draft)) st.draft[sec.id] = defaultFor(sec); });
      render();
    },
    get state() { return { sort: st.sort, values: { ...st.values } }; },
  };
}

// A compact row: thumbnail, title, meta line, optional progress. Used for search results and
// Continue Watching. `round` makes the image a circle (people).
function buildMediaRow({ href, title, meta, imageSrc, round = false, progress = null, onClick }) {
  const row = el(href ? 'a' : 'button', 'tt-media');
  if (href) row.href = href;
  else row.type = 'button';
  if (onClick) row.addEventListener('click', onClick);

  const art = buildPosterArt(title, imageSrc);
  if (round) art.classList.add('tt-media__photo');
  row.appendChild(art);

  const body = el('span', 'tt-media__body');
  body.appendChild(el('span', 'tt-media__title', title));
  if (meta) body.appendChild(el('span', 'tt-media__meta', meta));
  if (progress && progress.total > 0) {
    body.appendChild(buildProgressBar(progress.watched, progress.total, `${title} progress`));
    body.appendChild(el('span', 'tt-media__meta', `${progress.watched}/${progress.total} episodes watched`));
  }
  row.bodyEl = body;
  row.appendChild(body);
  return row;
}

function parseLocalDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, m - 1, d);
}

// "Tonight", "Tomorrow", "In 3 days" - relative to today, for an episode's air date.
function daysUntil(dateStr) {
  const today = new Date();
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.round((parseLocalDate(dateStr) - start) / 86400000);
}

function relativeAirLabel(dateStr) {
  const days = daysUntil(dateStr);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  return `In ${days} days`;
}

// "Just now", "5 min ago", "3 h ago", "Yesterday", "4 days ago", then the date: for past events
// (friends' activity).
function timeAgo(iso) {
  const then = new Date(iso);
  if (Number.isNaN(then.getTime())) return '';
  const minutes = Math.round((Date.now() - then.getTime()) / 60000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 24 * 60) return `${Math.round(minutes / 60)} h ago`;
  const today = new Date();
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const days = Math.ceil((startOfToday - then) / 86400000);
  if (days <= 1) return 'Yesterday';
  if (days < 7) return `${days} days ago`;
  return then.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

// A round avatar with a friend's initials (friends.js, friend.js, the detail page's friends).
function buildFriendAvatar(name, className = 'friend-row__avatar') {
  const initials = String(name || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?';
  return el('span', className, initials);
}

function episodeCode(seasonNumber, episodeNumber, name) {
  const hasRealName = name && !/^Episode\s+\d+$/i.test(name.trim());
  return `S${seasonNumber} · E${episodeNumber}${hasRealName ? ` · ${name}` : ''}`;
}

// One upcoming episode: a date tile, the show, the episode, and when it airs.
function buildAiringRow({ href, title, airDate, seasonNumber, episodeNumber, episodeName }) {
  const row = el(href ? 'a' : 'div', 'tt-airing');
  if (href) row.href = href;
  const date = parseLocalDate(airDate);

  const tile = el('span', 'tt-airing__date');
  tile.setAttribute('aria-hidden', 'true');
  // Just "TODAY" on the day itself; the weekday ("WED 6") within the next 7 days, where it can't
  // be mistaken for another week; and the month ("JAN 6") further out.
  const days = daysUntil(airDate);
  if (days <= 0) {
    tile.classList.add('tt-airing__date--today');
    tile.appendChild(el('span', 'tt-airing__dow', 'Today'));
  } else {
    tile.appendChild(el('span', 'tt-airing__dow', date.toLocaleDateString(undefined, days < 7 ? { weekday: 'short' } : { month: 'short' })));
    tile.appendChild(el('span', 'tt-airing__num', String(date.getDate())));
  }
  row.appendChild(tile);

  const body = el('span', 'tt-airing__body');
  body.appendChild(el('span', 'tt-airing__title', title));
  body.appendChild(el('span', 'tt-airing__ep', episodeCode(seasonNumber, episodeNumber, episodeName)));
  row.appendChild(body);

  const label = relativeAirLabel(airDate);
  const when = el('span', `tt-airing__when${label === 'Today' || label === 'Tomorrow' ? ' tt-airing__when--soon' : ''}`);
  when.appendChild(el('span', 'tt-sr', `${date.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}, `));
  when.appendChild(document.createTextNode(label));
  row.appendChild(when);
  row.dataset.date = airDate;
  return row;
}

function buildCastCard({ tmdbId, name, role, profilePath }) {
  const card = el('a', 'tt-cast');
  card.href = personUrl({ tmdbId });
  const photo = el('div', 'tt-cast__photo');
  if (profilePath) {
    const img = document.createElement('img');
    img.src = profileUrl(profilePath);
    img.alt = name;
    img.loading = 'lazy';
    photo.appendChild(img);
  } else {
    const span = el('span', null, titleInitials(name));
    span.setAttribute('aria-hidden', 'true');
    photo.appendChild(span);
  }
  card.appendChild(photo);
  card.appendChild(el('span', 'tt-cast__name', name));
  if (role) card.appendChild(el('span', 'tt-cast__role', role));
  return card;
}

// The design system's on/off switch. `onChange(on)` runs after it flips; `setOn(on)` sets it.
function buildSwitch(label, on, onChange) {
  const btn = el('button', 'tt-switch');
  btn.type = 'button';
  btn.setAttribute('role', 'switch');
  btn.setAttribute('aria-label', label);
  btn.appendChild(el('span', 'tt-switch__knob'));
  btn.setOn = value => {
    btn.classList.toggle('tt-switch--on', value);
    btn.setAttribute('aria-checked', value ? 'true' : 'false');
  };
  btn.setOn(on);
  btn.addEventListener('click', () => {
    const next = btn.getAttribute('aria-checked') !== 'true';
    btn.setOn(next);
    if (onChange) onChange(next);
  });
  return btn;
}

function buildStatTile(value, label, { wide = false } = {}) {
  const tile = el('div', `tt-stat${wide ? ' tt-stat--wide' : ''}`);
  tile.appendChild(el('span', 'tt-stat__value', String(value)));
  tile.appendChild(el('span', 'tt-stat__label', label));
  return tile;
}

// ---------- Pagination ----------

// Numbered pages: Prev, 1, …, the pages around the current one, …, the last, Next.
function renderNumberedPagination(container, current, total, onPage) {
  container.innerHTML = '';
  if (!total || total <= 1) return;
  const button = (label, page, { on = false, disabled = false, aria = null, icon = null } = {}) => {
    const b = el('button', `web-pg${on ? ' web-pg--on' : ''}`);
    b.type = 'button';
    if (icon) b.innerHTML = ttIcon(icon, { size: 16, strokeWidth: 2 });
    else b.textContent = label;
    if (aria) b.setAttribute('aria-label', aria);
    if (on) b.setAttribute('aria-current', 'page');
    if (disabled) b.setAttribute('aria-disabled', 'true');
    else if (!on) b.addEventListener('click', () => onPage(page));
    container.appendChild(b);
  };
  button('', current - 1, { disabled: current <= 1, aria: 'Previous page', icon: 'chevron-left' });
  const pages = new Set([1, total, current - 1, current, current + 1].filter(p => p >= 1 && p <= total));
  if (current <= 3) [2, 3].forEach(p => p <= total && pages.add(p));
  let last = 0;
  [...pages].sort((a, b) => a - b).forEach(p => {
    if (p - last > 1) container.appendChild(el('span', 'web-pg__gap', '…'));
    button(p.toLocaleString(), p, { on: p === current });
    last = p;
  });
  button('', current + 1, { disabled: current >= total, aria: 'Next page', icon: 'chevron' });
}

// Prev / "Page X of Y" / Next, shared by every page with a paginated grid (browse grids,
// search, filmography, see-all feeds). Always three elements, so it fits a phone-width line.
function renderPagination(container, currentPage, totalPages, onPageChange) {
  container.innerHTML = '';
  container.classList.add('pager');
  if (!totalPages || totalPages <= 1) return;
  container.setAttribute('aria-label', 'Pages');

  function pageButton(icon, label, page, disabled) {
    const btn = el('button', 'pager__btn');
    btn.type = 'button';
    btn.setAttribute('aria-label', label);
    btn.innerHTML = ttIcon(icon, { size: 18, strokeWidth: 2 });
    btn.disabled = disabled;
    if (!disabled) btn.addEventListener('click', () => {
      onPageChange(page);
      container.closest('section, .page-body, main')?.scrollIntoView({ block: 'start' });
    });
    return btn;
  }

  container.appendChild(pageButton('chevron-left', 'Previous page', currentPage - 1, currentPage <= 1));
  const label = el('span', 'pager__label');
  label.innerHTML = `Page <strong>${currentPage}</strong> of ${totalPages}`;
  container.appendChild(label);
  container.appendChild(pageButton('chevron', 'Next page', currentPage + 1, currentPage >= totalPages));
}

// ---------- Skeletons ----------

const SKELETON_ROW_COUNT = 6;

// A placeholder shaped like a real poster card, shown while a row or grid waits on a fetch.
function buildSkeletonCard() {
  const card = el('div', 'tt-poster skeleton');
  card.setAttribute('aria-hidden', 'true');
  card.appendChild(el('div', 'tt-poster__art skeleton-shimmer'));
  card.appendChild(el('div', 'skeleton-line short skeleton-shimmer'));
  card.appendChild(el('div', 'skeleton-line skeleton-shimmer'));
  return card;
}

function renderSkeletonRow(container, count = SKELETON_ROW_COUNT) {
  for (let i = 0; i < count; i++) container.appendChild(buildSkeletonCard());
}

// Lines of placeholder text (Top genres, Settings rows, the region and language lists).
function renderSkeletonLines(container, count = 4, className = 'skeleton-row') {
  container.replaceChildren();
  for (let i = 0; i < count; i++) {
    const row = el('div', `${className} skeleton`);
    row.setAttribute('aria-hidden', 'true');
    row.appendChild(el('div', `skeleton-line${i % 2 ? ' short' : ''} skeleton-shimmer`));
    container.appendChild(row);
  }
}

// One shimmering block filling a chart while its numbers load.
function renderSkeletonBlock(container) {
  const block = el('div', 'skeleton-block skeleton-shimmer');
  block.setAttribute('aria-hidden', 'true');
  container.replaceChildren(block);
}

// Five placeholder stat tiles, the fourth wide like Watch time (`wide: false` for the laptop strip).
function renderSkeletonStatTiles(grid, { wide = true, className = 'tt-stat' } = {}) {
  grid.replaceChildren();
  for (let i = 0; i < 5; i++) {
    const tile = el('div', `${className}${wide && i === 3 ? ' tt-stat--wide' : ''} skeleton`);
    tile.setAttribute('aria-hidden', 'true');
    tile.appendChild(el('div', 'skeleton-line skeleton-value skeleton-shimmer'));
    tile.appendChild(el('div', 'skeleton-line short skeleton-shimmer'));
    grid.appendChild(tile);
  }
}

// A watched show as a row: poster, title with its status pill (Watching / Caught up / ...),
// and a progress bar through its aired episodes. The watched shows page lists these.
const SHOW_STATUS_LABELS = {
  watching: 'Watching',
  caught_up: 'Caught up',
  completed: 'Completed',
  dropped: 'Dropped',
  unknown: 'Unknown',
};
// A show's progress for Keep watching / Continue watching: the rewatch's own progress while it's
// being rewatched (decided with the user), else its first watch. `next` is "Next: S2 · E5", or
// "Rewatch · Next: S1 · E11".
function showProgressOf(show) {
  const n = show.nextUnwatched;
  const next = n ? `${show.rewatch ? 'Rewatch · ' : ''}Next: S${n.seasonNumber} · E${n.episodeNumber}` : null;
  if (show.rewatch) return { watched: show.rewatch.watched, total: show.rewatch.aired, next };
  return { watched: show.watched, total: show.total, next };
}

// Continue watching opens the next episode, ready to tick (decided with the user): the season's
// episode list (episodes.html) on phones, the show page's episode list on laptops, with
// ?episode= scrolled to and highlighted (revealEpisode). Without a next episode, the show page.
function nextEpisodeUrl(show, { laptop = false } = {}) {
  const next = show.nextUnwatched;
  if (!next) return detailUrl(show);
  const where = `season=${next.seasonNumber}&episode=${next.episodeNumber}`;
  return laptop ? `${detailUrl(show)}&${where}` : `episodes.html?id=${show.tmdbId}&${where}`;
}

// The ?episode= a page was opened at, or null.
function requestedEpisode() {
  const n = Number(new URLSearchParams(window.location.search).get('episode'));
  return Number.isInteger(n) && n > 0 ? n : null;
}

// Scrolls an episode card or row into the middle of the screen and highlights it for a moment.
function revealEpisode(element) {
  if (!element) return;
  element.scrollIntoView({ block: 'center' });
  element.classList.remove('is-target');
  void element.offsetWidth; // restart the highlight
  element.classList.add('is-target');
}

// Most recently active first (a rewatch counts), for Keep watching / Continue watching.
function byLastActivity(a, b) {
  return (b.lastActivityAt || b.lastWatchedAt || '').localeCompare(a.lastActivityAt || a.lastWatchedAt || '');
}

// A show being rewatched (localApi.js's computeShowStatus `rewatch`) shows "Rewatching" and the
// rewatch's own progress (decided with the user).
function buildShowProgressRow(show) {
  const rewatch = show.rewatch || null;
  const aired = rewatch ? rewatch.aired : show.airedCount || 0;
  const watchedAired = rewatch ? rewatch.watched : aired - (show.unwatchedCount || 0);
  const row = buildMediaRow({
    href: detailUrl(show),
    title: show.title,
    imageSrc: thumbUrl(show.posterPath),
  });
  const titleEl = row.bodyEl.querySelector('.tt-media__title');
  const head = el('span', 'tt-media__head');
  titleEl.replaceWith(head);
  head.appendChild(titleEl);
  if (show.status) head.appendChild(el('span', `status-pill status-${show.status}`, rewatch ? 'Rewatching' : SHOW_STATUS_LABELS[show.status] || show.status));
  row.bodyEl.appendChild(buildProgressBar(watchedAired, aired, `${show.title} progress`));
  const times = !rewatch && show.timesWatched >= 2 ? ` · watched ${show.timesWatched}×` : '';
  row.bodyEl.appendChild(el('span', 'tt-media__meta', rewatch
    ? `Rewatch ${rewatch.round} · ${watchedAired}/${aired} episodes`
    : `${watchedAired}/${aired} aired episodes${times}`));
  return row;
}

function buildSkeletonMediaRow() {
  const row = el('div', 'tt-media skeleton');
  row.setAttribute('aria-hidden', 'true');
  const art = el('div', 'tt-poster__art skeleton-shimmer');
  row.appendChild(art);
  const body = el('div', 'tt-media__body');
  body.appendChild(el('div', 'skeleton-line skeleton-shimmer'));
  body.appendChild(el('div', 'skeleton-line short skeleton-shimmer'));
  row.appendChild(body);
  return row;
}

// ---------- Poster rows fed by TMDB pages ----------

// Fills a horizontal poster row from a paginated feed. `fetchPage(page)` resolves to
// { results, total_pages }; `renderItem(raw)` returns a card or falsy to skip it. A filter that
// skips many results (Coming Soon drops already-released titles) would leave the row sparse,
// so this keeps pulling pages until it has `target` cards or runs out.
async function loadPosterRow(container, fetchPage, renderItem, { target = 20, maxPages = 10, emptyText = 'Nothing here yet.' } = {}) {
  container.innerHTML = '';
  renderSkeletonRow(container);
  const cards = [];
  try {
    for (let page = 1; page <= maxPages && cards.length < target; page++) {
      const data = await fetchPage(page);
      (data.results || []).forEach(raw => {
        const card = renderItem(raw);
        if (card) cards.push(card);
      });
      if (page >= (data.total_pages || page)) break;
    }
    container.innerHTML = '';
    if (cards.length === 0) {
      container.appendChild(el('p', 'empty-note', emptyText));
      return 0;
    }
    cards.slice(0, target).forEach(card => container.appendChild(card));
    return cards.length;
  } catch (error) {
    console.error('Failed to load row:', error);
    container.innerHTML = '';
    container.appendChild(el('p', 'empty-note', "Couldn't load this. Check your connection."));
    return 0;
  }
}

// With a non-English language (Settings > Language), TMDB leaves a text field empty when it has
// no translation. Pages that ask for `append_to_response=translations` fall back to the English
// text with this. `withTranslations()` gives the append_to_response entry, or '' for English.
function withTranslations() {
  return profileLanguage() === DEFAULT_TMDB_LANGUAGE ? '' : 'translations';
}

function textOrEnglish(data, field) {
  if (data && data[field]) return data[field];
  const translations = (data && data.translations && data.translations.translations) || [];
  const english = translations.find(t => t.iso_639_1 === 'en' && t.iso_3166_1 === 'US')
    || translations.find(t => t.iso_639_1 === 'en');
  return (english && english.data && english.data[field]) || '';
}

function fetchJson(url) {
  return fetch(url, { credentials: 'same-origin' }).then(r => {
    if (!r.ok) throw new Error(`${url} -> ${r.status}`);
    return r.json();
  });
}

// Stats and Profile draw the numbers they showed last time at once, then the fresh ones when
// they're ready (decided with the user), so after the first visit they never open on skeletons.
// Kept per profile and route in localStorage (STATS_SNAPSHOT_KEY). render() must redraw from
// scratch; it runs a second time only when the fresh numbers differ. A failed fetch keeps the
// saved numbers on screen (and is only thrown when there were none).
const STATS_SNAPSHOT_KEY = 'watchlog_stats_snapshot';

function readStatsSnapshots() {
  try {
    const saved = JSON.parse(localStorage.getItem(STATS_SNAPSHOT_KEY));
    return saved && typeof saved === 'object' ? saved : {};
  } catch (error) {
    return {};
  }
}

async function fetchStatsWithSnapshot(url, render) {
  const profile = typeof getActiveProfile === 'function' ? getActiveProfile() : null;
  const key = profile ? `${profile.id}|${url}` : null;
  const saved = key ? readStatsSnapshots()[key] : undefined;
  if (saved !== undefined) render(saved);
  let fresh;
  try {
    fresh = await fetchJson(url);
  } catch (error) {
    if (saved !== undefined) {
      console.warn(`Showing the last saved ${url}:`, error);
      return;
    }
    throw error;
  }
  if (key) {
    // Only profiles still on this device keep their numbers.
    const ids = new Set(getProfiles().map(p => p.id));
    const all = Object.fromEntries(Object.entries(readStatsSnapshots()).filter(([k]) => ids.has(k.split('|')[0])));
    all[key] = fresh;
    try { localStorage.setItem(STATS_SNAPSHOT_KEY, JSON.stringify(all)); } catch (error) { /* full: just not saved */ }
  }
  if (saved === undefined || JSON.stringify(saved) !== JSON.stringify(fresh)) render(fresh);
}

// ---------- Search result rows ----------

// Normalizes a raw TMDB person search/credit result. Deliberately not the standard item
// shape: a person has no release date or rating, and its image is a profile photo.
function normalizeTmdbPerson(raw) {
  return {
    tmdbId: raw.id,
    mediaType: 'person',
    name: raw.name || 'Unknown',
    profilePath: raw.profile_path,
    knownForDepartment: raw.known_for_department || null,
  };
}

function mediaTypeLabel(mediaType) {
  if (mediaType === 'tv') return 'Show';
  if (mediaType === 'movie') return 'Movie';
  return 'Person';
}

// "Show • 2026 • 8.1/10" for a movie/show, "Person • Acting" for a person.
function searchResultMeta(item) {
  if (item.mediaType === 'person') return ['Person', item.knownForDepartment].filter(Boolean).join(' • ');
  return [mediaTypeLabel(item.mediaType), item.year, ratingLabel(item)].filter(Boolean).join(' • ');
}

function buildSearchResultRow(item, onSelect) {
  const isPerson = item.mediaType === 'person';
  return buildMediaRow({
    href: onSelect ? null : (isPerson ? personUrl(item) : detailUrl(item)),
    title: isPerson ? item.name : item.title,
    meta: searchResultMeta(item),
    imageSrc: isPerson ? profileUrl(item.profilePath) : thumbUrl(item.posterPath),
    round: isPerson,
    onClick: onSelect ? () => onSelect(item) : null,
  });
}

// Renders TMDB search-multi results into `resultsEl` as media rows - the typeahead dropdown
// (search.js) and the add-to-list dialog. `onSelect(item)`, if given, replaces navigation.
function renderSearchResultRows(resultsEl, rawResults, onSelect, { includePersons = false, limit = 8 } = {}) {
  const items = rawResults
    .filter(r => r.media_type === 'movie' || r.media_type === 'tv' || (includePersons && r.media_type === 'person'))
    .slice(0, limit)
    .map(r => (r.media_type === 'person' ? normalizeTmdbPerson(r) : toStandardItem(r)));

  resultsEl.innerHTML = '';
  if (items.length === 0) {
    resultsEl.appendChild(el('p', 'search-empty', 'No matches. Try a shorter word, or check the spelling.'));
    return;
  }
  items.forEach(item => resultsEl.appendChild(buildSearchResultRow(item, onSelect)));
}

// ---------- Poster card ----------

// "8.4/10", "Not rated", or "Coming soon" for something unreleased.
function ratingLabel(item) {
  if (isUnreleased(item.releaseDate)) return 'Coming soon';
  const rating = Number(item.voteAverage);
  if (!rating) return 'Not rated';
  return `${rating.toFixed(1)}/10`;
}

function formatRating(voteAverage) {
  if (voteAverage === null || voteAverage === undefined) return 'N/A';
  return Number(voteAverage).toFixed(1);
}

function cardMeta(item) {
  return [item.year, ratingLabel(item)].filter(Boolean).join(' • ');
}

// The poster card used everywhere a movie/show is listed: art with the action toggles on it,
// then a meta line and the title. `card.overlayActionsEl` is where toggles go;
// `card.infoEl` takes extra lines under the title (e.g. "3/10 episodes watched").
function buildCard(item) {
  const card = el('div', 'tt-poster');
  const art = buildPosterArt(item.title, posterUrl(item.posterPath));
  card.appendChild(art);
  card.appendChild(el('span', 'tt-poster__meta', cardMeta(item)));
  card.appendChild(el('span', 'tt-poster__title', item.title));

  card.overlayActionsEl = art;
  card.infoEl = card;
  card.addEventListener('click', () => {
    window.location.href = detailUrl(item);
  });
  return card;
}

function addCardDetail(card, text) {
  card.infoEl.appendChild(el('span', 'tt-poster__meta', text));
}

// A person's card (filmography-style grids, top actors): profile photo, department.
function buildPersonCard(person) {
  const card = el('div', 'tt-poster');
  card.appendChild(buildPosterArt(person.name, profileUrl(person.profilePath)));
  card.appendChild(el('span', 'tt-poster__meta', person.knownForDepartment || 'Person'));
  card.appendChild(el('span', 'tt-poster__title', person.name));
  card.addEventListener('click', () => {
    window.location.href = personUrl(person);
  });
  return card;
}

// A round toggle on poster art. `pos` is the corner (tr/tl/bl/br); `render(on)` redraws it.
function buildToggle(icon, pos, extraClass) {
  const button = el('button', `tt-toggle ${extraClass || ''} pos-${pos}`);
  button.type = 'button';
  button.setOn = on => {
    button.classList.toggle('tt-toggle--on', on);
    button.setAttribute('aria-pressed', on ? 'true' : 'false');
    button.innerHTML = ttIcon(icon, { size: 18, filled: on });
  };
  button.setCount = n => setWatchCountBadge(button, n);
  button.setOn(false);
  return button;
}

// ---------- Watching again (rewatches; decided with the user) ----------
// The eye on something already watched asks "Watched it again?": watch it again (a rewatch,
// dated now) or mark it unwatched (only the latest watch goes). Counts show from 2 on ("3×").

const WATCH_COUNT_EVENT = 'tt:watch-count';

function watchCountText(count) {
  return count >= 2 ? `${count}×` : '';
}

// "3×" on an eye button (a corner toggle, the movie page's round buttons, an episode card's eye).
function setWatchCountBadge(button, count) {
  const old = button.querySelector('.tt-count');
  if (old) old.remove();
  button.classList.toggle('has-count', count >= 2);
  if (count >= 2) button.appendChild(el('span', 'tt-count', watchCountText(count)));
}

// Resolves 'again', 'unwatch' or null (cancelled).
function askWatchedAgain(name, count = 1) {
  return new Promise(resolve => {
    const { overlay, modal } = openDialog();
    modal.appendChild(el('h2', null, 'Watched it again?'));
    modal.appendChild(el('p', null, count >= 2 ? `You've watched ${name} ${count} times.` : `${name} is marked watched.`));
    const actions = el('div', 'confirm-actions confirm-actions--stacked');
    const close = result => { overlay.remove(); resolve(result); };
    const again = dialogButton('Watched it again', 'primary');
    again.addEventListener('click', () => close('again'));
    // With several watches only the latest goes; the button doesn't spell that out (decided
    // with the user: no "3× → 2×"), and the count on the button drops by one.
    const unwatch = dialogButton('Mark unwatched', 'secondary');
    unwatch.addEventListener('click', () => close('unwatch'));
    const cancel = dialogButton('Cancel', 'secondary');
    cancel.addEventListener('click', () => close(null));
    actions.append(again, unwatch, cancel);
    modal.appendChild(actions);
    overlay.addEventListener('click', event => { if (event.target === overlay) close(null); });
    again.focus();
  });
}

// A watched-route request; resolves the count it answers with.
async function watchRequest(url, method, body) {
  const init = { method, credentials: 'same-origin' };
  if (body) {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  const response = await fetch(url, init);
  const data = await response.json().catch(() => ({}));
  return typeof data.count === 'number' ? data.count : (method === 'DELETE' ? 0 : 1);
}

// An episode's eye: marks it watched, or (already watched) asks and adds a rewatch or removes
// the latest watch. Resolves { count, added } (count 0 = unwatched; `added` true for a first
// watch), or null when cancelled.
async function toggleEpisodeWatch(showId, season, episode, { count = 0, name = `S${season} E${episode}` } = {}) {
  const url = `/api/watched/shows/${showId}/season/${season}/episode/${episode}`;
  if (!count) return { count: await watchRequest(url, 'POST'), added: true };
  const choice = await askWatchedAgain(name, count);
  if (!choice) return null;
  return { count: choice === 'again' ? await watchRequest(`${url}/again`, 'POST') : await watchRequest(url, 'DELETE'), added: false };
}

async function ensureProfileOrRedirect() {
  const user = await getCurrentUser();
  if (!user) window.location.href = 'login.html';
  return user;
}

// ---------- Card actions ----------

function closeExistingPopover() {
  const existing = document.querySelector('.save-popover');
  if (existing) existing.remove();
}

function watchlistKey(item) {
  return `${item.mediaType}:${item.tmdbId}`;
}

// Marking something watched takes it off the Watchlist (localApi.js does that), so this tells
// the page: bookmark buttons unfill and the Watchlist pages drop the card. detail.mediaType /
// detail.tmdbId name the title.
const TITLE_WATCHED_EVENT = 'tt:title-watched';
function announceTitleWatched(mediaType, tmdbId) {
  document.dispatchEvent(new CustomEvent(TITLE_WATCHED_EVENT, { detail: { mediaType, tmdbId: Number(tmdbId) } }));
}

// The bookmark: opens a popover of every list (the Watchlist first) to save the item to. It's
// shown filled while the item is on the Watchlist. `button` defaults to a corner toggle on
// poster art; the detail page passes its own button.
function attachSaveButton(actionsEl, item, context, { button = null } = {}) {
  const btn = button || buildToggle('bookmark', 'br', 'tt-toggle--save');
  const key = watchlistKey(item);
  const sync = () => {
    const on = !!(context && context.watchlistKeys && context.watchlistKeys.has(key));
    if (btn.setOn) btn.setOn(on);
  };
  btn.setAttribute('aria-label', `Save ${item.title} to a list`);
  sync();
  if (!button) actionsEl.appendChild(btn);
  document.addEventListener(TITLE_WATCHED_EVENT, event => {
    if (watchlistKey(event.detail) !== key || !context || !context.watchlistKeys) return;
    context.watchlistKeys.delete(key);
    sync();
  });

  btn.addEventListener('click', async event => {
    event.stopPropagation();
    if (!(await ensureProfileOrRedirect())) return;

    // On a card the popover goes on the card itself - the poster art clips its overflow.
    // Anywhere else (the detail page's buttons) it floats over the page, placed at the button,
    // so a hero with overflow: hidden can't cut it off.
    const card = btn.closest('.tt-poster');
    const anchor = card || btn.parentElement;
    const open = document.querySelector('.save-popover');
    if (open && open.saveButton === btn) {
      closeExistingPopover();
      return;
    }
    closeExistingPopover();

    const [lists, membership] = await Promise.all([
      fetchJson('/api/lists'),
      fetchJson(`/api/lists/membership/${item.mediaType}/${item.tmdbId}`),
    ]);

    const popover = el('div', `save-popover${card ? '' : ' save-popover--floating'}`);
    popover.saveButton = btn;
    popover.addEventListener('click', e => e.stopPropagation());

    lists
      .slice()
      .sort((a, b) => b.is_default - a.is_default)
      .forEach(list => {
        const row = el('label', 'save-popover-row');
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = membership.listIds.includes(list.id);
        // Watched titles can't go on the Watchlist.
        const watchedLock = list.is_default && membership.watched && !checkbox.checked;
        if (watchedLock) {
          checkbox.disabled = true;
          row.classList.add('save-popover-row--disabled');
        }
        checkbox.addEventListener('change', async () => {
          if (checkbox.checked) {
            await fetch(`/api/lists/${list.id}/items`, {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ tmdbId: item.tmdbId, mediaType: item.mediaType }),
            });
          } else {
            await fetch(`/api/lists/${list.id}/items/${item.tmdbId}/${item.mediaType}`, { method: 'DELETE', credentials: 'same-origin' });
          }
          if (list.is_default && context && context.watchlistKeys) {
            if (checkbox.checked) context.watchlistKeys.add(key);
            else context.watchlistKeys.delete(key);
            sync();
          }
        });
        row.appendChild(checkbox);
        row.appendChild(el('span', null, list.is_default ? 'Watchlist' : list.name));
        if (watchedLock) row.appendChild(el('span', 'save-popover-note', 'Watched'));
        popover.appendChild(row);
      });

    // Last: make a new list with this title in it (decided with the user).
    const newList = el('button', 'save-popover-new');
    newList.type = 'button';
    newList.innerHTML = `${ttIcon('plus', { size: 18 })}<span>New list</span>`;
    newList.addEventListener('click', async () => {
      popover.remove();
      const name = await promptDialog({ title: 'New list', label: 'Name', placeholder: 'e.g. Weekend movies', confirmLabel: `Create and add` });
      if (!name || !name.trim()) return;
      const made = await fetch('/api/lists', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim() }),
      });
      const list = await made.json().catch(() => ({}));
      if (!made.ok || !list.id) {
        await confirmDialog({ title: "Couldn't make the list", message: list.error || 'Try again.', confirmLabel: 'OK', cancelLabel: 'Close' });
        return;
      }
      await fetch(`/api/lists/${list.id}/items`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tmdbId: item.tmdbId, mediaType: item.mediaType }),
      });
      await confirmDialog({ title: 'Added', message: `${item.title} is in your new list "${list.name || name.trim()}".`, confirmLabel: 'OK', cancelLabel: 'Close' });
    });
    popover.appendChild(newList);

    if (card) {
      anchor.appendChild(popover);
    } else {
      document.body.appendChild(popover);
      placeFloatingPopover(popover, btn);
    }

    const close = () => {
      popover.remove();
      document.removeEventListener('click', outsideClick);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', close);
    };
    // Scrolling inside the popover (a long list of lists) keeps it open.
    const onScroll = e => { if (!popover.contains(e.target)) close(); };
    function outsideClick(e) {
      if (!popover.isConnected) return close();
      if (!popover.contains(e.target) && !btn.contains(e.target)) close();
      return undefined;
    }
    document.addEventListener('click', outsideClick);
    if (!card) {
      // A floating popover would drift from its button: close it when the page moves.
      window.addEventListener('scroll', onScroll, true);
      window.addEventListener('resize', close);
    }
  });
}

// Below the button, or above it when there's no room below; kept inside the window.
function placeFloatingPopover(popover, btn) {
  const rect = btn.getBoundingClientRect();
  const box = popover.getBoundingClientRect();
  const gap = 6;
  let top = rect.bottom + gap;
  if (top + box.height > window.innerHeight - 8 && rect.top - gap - box.height > 8) top = rect.top - gap - box.height;
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - box.width - 8));
  popover.style.top = `${Math.round(top)}px`;
  popover.style.left = `${Math.round(left)}px`;
}

// The remove (×) toggle on list pages, top-left of the poster.
function attachRemoveButton(card, item, listId, onRemoved, { listName = 'this list' } = {}) {
  const button = el('button', 'tt-toggle pos-tl');
  button.type = 'button';
  button.setAttribute('aria-label', `Remove ${item.title} from ${listName}`);
  button.innerHTML = ttIcon('close', { size: 18 });
  button.addEventListener('click', async event => {
    event.stopPropagation();
    await fetch(`/api/lists/${listId}/items/${item.tmdbId}/${item.mediaType}`, {
      method: 'DELETE',
      credentials: 'same-origin',
    });
    onRemoved();
  });
  card.overlayActionsEl.appendChild(button);
}

// Movies are watched as a single unit. `watchedMovieIds` is a Set fetched once per page, and
// `counts` (context.watchCounts) a Map of the movies watched 2 or more times. Unwatched, a tap
// marks it watched; watched, it asks (askWatchedAgain). `onChange` runs after a change so pages
// listing watched items can refresh. Every button for the same movie on the page follows.
function attachWatchedButton(actionsEl, item, watchedMovieIds, onChange, { button = null, counts = null } = {}) {
  const btn = button || buildToggle('eye', 'tr', 'tt-toggle--watch');
  if (!button) actionsEl.appendChild(btn);

  if (isUnreleased(item.releaseDate)) {
    btn.disabled = true;
    btn.setAttribute('aria-label', `${item.title} isn't out yet`);
    return;
  }

  const countOf = () => (watchedMovieIds.has(item.tmdbId) ? Math.max(1, (counts && counts.get(item.tmdbId)) || 1) : 0);
  const sync = () => {
    const n = countOf();
    btn.setOn(n > 0);
    if (btn.setCount) btn.setCount(n);
    btn.setAttribute('aria-label', n > 0
      ? `${item.title}, watched${n >= 2 ? ` ${n} times` : ''}: watch again or mark unwatched`
      : `Mark ${item.title} as watched`);
  };
  sync();
  document.addEventListener(WATCH_COUNT_EVENT, event => {
    if (event.detail.mediaType === 'movie' && event.detail.tmdbId === item.tmdbId) sync();
  });

  btn.addEventListener('click', async event => {
    event.stopPropagation();
    if (!(await ensureProfileOrRedirect())) return;

    const url = `/api/watched/movies/${item.tmdbId}`;
    const before = countOf();
    let count;
    if (!before) {
      // Sends the display fields the card already has, so localApi.js can store them with the
      // id and watched lists render straight from IndexedDB.
      count = await watchRequest(url, 'POST', pickSummaryFields(item));
      announceTitleWatched('movie', item.tmdbId);
    } else {
      const choice = await askWatchedAgain(item.title, before);
      if (!choice) return;
      count = choice === 'again' ? await watchRequest(`${url}/again`, 'POST') : await watchRequest(url, 'DELETE');
    }
    setMovieWatchCount(item.tmdbId, count, watchedMovieIds, counts);
    if (onChange) onChange();
  });
}

// Records a movie's new watch count in the page's context and tells every button for it.
function setMovieWatchCount(tmdbId, count, watchedMovieIds, counts) {
  if (count > 0) watchedMovieIds.add(tmdbId);
  else watchedMovieIds.delete(tmdbId);
  if (counts) {
    if (count >= 2) counts.set(tmdbId, count);
    else counts.delete(tmdbId);
  }
  document.dispatchEvent(new CustomEvent(WATCH_COUNT_EVENT, { detail: { mediaType: 'movie', tmdbId, count } }));
}

function favoriteKey(item) {
  return `${item.mediaType}:${item.tmdbId}`;
}

function attachFavoriteButton(actionsEl, item, favoriteIds, onChange, { button = null } = {}) {
  const btn = button || buildToggle('heart', 'bl', 'tt-toggle--fav');
  const key = favoriteKey(item);
  const sync = () => {
    const on = favoriteIds.has(key);
    btn.setOn(on);
    btn.setAttribute('aria-label', `${on ? 'Remove' : 'Add'} ${item.title} ${on ? 'from' : 'to'} favourites`);
  };
  sync();

  btn.addEventListener('click', async event => {
    event.stopPropagation();
    if (!(await ensureProfileOrRedirect())) return;

    const url = `/api/favorites/${item.mediaType}/${item.tmdbId}`;
    if (favoriteIds.has(key)) {
      await fetch(url, { method: 'DELETE', credentials: 'same-origin' });
      favoriteIds.delete(key);
    } else {
      await fetch(url, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(pickSummaryFields(item)),
      });
      favoriteIds.add(key);
    }
    sync();
    if (onChange) onChange();
  });

  if (!button) actionsEl.appendChild(btn);
}

// Fetches the active profile's watched-movie ids, favourite ids and Watchlist contents once
// per page, so every card's toggle state is known without a request per card.
async function fetchStandardActionContext() {
  const empty = { watchedMovieIds: new Set(), watchCounts: new Map(), favoriteIds: new Set(), watchlistKeys: new Set(), watchlistId: null };
  const user = await getCurrentUser();
  if (!user) return empty;

  const [watchedMovies, watchCounts, favoriteIdsByType, lists] = await Promise.all([
    fetchJson('/api/watched/movies'),
    fetchJson('/api/watched/movies/counts').catch(() => ({})),
    fetchJson('/api/favorites/ids'),
    fetchJson('/api/lists'),
  ]);

  const favoriteIds = new Set([
    ...favoriteIdsByType.movie.map(id => `movie:${id}`),
    ...favoriteIdsByType.tv.map(id => `tv:${id}`),
  ]);

  const watchlist = lists.find(l => l.is_default);
  const watchlistItems = watchlist ? await fetchJson(`/api/lists/${watchlist.id}/items`) : [];

  return {
    watchedMovieIds: new Set(watchedMovies),
    // Movies watched 2 or more times (the "3×" on posters).
    watchCounts: new Map(Object.entries(watchCounts || {}).map(([id, n]) => [Number(id), n])),
    favoriteIds,
    watchlistKeys: new Set(watchlistItems.map(watchlistKey)),
    watchlistId: watchlist ? watchlist.id : null,
  };
}

// The standard toggles on a poster: watched (movies only - shows are tracked per episode on
// their page), favourite, and save. `onChange` fires after a watched/favourite toggle.
function attachStandardActions(card, item, context, { includeSave = true, onChange } = {}) {
  if (item.mediaType === 'movie') {
    attachWatchedButton(card.overlayActionsEl, item, context.watchedMovieIds, onChange, { counts: context.watchCounts });
  }
  attachFavoriteButton(card.overlayActionsEl, item, context.favoriteIds, onChange);
  if (includeSave) attachSaveButton(card.overlayActionsEl, item, context);
}

// ---------- Dialogs ----------

function openDialog() {
  const overlay = el('div', 'confirm-overlay');
  const modal = el('div', 'confirm-modal');
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  overlay.appendChild(modal);
  document.body.appendChild(overlay);
  return { overlay, modal };
}

function dialogButton(label, variant) {
  const btn = el('button', `tt-btn tt-btn--${variant}`, label);
  btn.type = 'button';
  return btn;
}

// A QR code for `text` as an SVG string (black on white, with the standard quiet zone), drawn
// with the vendored qrcode-generator (MIT, scripts/vendor/qrcode-generator.js), which only the
// pages that show one load (Friends' share link, Settings' Add a device). Null without it.
function buildQrSvg(text, { size = 168, label = 'QR code' } = {}) {
  if (typeof qrcode !== 'function') return null;
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const quiet = 4;
  let path = '';
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      if (qr.isDark(r, c)) path += `M${c + quiet} ${r + quiet}h1v1h-1z`;
    }
  }
  const box = n + quiet * 2;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${box} ${box}`);
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', label);
  svg.setAttribute('shape-rendering', 'crispEdges');
  svg.innerHTML = `<rect width="${box}" height="${box}" fill="#ffffff"/><path d="${path}" fill="#000000"/>`;
  return svg;
}

// How to get a TMDB token, as a short numbered list (the picker's tmdb-token screen and
// Settings' "Turn into an offline profile"). Same steps as the server's emails (email.js).
function buildTmdbTokenHowTo() {
  const box = el('div', 'tmdb-howto');
  box.appendChild(el('p', 'tmdb-howto__title', 'How to get one (free, about 5 minutes)'));
  const list = el('ol', 'tmdb-howto__steps');
  const link = (href, text) => { const a = el('a', null, text); a.href = href; a.target = '_blank'; a.rel = 'noopener'; return a; };
  const step = (...parts) => {
    const li = el('li');
    parts.forEach(p => li.appendChild(typeof p === 'string' ? document.createTextNode(p) : p));
    list.appendChild(li);
  };
  // Every TMDB link goes to the home page, themoviedb.org (decided with the user).
  step('Make a free account at ', link('https://www.themoviedb.org/', 'themoviedb.org'), ' and confirm your email.');
  step('Signed in, open Settings → API (from your profile picture) and ask for an API key: choose Developer, accept the terms and fill in the short form (a personal app).');
  step('Copy the long "API Read Access Token" (not the short "API Key") and paste it below.');
  box.appendChild(list);
  return box;
}

// Yes/no dialog. Resolves true when confirmed.
function confirmDialog({ title = null, message, confirmLabel = 'OK', cancelLabel = 'Cancel', danger = false }) {
  return new Promise(resolve => {
    const { overlay, modal } = openDialog();
    if (title) modal.appendChild(el('h2', null, title));
    modal.appendChild(el('p', null, message));
    const actions = el('div', 'confirm-actions');
    const close = result => { overlay.remove(); resolve(result); };
    const cancel = dialogButton(cancelLabel, 'secondary');
    cancel.addEventListener('click', () => close(false));
    const ok = dialogButton(confirmLabel, danger ? 'danger' : 'primary');
    ok.addEventListener('click', () => close(true));
    // cancelLabel: null gives a one-button notice.
    if (cancelLabel) actions.appendChild(cancel);
    actions.appendChild(ok);
    modal.appendChild(actions);
    overlay.addEventListener('click', event => { if (event.target === overlay) close(false); });
  });
}

// Asks for one line of text. Resolves the trimmed text, or null when cancelled.
function promptDialog({ title, label, placeholder = '', confirmLabel = 'Save', value = '' }) {
  return new Promise(resolve => {
    const { overlay, modal } = openDialog();
    const form = el('form', 'dialog-form');
    form.appendChild(el('h2', null, title));
    const field = buildTextField({ label, placeholder, value, required: true });
    const { input } = field;
    form.appendChild(field);
    const actions = el('div', 'confirm-actions');
    const close = result => { overlay.remove(); resolve(result); };
    const cancel = dialogButton('Cancel', 'secondary');
    cancel.addEventListener('click', () => close(null));
    const ok = dialogButton(confirmLabel, 'primary');
    ok.type = 'submit';
    actions.appendChild(cancel);
    actions.appendChild(ok);
    form.appendChild(actions);
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (input.value.trim()) close(input.value.trim());
    });
    modal.appendChild(form);
    overlay.addEventListener('click', event => { if (event.target === overlay) close(null); });
    input.focus();
  });
}

// ---------- Stats ----------

function formatWatchTime(totalMinutes) {
  const totalHours = Math.floor(totalMinutes / 60);
  if (totalHours >= 24) {
    const days = Math.floor(totalHours / 24);
    const hours = totalHours % 24;
    return `${days}D ${hours}h`;
  }
  const minutes = totalMinutes % 60;
  return `${totalHours}h ${minutes}m`;
}

// Summary tiles from GET /api/stats: five tiles, watch time spanning two columns. `layout`
// 'profile' is the Profile page's order; 'stats' leads with episodes and watch time.
function renderStatTiles(grid, stats, { layout = 'profile' } = {}) {
  grid.innerHTML = '';
  const watchTime = formatWatchTime(stats.totalWatchMinutes);
  const tiles = layout === 'stats'
    ? [
      [stats.episodesWatched, 'Episodes watched'],
      [stats.moviesWatched, 'Movies watched'],
      [stats.showsTracked, 'Shows tracked'],
      [watchTime, 'Watch time', { wide: true }],
      [stats.favorites, 'Favourites'],
    ]
    : [
      [stats.moviesWatched, 'Movies watched'],
      [stats.showsTracked, 'Shows tracked'],
      [stats.episodesWatched, 'Episodes watched'],
      [watchTime, 'Total watch time', { wide: true }],
      [stats.favorites, 'Favourites'],
    ];
  tiles.forEach(([value, label, opts]) => grid.appendChild(buildStatTile(value, label, opts)));
}
