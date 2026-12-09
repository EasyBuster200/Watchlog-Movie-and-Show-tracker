// The "See all" page: one grid template for every full list in the app, picked by ?source=.
//   watched / favorites (&type=movie|tv)  - your watched or favourite movies/shows. Watched
//                                           shows get status chips (?filter=). Favourites with
//                                           no type: movies and shows together, newest first.
//   list (&id=, optional &type=)          - one of your lists, or the Watchlist. Posters get a
//                                           remove ×, a tile to add titles, and a Delete menu.
//   trending / popular / upcoming / recommended (&type=), similar (&type=&id=)
//                                         - TMDB feeds, paged with Prev/Next.
// Local sources can be sorted (Recently added / Release date / Rating / A–Z) from a BrowseHeader
// under the title (sort menu; watched shows also get a Status filter in its sheet). Lists (the
// Watchlist and your own) also filter by genre (decided with the user, like Browse all): each
// title's genres come from its TMDB details (the 7-day detail cache), looked up after the grid
// shows, and only genres in the list are offered, with counts.

const LOCAL_ENDPOINTS = {
  'watched:movie': '/api/watched/movies/details',
  // includeStatus adds each show's watching/caught_up/completed/dropped status (localApi.js).
  'watched:tv': '/api/watched/shows?includeStatus=true',
  'favorites:movie': '/api/favorites/movies',
  'favorites:tv': '/api/favorites/tv',
};

const SHOW_FILTERS = [
  { key: 'all', label: 'All', status: null },
  { key: 'watching', label: 'Watching', status: 'watching' },
  { key: 'caught-up', label: 'Caught up', status: 'caught_up' },
  { key: 'completed', label: 'Completed', status: 'completed' },
  { key: 'dropped', label: 'Dropped', status: 'dropped' },
];
const SHOW_FILTER_EMPTY = {
  all: 'No watched shows yet.',
  watching: 'No shows in progress right now.',
  'caught-up': "You're not caught up on any ongoing shows.",
  completed: 'No completed shows yet.',
  dropped: 'No dropped shows.',
};

const SORTS = [
  { key: 'recent', label: 'Recently added' },
  { key: 'release', label: 'Release date' },
  { key: 'rating', label: 'Rating' },
  { key: 'title', label: 'A–Z' },
];

const TYPE_LABELS = { movie: 'Movies', tv: 'Shows' };

function feedUrl(state, page) {
  const { source, type, id } = state;
  const region = getUserRegion();
  if (source === 'trending') return `/api/tmdb/trending/${type}/day?language=en-US&page=${page}`;
  if (source === 'popular') return `/api/tmdb/discover/${type}?sort_by=popularity.desc&with_origin_country=${region}&language=en-US&page=${page}`;
  if (source === 'similar') return `/api/tmdb/${type}/${id}/recommendations?language=en-US&page=${page}`;
  // A franchise universe from the detail page (TMDB keyword), in release order.
  if (source === 'keyword') return `/api/tmdb/discover/${type}?with_keywords=${encodeURIComponent(id)}&sort_by=primary_release_date.asc&include_adult=false&language=en-US&page=${page}`;
  return null;
}

const FEED_TITLES = {
  trending: type => `Trending ${TYPE_LABELS[type]}`,
  popular: type => `Popular ${TYPE_LABELS[type]}`,
  upcoming: () => 'Coming Soon',
  recommended: type => `Recommended ${TYPE_LABELS[type]}`,
  similar: () => 'More Like This',
  keyword: () => new URLSearchParams(window.location.search).get('name') || 'Movies',
};

function getState() {
  const params = new URLSearchParams(window.location.search);
  let source = params.get('source') || 'watched';
  let type = params.get('type') === 'tv' ? 'tv' : (params.get('type') === 'movie' ? 'movie' : null);
  let filter = SHOW_FILTERS.some(f => f.key === params.get('filter')) ? params.get('filter') : 'all';
  // Older "in progress" links: the watched shows list, filtered to Watching.
  if (source === 'in-progress') {
    source = 'watched';
    type = 'tv';
    filter = 'watching';
  }
  // Favourites with no type list movies and shows together (Profile's Favourites tab).
  if (source !== 'list' && source !== 'favorites' && !type) type = 'movie';
  return { source, type, filter, id: params.get('id'), sort: 'recent', page: 1, items: [], totalPages: 1, genres: [], itemGenres: null, genreNames: new Map() };
}

