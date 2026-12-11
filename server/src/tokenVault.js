// Saved TMDB tokens (an online account that has to use its own; routes/tmdbToken.js), and the
// codes of invites made for a person (routes/admin.js, so the owner can show an unused one again;
// the invite id is the additional data) are encrypted with AES-GCM under the
// TOKEN_ENCRYPTION_KEY Worker secret: 32 random bytes in
// base64, a different value for production and previews, never in the repo. So a copy of the
// database (the R2 backups, Time Travel, an export) holds no usable tokens. The account id is
// the additional data, so a value moved to another account doesn't decrypt.
//
// Stored as "v1:<iv base64>:<ciphertext base64>". Losing or changing the secret only means
// people type their token again.

import { ApiError } from './router.js';

const PREFIX = 'v1';

function toBase64(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function fromBase64(text) {
  const s = atob(text);
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i += 1) bytes[i] = s.charCodeAt(i);
  return bytes;
}

export function tokenVaultConfigured(env) {
  return Boolean(env.TOKEN_ENCRYPTION_KEY);
}

async function vaultKey(env) {
  let raw;
  try {
    raw = fromBase64(String(env.TOKEN_ENCRYPTION_KEY || '').trim());
  } catch (error) {
    raw = null;
  }
  if (!raw || raw.length !== 32) {
    if (env.TOKEN_ENCRYPTION_KEY) console.error('TOKEN_ENCRYPTION_KEY must be 32 bytes in base64');
    throw new ApiError(503, 'token_storage_unavailable', "This server isn't set up to store this safely yet (the TOKEN_ENCRYPTION_KEY secret is missing). Ask the owner of this Watchlog.");
  }
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function encryptToken(env, accountId, token) {
  const key = await vaultKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(accountId) }, key, new TextEncoder().encode(token),
  ));
  return `${PREFIX}:${toBase64(iv)}:${toBase64(data)}`;
}

// The token, or null when it can't be read (another secret, or not ours).
export async function decryptToken(env, accountId, stored) {
  if (!stored) return null;
  const key = await vaultKey(env);
  const [prefix, iv, data] = String(stored).split(':');
  if (prefix !== PREFIX || !iv || !data) return null;
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64(iv), additionalData: new TextEncoder().encode(accountId) }, key, fromBase64(data),
    );
    return new TextDecoder().decode(plain);
  } catch (error) {
    return null;
  }
}
