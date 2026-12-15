import { checkArchiveImmutability } from '../scripts/fixtures/archive-immutability.mjs';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
try {
  await db.exec(await readFile('migrations/0010_archive.sql', 'utf8'));
  await checkArchiveImmutability(async (text, params) => (await db.query(text, params)).rows);
} finally {
  await db.close();
}