const isFeed = state => state.source in FEED_TITLES;
const isShowList = state => state.source === 'watched' && state.type === 'tv';

function sortKeyTitle(title) {
  return (title || '').replace(/^(the|a|an)\s+/i, '').toLowerCase();
}

function sortedItems(state) {
  let items = state.items;
  if (isShowList(state)) {
    const status = SHOW_FILTERS.find(f => f.key === state.filter).status;
    if (status) items = items.filter(item => item.status === status);
  }
  if (state.genres.length && state.itemGenres) {
    items = items.filter(item => (state.itemGenres.get(itemKey(item)) || []).some(id => state.genres.includes(id)));
  }
  if (state.sort === 'title') items = items.slice().sort((a, b) => sortKeyTitle(a.title).localeCompare(sortKeyTitle(b.title)));
  if (state.sort === 'release') items = items.slice().sort((a, b) => String(b.releaseDate || '').localeCompare(String(a.releaseDate || '')));
  if (state.sort === 'rating') items = items.slice().sort((a, b) => (Number(b.voteAverage) || 0) - (Number(a.voteAverage) || 0));
  return items;
}

const itemKey = item => `${item.mediaType}:${item.tmdbId}`;

// A list's genres: each title's from its TMDB details, done once per page (a list is short, and
// details come from the 7-day cache after the first time). Then the controls are drawn again.
async function loadListGenres(state, context) {
  if (state.source !== 'list' || state.itemGenres) return;
  const pairs = await Promise.all(state.items.map(async item => {
    try {
      const details = await fetchJson(`/api/tmdb/${item.mediaType}/${item.tmdbId}`);
      (details.genres || []).forEach(g => state.genreNames.set(g.id, g.name));
      return [itemKey(item), (details.genres || []).map(g => g.id)];
    } catch (error) {
      return [itemKey(item), []];
    }
  }));
  state.itemGenres = new Map(pairs);
  renderControls(state, context);
}

