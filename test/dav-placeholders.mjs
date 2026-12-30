// A DAV LOCK creates an empty file. Cleanup must never purge a subsequent PUT.
import assert from 'node:assert/strict';
import { test, beforeEach, after } from 'node:test';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { build } from 'esbuild';
import { makeSql } from '../scripts/fixtures/pglite-sql.mjs';

const outfile = '.tmpbuild/dav-placeholders.mjs';
await build({ stdin: { resolveDir: process.cwd(), contents: `
  export * from './src/db/repo';
  export * from './src/lib/davLocks';
  export { FileSystemService } from './src/services/fs';
` }, outfile, bundle: true, platform: 'node', format: 'esm', packages: 'external',
  loader: { '.sql': 'text' }, alias: { 'cloudflare:sockets': './src/esa/socket-stub.ts' } });
const { FileRepo, ShareRepo, EntityRepo, MetadataRepo, DirectLinkRepo, FileSystemService,
  acquireDavLock, releaseDavLock, staleDavPlaceholders } = await import(pathToFileURL(outfile));
const db = new PGlite();
after(() => db.close());
const sql = makeSql(db);
for (const name of ['0001_init', '0003_dav_passkey', '0017_entity_encryption', '0018_key_values', '0026_audit_v4b']) {
  await db.exec(await readFile('migrations/' + name + '.sql', 'utf8'));
}
await db.exec(`
  INSERT INTO groups(id,name) VALUES (1,'g');
  INSERT INTO storage_policies(id,name,type) VALUES (1,'test','s3');
  INSERT INTO users(id,email,nick,group_users) VALUES (1,'owner@example.invalid','owner',1);
`);
const files = new FileRepo(sql);
const deletes = [];
const fs = new FileSystemService({
  sql, files, entities: new EntityRepo(sql), shares: new ShareRepo(sql),
  metadata: new MetadataRepo(sql), directLinks: new DirectLinkRepo(sql),
  policies: { byIds: async () => [{ id: 1 }] }, settings: { fts: { enabled: false } },
  driverFor: () => ({ delete: async keys => deletes.push(...keys) }),
});
const cleanup = (ids, stale) => fs.cleanupDavPlaceholders(ids, stale);
const lock = token => ({
  token, path: '/file', depth: '0', scope: 'shared', principal: 1, realm: 'my:1', createdFileId: 2,
  owner: 'owner', createdAt: Date.now(), expiresAt: Date.now() + 3600000,
});
beforeEach(async () => {
  deletes.length = 0;
  await db.exec(`
    TRUNCATE files, entities, file_entities, key_values RESTART IDENTITY CASCADE;
    UPDATE users SET storage=0;
    INSERT INTO key_values(key,value,expire_at) VALUES ('unrelated','plain text',now()+interval '1 hour');
    INSERT INTO files(id,type,name,owner_id) VALUES (1,1,'',1);
    INSERT INTO files(id,type,name,owner_id,file_children,props,updated_at)
      VALUES (2,0,'file',1,1,'{"_davPlaceholder":true}',now()-interval '2 hours');
  `);
});
test('cleanup keeps a PUT completed after the placeholder was selected', async () => {
  const candidates = await staleDavPlaceholders(sql);
  assert.deepEqual(candidates, [2]);
  await db.exec(`
    INSERT INTO entities(id,type,source,size,reference_count,storage_policy_entities,created_by)
      VALUES (3,0,'data',7,1,1,1);
    INSERT INTO file_entities(file_id,entity_id,quota_owner,quota_amount) VALUES (2,3,1,7);
    UPDATE files SET size=7, primary_entity=3 WHERE id=2;
    UPDATE users SET storage=7;
  `);
  await cleanup(candidates, true);
  await cleanup([2], false);
  assert.deepEqual(deletes, []);
  assert.equal((await files.byId(2)).primary_entity, 3);
  assert.equal((await sql`SELECT storage::int FROM users`)[0].storage, 7);
});
test('cron and unlock keep an actively shared placeholder until the final release', async () => {
  const a = lock('first'), b = lock('second');
  assert.ok(await acquireDavLock(sql, a));
  assert.ok(await acquireDavLock(sql, b));
  assert.deepEqual(await staleDavPlaceholders(sql), []);
  await cleanup([2], true);
  assert.ok(await files.byId(2));
  assert.ok(await releaseDavLock(sql, a));
  await cleanup([2], false);
  assert.ok(await files.byId(2));
  assert.ok(await releaseDavLock(sql, b));
  await cleanup([2], false);
  assert.equal(await files.byId(2), null);
  assert.equal(await acquireDavLock(sql, lock('late')), false);
});
test('only old unclaimed placeholders are collected by cron', async () => {
  await db.exec(`
    INSERT INTO files(id,type,name,owner_id,file_children,props,updated_at) VALUES
      (4,0,'new',1,1,'{"_davPlaceholder":true}',now()),
      (5,0,'real',1,1,'{}',now()-interval '2 hours'),
      (6,1,'folder',1,1,'{"_davPlaceholder":true}',now()-interval '2 hours');
  `);
  assert.deepEqual(await staleDavPlaceholders(sql), [2]);
  assert.equal(await cleanup([2,4,5,6], true), 1);
  assert.deepEqual((await sql`SELECT id FROM files ORDER BY id`).map(r => r.id), [1,4,5,6]);
});
test('cleanup preserves a pending upload with a link but no primary entity', async () => {
  await db.exec(`
    INSERT INTO entities(id,type,source,size,reference_count,storage_policy_entities,created_by,upload_session_id)
      VALUES (3,0,'pending',0,1,1,1,gen_random_uuid());
    INSERT INTO file_entities(file_id,entity_id) VALUES (2,3);
  `);
  await cleanup([2], false);
  assert.equal((await sql`SELECT file_id FROM file_entities`).length, 1);
  assert.ok(await files.byId(2));
});
