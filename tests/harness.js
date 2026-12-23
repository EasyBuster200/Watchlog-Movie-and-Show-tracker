// Loads the app's real browser scripts (standardItem.js, localDb.js, profiles.js, localApi.js)
// into an isolated Node `vm` context that stands in for one browser page: fake-indexeddb for
// IndexedDB, an in-memory localStorage, and a fake TMDB server in place of the network. Tests
// then drive it exactly like the app does - `fetch('/api/...')` against the shimmed fetch - so
// they cover the real route handlers, not a re-implementation of them.
//
// Every createApp() call is a fresh page load: new IndexedDB, new localStorage, and fresh
// module-level state (localApi.js's recommendation pool cache, in-flight request map, etc).

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { IDBFactory, IDBKeyRange } = require('fake-indexeddb');
// The browser's `crypto` (Web Crypto). Only a global from Node 19 on, so take it from node:crypto
// to keep the tests running on Node 18 (CI runs them there).
const { webcrypto: crypto } = require('node:crypto');

const SCRIPTS_DIR = path.join(__dirname, '..', 'public', 'scripts');
const PAGE_SCRIPTS = [
  'standardItem.js', 'localDb.js', 'localApi.js', 'profiles.js', 'serverApi.js', 'sync.js', 'backup.js', 'autoBackup.js', 'notifications.js', 'appUpdate.js', 'watchTimeline.js', 'airingGroups.js',
];
const TMDB_ORIGIN = 'https://api.themoviedb.org';

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

