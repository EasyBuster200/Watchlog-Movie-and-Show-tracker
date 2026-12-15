// approve.html: the sign-in QR's link (server/src/routes/qrLogin.js), opened by a phone's
// camera app, in the Android app (App Links) or the browser. Decided with the user:
// - no signed-in online account here: explain how else to do it, and nothing else;
// - one account: straight to "Sign in on <device>?"; several: ask which account first.
// Then the same steps as Settings' Scan a sign-in QR code: scan (which device is asking),
// confirm, approve.

document.addEventListener('DOMContentLoaded', () => {
  const title = document.getElementById('approve-title');
  const text = document.getElementById('approve-text');
  const accountsEl = document.getElementById('approve-accounts');
  const error = document.getElementById('approve-error');
  const approveBtn = document.getElementById('approve-btn');
  const cancelBtn = document.getElementById('approve-cancel');
  const home = document.getElementById('approve-home');

  const qr = parseQrSignIn(window.location.href);
  // The codes are used once: keep them out of the history either way.
  history.replaceState(null, '', window.location.pathname);

  function finish(heading, message) {
    title.textContent = heading;
    text.textContent = message;
    accountsEl.hidden = true;
    approveBtn.hidden = true;
    cancelBtn.hidden = true;
    home.hidden = false;
  }

  function showError(err) {
    error.textContent = err && err.message ? err.message : 'Something went wrong. Try again in a minute.';
    error.hidden = false;
  }

  if (!qr) {
    finish('This link doesn\'t work', 'It\'s missing its code. Show a new QR code on the device you\'re signing in on and scan it again.');
    return;
  }

  const accounts = getProfiles().filter(p => isSignedIn(p) && p.account.status !== 'pending');
  if (!accounts.length) {
    finish('Sign in on another device', 'You aren\'t signed in to Watchlog here, so this can\'t sign the other device in. Scan the code with a phone that\'s signed in to your account (in Watchlog: Settings → Scan a sign-in QR code), or sign in on the other device with your email.');
    return;
  }

  async function check(profile) {
    accountsEl.hidden = true;
    error.hidden = true;
    title.textContent = 'Sign in on another device';
    text.textContent = 'Checking the code…';
    let request;
    try {
      request = await scanQrSignIn(profile, qr);
    } catch (err) {
      if (err && err.code === 'qr_expired') { finish('This code has expired', err.message); return; }
      text.textContent = '';
      showError(err);
      home.hidden = false;
      return;
    }
    title.textContent = `Sign in on ${request.deviceName}?`;
    text.textContent = `It will be signed in to ${profile.account.displayName} with everything in it. Only do this for a screen you're using yourself, not one someone sent you or asked you to scan.`;
    approveBtn.hidden = false;
    cancelBtn.hidden = false;
    approveBtn.onclick = async () => {
      approveBtn.disabled = true;
      cancelBtn.disabled = true;
      error.hidden = true;
      try {
        await approveQrSignIn(profile, qr);
        finish('Signed in', `${request.deviceName} is signed in to ${profile.account.displayName}. It shows up in Settings under Signed-in devices, where you can sign it out.`);
      } catch (err) {
        if (err && err.code === 'qr_expired') { finish('This code has expired', err.message); return; }
        showError(err);
        approveBtn.disabled = false;
        cancelBtn.disabled = false;
      }
    };
    cancelBtn.onclick = () => finish('Nothing was signed in', 'The other device stays signed out.');
  }

  if (accounts.length === 1) {
    check(accounts[0]);
    return;
  }
  title.textContent = 'Which account?';
  text.textContent = 'Choose the account to sign the other device in to.';
  accounts.forEach(profile => {
    const choice = document.createElement('button');
    choice.type = 'button';
    choice.className = 'approve-account';
    const name = document.createElement('span');
    name.className = 'approve-account__name';
    name.textContent = profile.account.displayName;
    choice.appendChild(name);
    if (profile.account.email) {
      const email = document.createElement('span');
      email.className = 'approve-account__meta';
      email.textContent = profile.account.email;
      choice.appendChild(email);
    }
    choice.addEventListener('click', () => check(profile));
    accountsEl.appendChild(choice);
  });
  accountsEl.hidden = false;
});
