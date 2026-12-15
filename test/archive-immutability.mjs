import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
try {
  await db.exec(await readFile('migrations/0010_archive.sql', 'utf8'));
  const insert = (id, at) => db.query(`
    INSERT INTO archive_entries (entry_id, kind, object_id, at, value)
    VALUES ($1, 'settings', 'global', $2, '{"value":"original"}')
  `, [id, at]);
  await insert('first', '2026-01-01');
  await assert.rejects(db.exec("UPDATE archive_entries SET value = '{}'"), /append-only/i);
  await assert.rejects(db.exec('DELETE FROM archive_entries'), /append-only/i);
  await assert.rejects(insert('first', '2026-01-02'), { code: '23505' });
  await assert.rejects(insert('second', '2026-01-01'), { code: '23505' });
  await insert('second', '2026-01-02');
  const result = await db.query('SELECT entry_id, value FROM archive_entries ORDER BY at DESC');
  assert.deepEqual(result.rows.map(row => row.entry_id), ['second', 'first']);
  assert.deepEqual(result.rows[1].value, { value: 'original' });
  console.log('Archive triggers, uniqueness and append order passed');
} finally {
  await db.close();
}
