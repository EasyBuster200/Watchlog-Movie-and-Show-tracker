// The Android app's "Update available" check (appUpdate.js): version parsing, the release-notes
// excerpt, checks against GitHub on every app open (else once a day), Later snoozing, staying off
// on the web, and downloading and installing the update (the native side is faked).
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('./harness');

const DAY_MS = 24 * 60 * 60 * 1000;
const NOTES = [
  'A redesign of Settings, and tidier sign-in screens.',
  '',
  "## What's new in the app",
  '',
  '- **Settings.** Rows follow the [new design](https://example.com):',
  '  - actions have `small buttons`;',
  '',
  '## How to update',
  '',
  'Download Watchlog.apk below.',
  '',
  '🤖 Generated with [Claude Code](https://claude.com/claude-code)',
].join('\n');

// A stand-in for GitHub's releases list (newest first) that counts its calls. `tag` is the newest;
// `older` adds earlier releases as [tag, body].
function github(tag, { status = 200, body = NOTES, older = [] } = {}) {
  const calls = [];
  const fetchImpl = async url => {
    calls.push(url);
    if (status !== 200) return new Response('{}', { status });
    const list = [[tag, body], ...older].map(([t, b]) => ({ tag_name: t, html_url: `https://github.com/x/releases/tag/${t}`, body: b }));
    return new Response(JSON.stringify(list), { status: 200 });
  };
  return { fetchImpl, calls };
}

const LABELLED = [
  'Importance: important',
  '',
  '## New features',
  '- **Continue watching** opens the [next episode](https://example.com)',
  '- Smoother loading',
  '',
  '## Fixes',
  '- Stats load faster',
  '',
  '## More about this release',
  '- A long explanation the pop-up skips',
  '',
  '## How to update',
  '- Download Watchlog.apk',
].join('\n');
const notesWith = importance => `Importance: ${importance}\n\n## Fixes\n- A fix\n`;
const check = async (app, args = '{ fetchImpl: __gh, now: __now }') => JSON.parse(JSON.stringify(await app.run(`checkForAppUpdate(${args})`)));

test('versions compare as 2.<commit count>', async () => {
  const app = createApp();
  assert.deepEqual(await app.call('parseAppVersion', 'v2.98'), [2, 98]);
  assert.equal(await app.call('parseAppVersion', 'nightly'), null);
  assert.equal(await app.call('isNewerVersion', 'v2.98', '2.97'), true);
  assert.equal(await app.call('isNewerVersion', 'v2.100', '2.99'), true);
  assert.equal(await app.call('isNewerVersion', 'v2.97', '2.97'), false);
  assert.equal(await app.call('isNewerVersion', 'v2.90', '2.97'), false);
  assert.equal(await app.call('isNewerVersion', 'v3.1', '2.97'), true);
  assert.equal(await app.call('isNewerVersion', 'garbage', '2.97'), false);
});

test('the notes excerpt is plain text and stops at "How to update"', async () => {
  const app = createApp();
  const lines = await app.call('releaseNotesExcerpt', NOTES);
  assert.deepEqual(lines, [
    'A redesign of Settings, and tidier sign-in screens.',
    'Settings. Rows follow the new design:',
    'actions have small buttons;',
  ]);
});

test('a newer release is reported once the app is out of date', async () => {
  const app = createApp({ native: true, appVersion: '2.97' });
  const gh = github('v2.98');
  app.context.__gh = gh.fetchImpl;
  const result = JSON.parse(JSON.stringify(await app.run('checkForAppUpdate({ fetchImpl: __gh })')));
  assert.equal(result.status, 'available');
  assert.equal(result.installed, '2.97');
  assert.equal(result.release.tag, 'v2.98');
  assert.equal(result.release.url, 'https://github.com/x/releases/tag/v2.98');
  assert.equal(result.release.notes[0], 'A redesign of Settings, and tidier sign-in screens.');
  assert.equal(gh.calls.length, 1);
});

test('the same version, or an older one, is up to date', async () => {
  for (const tag of ['v2.97', 'v2.91']) {
    const app = createApp({ native: true, appVersion: '2.97' });
    app.context.__gh = github(tag).fetchImpl;
    const result = JSON.parse(JSON.stringify(await app.run('checkForAppUpdate({ fetchImpl: __gh })')));
    assert.equal(result.status, 'up-to-date', tag);
  }
});

