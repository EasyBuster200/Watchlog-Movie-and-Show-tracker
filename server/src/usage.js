// Usage for the admin page (GET /v1/admin/usage): what the free plan allows and how much of it
// Watchlog uses, so the owner needn't open the Cloudflare dashboard.
//
// - From Cloudflare's GraphQL Analytics API, in ONE request (secret USAGE_API_TOKEN, a token with
//   Account · Account Analytics · Read): the Worker's requests, errors, subrequests and CPU time
//   today; D1's rows read and written today; R2's Class A and Class B operations this month.
//   Cloudflare's own figures, a few minutes behind and partly sampled (not the bill).
// - Without any token: the database's size (D1 reports it with every query, meta.size_after),
//   the backups' size (listing the R2 bucket), and the app's own daily counters (TMDB proxy
//   requests, emails) from rate_limits.
//
// Days are UTC (Cloudflare's free limits reset at 00:00 UTC). The result is cached for
// USAGE_CACHE_MS per database; the admin page's Refresh asks again.

const GRAPHQL_URL = 'https://api.cloudflare.com/client/v4/graphql';
const API_BASE = 'https://api.cloudflare.com/client/v4';
export const USAGE_CACHE_MS = 10 * 60 * 1000;
const DAY = 24 * 60 * 60;

// The free plan (developers.cloudflare.com, pricing and limits pages, checked 2026-11-30).
export const FREE_LIMITS = {
  workersRequestsPerDay: 100000,
  workersCpuMsPerInvocation: 10,
  d1RowsReadPerDay: 5000000,
  d1RowsWrittenPerDay: 100000,
  d1DatabaseBytes: 500 * 1024 * 1024,
  r2StorageBytes: 10 * 1024 * 1024 * 1024,
  r2ClassAPerMonth: 1000000,
  r2ClassBPerMonth: 10000000,
};

// R2's operation classes (r2/pricing). Deletes and aborted uploads are free.
const R2_CLASS_A = new Set([
  'ListBuckets', 'PutBucket', 'ListObjects', 'PutObject', 'CopyObject', 'CompleteMultipartUpload',
  'CreateMultipartUpload', 'LifecycleStorageTierTransition', 'ListMultipartUploads', 'UploadPart',
  'UploadPartCopy', 'ListParts', 'PutBucketEncryption', 'PutBucketCors', 'PutBucketLifecycleConfiguration',
]);
const R2_CLASS_B = new Set([
  'HeadBucket', 'HeadObject', 'GetObject', 'UsageSummary', 'GetBucketEncryption', 'GetBucketLocation',
  'GetBucketCors', 'GetBucketLifecycleConfiguration',
]);

export function classifyR2Operations(groups) {
  const out = { classA: 0, classB: 0, free: 0 };
  (groups || []).forEach(g => {
    const action = g.dimensions && g.dimensions.actionType;
    const n = (g.sum && g.sum.requests) || 0;
    if (R2_CLASS_A.has(action)) out.classA += n;
    else if (R2_CLASS_B.has(action)) out.classB += n;
    else out.free += n;
  });
  return out;
}

const USAGE_QUERY = `query WatchlogUsage($accountTag: string!, $script: string!, $databaseId: string!, $bucket: string!, $dayStart: Time!, $now: Time!, $monthStart: Time!, $today: Date!) {
  viewer {
    accounts(filter: { accountTag: $accountTag }) {
      workers: workersInvocationsAdaptive(limit: 10, filter: { scriptName: $script, datetime_geq: $dayStart, datetime_leq: $now }) {
        sum { requests errors subrequests }
        quantiles { cpuTimeP50 cpuTimeP99 }
      }
      d1: d1AnalyticsAdaptiveGroups(limit: 10, filter: { databaseId: $databaseId, date_geq: $today, date_leq: $today }) {
        sum { readQueries writeQueries rowsRead rowsWritten }
      }
      r2: r2OperationsAdaptiveGroups(limit: 100, filter: { bucketName: $bucket, datetime_geq: $monthStart, datetime_leq: $now }) {
        sum { requests }
        dimensions { actionType }
      }
    }
  }
}`;

export function usageConfigured(env) {
  return Boolean(env.USAGE_API_TOKEN);
}

let accountIdCache = null;

async function accountId(env, fetchImpl) {
  const configured = env.USAGE_ACCOUNT_ID || env.BACKUP_ACCOUNT_ID;
  if (configured) return configured;
  if (accountIdCache) return accountIdCache;
  const response = await fetchImpl(`${API_BASE}/accounts`, { headers: { Authorization: `Bearer ${env.USAGE_API_TOKEN}` } });
  const data = await response.json().catch(() => null);
  const accounts = data && Array.isArray(data.result) ? data.result : [];
  if (accounts.length !== 1) throw new Error(`The usage token sees ${accounts.length} accounts; set USAGE_ACCOUNT_ID`);
  accountIdCache = accounts[0].id;
  return accountIdCache;
}

