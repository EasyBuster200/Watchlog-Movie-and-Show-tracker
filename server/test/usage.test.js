// The admin page's Usage section (usage.js, errors.js, GET /v1/admin/usage, DELETE /v1/admin/errors).

import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { getUsage, classifyR2Operations, cloudflareUsage, FREE_LIMITS } from '../src/usage.js';
import { recordError, recentErrors, ERROR_LOG_KEEP } from '../src/errors.js';
import { createEnv, createCtx, ORIGIN, signupEmail } from './helpers.js';

async function api(env, method, path, { body, token, ip = '203.0.113.200' } = {}) {
  const headers = { 'CF-Connecting-IP': ip };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const ctx = createCtx();
  const response = await worker.fetch(new Request(ORIGIN + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env, ctx);
  await Promise.all(ctx.waits);
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

// Cloudflare's API, faked: /accounts and the GraphQL endpoint; every request is kept.
function fakeCloudflare({ graphql } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init, body: init.body ? JSON.parse(init.body) : null });
    if (String(url).endsWith('/accounts')) return Response.json({ success: true, result: [{ id: 'acct-1' }] });
    if (String(url).endsWith('/graphql')) return Response.json(graphql || {
      data: { viewer: { accounts: [{
        workers: [{ sum: { requests: 1234, errors: 5, subrequests: 40 }, quantiles: { cpuTimeP50: 1.5, cpuTimeP99: 7.9 } }],
        d1: [{ sum: { readQueries: 300, writeQueries: 20, rowsRead: 45000, rowsWritten: 900 } }],
        r2: [
          { sum: { requests: 3 }, dimensions: { actionType: 'PutObject' } },
          { sum: { requests: 2 }, dimensions: { actionType: 'ListObjects' } },
          { sum: { requests: 7 }, dimensions: { actionType: 'GetObject' } },
          { sum: { requests: 4 }, dimensions: { actionType: 'DeleteObject' } },
        ],
      }] } },
    });
    return new Response('nope', { status: 404 });
  };
  return { fetchImpl, calls };
}

test('R2 operations are sorted into Class A, Class B and free', () => {
  assert.deepEqual(classifyR2Operations([
    { sum: { requests: 3 }, dimensions: { actionType: 'PutObject' } },
    { sum: { requests: 1 }, dimensions: { actionType: 'HeadObject' } },
    { sum: { requests: 2 }, dimensions: { actionType: 'AbortMultipartUpload' } },
  ]), { classA: 3, classB: 1, free: 2 });
});

test('without a token: sizes and the app counters, and a note saying what to add', async () => {
  const env = createEnv();
  await env.BACKUPS.put('d1/watchlog-1.sql', 'x'.repeat(1000));
  await env.BACKUPS.put('d1/watchlog-2.sql', 'y'.repeat(500));
  const now = new Date('2026-11-30T12:00:00Z');
  const window = Math.floor(now.getTime() / 1000 / 86400) * 86400;
  env.DB.sqlite.prepare("INSERT INTO rate_limits (key, window_start, count) VALUES ('tmdb:all', ?, 321), ('email:all', ?, 4)").run(window, window);
  const usage = await getUsage(env, { now, fresh: true, tmdbDailyCap: 40000, emailsPerDay: 90 });
  assert.match(usage.cloudflare.problem, /USAGE_API_TOKEN/);
  assert.deepEqual(usage.storage.backups, { bytes: 1500, objects: 2 });
  assert.deepEqual(usage.app, { tmdbToday: 321, tmdbDailyCap: 40000, emailsToday: 4, emailsPerDay: 90 });
  assert.equal(usage.limits.workersRequestsPerDay, FREE_LIMITS.workersRequestsPerDay);
});