// The genres in this list, most titles first, as { key, label, count }.
function listGenreOptions(state) {
  if (!state.itemGenres) return [];
  const counts = new Map();
  state.items.forEach(item => (state.itemGenres.get(itemKey(item)) || []).forEach(id => counts.set(id, (counts.get(id) || 0) + 1)));
  return [...counts.entries()]
    .map(([id, count]) => ({ key: id, label: state.genreNames.get(id) || 'Other', count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

// Laptops (the design's WebList): "Sort by" (and, for watched shows, "Show") as dropdowns in
// the header, and a custom list's Rename and Delete list as buttons beside them.
function webSelect(label, options, current, onChange) {
  const wrap = el('label', 'web-sort', label);
  const select = el('select', 'web-select');
  options.forEach(o => {
    const option = el('option', null, o.label);
    option.value = o.key;
    option.selected = o.key === current;
    select.appendChild(option);
  });
  select.addEventListener('change', () => onChange(select.value));
  wrap.appendChild(select);
  return wrap;
}

function renderWebTools(state, context) {
  const tools = document.getElementById('media-list-tools');
  tools.innerHTML = '';
  if (!isFeed(state)) {
    tools.appendChild(webSelect('Sort by', SORTS, state.sort, sort => { state.sort = sort; renderGrid(state, context); }));
  }
  const genres = listGenreOptions(state);
  if (genres.length) {
    const options = [{ key: '', label: 'All genres' }, ...genres.map(g => ({ key: String(g.key), label: `${g.label} (${g.count})` }))];
    tools.appendChild(webSelect('Genre', options, state.genres.length ? String(state.genres[0]) : '', value => {
      state.genres = value ? [Number(value)] : [];
      renderGrid(state, context);
    }));
  }
  if (isShowList(state)) {
    tools.appendChild(webSelect('Show', SHOW_FILTERS, state.filter, filter => {
      state.filter = filter;
      const url = new URL(window.location.href);
      url.searchParams.set('filter', filter);
      window.history.replaceState(null, '', url);
      renderGrid(state, context);
    }));
  }
  if (state.source === 'list' && !state.isWatchlist) {
    const rename = el('button', 'tt-btn tt-btn--secondary web-tool-btn', 'Rename');
    rename.type = 'button';
    rename.addEventListener('click', () => renameList(state));
    const del = el('button', 'tt-btn tt-btn--secondary web-tool-btn web-tool-btn--danger', 'Delete list');
    del.type = 'button';
    del.addEventListener('click', () => deleteList(state));
    tools.append(rename, del);
  }
}

async function renameList(state) {
  const name = await promptDialog({ title: 'Rename list', label: 'Name', value: state.listName, confirmLabel: 'Rename' });
  if (!name || name.trim() === state.listName) return;
  const response = await fetch(`/api/lists/${state.listId}`, {
    method: 'PATCH',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    await confirmDialog({ title: "Couldn't rename it", message: data.error || 'Try again.', confirmLabel: 'OK', cancelLabel: 'Close' });
    return;
  }
  state.listName = data.name;
  document.getElementById('media-list-heading').textContent = data.name;
  document.title = data.name;
  const here = document.querySelector('.tt-crumbs__here');
  if (here) here.textContent = data.name;
}

async function deleteList(state) {
  const ok = await confirmDialog({
    title: 'Delete list?',
    message: `Are you sure you want to delete "${state.listName}"? This action cannot be undone!`,
    confirmLabel: 'Delete',
    danger: true,
  });
  if (!ok) return;
  await fetch(`/api/lists/${state.listId}`, { method: 'DELETE', credentials: 'same-origin' });
  window.location.href = 'lists.html';
}

function renderControls(state, context) {
  if (isLaptopLayout()) renderWebTools(state, context);
  if (isFeed(state)) return;
  const controls = document.getElementById('media-list-controls');
  const sections = isShowList(state)
    ? [{ id: 'status', label: 'Status', kind: 'single', options: SHOW_FILTERS.map(f => ({ id: f.key, label: f.label })) }]
    : [];
  const genres = listGenreOptions(state);
  if (genres.length) sections.push({ id: 'genres', label: 'Genres', kind: 'multi', options: genres.map(g => ({ id: g.key, label: `${g.label} (${g.count})`, summary: g.label })) });
  const header = createBrowseHeader({
    sortOptions: SORTS.map(s => ({ id: s.key, label: s.label })),
    sort: state.sort,
    sections,
    values: { status: state.filter, genres: state.genres },
    onChange: ({ sort, values }) => {
      state.sort = sort;
      if (genres.length) state.genres = values.genres || [];
      if (isShowList(state) && values.status !== state.filter) {
        state.filter = values.status;
        const url = new URL(window.location.href);
        url.searchParams.set('filter', state.filter);
        window.history.replaceState(null, '', url);
      }
      renderGrid(state, context);
    },
  });
  controls.innerHTML = '';
  controls.appendChild(header.el);
  controls.hidden = false;
}

function setCount(n) {
  document.getElementById('media-list-count').textContent = `${n} title${n === 1 ? '' : 's'}`;
}

function renderGrid(state, context) {
  const grid = document.getElementById('media-list-grid');
  const emptyEl = document.getElementById('media-list-empty');
  const items = sortedItems(state);
  grid.innerHTML = '';
  // Watched shows are progress rows (status, progress bar), not posters.
  grid.className = isShowList(state) ? 'media-rows' : 'poster-grid';
  if (!isFeed(state)) setCount(items.length);

  // An empty list still shows its "Add a title" tile, so it needs no message.
  emptyEl.hidden = items.length > 0 || state.source === 'list';
  if (items.length === 0 && state.source !== 'list') {
    if (isShowList(state)) emptyEl.textContent = SHOW_FILTER_EMPTY[state.filter];
    else if (isFeed(state)) emptyEl.textContent = 'Nothing here yet.';
    else emptyEl.textContent = `No ${state.source === 'favorites' ? 'favourite' : 'watched'} ${state.type ? TYPE_LABELS[state.type].toLowerCase() : 'movies or shows'} yet.`;
  }

  if (isShowList(state)) {
    items.forEach(item => grid.appendChild(buildShowProgressRow(item)));
    return;
  }

  items.forEach(item => {
    const card = buildCard(item);
    if (state.source === 'list') {
      attachRemoveButton(card, item, state.listId, () => {
        state.items = state.items.filter(i => i !== item);
        renderGrid(state, context);
      }, { listName: state.listName });
      attachStandardActions(card, item, context, { includeSave: false });
    } else {
      attachStandardActions(card, item, context, { onChange: isFeed(state) ? null : () => loadLocal(state, context) });
    }
    grid.appendChild(card);
  });

  // The Add tile comes last on phones and first on laptops (as drawn).
  if (state.source === 'list') {
    const tile = buildAddTile(state, context);
    if (isLaptopLayout()) grid.prepend(tile); else grid.appendChild(tile);
  }
}

// A dashed tile at the end of a list's grid: search TMDB and add a title.
function buildAddTile(state, context) {
  const tile = el('button', 'tile-btn');
  tile.type = 'button';
  tile.innerHTML = `${ttIcon('plus', { size: 24 })}<span>Add a title</span>`;
  tile.addEventListener('click', () => openAddDialog(state, context));
  return tile;
}

function openAddDialog(state, context) {
  const { overlay, modal } = openDialog();
  modal.appendChild(el('h2', null, `Add to ${state.listName}`));
  const label = el('label', 'tt-search');
  label.innerHTML = ttIcon('search', { size: 20 });
  const input = el('input');
  input.type = 'search';
  input.placeholder = 'Search movies and shows…';
  label.appendChild(input);
  modal.appendChild(label);
  const results = el('div', 'media-rows');
  results.style.maxHeight = '50vh';
  results.style.overflowY = 'auto';
  modal.appendChild(results);
  const close = el('button', 'tt-btn tt-btn--secondary', 'Done');
  close.type = 'button';
  close.addEventListener('click', () => overlay.remove());
  modal.appendChild(close);
  overlay.addEventListener('click', event => { if (event.target === overlay) overlay.remove(); });
  input.focus();

  let timer = null;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    const query = input.value.trim();
    if (!query) { results.innerHTML = ''; return; }
    timer = setTimeout(async () => {
      const data = await fetchJson(`/api/tmdb/search/multi?query=${encodeURIComponent(query)}`);
      const raws = (data.results || []).filter(r => !state.type || r.media_type === state.type);
      renderSearchResultRows(results, raws, async item => {
        const response = await fetch(`/api/lists/${state.listId}/items`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tmdbId: item.tmdbId, mediaType: item.mediaType }),
        });
        overlay.remove();
        // The Watchlist refuses titles you've already watched (localApi.js).
        if (response.status === 409) {
          await confirmDialog({ title: 'Already watched', message: `You've already watched ${item.title}, so it can't go on your Watchlist.`, confirmLabel: 'OK', cancelLabel: 'Close' });
        }
        loadLocal(state, context);
      });
    }, 300);
  });
}

