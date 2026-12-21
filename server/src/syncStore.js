// Writing an account's sync records (sync_records, migration 0003), shared by POST /v1/sync
// (routes/sync.js) and anything the server marks itself (the Stremio addon, routes/stremio.js),
// so both follow the same rules: each stored change gets the next number in the account's
// sequence, and a change only replaces a record when it's newer.

// `changes`: [{ kind, key, data: JSON text or null, deleted: 0 | 1, updatedAt: ISO time }].
export async function storeSyncChanges(env, accountId, changes) {
  if (!changes.length) return;
  // Reserve seq numbers base+1 .. base+n for these changes, atomically.
  const bumped = await env.DB.prepare('UPDATE accounts SET sync_seq = sync_seq + ? WHERE id = ? RETURNING sync_seq')
    .bind(changes.length, accountId).first();
  const base = bumped.sync_seq - changes.length;
  await env.DB.batch(changes.map((c, i) => env.DB.prepare(
    `INSERT INTO sync_records (account_id, kind, record_key, data, deleted, updated_at, seq)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (account_id, kind, record_key) DO UPDATE SET
       data = excluded.data, deleted = excluded.deleted, updated_at = excluded.updated_at, seq = excluded.seq
     WHERE excluded.updated_at > sync_records.updated_at`
  ).bind(accountId, c.kind, c.key, c.data, c.deleted, c.updatedAt, base + i + 1)));
}

// The stored record (data parsed), or null when there's none or it was deleted.
export async function liveSyncRecord(env, accountId, kind, key) {
  const row = await env.DB.prepare(
    'SELECT data FROM sync_records WHERE account_id = ? AND kind = ? AND record_key = ? AND deleted = 0'
  ).bind(accountId, kind, key).first();
  return row ? JSON.parse(row.data) : null;
}