test('GitHub is asked at most once a day; the answer is reused in between', async () => {
  const app = createApp({ native: true, appVersion: '2.97' });
  const gh = github('v2.98');
  app.context.__gh = gh.fetchImpl;
  const now = Date.parse('2026-12-01T10:00:00Z');
  app.context.__now = now;
  await app.run('checkForAppUpdate({ fetchImpl: __gh, now: __now })');
  app.context.__now = now + 3 * 60 * 60 * 1000;
  const again = JSON.parse(JSON.stringify(await app.run('checkForAppUpdate({ fetchImpl: __gh, now: __now })')));
  assert.equal(again.status, 'available');
  assert.equal(gh.calls.length, 1);
  app.context.__now = now + DAY_MS;
  await app.run('checkForAppUpdate({ fetchImpl: __gh, now: __now })');
  assert.equal(gh.calls.length, 2);
});

test('every time the app is opened GitHub is asked again; pages in between reuse the answer', async () => {
  const app = createApp({ native: true, appVersion: '2.97' });
  const gh = github('v2.97');
  app.context.__gh = gh.fetchImpl;
  const now = Date.parse('2026-12-01T10:00:00Z');
  app.context.__now = now;
  assert.equal(JSON.parse(JSON.stringify(await app.run('checkForAppUpdate({ fetchImpl: __gh, now: __now, opened: true })'))).status, 'up-to-date');
  // Another page a few minutes later: not an open, so no new request.
  app.context.__now = now + 5 * 60 * 1000;
  await app.run('checkForAppUpdate({ fetchImpl: __gh, now: __now })');
  assert.equal(gh.calls.length, 1);
  // Opened again an hour later, after a release came out: asked again, and it's found.
  const newer = github('v2.98');
  app.context.__gh = newer.fetchImpl;
  app.context.__now = now + 60 * 60 * 1000;
  assert.equal(JSON.parse(JSON.stringify(await app.run('checkForAppUpdate({ fetchImpl: __gh, now: __now, opened: true })'))).status, 'available');
  // Opened again within a minute (switching apps back and forth): the answer is reused.
  app.context.__now = now + 60 * 60 * 1000 + 30 * 1000;
  await app.run('checkForAppUpdate({ fetchImpl: __gh, now: __now, opened: true })');
  assert.equal(newer.calls.length, 1);
});

test('after Later it stays quiet for a day, even when opened, then asks again', async () => {
  const app = createApp({ native: true, appVersion: '2.97' });
  app.context.__gh = github('v2.98').fetchImpl;
  const now = Date.parse('2026-12-01T10:00:00Z');
  app.run(`localStorage.setItem(UPDATE_STATE_KEY, JSON.stringify({ snoozedUntil: ${now + DAY_MS} }))`);
  app.context.__now = now + 60 * 60 * 1000;
  let result = JSON.parse(JSON.stringify(await app.run('checkForAppUpdate({ fetchImpl: __gh, now: __now, opened: true })')));
  assert.equal(result.status, 'snoozed');
  app.context.__now = now + DAY_MS + 1;
  result = JSON.parse(JSON.stringify(await app.run('checkForAppUpdate({ fetchImpl: __gh, now: __now })')));
  assert.equal(result.status, 'available');
});

test('a failed check is not remembered, so the next page load tries again', async () => {
  const app = createApp({ native: true, appVersion: '2.97' });
  const down = github('v2.98', { status: 503 });
  app.context.__gh = down.fetchImpl;
  const result = JSON.parse(JSON.stringify(await app.run('checkForAppUpdate({ fetchImpl: __gh })')));
  assert.equal(result.status, 'error');
  const up = github('v2.98');
  app.context.__gh = up.fetchImpl;
  const next = JSON.parse(JSON.stringify(await app.run('checkForAppUpdate({ fetchImpl: __gh })')));
  assert.equal(next.status, 'available');
  assert.equal(up.calls.length, 1);
});

test('the web app never checks', async () => {
  const app = createApp();
  const gh = github('v2.98');
  app.context.__gh = gh.fetchImpl;
  const result = JSON.parse(JSON.stringify(await app.run('checkForAppUpdate({ fetchImpl: __gh })')));
  assert.equal(result.status, 'not-native');
  assert.equal(gh.calls.length, 0);
});

const SHA = 'ab'.repeat(32);
const APK_URL = 'https://github.com/x/releases/download/v2.98/Watchlog.apk';
const RELEASE = { tag: 'v2.98', url: 'https://github.com/x', notes: [], apk: { url: APK_URL, sha256: SHA } };

async function install(app, release = RELEASE, options = '{}') {
  app.context.__release = release;
  return app.run(`installAppUpdate(__release, ${options})`);
}