const sumOf = (groups, field) => (groups || []).reduce((total, g) => total + ((g.sum && g.sum[field]) || 0), 0);

// Cloudflare's numbers, or { problem } saying why there are none.
export async function cloudflareUsage(env, { now = new Date(), fetchImpl = fetch } = {}) {
  if (!usageConfigured(env)) return { problem: 'Add the USAGE_API_TOKEN secret (Account Analytics: Read) to see Cloudflare\'s numbers.' };
  try {
    const day = now.toISOString().slice(0, 10);
    const variables = {
      accountTag: await accountId(env, fetchImpl),
      script: env.WORKER_NAME || 'watchlog',
      databaseId: env.BACKUP_DATABASE_ID || '',
      bucket: env.BACKUP_BUCKET_NAME || 'watchlog-backups',
      dayStart: `${day}T00:00:00Z`,
      now: now.toISOString(),
      monthStart: `${day.slice(0, 7)}-01T00:00:00Z`,
      today: day,
    };
    const response = await fetchImpl(GRAPHQL_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.USAGE_API_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: USAGE_QUERY, variables }),
    });
    const data = await response.json().catch(() => null);
    const account = data && data.data && data.data.viewer && data.data.viewer.accounts && data.data.viewer.accounts[0];
    const problems = ((data && data.errors) || []).map(e => e.message).filter(Boolean);
    if (!account) return { problem: problems[0] || `Cloudflare answered ${response.status}.` };
    const workers = account.workers || [];
    const quantiles = workers[0] && workers[0].quantiles;
    return {
      workers: {
        requestsToday: sumOf(workers, 'requests'),
        errorsToday: sumOf(workers, 'errors'),
        subrequestsToday: sumOf(workers, 'subrequests'),
        cpuP50: quantiles ? quantiles.cpuTimeP50 : null,
        cpuP99: quantiles ? quantiles.cpuTimeP99 : null,
      },
      d1: variables.databaseId ? {
        rowsReadToday: sumOf(account.d1, 'rowsRead'),
        rowsWrittenToday: sumOf(account.d1, 'rowsWritten'),
        readQueriesToday: sumOf(account.d1, 'readQueries'),
        writeQueriesToday: sumOf(account.d1, 'writeQueries'),
      } : null,
      r2: classifyR2Operations(account.r2),
      problem: problems.length ? problems.join(' ') : null,
    };
  } catch (error) {
    return { problem: `Couldn't ask Cloudflare: ${error && error.message ? error.message : error}` };
  }
}

// The database's size in bytes, as D1 reports it after any query (null where it doesn't, as in
// tests and wrangler dev's local database).
async function databaseBytes(env) {
  try {
    const result = await env.DB.prepare('SELECT 1').run();
    const size = result && result.meta && (result.meta.size_after ?? result.meta.sizeAfter);
    return typeof size === 'number' ? size : null;
  } catch (error) {
    return null;
  }
}

async function backupStorage(env) {
  if (!env.BACKUPS) return null;
  let bytes = 0;
  let objects = 0;
  let cursor;
  do {
    const page = await env.BACKUPS.list({ cursor });
    page.objects.forEach(o => { bytes += o.size || 0; objects += 1; });
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return { bytes, objects };
}

async function dailyCounter(env, key, now) {
  const windowStart = Math.floor(now.getTime() / 1000 / DAY) * DAY;
  const row = await env.DB.prepare('SELECT count FROM rate_limits WHERE key = ? AND window_start = ?').bind(key, windowStart).first();
  return row ? row.count : 0;
}

const cache = new WeakMap(); // database binding -> { at, usage }

export async function getUsage(env, { fresh = false, now = new Date(), fetchImpl = fetch, tmdbDailyCap, emailsPerDay } = {}) {
  const cached = cache.get(env.DB);
  if (!fresh && cached && now.getTime() - cached.at < USAGE_CACHE_MS) return cached.usage;
  const [cloudflare, dbBytes, backups, tmdbToday, emailsToday] = await Promise.all([
    cloudflareUsage(env, { now, fetchImpl }),
    databaseBytes(env),
    backupStorage(env).catch(() => null),
    dailyCounter(env, 'tmdb:all', now),
    dailyCounter(env, 'email:all', now),
  ]);
  const usage = {
    fetchedAt: now.toISOString(),
    limits: FREE_LIMITS,
    cloudflare,
    storage: { databaseBytes: dbBytes, backups },
    app: { tmdbToday, tmdbDailyCap: tmdbDailyCap || null, emailsToday, emailsPerDay: emailsPerDay || null },
  };
  cache.set(env.DB, { at: now.getTime(), usage });
  return usage;
}
