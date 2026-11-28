// Lists: the profile's own lists (the Watchlist has its own page and isn't shown here), one
// row each with its first three posters stacked, its name and size. A row opens the list in
// media-list.html; "New list" asks for a name.

// The Watchlist is a list under the hood (the default one) - it's left out here.
async function fetchLists() {
  const lists = await fetchJson('/api/lists');
  return lists.filter(list => !list.is_default);
}

function buildListRow(list, items) {
  const row = el('a', 'list-row');
  row.href = `media-list.html?source=list&id=${list.id}`;

  const stack = el('div', 'list-row__stack');
  const covers = items.slice(0, 3);
  // Always three slots, so every row's art lines up; missing ones are blank tiles.
  for (let i = 0; i < 3; i++) {
    const item = covers[i];
    stack.appendChild(buildPosterArt(item ? item.title : '', item ? thumbUrl(item.posterPath) : null));
  }
  row.appendChild(stack);

  const body = el('div', 'list-row__body');
  body.appendChild(el('span', 'list-row__name', list.name));
  body.appendChild(el('span', 'list-row__count', `${list.item_count} title${list.item_count === 1 ? '' : 's'}`));
  row.appendChild(body);

  const chevron = el('span', 'list-row__chevron');
  chevron.innerHTML = ttIcon('chevron', { size: 20 });
  row.appendChild(chevron);
  return row;
}

// Laptops (the design's WebLists): four cards across, each with its first three posters
// overlapping, the name and "8 titles · Updated 2 days ago", then a dashed "Create a list" tile.
function buildListCard(list, items) {
  const card = el('a', 'list-card');
  card.href = `media-list.html?source=list&id=${list.id}`;
  const stack = el('div', 'list-card__stack');
  items.slice(0, 3).forEach(item => stack.appendChild(buildPosterArt(item.title, thumbUrl(item.posterPath))));
  if (!items.length) stack.appendChild(buildPosterArt('', null));
  card.appendChild(stack);
  const text = el('div', 'list-card__text');
  text.appendChild(el('span', 'list-card__name', list.name));
  const count = `${list.item_count} title${list.item_count === 1 ? '' : 's'}`;
  const ago = list.updated_at ? timeAgo(list.updated_at) : '';
  text.appendChild(el('span', 'list-card__meta', ago ? `${count} · Updated ${ago.charAt(0).toLowerCase()}${ago.slice(1)}` : count));
  card.appendChild(text);
  return card;
}

function buildCreateListTile() {
  const tile = el('button', 'list-card list-card--new');
  tile.type = 'button';
  tile.innerHTML = ttIcon('plus', { size: 24 });
  tile.appendChild(document.createTextNode('Create a list'));
  tile.addEventListener('click', createList);
  return tile;
}

async function renderLists() {
  const lists = await fetchLists();
  const rowsEl = document.getElementById('lists-rows');
  const has = lists.length > 0;
  const web = isLaptopLayout();

  const howMany = `${lists.length} list${lists.length === 1 ? '' : 's'}`;
  document.getElementById('lists-count').textContent = has
    ? (web ? `${howMany} · your own collections, separate from the Watchlist` : howMany)
    : 'Your own collections';
  document.getElementById('new-list-btn').hidden = !has;
  document.getElementById('lists-empty').hidden = has;

  const itemsByList = await Promise.all(lists.map(list => fetchJson(`/api/lists/${list.id}/items`)));
  rowsEl.innerHTML = '';
  rowsEl.classList.toggle('list-cards', web && has);
  if (web && has) {
    lists.forEach((list, i) => rowsEl.appendChild(buildListCard(list, itemsByList[i])));
    rowsEl.appendChild(buildCreateListTile());
    return;
  }
  lists.forEach((list, i) => rowsEl.appendChild(buildListRow(list, itemsByList[i])));
}

async function createList() {
  const name = await promptDialog({ title: 'New list', label: 'Name', placeholder: 'Weekend picks', confirmLabel: 'Create' });
  if (!name) return;
  const response = await fetch('/api/lists', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  if (response.ok) {
    const created = await response.json();
    window.location.href = `media-list.html?source=list&id=${created.id}`;
  }
}

document.addEventListener('DOMContentLoaded', async () => {
  const user = await requireLogin();
  if (!user) return;
  document.getElementById('new-list-btn').addEventListener('click', createList);
  document.getElementById('first-list-btn').addEventListener('click', createList);
  renderLists();
});