test("the release's APK address and checksum are kept with the answer", async () => {
  const app = createApp();
  const asset = { name: 'Watchlog.apk', browser_download_url: APK_URL, digest: `sha256:${SHA}` };
  const apk = async release => JSON.parse(JSON.stringify(await app.call('releaseApk', release)));
  assert.deepEqual(await apk({ assets: [{ name: 'notes.txt', browser_download_url: 'x' }, asset] }), { url: APK_URL, sha256: SHA });
  assert.deepEqual(await apk({ assets: [{ ...asset, digest: null }] }), { url: APK_URL, sha256: '' });
  assert.equal(await apk({ assets: [] }), null);
  assert.equal(await apk({}), null);
});

test('an answer saved by an older app version, without the APK, is asked for again', async () => {
  const app = createApp({ native: true, appVersion: '2.97' });
  const gh = github('v2.98');
  app.context.__gh = gh.fetchImpl;
  const now = Date.parse('2026-12-01T10:00:00Z');
  app.context.__now = now;
  app.run(`localStorage.setItem(UPDATE_STATE_KEY, JSON.stringify({ checkedAt: ${now - 1000}, latest: { tag: 'v2.98', url: 'x', notes: [] } }))`);
  await app.run('checkForAppUpdate({ fetchImpl: __gh, now: __now })');
  assert.equal(gh.calls.length, 1);
  // A release without an APK is remembered as such, not asked for on every page.
  await app.run('checkForAppUpdate({ fetchImpl: __gh, now: __now })');
  assert.equal(gh.calls.length, 1);
});

test('updating downloads the APK, reports progress and opens the installer', async () => {
  const app = createApp({ native: true });
  const { update } = app.background.state;
  app.context.__progress = [];
  assert.equal(await install(app, RELEASE, '{ onProgress: (r, t) => __progress.push([r, t]) }'), 'installing');
  assert.deepEqual(update.calls, [['download', { url: APK_URL, sha256: SHA, version: '2.98' }], ['install']]);
  assert.deepEqual(JSON.parse(JSON.stringify(app.context.__progress)), [[1, 2], [2, 2]]);
  assert.equal(update.listeners.size, 0);
});

test('without permission to install apps nothing is downloaded', async () => {
  const app = createApp({ native: true });
  app.background.state.update.allowed = false;
  assert.equal(await install(app), 'needs-permission');
  assert.deepEqual(app.background.state.update.calls, []);
});

test('a failed download, no installer, an old Android or no APK falls back to the release page', async () => {
  for (const change of [{ failWith: 'failed' }, { installFails: true }, { supported: false }]) {
    const app = createApp({ native: true });
    Object.assign(app.background.state.update, change);
    assert.equal(await install(app), 'failed', JSON.stringify(change));
    assert.equal(app.background.state.update.listeners.size, 0);
  }
  assert.equal(await install(createApp({ native: true }), { ...RELEASE, apk: null }), 'failed');
});

test('a cancelled download never opens the installer', async () => {
  const stopped = createApp({ native: true });
  stopped.background.state.update.failWith = 'cancelled';
  assert.equal(await install(stopped), 'cancelled');
  // Cancel tapped just as the download finished.
  const late = createApp({ native: true });
  late.context.__stop = false;
  assert.equal(await install(late, RELEASE, '{ onProgress: () => { __stop = true; }, isCancelled: () => __stop }'), 'cancelled');
  assert.deepEqual(late.background.state.update.calls.map(c => c[0]), ['download']);
});

test('release notes: the Importance line and the New features / Fixes lists', async () => {
  const app = createApp();
  assert.equal(await app.call('releaseImportance', LABELLED), 'important');
  assert.equal(await app.call('releaseImportance', NOTES), 'optional', 'no line: optional');
  assert.equal(await app.call('releaseImportance', '**Importance:** Required'), 'required');
  assert.equal(await app.call('releaseImportance', 'Importance: urgent'), 'optional', 'unknown labels are ignored');
  assert.equal(await app.call('releaseImportance', '## How to update\nImportance: required'), 'optional', 'only before How to update');
  assert.deepEqual(JSON.parse(JSON.stringify(await app.call('releaseSummary', LABELLED))), {
    features: ['Continue watching opens the next episode', 'Smoother loading'],
    fixes: ['Stats load faster'],
  });
  assert.deepEqual(JSON.parse(JSON.stringify(await app.call('releaseSummary', NOTES))), { features: [], fixes: [] });
});

