// Kept as getCurrentUser/requireLogin/logout so the existing call sites across the app
// (bookmarks.js, detail.js, lists.js, media.js, profile.js, media-list.js) don't need to change —
// only what backs them did: a local profile (profiles.js) instead of a server session.

// An online account still waiting for the owner's approval can't do anything yet: every page
// sends it to the picker's waiting screen (this runs as each page loads; some pages never call
// requireLogin).
//
// Also: an online profile the server signed out is removed from the device (serverApi.js's
// removeSignedOutProfiles, decided with the user), an account that has to use its own TMDB
// token but has none here yet goes to the picker's tmdb-token screen, and an account without an
// @username (made before they were required, Phase 4) goes to the picker's username screen,
// which it can't leave without picking one (decided with the user).
function currentPageForNext() {
  // Cloudflare serves pages without .html (/main): put it back for the picker's check.
  let page = window.location.pathname.split('/').pop() || 'main.html';
  if (!page.endsWith('.html')) page += '.html';
  return page + window.location.search;
}

function pendingAccountRedirect(profile = getActiveProfile()) {
  if (typeof removeSignedOutProfiles === 'function' && profile && profile.account && !profile.account.sessionToken) {
    removeSignedOutProfiles();
    window.location.replace('login.html');
    return true;
  }
  if (typeof needsUsername === 'function' && needsUsername(profile)) {
    window.location.replace(`login.html?screen=username&profile=${encodeURIComponent(profile.id)}&next=${encodeURIComponent(currentPageForNext())}`);
    return true;
  }
  if (typeof needsTmdbToken === 'function' && needsTmdbToken(profile)) {
    const next = currentPageForNext();
    window.location.replace(`login.html?screen=tmdb-token&profile=${encodeURIComponent(profile.id)}&next=${encodeURIComponent(next)}`);
    return true;
  }
  if (typeof isPendingAccount !== 'function' || !isPendingAccount(profile) || !profile.account.sessionToken) return false;
  window.location.replace(`login.html?screen=waiting&profile=${encodeURIComponent(profile.id)}`);
  return true;
}
pendingAccountRedirect();

async function getCurrentUser() {
  return getActiveProfile();
}

async function requireLogin() {
  const user = await getCurrentUser();
  if (!user) {
    window.location.href = 'login.html';
    return null;
  }
  if (pendingAccountRedirect(user)) return null;
  return user;
}

async function logout() {
  clearActiveProfile();
  window.location.href = 'login.html';
}
