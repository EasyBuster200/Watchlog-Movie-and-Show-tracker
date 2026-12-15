// THROWAWAY: the Stremio addon spike (routes/stremioSpike.js), which only records the events
// Stremio sends. Deleted with the spike.

import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { parseEventPath, SPIKE_LIMITS } from '../src/routes/stremioSpike.js';
import { createEnv, createCtx, ORIGIN } from './helpers.js';

async function get(env, path, headers = {}) {
  const ctx = createCtx();
  const response = await worker.fetch(new Request(ORIGIN + path, { headers }), env, ctx);
  await Promise.all(ctx.waits);
  return response;
}

test('the spike is off unless STREMIO_SPIKE is "on"', async () => {
  const env = createEnv();
  assert.equal((await get(env, '/v1/stremio-spike/try-one/manifest.json')).status, 404);
  assert.equal((await get(env, '/v1/stremio-spike/try-one')).status, 404);
});

test('manifest declares the player and library events', async () => {
  const env = createEnv({ STREMIO_SPIKE: 'on' });
  const response = await get(env, '/v1/stremio-spike/try-one/manifest.json', { Origin: 'https://web.stremio.com' });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
  const manifest = await response.json();
  assert.deepEqual(manifest.resources, ['player', 'library']);
  assert.deepEqual(manifest.catalogs, []);
});

test('a too-short key is refused', async () => {
  const env = createEnv({ STREMIO_SPIKE: 'on' });
  assert.equal((await get(env, '/v1/stremio-spike/ab/manifest.json')).status, 404);
});

test('player and library events are recorded, any origin allowed', async () => {
  const env = createEnv({ STREMIO_SPIKE: 'on' });
  const stop = await get(env, '/v1/stremio-spike/try-one/player/series/tt0903747%3A2%3A5/action=stop&currentTime=2700000&duration=2880000.json', {
    Origin: 'https://web.stremio.com', 'User-Agent': 'StremioTest/1',
  });
  assert.equal(stop.status, 200);
  assert.equal(stop.headers.get('Access-Control-Allow-Origin'), '*');
  await get(env, '/v1/stremio-spike/try-one/library/series/tt0903747/action=watched&videoId=tt0903747:2:1,tt0903747:2:2.json');
  await get(env, '/v1/stremio-spike/someone-else/player/movie/tt0111161/action=start&currentTime=0&duration=8520000.json');

  const { events } = await (await get(env, '/v1/stremio-spike/try-one/events.json')).json();
  assert.equal(events.length, 2);
  const [library, player] = events;
  assert.equal(library.resource, 'library');
  assert.equal(library.action, 'watched');
  assert.equal(library.video_ids, 'tt0903747:2:1,tt0903747:2:2');
  assert.equal(player.item_id, 'tt0903747:2:5');
  assert.equal(player.action, 'stop');
  assert.equal(player.current_time, 2700000);
  assert.equal(player.duration, 2880000);
  assert.equal(player.user_agent, 'StremioTest/1');
  assert.equal(player.origin, 'https://web.stremio.com');

  const page = await get(env, '/v1/stremio-spike/try-one');
  assert.match(page.headers.get('Content-Type'), /text\/html/);
  const text = await page.text();
  assert.match(text, /45:00 \/ 48:00 \(94%\)/);
  assert.match(text, /stremio:\/\/watchlog\.example\.workers\.dev\/v1\/stremio-spike\/try-one\/manifest\.json/);
});

test('other requests are recorded too, and answered 404', async () => {
  const env = createEnv({ STREMIO_SPIKE: 'on' });
  assert.equal((await get(env, '/v1/stremio-spike/try-one/meta/movie/tt0111161.json')).status, 404);
  const { events } = await (await get(env, '/v1/stremio-spike/try-one/events.json')).json();
  assert.equal(events[0].resource, 'meta');
});

test('events are capped per key', async () => {
  const env = createEnv({ STREMIO_SPIKE: 'on' });
  const saved = SPIKE_LIMITS.perKey;
  SPIKE_LIMITS.perKey = 3;
  try {
    for (let i = 0; i < 5; i++) await get(env, `/v1/stremio-spike/try-one/player/movie/tt0111161/action=pause&currentTime=${i}&duration=10.json`);
  } finally {
    SPIKE_LIMITS.perKey = saved;
  }
  const { events } = await (await get(env, '/v1/stremio-spike/try-one/events.json')).json();
  assert.deepEqual(events.map(e => e.current_time), [4, 3, 2]);
});

test('parseEventPath reads the extra arguments', () => {
  assert.deepEqual(parseEventPath('library/movie/tt0111161/action=libraryAdd.json'), {
    resource: 'library', type: 'movie', itemId: 'tt0111161', action: 'libraryAdd',
    currentTime: null, duration: null, videoIds: [], extra: 'action=libraryAdd',
  });
});