// `tmdb` maps a TMDB path (no /3 prefix, no query string - e.g. '/movie/550') to either a JSON
// body, a number (an error status), or a function (path, url, callIndex, headers) returning
// either (or throwing, to simulate a network failure). Unmapped paths 404. Every request is
// recorded in `tmdbCalls` (path + query string).
//
// `native: true` makes the page behave like the Android app: Capacitor.isNativePlatform() is
// true and fake Filesystem/LocalNotifications plugins are installed (see createFakeFilesystem
// and createFakeLocalNotifications below - returned as `filesystem`/`notifications`).
// `server` stands in for the Watchlog server (server/, the /v1/ API): a function
// (method, path, { body, headers, url }) returning { status, body, headers } (or `text` for a
// body that isn't JSON), or throwing to
// simulate no network. Every request is recorded in `serverRequests`.
function createApp({ tmdb = {}, server = null, withProfile = true, native = false, filesystemOptions, notificationOptions, appVersion = '2.97' } = {}) {
  const storage = new Map();
  const localStorage = {
    getItem: key => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: key => storage.delete(key),
  };

  const tmdbCalls = [];
  const tmdbRequests = [];
  const callCounts = new Map();

  const serverRequests = [];

  async function serverFetch(url, init = {}) {
    const headers = init.headers || {};
    const body = init.body ? JSON.parse(init.body) : undefined;
    const method = (init.method || 'GET').toUpperCase();
    serverRequests.push({ method, url: url.toString(), path: url.pathname, body, headers });
    if (!server) throw new TypeError('Failed to fetch');
    const reply = await server(method, url.pathname, { body, headers, url });
    const status = reply.status || 200;
    if (status === 204) return new Response(null, { status });
    const text = reply.text !== undefined ? reply.text : reply.body === undefined ? '' : JSON.stringify(reply.body);
    return new Response(text, {
      status, headers: { 'Content-Type': 'application/json', ...(reply.headers || {}) },
    });
  }

  async function networkFetch(input, init) {
    const url = new URL(String(input));
    if (url.pathname.startsWith('/v1/')) return serverFetch(url, init);
    if (url.origin !== TMDB_ORIGIN) throw new Error(`Unexpected network request to ${url}`);
    const tmdbPath = url.pathname.replace(/^\/3/, '');
    tmdbCalls.push(tmdbPath + url.search);
    tmdbRequests.push({ url: url.toString(), headers: (init && init.headers) || {} });

    const callIndex = callCounts.get(tmdbPath) || 0;
    callCounts.set(tmdbPath, callIndex + 1);

    let entry = tmdb[tmdbPath];
    if (typeof entry === 'function') entry = entry(tmdbPath, url, callIndex, (init && init.headers) || {});
    if (entry === undefined) return jsonResponse({ status_message: 'not found' }, 404);
    if (typeof entry === 'number') return jsonResponse({ status_message: 'error' }, entry);
    // Deep-copy so a route mutating a response (stripAdultItems does) can't leak into the fixture.
    return jsonResponse(structuredClone(entry));
  }

  const context = {
    console,
    URL,
    URLSearchParams,
    Response,
    AbortController,
    setTimeout,
    clearTimeout,
    structuredClone,
    crypto,
    indexedDB: new IDBFactory(),
    IDBKeyRange,
    localStorage,
    location: { origin: 'http://localhost' },
    fetch: networkFetch,
  };
  context.window = context;

  const filesystem = createFakeFilesystem(filesystemOptions);
  const notifications = createFakeLocalNotifications(notificationOptions);
  const background = createFakeBackgroundPlugin({ appVersion });
  if (native) {
    context.Capacitor = { isNativePlatform: () => true };
    context.capacitorFilesystem = filesystem.plugin;
    context.capacitorLocalNotifications = notifications.plugin;
    // The app's own native plugin (WatchlogBackgroundPlugin.java), reached the way
    // notifications.js does it: capacitorExports.registerPlugin('WatchlogBackground').
    context.capacitorExports = {
      registerPlugin: name => (name === 'WatchlogBackground' ? background.plugin : null),
    };
  }

  vm.createContext(context);

  PAGE_SCRIPTS.forEach(file => {
    const code = fs.readFileSync(path.join(SCRIPTS_DIR, file), 'utf8');
    vm.runInContext(code, context, { filename: file });
  });

  const run = code => vm.runInContext(code, context);

  if (withProfile) {
    run("setActiveProfileId(createProfile({ displayName: 'Test', tmdbApiKey: 'test-key' }).id)");
  }

  async function api(method, apiPath, body) {
    const init = { method };
    if (body !== undefined) init.body = JSON.stringify(body);
    const response = await context.fetch(apiPath, init);
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  }

  // Writes a row straight into the active profile's IndexedDB, bypassing the routes - for
  // setting up state the routes can't produce directly (e.g. a watchedAt in the past).
  function put(storeName, row) {
    context.__putArgs = { storeName, row };
    return run('getDb().then(db => dbPut(db, __putArgs.storeName, __putArgs.row))');
  }

  function getAll(storeName) {
    context.__storeName = storeName;
    return run('getDb().then(db => dbGetAll(db, __storeName))');
  }

  function resetTmdbCalls() {
    tmdbCalls.length = 0;
  }

  // Calls a page-level function by name inside the context and returns its (awaited) result,
  // JSON round-tripped so assertions see plain outer-realm values.
  async function call(fnName, ...args) {
    context.__callArgs = args;
    const result = await run(`${fnName}(...__callArgs)`);
    return result === undefined ? undefined : JSON.parse(JSON.stringify(result));
  }

  return {
    context, run, api, call, put, getAll, tmdbCalls, tmdbRequests, resetTmdbCalls, filesystem, notifications, background, serverRequests,
  };
}