test("with a token: one GraphQL request for today's and this month's numbers", async () => {
  const env = createEnv({ USAGE_API_TOKEN: 'usage-token', BACKUP_DATABASE_ID: 'db-1' });
  const { fetchImpl, calls } = fakeCloudflare();
  const now = new Date('2026-11-30T12:34:56Z');
  const cf = await cloudflareUsage(env, { now, fetchImpl });
  assert.deepEqual(cf.workers, { requestsToday: 1234, errorsToday: 5, subrequestsToday: 40, cpuP50: 1.5, cpuP99: 7.9 });
  assert.deepEqual(cf.d1, { rowsReadToday: 45000, rowsWrittenToday: 900, readQueriesToday: 300, writeQueriesToday: 20 });
  assert.deepEqual(cf.r2, { classA: 5, classB: 7, free: 4 });
  const graphql = calls.find(c => c.url.endsWith('/graphql'));
  assert.equal(graphql.init.headers.Authorization, 'Bearer usage-token');
  assert.deepEqual(graphql.body.variables, {
    accountTag: 'acct-1', script: 'watchlog', databaseId: 'db-1', bucket: 'watchlog-backups',
    dayStart: '2026-11-30T00:00:00Z', now: '2026-11-30T12:34:56.000Z', monthStart: '2026-11-01T00:00:00Z', today: '2026-11-30',
  });
  assert.equal(calls.filter(c => c.url.endsWith('/graphql')).length, 1);

  const refused = await cloudflareUsage(env, { now, fetchImpl: fakeCloudflare({ graphql: { data: null, errors: [{ message: 'not authorized for that account' }] } }).fetchImpl });
  assert.equal(refused.problem, 'not authorized for that account');
});

test('the usage is cached for 10 minutes unless asked fresh', async () => {
  const env = createEnv({ USAGE_API_TOKEN: 'usage-token', USAGE_ACCOUNT_ID: 'acct-9' });
  const { fetchImpl, calls } = fakeCloudflare();
  const now = new Date('2026-11-30T12:00:00Z');
  await getUsage(env, { now, fetchImpl, fresh: true });
  await getUsage(env, { now: new Date(now.getTime() + 5 * 60000), fetchImpl });
  assert.equal(calls.length, 1, 'cached, and USAGE_ACCOUNT_ID skips the account lookup');
  await getUsage(env, { now: new Date(now.getTime() + 11 * 60000), fetchImpl });
  assert.equal(calls.length, 2);
});

test('the error log keeps the newest errors, newest first', async () => {
  const env = createEnv();
  for (let i = 0; i < ERROR_LOG_KEEP + 5; i++) await recordError(env, 'backup', new Error(`failure ${i}`));
  const count = env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM error_log').get().n;
  assert.equal(count, ERROR_LOG_KEEP);
  const recent = await recentErrors(env, 3);
  assert.deepEqual(recent.map(e => e.message), [`failure ${ERROR_LOG_KEEP + 4}`, `failure ${ERROR_LOG_KEEP + 3}`, `failure ${ERROR_LOG_KEEP + 2}`]);
  await recordError(env, 'email', 'x'.repeat(2000));
  assert.equal((await recentErrors(env, 1))[0].message.length, 500);
});

test('GET /v1/admin/usage is for the admin, with the recent errors; DELETE /v1/admin/errors clears them', async () => {
  const env = createEnv();
  const owner = (await api(env, 'POST', '/v1/accounts', { body: { displayName: 'Owner', deviceName: 'Laptop', ...(await signupEmail(env)) } })).body;
  env.ADMIN_ACCOUNT_IDS = owner.account.id;
  const rui = (await api(env, 'POST', '/v1/accounts', { body: { displayName: 'Rui', deviceName: 'Phone', ...(await signupEmail(env)) }, ip: '203.0.113.201' })).body;
  await recordError(env, 'GET /v1/sync', new Error('D1 was busy'));

  assert.equal((await api(env, 'GET', '/v1/admin/usage', { token: rui.token })).status, 403);
  const usage = await api(env, 'GET', '/v1/admin/usage?fresh=1', { token: owner.token });
  assert.equal(usage.status, 200);
  assert.deepEqual(usage.body.errors.map(e => [e.source, e.message]), [['GET /v1/sync', 'D1 was busy']]);
  assert.ok(usage.body.limits && usage.body.storage && usage.body.app);
  assert.equal(usage.body.app.emailsPerDay, 100);

  assert.equal((await api(env, 'DELETE', '/v1/admin/errors', { token: owner.token })).status, 204);
  assert.deepEqual((await api(env, 'GET', '/v1/admin/usage', { token: owner.token })).body.errors, []);
});