async function loadLocal(state, context) {
  let items;
  if (state.source === 'list') {
    items = await fetchJson(`/api/lists/${state.listId}/items`);
    if (state.type) items = items.filter(item => item.mediaType === state.type);
  } else if (state.source === 'favorites' && !state.type) {
    const [movies, shows] = await Promise.all([fetchJson(LOCAL_ENDPOINTS['favorites:movie']), fetchJson(LOCAL_ENDPOINTS['favorites:tv'])]);
    items = [...movies, ...shows].sort((a, b) => String(b.favoritedAt || '').localeCompare(String(a.favoritedAt || '')));
  } else {
    items = await fetchJson(LOCAL_ENDPOINTS[`${state.source}:${state.type}`]);
  }
  state.items = items;
  state.itemGenres = null;
  renderGrid(state, context);
  loadListGenres(state, context);
}

async function loadFeedPage(state, context) {
  const grid = document.getElementById('media-list-grid');
  grid.innerHTML = '';
  renderSkeletonRow(grid, 9);
  let data;
  if (state.source === 'recommended') {
    const d = await fetchJson(`/api/recommendations/${state.type}?page=${state.page}`);
    data = { items: d.items || [], totalPages: d.totalPages || 1 };
  } else {
    // Coming Soon is already only movies not out yet (fetchComingSoonPage).
    const d = await (state.source === 'upcoming' ? fetchComingSoonPage(state.page) : fetchJson(feedUrl(state, state.page)));
    const raws = d.results || [];
    data = { items: raws.map(raw => toStandardItem(raw, state.type)), totalPages: Math.min(d.total_pages || 1, 500) };
  }
  state.items = data.items;
  state.totalPages = data.totalPages;
  renderGrid(state, context);
  const pager = document.getElementById('media-list-pagination');
  const goTo = page => {
    state.page = page;
    loadFeedPage(state, context);
    if (isLaptopLayout()) window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  if (isLaptopLayout()) {
    pager.className = 'web-pager';
    renderNumberedPagination(pager, state.page, state.totalPages, goTo);
  } else {
    renderPagination(pager, state.page, state.totalPages, goTo);
  }
}

function initListMenu(state) {
  const menu = document.getElementById('list-menu');
  const btn = document.getElementById('list-menu-btn');
  const listEl = document.getElementById('list-menu-list');
  menu.hidden = false;
  btn.addEventListener('click', event => {
    event.stopPropagation();
    listEl.hidden = !listEl.hidden;
  });
  document.addEventListener('click', () => { listEl.hidden = true; });
  document.getElementById('delete-list-btn').addEventListener('click', () => deleteList(state));
}

document.addEventListener('DOMContentLoaded', async () => {
  const user = await requireLogin();
  if (!user) return;

  const state = getState();
  const heading = document.getElementById('media-list-heading');
  const nav = document.getElementById('bottom-nav');
  const grid = document.getElementById('media-list-grid');
  if (isShowList(state)) {
    grid.className = 'media-rows';
    for (let i = 0; i < 6; i++) grid.appendChild(buildSkeletonMediaRow());
  } else {
    renderSkeletonRow(grid, 9);
  }

  let title;
  if (state.source === 'list') {
    const lists = await fetchJson('/api/lists');
    const list = lists.find(l => String(l.id) === String(state.id));
    if (!list) {
      heading.textContent = 'List not found';
      grid.innerHTML = '';
      return;
    }
    state.listId = list.id;
    state.listName = list.is_default ? 'Watchlist' : list.name;
    state.isWatchlist = Boolean(list.is_default);
    title = state.type ? `${state.listName} · ${TYPE_LABELS[state.type]}` : state.listName;
    nav.dataset.active = list.is_default ? 'watchlist' : 'lists';
    document.querySelector('[data-back]').dataset.back = list.is_default ? 'bookmarks.html' : 'lists.html';
    if (!list.is_default) initListMenu(state);
    // Marking a movie watched takes it off the Watchlist (localApi.js), so drop its card.
    if (list.is_default) {
      document.addEventListener(TITLE_WATCHED_EVENT, ({ detail }) => {
        if (!state.items) return;
        state.items = state.items.filter(i => !(i.tmdbId === detail.tmdbId && i.mediaType === detail.mediaType));
        renderGrid(state, context);
      });
    }
  } else if (isFeed(state)) {
    title = FEED_TITLES[state.source](state.type);
    nav.dataset.active = state.type === 'tv' ? 'shows' : 'movies';
    document.querySelector('[data-back]').dataset.back = state.type === 'tv' ? 'shows.html' : 'movies.html';
  } else {
    title = state.type ? `${state.source === 'favorites' ? 'Favourite' : 'Watched'} ${TYPE_LABELS[state.type]}` : 'Favourites';
  }
  heading.textContent = title;
  document.title = title;
  renderBottomNav(nav);

  const context = await fetchStandardActionContext();
  renderControls(state, context);
  if (isFeed(state)) {
    document.getElementById('media-list-count').textContent = '';
    loadFeedPage(state, context);
  } else {
    loadLocal(state, context);
  }
});