test('the offer carries the label and the lists', async () => {
  const app = createApp({ native: true, appVersion: '2.97' });
  app.context.__gh = github('v2.98', { body: LABELLED }).fetchImpl;
  app.context.__now = Date.parse('2026-12-01T10:00:00Z');
  const result = await check(app);
  assert.equal(result.status, 'available');
  assert.equal(result.importance, 'important');
  assert.deepEqual(result.release.summary.fixes, ['Stats load faster']);
});

test('skipping versions, the strongest label of every missing release counts', async () => {
  const app = createApp({ native: true, appVersion: '2.97' });
  app.context.__gh = github('v2.100', { body: notesWith('optional'), older: [['v2.99', notesWith('required')], ['v2.98', notesWith('important')], ['v2.97', notesWith('required')]] }).fetchImpl;
  app.context.__now = Date.parse('2026-12-01T10:00:00Z');
  const result = await check(app);
  assert.equal(result.importance, 'required', 'v2.99 was required');
  assert.equal(result.release.tag, 'v2.100', 'the newest is offered');
  // Already past the required one: only the newer ones count (v2.97 is installed, so it doesn't).
  const later = createApp({ native: true, appVersion: '2.99' });
  later.context.__gh = app.context.__gh;
  later.context.__now = app.context.__now;
  assert.equal((await check(later)).importance, 'optional');
});

test('Later: an optional update waits for a newer version, a recommended or important one a day', async () => {
  const now = Date.parse('2026-12-01T10:00:00Z');
  // Optional: quiet until v2.99 comes out, however long that takes.
  const app = createApp({ native: true, appVersion: '2.97' });
  app.context.__gh = github('v2.98', { body: notesWith('optional') }).fetchImpl;
  app.context.__now = now;
  app.run("writeUpdateState({ snoozedTag: 'v2.98' })");
  assert.equal((await check(app)).status, 'snoozed');
  app.context.__now = now + 10 * DAY_MS;
  assert.equal((await check(app, '{ fetchImpl: __gh, now: __now, opened: true }')).status, 'snoozed');
  app.context.__gh = github('v2.99', { body: notesWith('optional') }).fetchImpl;
  assert.equal((await check(app, '{ fetchImpl: __gh, now: __now, opened: true, force: false }')).status, 'snoozed', 'the answer is reused within a minute');
  app.context.__now = now + 11 * DAY_MS;
  assert.equal((await check(app, '{ fetchImpl: __gh, now: __now, opened: true }')).status, 'available', 'a newer version is asked about');

  for (const importance of ['recommended', 'important']) {
    const other = createApp({ native: true, appVersion: '2.97' });
    other.context.__gh = github('v2.98', { body: notesWith(importance) }).fetchImpl;
    other.context.__now = now;
    other.run(`writeUpdateState({ snoozedTag: 'v2.98', snoozedUntil: ${now + DAY_MS} })`);
    assert.equal((await check(other)).status, 'snoozed', importance);
    other.context.__now = now + DAY_MS + 1;
    assert.equal((await check(other)).status, 'available', `${importance}: back a day later, despite the tag`);
  }
});

test('a required update ignores Later, and waits while the phone is offline', async () => {
  const now = Date.parse('2026-12-01T10:00:00Z');
  const app = createApp({ native: true, appVersion: '2.97' });
  app.context.__gh = github('v2.98', { body: notesWith('required') }).fetchImpl;
  app.context.__now = now;
  app.run(`writeUpdateState({ snoozedTag: 'v2.98', snoozedUntil: ${now + DAY_MS} })`);
  const result = await check(app);
  assert.equal(result.status, 'available');
  assert.equal(result.importance, 'required');
  assert.equal(await app.call('knownRequiredUpdate', '2.97'), true, 'known on the next page, so it shows at once');
  assert.equal(await app.call('knownRequiredUpdate', '2.98'), false);

  app.context.navigator = { onLine: false };
  assert.equal(JSON.parse(JSON.stringify(await app.run('runAppUpdateCheck()'))).status, 'offline');
  app.context.navigator = { onLine: true };
  assert.equal(JSON.parse(JSON.stringify(await app.run('runAppUpdateCheck()'))).status, 'available');
});

test("when GitHub can't be reached, a kept answer still counts", async () => {
  const now = Date.parse('2026-12-01T10:00:00Z');
  const app = createApp({ native: true, appVersion: '2.97' });
  app.context.__gh = github('v2.98', { body: notesWith('required') }).fetchImpl;
  app.context.__now = now;
  await check(app);
  app.context.__gh = github('v2.98', { status: 503 }).fetchImpl;
  app.context.__now = now + 2 * DAY_MS;
  const result = await check(app);
  assert.equal(result.status, 'available');
  assert.equal(result.importance, 'required');
});
