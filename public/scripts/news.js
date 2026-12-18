// What's new (news.html): every release's notes, newest first, straight from GitHub Releases
// (decided with the user: the release notes are the news, nothing written twice). Each note is
// shown up to its "How to update" section. The list is kept for NEWS_CACHE_MS in localStorage
// (GitHub allows 60 unsigned requests an hour per address), and the kept copy is shown when
// GitHub can't be reached. A release's "Importance: …" line (appUpdate.js's releaseImportance)
// shows as a pill beside its version instead of as text (decided with the user).

const NEWS_RELEASES_URL = 'https://api.github.com/repos/EasyBuster200/Watchlog-Movie-and-Show-tracker/releases?per_page=20';
const NEWS_RELEASES_PAGE = 'https://github.com/EasyBuster200/Watchlog-Movie-and-Show-tracker/releases';
const NEWS_CACHE_KEY = 'watchlog_news';
const NEWS_CACHE_MS = 60 * 60 * 1000;

function readNewsCache() {
  try {
    return JSON.parse(localStorage.getItem(NEWS_CACHE_KEY)) || null;
  } catch (error) {
    return null;
  }
}

async function fetchReleases() {
  const cached = readNewsCache();
  if (cached && Date.now() - cached.at < NEWS_CACHE_MS) return cached.releases;
  try {
    const response = await fetch(NEWS_RELEASES_URL, { headers: { Accept: 'application/vnd.github+json' }, cache: 'no-store' });
    if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
    const releases = (await response.json())
      .filter(r => !r.draft && !r.prerelease)
      .map(r => ({ tag: r.tag_name, name: r.name, url: r.html_url, date: r.published_at, body: r.body || '' }));
    try {
      localStorage.setItem(NEWS_CACHE_KEY, JSON.stringify({ at: Date.now(), releases }));
    } catch (error) { /* storage full or blocked: just don't keep it */ }
    return releases;
  } catch (error) {
    if (cached) return cached.releases;
    throw error;
  }
}

// **bold**, `code` and [links](url) inside one line, as DOM nodes (never innerHTML).
function appendInline(parent, text) {
  const pattern = /\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)/g;
  let last = 0;
  let match;
  while ((match = pattern.exec(text))) {
    if (match.index > last) parent.appendChild(document.createTextNode(text.slice(last, match.index)));
    if (match[1]) parent.appendChild(el('strong', null, match[1]));
    else if (match[2]) parent.appendChild(el('code', null, match[2]));
    else {
      const a = el('a', null, match[3]);
      if (/^https?:\/\//.test(match[4])) {
        a.href = match[4];
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
      }
      parent.appendChild(a);
    }
    last = pattern.lastIndex;
  }
  if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
}

// The release notes' Markdown, up to "How to update": headings, bullet lists and paragraphs.
function renderReleaseNotes(body) {
  const out = el('div', 'news-notes');
  let list = null;
  for (const raw of String(body || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (/^#+\s*how to update/i.test(line)) break;
    if (/generated with \[?claude code/i.test(line)) continue;
    if (/^\**importance\**\s*:/i.test(line)) continue;
    if (!line) {
      list = null;
      continue;
    }
    const heading = /^#+\s+(.*)$/.exec(line);
    const bullet = /^[-*]\s+(.*)$/.exec(line);
    if (heading) {
      list = null;
      const h = el('h3');
      appendInline(h, heading[1]);
      out.appendChild(h);
    } else if (bullet) {
      if (!list) {
        list = el('ul');
        out.appendChild(list);
      }
      const li = el('li');
      appendInline(li, bullet[1]);
      list.appendChild(li);
    } else {
      list = null;
      const p = el('p');
      appendInline(p, line);
      out.appendChild(p);
    }
  }
  return out;
}

function buildNewsEntry(release, latest) {
  const article = el('article', 'news-entry');
  const head = el('div', 'news-entry__head');
  head.appendChild(el('h2', 'news-entry__title', `Version ${String(release.tag).replace(/^v/, '')}`));
  if (latest) head.appendChild(el('span', 'tt-pill tt-pill--success', 'Latest'));
  if (typeof releaseImportance === 'function') {
    const importance = releaseImportance(release.body);
    const variant = { optional: 'neutral', recommended: 'info', important: 'warning', required: 'danger' }[importance];
    head.appendChild(el('span', `tt-pill tt-pill--${variant}`, UPDATE_IMPORTANCE_LABELS[importance]));
  }
  if (release.date) {
    head.appendChild(el('span', 'news-entry__date', new Date(release.date).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })));
  }
  article.appendChild(head);
  article.appendChild(renderReleaseNotes(release.body));
  const link = el('a', 'news-entry__link', 'Release page');
  link.href = release.url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  article.appendChild(link);
  return article;
}

document.addEventListener('DOMContentLoaded', async () => {
  const listEl = document.getElementById('news-list');
  for (let i = 0; i < 3; i++) {
    const entry = el('div', 'news-entry skeleton');
    entry.setAttribute('aria-hidden', 'true');
    ['skeleton-line short', 'skeleton-line', 'skeleton-line', 'skeleton-line short'].forEach(c => entry.appendChild(el('div', `${c} skeleton-shimmer`)));
    listEl.appendChild(entry);
  }
  try {
    const releases = await fetchReleases();
    listEl.replaceChildren();
    if (!releases.length) listEl.appendChild(el('p', 'empty-note', 'No updates yet.'));
    releases.forEach((release, i) => listEl.appendChild(buildNewsEntry(release, i === 0)));
  } catch (error) {
    console.error('Could not load the updates:', error);
    listEl.replaceChildren();
    const note = el('p', 'empty-note', "Couldn't load the updates. Check your connection, or see them on ");
    const a = el('a', null, 'GitHub');
    a.href = NEWS_RELEASES_PAGE;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    note.appendChild(a);
    note.appendChild(document.createTextNode('.'));
    listEl.appendChild(note);
  }
});
