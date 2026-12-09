// Send feedback (feedback.html): a bug report or a suggestion, sent to the server's
// POST /v1/feedback (server/src/routes/feedback.js). Anyone can send one, offline profiles too
// (decided with the user); it goes only to the owner, and bug reports are emailed to them. A bug
// report attaches a few facts about the app (FEEDBACK_DETAILS), listed on the page before
// sending; the library is never sent. The bot check runs first when the server has it on.

const FEEDBACK_KINDS = [
  { id: 'bug', label: 'Report a bug' },
  { id: 'idea', label: 'Suggest an idea' },
];

async function appVersionText() {
  if (isNativeApp()) {
    try {
      const plugin = window.Capacitor.registerPlugin('WatchlogBackground');
      return (await plugin.getAppInfo()).versionName;
    } catch (error) {
      return 'unknown';
    }
  }
  try {
    const response = await fetch('version.json', { cache: 'no-store' });
    const info = response.ok ? await response.json() : null;
    return (info && (info.versionName || info.commit)) || 'web preview';
  } catch (error) {
    return 'web preview';
  }
}

function platformText() {
  if (isNativeApp()) return 'Android app';
  const installed = window.matchMedia && window.matchMedia('(display-mode: standalone)').matches;
  return installed ? 'Web app (installed)' : 'Website';
}

// The page they came from, when it was one of the app's own.
function previousPage() {
  try {
    const ref = new URL(document.referrer);
    return ref.origin === window.location.origin ? ref.pathname + ref.search : null;
  } catch (error) {
    return null;
  }
}

async function feedbackDetails(profile) {
  return {
    version: await appVersionText(),
    platform: platformText(),
    browser: guessDeviceName(),
    page: previousPage() || '',
    profile: !profile ? 'none' : profile.account ? 'online account' : 'offline profile',
  };
}

function textArea({ label, placeholder = '', rows = 5, maxLength }) {
  const field = el('div', 'tt-field');
  const id = `fb-${label.replace(/\W+/g, '-').toLowerCase()}`;
  const top = el('div', 'tt-field__top');
  const labelEl = el('label', 'tt-field__label', label);
  labelEl.htmlFor = id;
  top.appendChild(labelEl);
  field.appendChild(top);
  const input = document.createElement('textarea');
  input.id = id;
  input.className = 'fb-textarea';
  input.rows = rows;
  input.placeholder = placeholder;
  if (maxLength) input.maxLength = maxLength;
  field.appendChild(input);
  const hint = el('span', 'tt-field__hint');
  hint.hidden = true;
  field.appendChild(hint);
  field.input = input;
  field.setError = message => {
    field.classList.toggle('tt-field--error', Boolean(message));
    hint.textContent = message || '';
    hint.hidden = !message;
  };
  return field;
}

function renderSent(root, kind, again) {
  root.replaceChildren();
  const box = el('div', 'fb-sent');
  box.appendChild(el('h2', null, 'Thank you'));
  box.appendChild(el('p', null, kind === 'bug'
    ? "Your report was sent. If you left an email, you may get a reply when it's looked at."
    : 'Your idea was sent. Every suggestion is read.'));
  const another = el('button', 'tt-btn tt-btn--secondary', 'Send another');
  another.type = 'button';
  another.addEventListener('click', again);
  box.appendChild(another);
  root.appendChild(box);
}

async function renderFeedbackForm(root, profile, kind = 'bug') {
  root.replaceChildren();
  const form = el('form', 'fb-form');
  form.noValidate = true;

  const seg = el('div', 'tt-seg fb-kind');
  seg.setAttribute('role', 'radiogroup');
  seg.setAttribute('aria-label', 'What are you sending?');
  FEEDBACK_KINDS.forEach(option => {
    const b = el('button', `tt-seg__item${option.id === kind ? ' tt-seg__item--on' : ''}`, option.label);
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', option.id === kind ? 'true' : 'false');
    b.addEventListener('click', () => { if (option.id !== kind) renderFeedbackForm(root, profile, option.id); });
    seg.appendChild(b);
  });
  form.appendChild(seg);

  const bug = kind === 'bug';
  const title = buildTextField({ label: bug ? 'Short summary (optional)' : 'Your idea in a few words (optional)', placeholder: bug ? 'e.g. Airing this week is empty' : 'e.g. A calendar of upcoming episodes', maxLength: 120 });
  form.appendChild(title);
  const message = textArea({ label: bug ? 'What happened?' : 'Describe your idea', placeholder: bug ? 'What you did, and what went wrong' : 'What would it do, and why would it help you?', maxLength: 3000 });
  form.appendChild(message);
  const expected = bug ? textArea({ label: 'What did you expect instead? (optional)', rows: 3, maxLength: 1000 }) : null;
  if (expected) form.appendChild(expected);
  const email = buildTextField({
    label: 'Your email (optional)', type: 'email', icon: 'mail', autocomplete: 'email',
    value: (profile && profile.account && profile.account.email) || '',
    helper: 'Only if you would like a reply. It is never shown to anyone.',
  });
  form.appendChild(email);

  let details = null;
  if (bug) {
    details = await feedbackDetails(profile);
    const box = el('details', 'fb-details');
    box.appendChild(el('summary', null, 'Also sent with your report'));
    const list = el('dl');
    [['App version', details.version], ['Where', details.platform], ['Device', details.browser], ['Page', details.page || 'not known'], ['Profile', details.profile]]
      .forEach(([k, v]) => { list.appendChild(el('dt', null, k)); list.appendChild(el('dd', null, v)); });
    box.appendChild(list);
    box.appendChild(el('p', null, 'Your library, lists and TMDB key are never sent.'));
    form.appendChild(box);
  }

  const botSlot = el('div', 'bot-check');
  botSlot.hidden = true;
  form.appendChild(botSlot);
  const error = el('p', 'fb-error');
  error.hidden = true;
  form.appendChild(error);
  const submit = el('button', 'tt-btn tt-btn--primary fb-submit', bug ? 'Send report' : 'Send idea');
  submit.type = 'submit';
  form.appendChild(submit);

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const text = message.input.value.trim();
    message.setError(text ? null : (bug ? 'Say what happened.' : 'Describe your idea.'));
    const address = email.input.value.trim();
    const emailOk = !address || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address);
    email.setError(emailOk ? null : "That doesn't look like an email address.");
    if (!text || !emailOk) return;
    error.hidden = true;
    submit.disabled = true;
    try {
      const turnstileToken = await passBotCheck(botSlot);
      const body = {
        kind,
        title: title.input.value.trim(),
        message: text,
        expected: expected ? expected.input.value.trim() : '',
        email: address,
        ...(details ? { details } : {}),
        ...(turnstileToken ? { turnstileToken } : {}),
      };
      const token = profile && isSignedIn(profile) ? profile.account.sessionToken : null;
      await serverRequest('POST', '/v1/feedback', { body, token });
      renderSent(root, kind, () => renderFeedbackForm(root, profile, kind));
      window.scrollTo(0, 0);
    } catch (err) {
      console.error('Sending feedback failed:', err);
      if (err.code === 'invalid_email') email.setError(err.message);
      else {
        error.textContent = err.message || 'Something went wrong. Try again.';
        error.hidden = false;
      }
    } finally {
      submit.disabled = false;
    }
  });
  root.appendChild(form);
}

document.addEventListener('DOMContentLoaded', async () => {
  const profile = await getCurrentUser();
  renderFeedbackForm(document.getElementById('feedback-root'), profile, new URLSearchParams(window.location.search).get('kind') === 'idea' ? 'idea' : 'bug');
});
