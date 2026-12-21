// @usernames (routes/friends.js, migration 0011): 3-20 of a-z 0-9 _ . (lower case), starting with
// a letter or number, unique. Required for every account since Phase 4 (decided with the user):
// picked at sign-up (POST /accounts), and accounts made before must pick one before using the app.
// GET /v1/usernames/:name (routes/accounts.js) answers whether one is free, for checking as you type.

import { ApiError } from './router.js';

export const USERNAME_PATTERN = /^[a-z0-9][a-z0-9_.]{2,19}$/;
export const RESERVED_USERNAMES = new Set(['admin', 'administrator', 'watchlog', 'support', 'help', 'owner', 'root', 'system', 'moderator', 'staff', 'official', 'me', 'you', 'null', 'undefined']);

// "@Duarte.C " -> "duarte.c"; null when it can't be a username.
export function normalizeUsername(input) {
  if (typeof input !== 'string') return null;
  const name = input.trim().replace(/^@/, '').toLowerCase();
  return USERNAME_PATTERN.test(name) ? name : null;
}

export const INVALID_USERNAME = () => new ApiError(400, 'invalid_username', 'Use 3 to 20 letters, numbers, dots or underscores, starting with a letter or number.');
export const USERNAME_TAKEN = () => new ApiError(409, 'username_taken', 'That username is taken. Try another.');

// { username, available, reason }: reason 'invalid', 'reserved' or 'taken' when it isn't.
// `exceptAccountId`: an account's own username counts as free for it.
export async function usernameAvailability(env, input, { exceptAccountId = null } = {}) {
  const username = normalizeUsername(input);
  if (!username) return { username: null, available: false, reason: 'invalid' };
  if (RESERVED_USERNAMES.has(username)) return { username, available: false, reason: 'reserved' };
  const row = await env.DB.prepare('SELECT id FROM accounts WHERE username = ?').bind(username).first();
  if (row && row.id !== exceptAccountId) return { username, available: false, reason: 'taken' };
  return { username, available: true, reason: null };
}
