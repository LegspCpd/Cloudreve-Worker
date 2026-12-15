// Native integration check. Run in a fresh local database using the same
// Postgres client as the Worker. REQUIRE_PG=1 makes missing PostgreSQL fatal.
import { readFile } from 'node:fs/promises';
import { checkArchiveImmutability } from './fixtures/archive-immutability.mjs';
import { withLocalDatabase } from './fixtures/local-postgres.mjs';

const migrations = [
  '0001_init.sql', '0002_admin_content.sql', '0003_dav_passkey.sql',
  '0004_node_settings.sql', '0005_payment.sql', '0006_audit_log.sql',
  '0007_paid_share.sql', '0008_oidc.sql', '0009_group_storage_policies.sql',
  '0010_archive.sql',
];

await withLocalDatabase(async db => {
  for (const file of migrations) {
    const sql = await readFile(new URL('../migrations/' + file, import.meta.url), 'utf8');
    await db.unsafe(sql).simple();
  }
  await checkArchiveImmutability(async (sql, params) => db.unsafe(sql, params));
});
