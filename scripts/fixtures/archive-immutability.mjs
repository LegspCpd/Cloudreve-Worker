import assert from 'node:assert/strict';

// Run against both the embedded engine and the optional native PostgreSQL server.
export async function checkArchiveImmutability(query) {
  const insert = (id, at) => query(`
    INSERT INTO archive_entries (entry_id, kind, object_id, at, value)
    VALUES ($1, 'settings', 'global', $2, '{"value":"original"}')
  `, [id, at]);
  await insert('first', '2026-01-01');
  await assert.rejects(query("UPDATE archive_entries SET value = '{}'"), /append-only/i);
  await assert.rejects(query('DELETE FROM archive_entries'), /append-only/i);
  await assert.rejects(insert('first', '2026-01-02'), { code: '23505' });
  await assert.rejects(insert('second', '2026-01-01'), { code: '23505' });
  await insert('second', '2026-01-02');
  const rows = await query('SELECT entry_id, value FROM archive_entries ORDER BY at DESC');
  assert.deepEqual(rows.map(row => row.entry_id), ['second', 'first']);
  assert.deepEqual(rows[1].value, { value: 'original' });
  console.log('Archive triggers, uniqueness and append order passed');
}
