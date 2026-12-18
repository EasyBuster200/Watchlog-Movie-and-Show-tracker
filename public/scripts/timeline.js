// Timeline (timeline.html, Profile's or a friend's See all): the whole watch history, newest
// first, by day (watchTimeline.js); "Show more" loads the next page (decided with the user).
// ?friend=<account id> shows that friend's, when they share it.

document.addEventListener('DOMContentLoaded', async () => {
  const user = await requireLogin();
  if (!user) return;
  const friendId = new URLSearchParams(window.location.search).get('friend');
  const list = document.getElementById('timeline-list');
  const more = document.getElementById('timeline-more');
  const sub = document.getElementById('timeline-sub');

  if (friendId) {
    const back = document.querySelector('[data-back]');
    if (back) back.dataset.back = `friend.html?id=${encodeURIComponent(friendId)}`;
    document.querySelector('.tt-nav').dataset.active = 'friends';
    renderBottomNav(document.querySelector('.tt-nav'));
  }
  if (friendId && (!user.account || !isSignedIn(user))) {
    window.location.href = 'friends.html';
    return;
  }
  const loader = createTimelineLoader(friendId
    ? offset => getFriendTimeline(user, friendId, { offset, limit: TIMELINE_PAGE })
    : ownTimelinePage);

  let busy = false;
  async function loadMore() {
    if (busy) return;
    busy = true;
    more.disabled = true;
    more.textContent = 'Loading…';
    try {
      const { days, hasMore } = await loader.load();
      await renderWatchTimeline(list, days, { emptyText: friendId ? "They haven't watched anything yet." : 'Nothing watched yet.' });
      const count = timelineItemCount(days);
      sub.textContent = count ? `${count}${hasMore ? '+' : ''} title${count === 1 ? '' : 's'} by day` : '\u00a0';
      more.hidden = !hasMore;
    } catch (err) {
      if (!list.querySelector('.timeline-day')) {
        list.replaceChildren(el('p', 'empty-note', err && err.code === 'not_shared' ? "They don't share what they watch." : "Couldn't load the timeline."));
      }
    } finally {
      busy = false;
      more.disabled = false;
      more.textContent = 'Show more';
    }
  }

  if (friendId) {
    getFriendLibrary(user, friendId).then(library => {
      const title = `${library.friend.displayName}'s timeline`;
      document.getElementById('timeline-title').textContent = title;
      document.title = title;
    }).catch(() => {});
  }
  renderTimelineSkeleton(list, 6);
  more.addEventListener('click', loadMore);
  loadMore();
});