// In-memory stand-in for @capacitor/filesystem (only what backup.js/autoBackup.js use).
// `undeletable` paths reject deletes like Android does for files another install created;
// `failWrites` makes every write reject.
// `foreign` paths already exist but belong to another install: writing or deleting them fails,
// like Android's FILE_NOTCREATED for a file a previous install of the app created.
function createFakeFilesystem({ undeletable = [], failWrites = false, foreign = [] } = {}) {
  const files = new Map();
  const state = { undeletable: new Set([...undeletable, ...foreign]), failWrites, foreign: new Set(foreign) };
  const key = (directory, path) => `${directory}:${path}`;
  const plugin = {
    Directory: { Documents: 'DOCUMENTS', Cache: 'CACHE' },
    Encoding: { UTF8: 'utf8' },
    Filesystem: {
      async writeFile({ path, data, directory }) {
        if (state.failWrites) throw new Error('Disk full');
        if (state.foreign.has(path)) throw new Error('FILE_NOTCREATED');
        files.set(key(directory, path), data);
        return { uri: `file:///${directory}/${path}` };
      },
      async deleteFile({ path, directory }) {
        if (state.undeletable.has(path)) throw new Error('Unable to delete file');
        if (!files.delete(key(directory, path))) throw new Error('File does not exist');
      },
    },
  };
  foreign.forEach(path => files.set(key('DOCUMENTS', path), '{}'));
  return {
    plugin,
    state,
    // Paths currently in public Documents, sorted.
    documents: () => [...files.keys()].filter(k => k.startsWith('DOCUMENTS:')).map(k => k.slice('DOCUMENTS:'.length)).sort(),
    read: path => files.get(key('DOCUMENTS', path)),
    add: (path, data = '{}') => files.set(key('DOCUMENTS', path), data),
  };
}

// Records what notifications.js tells the native daily background check (configure calls).
// getAppInfo reports `appVersion` as the installed version (appUpdate.js). The update methods
// record their calls in state.update.calls; state.update decides what they answer.
function createFakeBackgroundPlugin({ appVersion = '2.97' } = {}) {
  const state = {
    configs: [],
    appVersion,
    update: { supported: true, allowed: true, failWith: null, installFails: false, progress: [[1, 2], [2, 2]], calls: [], listeners: new Set() },
  };
  const { update } = state;
  return {
    state,
    last: () => JSON.parse(JSON.stringify(state.configs[state.configs.length - 1] || null)),
    plugin: {
      async configure(options) { state.configs.push(options); },
      async getAppInfo() { return { versionName: state.appVersion }; },
      async getUpdateSupport() { return { supported: update.supported, allowed: update.allowed }; },
      async openInstallSettings() { update.calls.push(['settings']); },
      async addListener(event, fn) {
        update.listeners.add(fn);
        return { remove() { update.listeners.delete(fn); } };
      },
      async downloadUpdate(options) {
        update.calls.push(['download', JSON.parse(JSON.stringify(options))]);
        update.progress.forEach(([received, total]) => update.listeners.forEach(fn => fn({ received, total })));
        if (update.failWith) throw Object.assign(new Error('download'), { code: update.failWith });
      },
      async cancelUpdate() { update.calls.push(['cancel']); },
      async installUpdate() {
        update.calls.push(['install']);
        if (update.installFails) throw new Error('no installer');
      },
    },
  };
}

// In-memory stand-in for @capacitor/local-notifications. `permission` is what checkPermissions
// reports; requestPermissions grants unless `denyRequest`.
function createFakeLocalNotifications({ permission = 'granted', denyRequest = false } = {}) {
  const state = { permission, pending: [], requests: 0, listeners: {} };
  const plugin = {
    LocalNotifications: {
      async checkPermissions() { return { display: state.permission }; },
      async requestPermissions() {
        state.requests += 1;
        state.permission = denyRequest ? 'denied' : 'granted';
        return { display: state.permission };
      },
      async schedule({ notifications }) {
        notifications.forEach(n => {
          state.pending = state.pending.filter(p => p.id !== n.id);
          state.pending.push(n);
        });
        return { notifications: notifications.map(n => ({ id: n.id })) };
      },
      async getPending() { return { notifications: state.pending.map(n => ({ id: n.id })) }; },
      async cancel({ notifications }) {
        const ids = new Set(notifications.map(n => n.id));
        state.pending = state.pending.filter(p => !ids.has(p.id));
      },
      async addListener(event, fn) { state.listeners[event] = fn; return { remove() {} }; },
    },
  };
  return { plugin, state };
}

function daysFromNow(days) {
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

function dateOnly(isoString) {
  return isoString.slice(0, 10);
}

module.exports = { createApp, daysFromNow, dateOnly };
