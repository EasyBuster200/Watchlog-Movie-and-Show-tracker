// An online account's own TMDB token (decided with the user). The owner chooses, when approving
// someone or later from the admin page (routes/admin.js), whether they may use the owner's token
// through the proxy (accounts.tmdb_mode 'shared') or have to add their own ('own'). Their own
// token is saved to the account, encrypted (tokenVault.js), so it's typed on one device and the
// others fetch it: sync replies carry { tmdb: { mode, tokenSetAt } }, and a device whose copy is
// older asks for it here. The app then calls TMDB directly with it (public/scripts/localApi.js).
//
//   GET /v1/account/tmdb-token   -> { mode, token, setAt }   token null when none is saved
//   PUT /v1/account/tmdb-token   { token } -> { setAt }      only for 'own' accounts
//
// The app checks a new token with TMDB before sending it (profiles.js's validateTmdbApiKey);
// this only checks its shape, so the server makes no outside request.

import { route, json, readJson, ApiError } from '../router.js';
import { requireAuth, rateLimit, nowIso } from '../auth.js';
import { encryptToken, decryptToken } from '../tokenVault.js';

export const TMDB_TOKEN_LIMIT = [20, 3600]; // saves per account per hour
const TOKEN_SHAPE = /^[A-Za-z0-9._-]{20,2000}$/;

route('GET', '/account/tmdb-token', async ({ request, env }) => {
  const { account } = await requireAuth(request, env);
  const row = await env.DB.prepare('SELECT tmdb_token_enc AS enc, tmdb_token_set_at AS setAt FROM accounts WHERE id = ?').bind(account.id).first();
  if (account.tmdbMode !== 'own' || !row || !row.enc) return json({ mode: account.tmdbMode, token: null, setAt: null });
  const token = await decryptToken(env, account.id, row.enc);
  return json({ mode: account.tmdbMode, token, setAt: token ? row.setAt : null });
});

route('PUT', '/account/tmdb-token', async ({ request, env }) => {
  const { account } = await requireAuth(request, env);
  if (account.tmdbMode !== 'own') {
    throw new ApiError(403, 'own_token_not_needed', "Your account uses this Watchlog's TMDB token, so it doesn't need one of its own.");
  }
  await rateLimit(env, `tmdb-token:account:${account.id}`, ...TMDB_TOKEN_LIMIT);
  const body = await readJson(request);
  const token = typeof body.token === 'string' ? body.token.trim() : '';
  if (!TOKEN_SHAPE.test(token)) throw new ApiError(400, 'invalid_token', "That doesn't look like a TMDB API Read Access Token.");
  const setAt = nowIso();
  await env.DB.prepare('UPDATE accounts SET tmdb_token_enc = ?, tmdb_token_set_at = ? WHERE id = ?')
    .bind(await encryptToken(env, account.id, token), setAt, account.id).run();
  return json({ setAt });
});
