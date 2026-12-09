// The Watchlist (bookmarks.html): everything saved to the profile's default list, as a Movies
// row and a Shows row (no search field, decided with the user; See all opens each in full, with
// sorting and a genre filter). Each poster's × removes it.

let watchlistItems = [];
let watchlistId = null;
let actionContext = null;

function renderWatchlist() {
  const visible = watchlistItems;
  document.getElementById('watchlist-count').textContent =
    `${watchlistItems.length} title${watchlistItems.length === 1 ? '' : 's'} to watch`;

  [['movie', 'movies', 'Movies'], ['tv', 'shows', 'Shows']].forEach(([type, key, label]) => {
    const items = visible.filter(item => item.mediaType === type);
    const row = document.getElementById(`bookmarks-${key}`);
    document.getElementById(`watchlist-${key}-title`).textContent = `${label} (${items.length})`;
    document.getElementById(`watchlist-${key}-empty`).hidden = items.length > 0;
    const seeAll = document.getElementById(`watchlist-${key}-all`);
    seeAll.href = `media-list.html?source=list&id=${watchlistId}&type=${type}`;
    seeAll.hidden = items.length === 0;

    row.innerHTML = '';
    row.hidden = items.length === 0;
    items.forEach(item => {
      const card = buildCard(item);
      attachRemoveButton(card, item, watchlistId, () => {
        watchlistItems = watchlistItems.filter(i => !(i.tmdbId === item.tmdbId && i.mediaType === item.mediaType));
        renderWatchlist();
      }, { listName: 'your watchlist' });
      attachStandardActions(card, item, actionContext, { includeSave: false });
      row.appendChild(card);
    });
  });
}

document.addEventListener('DOMContentLoaded', async () => {
  const user = await requireLogin();
  if (!user) return;

  ['movies', 'shows'].forEach(key => renderSkeletonRow(document.getElementById(`bookmarks-${key}`), 3));
  actionContext = await fetchStandardActionContext();
  watchlistId = actionContext.watchlistId;
  if (!watchlistId) return;
  watchlistItems = await fetchJson(`/api/lists/${watchlistId}/items`);

  // Marking a movie watched here takes it off the Watchlist (localApi.js), so drop its card.
  document.addEventListener(TITLE_WATCHED_EVENT, ({ detail }) => {
    watchlistItems = watchlistItems.filter(i => !(i.tmdbId === detail.tmdbId && i.mediaType === detail.mediaType));
    renderWatchlist();
  });
  renderWatchlist();
});
