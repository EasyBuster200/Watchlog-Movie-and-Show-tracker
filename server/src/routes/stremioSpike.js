// THROWAWAY: the Stremio addon spike (build step 1 of the Stremio addon design). A Stremio
// addon that only records the `player` and `library` events Stremio sends it, so we can see
// which Stremio apps send them, and what they carry, before building the real addon.
//
// Only answers where the STREMIO_SPIKE var is "on" (wrangler.jsonc's previews block); it's
// never on in production. Anyone with a preview's address can use it, so the key in the path
// only keeps one person's tries apart from another's; it isn't a secret.
//
//   /v1/stremio-spike/<key>                 the page: how to install it, and the events so far
//   /v1/stremio-spike/<key>/manifest.json   what Stremio installs
//   /v1/stremio-spike/<key>/<anything>      recorded (player/..., library/..., and anything else)
//
// Events go to a table this file makes itself (no migration, so nothing is left behind when the
// spike is deleted), capped per key and overall.

import { route, json, ApiError } from '../router.js';

export const SPIKE_LIMITS = { perKey: 1000, total: 10000 };
const KEY_PATTERN = /^[A-Za-z0-9_-]{6,64}$/;
const tablesReady = new WeakSet();

function checkSpike(env, key) {
  if (env.STREMIO_SPIKE !== 'on' || !KEY_PATTERN.test(key)) {
    throw new ApiError(404, 'not_found', 'There is nothing at this address.');
  }
}

async function ensureTable(db) {
  if (tablesReady.has(db)) return;
  await db.prepare(`CREATE TABLE IF NOT EXISTS stremio_spike_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    spike_key TEXT NOT NULL,
    at TEXT NOT NULL,
    path TEXT NOT NULL,
    resource TEXT,
    type TEXT,
    item_id TEXT,
    action TEXT,
    current_time INTEGER,
    duration INTEGER,
    video_ids TEXT,
    extra TEXT,
    user_agent TEXT,
    origin TEXT
  )`).run();
  await db.prepare('CREATE INDEX IF NOT EXISTS stremio_spike_events_key ON stremio_spike_events (spike_key, id)').run();
  tablesReady.add(db);
}

export function spikeManifest(key) {
  return {
    id: 'com.watchlogtracker.stremio-spike',
    version: '0.0.1',
    name: 'Watchlog spike',
    description: 'A test addon: it only records the player and library events Stremio sends, to see which Stremio apps send them.',
    // No idPrefixes, so it hears about everything, not only IMDb (tt) titles.
    resources: ['player', 'library'],
    types: ['movie', 'series'],
    catalogs: [],
    behaviorHints: { configurable: false },
    // Not part of the protocol; just to tell installs apart in the logs.
    spikeKey: key,
  };
}

// '/player/movie/tt0111161/action=stop&currentTime=1&duration=2.json' (already URL-decoded by the
// router) -> its parts. Anything that doesn't look like resource/type/id/extra keeps only `path`.
export function parseEventPath(rest) {
  const parts = rest.replace(/\.json$/, '').split('/');
  const [resource, type, itemId, extraText] = parts;
  const extra = new URLSearchParams(extraText || '');
  const number = name => (extra.has(name) && Number.isFinite(Number(extra.get(name))) ? Math.round(Number(extra.get(name))) : null);
  const videoIds = extra.getAll('videoId').flatMap(v => v.split(',')).filter(Boolean);
  return {
    resource: resource || null,
    type: type || null,
    itemId: itemId || null,
    action: extra.get('action'),
    currentTime: number('currentTime'),
    duration: number('duration'),
    videoIds,
    extra: extraText || null,
  };
}

async function recordEvent(request, env, key, rest) {
  await ensureTable(env.DB);
  const event = parseEventPath(rest);
  const at = new Date().toISOString();
  const userAgent = (request.headers.get('User-Agent') || '').slice(0, 300);
  const origin = (request.headers.get('Origin') || '').slice(0, 200);
  console.log('Stremio spike', JSON.stringify({ key, at, path: rest, ...event, userAgent, origin }));
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO stremio_spike_events
      (spike_key, at, path, resource, type, item_id, action, current_time, duration, video_ids, extra, user_agent, origin)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(
      key, at, rest.slice(0, 2000), event.resource, event.type, event.itemId, event.action,
      event.currentTime, event.duration, event.videoIds.length ? event.videoIds.join(',').slice(0, 8000) : null,
      event.extra ? event.extra.slice(0, 8000) : null, userAgent || null, origin || null),
    env.DB.prepare(`DELETE FROM stremio_spike_events WHERE spike_key = ? AND id <= (
      SELECT id FROM stremio_spike_events WHERE spike_key = ? ORDER BY id DESC LIMIT 1 OFFSET ?)`).bind(key, key, SPIKE_LIMITS.perKey),
    env.DB.prepare(`DELETE FROM stremio_spike_events WHERE id <= (
      SELECT id FROM stremio_spike_events ORDER BY id DESC LIMIT 1 OFFSET ?)`).bind(SPIKE_LIMITS.total),
  ]);
  return event;
}

