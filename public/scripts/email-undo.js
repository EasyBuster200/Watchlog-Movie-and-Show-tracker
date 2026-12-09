// email-undo.html: the old address's "change it back" link (server/src/routes/accounts.js,
// POST /v1/email-undo). Needs no profile or sign-in: whoever changed the email may hold the
// account's devices. The token is the URL's #fragment.

document.addEventListener('DOMContentLoaded', () => {
  const token = decodeURIComponent(window.location.hash.slice(1));
  const text = document.getElementById('undo-text');
  const error = document.getElementById('undo-error');
  const btn = document.getElementById('undo-btn');
  if (!token) {
    text.textContent = 'This link is missing its code. Open it again from the email.';
    btn.hidden = true;
    return;
  }
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    error.hidden = true;
    try {
      const response = await fetch('/v1/email-undo', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || 'Something went wrong. Try again in a minute.');
      // The link is used up: drop it from the address bar and history.
      history.replaceState(null, '', window.location.pathname);
      text.textContent = `Done: your account's email is ${data.email} again, and every device was signed out. Sign in with your account key, or choose "Lost your key?" and use this address. Once you're in, make a new key (Settings > Account key > New).`;
      btn.hidden = true;
    } catch (err) {
      error.textContent = err.message === 'Failed to fetch' ? "Couldn't reach Watchlog. Check your connection and try again." : err.message;
      error.hidden = false;
      btn.disabled = false;
    }
  });
});
