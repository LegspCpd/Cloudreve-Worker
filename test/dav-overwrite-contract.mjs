// WebDAV route statuses are exercised in scripts/test-dav-protocol.mjs.
// Exercise the actual replacement statement, constraints and cleanup here.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { build } from 'esbuild';

const outfile = '.tmpbuild/dav-overwrite.mjs';
await build({ stdin: { resolveDir: process.cwd(), contents: `
  export * from './src/db/repo';
  export { FileSystemService } from './src/services/fs';
` }, outfile, bundle: true, platform: 'node', format: 'esm', packages: 'external',
  alias: { 'cloudflare:sockets': './src/esa/socket-stub.ts' } });
const { EntityRepo, FileRepo, ShareRepo, FileSystemService } = await import(pathToFileURL(outfile));
const db = new PGlite();
after(() => db.close());
const sql = async (strings, ...values) => {
  if (typeof strings === 'string') return (await db.query(strings, values[0])).rows;
  return (await db.query(strings.reduce((s, part, i) => s + (i ? '$' + i : '') + part, ''), values)).rows;
};
for (const file of ['0001_init', '0003_dav_passkey', '0017_entity_encryption', '0026_audit_v4b']) {
  await db.exec(await readFile('migrations/' + file + '.sql', 'utf8'));
}
await db.exec(`
  INSERT INTO groups(id,name) VALUES (1,'test');
  INSERT INTO storage_policies(id,name,type) VALUES (1,'disk','s3');
  INSERT INTO users(id,email,nick,group_users) VALUES (1,'user@example.invalid','user',1);
`);
const files = new FileRepo(sql);
const entities = new EntityRepo(sql);
const deleted = [], invalidated = [], metadata = [];
const ctx = {
  files, entities, shares: new ShareRepo(sql), requireUser: () => ({ id: 1 }),
  settings: { get: () => '{"move_to":false,"copy_to":false}', fts: { enabled: false } },
  metadata: { removeAllForFiles: async () => {}, upsert: async (...args) => metadata.push(args) },
  directLinks: { deleteByFileIds: async () => {} },
  policies: { byIds: async () => [{ id: 1 }] }, driverFor: () => ({ delete: async keys => deleted.push(...keys) }),
};
const fs = new FileSystemService(ctx);
fs.invalidateDirList = async (_, id) => invalidated.push(id);
let src, dst;
beforeEach(async () => {
  deleted.length = invalidated.length = metadata.length = 0;
  await db.exec(`
    TRUNCATE files, entities, file_entities RESTART IDENTITY CASCADE;
    UPDATE users SET storage=9;
    INSERT INTO files(id,type,name,owner_id) VALUES (10,1,'',1);
    INSERT INTO files(id,type,name,file_children,owner_id) VALUES (11,1,'sub',10,1);
    INSERT INTO entities(type,source,size,reference_count,storage_policy_entities,created_by)
      VALUES (0,'new',5,1,1,1),(0,'old',4,1,1,1);
    INSERT INTO files(type,name,owner_id,size,primary_entity,file_children,storage_policy_files)
      VALUES (0,'a',1,5,1,10,1),(0,'b',1,4,2,10,1);
    INSERT INTO file_entities VALUES (1,1,1,5),(2,2,1,4);
  `);
  src = await files.byId(1);
  dst = await files.byId(2);
});
const unchanged = async () => {
  assert.equal((await files.byId(1)).name, 'a');
  assert.equal((await files.byId(2)).name, 'b');
  assert.equal((await files.byId(2)).file_children, 10);
  assert.equal((await entities.byId(1)).reference_count, 1);
  assert.equal((await entities.byId(2)).reference_count, 1);
  assert.deepEqual(deleted, []);
};
for (const copy of [false,true]) {
  test((copy ? 'COPY' : 'MOVE') + ' publishes at the requested name before releasing the old object', async () => {
    await fs.replaceDavFile(src, dst, copy);
    const result = await files.childByName(10, 'b');
    assert.equal(result.primary_entity, 1);
    assert.equal(result.size, 5);
    assert.equal(Boolean(await files.childByName(10, 'a')), copy);
    assert.equal((await entities.byId(1)).reference_count, copy ? 2 : 1);
    assert.deepEqual((await entities.listByFile(result.id)).map(e => e.id), [1]);
    assert.equal(await files.byId(2), null);
    assert.deepEqual(deleted, ['old']);
    assert.deepEqual(invalidated, [10]);
    assert.equal(Number((await sql`SELECT storage FROM users`)[0].storage), 5);
  });
}
test('a stale target or a failed relink preserves both original rows', async () => {
  await assert.rejects(fs.replaceDavFile(src, { ...dst, primary_entity: 1 }, false));
  await unchanged();
  await db.exec('ALTER TABLE file_entities ADD CONSTRAINT no_copy CHECK (file_id < 3)');
  try {
    await assert.rejects(fs.replaceDavFile(src, dst, true), /no_copy/);
    await unchanged();
  } finally { await db.exec('ALTER TABLE file_entities DROP CONSTRAINT no_copy'); }
});
test('same file and wrong owner are rejected before cleanup', async () => {
  await assert.rejects(fs.replaceDavFile(src, src, false));
  await assert.rejects(fs.replaceDavFile(src, { ...dst, owner_id: 7 }, true));
  await unchanged();
});
test('moving across folders refreshes both lists and keeps a recoverable old file on cleanup failure', async () => {
  await files.updateParent(2, 11);
  const fail = new FileSystemService(ctx);
  fail.invalidateDirList = fs.invalidateDirList;
  fail.purgeByIds = async () => { throw Error('purge interrupted'); };
  await fail.replaceDavFile(src, await files.byId(2), false);
  assert.deepEqual(invalidated.sort(), [10,11]);
  assert.equal((await files.childByName(11, 'b')).id, 1);
  assert.equal((await files.byId(2)).file_children, null);
  assert.equal((await files.byId(2)).primary_entity, 2);
  assert.deepEqual(deleted, []);
  assert.deepEqual(metadata[0], [2, 'sys:restore_uri', 'cloudreve://my/sub/b', true]);
});