async function listEvents(env, key, limit = 300) {
  await ensureTable(env.DB);
  const { results } = await env.DB.prepare('SELECT * FROM stremio_spike_events WHERE spike_key = ? ORDER BY id DESC LIMIT ?').bind(key, limit).all();
  return results;
}

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function clock(ms) {
  if (ms == null) return '';
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  return `${h ? `${h}:` : ''}${String(m).padStart(h ? 2 : 1, '0')}:${String(s).padStart(2, '0')}`;
}

function position(row) {
  if (row.current_time == null) return '';
  const pct = row.duration ? ` (${Math.round((row.current_time / row.duration) * 100)}%)` : '';
  return `${clock(row.current_time)} / ${clock(row.duration)}${pct}`;
}

function spikePage(origin, key, rows) {
  const manifestUrl = `${origin}/v1/stremio-spike/${key}/manifest.json`;
  const stremioLink = `stremio://${manifestUrl.replace(/^https?:\/\//, '')}`;
  const webLink = `https://web.stremio.com/#/addons?addon=${encodeURIComponent(manifestUrl)}`;
  const body = rows.length ? rows.map(row => `<tr>
    <td class="t" data-at="${escapeHtml(row.at)}">${escapeHtml(row.at)}</td>
    <td>${escapeHtml(row.resource)}</td>
    <td><b>${escapeHtml(row.action)}</b></td>
    <td>${escapeHtml(row.type)}</td>
    <td>${escapeHtml(row.item_id)}</td>
    <td>${escapeHtml(position(row))}</td>
    <td class="w">${escapeHtml(row.video_ids)}</td>
    <td class="w small">${escapeHtml(row.user_agent)}${row.origin ? `<br>Origin: ${escapeHtml(row.origin)}` : ''}</td>
  </tr>`).join('') : '<tr><td colspan="8">Nothing yet. Install the addon, then play something in Stremio.</td></tr>';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="15"><title>Watchlog Stremio spike</title>
<style>
  body { font: 15px/1.45 system-ui, sans-serif; margin: 24px; color: #1d1d1f; background: #fafafa; }
  h1 { font-size: 22px; margin: 0 0 4px; } p { margin: 8px 0; max-width: 760px; }
  .links a { display: inline-block; margin: 4px 8px 4px 0; padding: 8px 14px; border-radius: 8px; background: #6b2238; color: #fff; text-decoration: none; }
  input { width: 100%; max-width: 760px; padding: 8px; font: 13px monospace; }
  table { border-collapse: collapse; margin-top: 16px; width: 100%; background: #fff; }
  th, td { border-bottom: 1px solid #e3e3e3; padding: 6px 8px; text-align: left; vertical-align: top; font-size: 13px; }
  th { background: #f0f0f0; } .w { word-break: break-all; max-width: 280px; } .small { color: #666; font-size: 12px; } .t { white-space: nowrap; }
</style></head><body>
<h1>Watchlog Stremio spike</h1>
<p>A test addon that only records what Stremio tells it. Install it, play things, and the events show up below (this page refreshes every 15 seconds).</p>
<div class="links"><a href="${escapeHtml(stremioLink)}">Install in the Stremio app</a><a href="${escapeHtml(webLink)}" target="_blank" rel="noopener">Install in Stremio Web</a></div>
<p>Or paste this address into Stremio's addon search:</p>
<input readonly value="${escapeHtml(manifestUrl)}" onclick="this.select()">
<table><thead><tr><th>When</th><th>Kind</th><th>Action</th><th>Type</th><th>Title id</th><th>Position</th><th>Video ids</th><th>Sent by</th></tr></thead>
<tbody>${body}</tbody></table>
<script>for (const td of document.querySelectorAll('td.t')) td.textContent = new Date(td.dataset.at).toLocaleString();</script>
</body></html>`;
}

function html(text) {
  return new Response(text, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}

route('GET', '/stremio-spike/:key', async ({ request, env, params }) => {
  checkSpike(env, params.key);
  return html(spikePage(new URL(request.url).origin, params.key, await listEvents(env, params.key)));
});

route('GET', '/stremio-spike/:key/events.json', async ({ env, params }) => {
  checkSpike(env, params.key);
  return json({ events: await listEvents(env, params.key) });
});

route('GET', '/stremio-spike/:key/manifest.json', async ({ request, env, params }) => {
  checkSpike(env, params.key);
  await recordEvent(request, env, params.key, 'manifest.json');
  return json(spikeManifest(params.key));
});

route('GET', '/stremio-spike/:key/*', async ({ request, env, params }) => {
  checkSpike(env, params.key);
  const event = await recordEvent(request, env, params.key, params.path);
  if (event.resource === 'player' || event.resource === 'library') return json({});
  return json({ error: 'not_found', message: 'This test addon only records events.' }, 404);
});
