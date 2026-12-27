// Exercise the service with the real SQL and two independent storage policies.
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { build } from 'esbuild';

const outfile = '.tmpbuild/transfer-storage.mjs';
await build({ stdin: { resolveDir: process.cwd(), contents: `
  export * from './src/db/repo';
  export { FileSystemService } from './src/services/fs';
` }, outfile, bundle: true, platform: 'node', format: 'esm', packages: 'external',
  alias: { 'cloudflare:sockets': './src/esa/socket-stub.ts' } });
const { EntityRepo, FileRepo, FileSystemService } = await import(pathToFileURL(outfile));
const db = new PGlite();
after(() => db.close());
const sql = async (strings, ...values) => (await db.query(
  strings.reduce((s, part, i) => s + (i ? '$' + i : '') + part, ''), values)).rows;
const migrations = ['0001_init', '0003_dav_passkey', '0017_entity_encryption', '0026_audit_v4b'];
for (const file of migrations) {
  await db.exec(await readFile('migrations/' + file + '.sql', 'utf8'));
}
await db.exec(`
  INSERT INTO groups(id,name) VALUES (1,'test');
  INSERT INTO storage_policies(id,name,type) VALUES (1,'old','s3'),(2,'new','s3');
  INSERT INTO users(id,email,nick,group_users,storage) VALUES (1,'u@example.invalid','u',1,4);
`);
const files = new FileRepo(sql);
const entities = new EntityRepo(sql);
const policy = id => ({ id, type: 's3', access_key: 'test', settings: {} });
let source, dest, afterWrite, maxStorage;
const driver = map => ({
  get: async key => map.has(key) ? { body: new Response(map.get(key)).body, size: map.get(key).length } : null,
  put: async ({ savePath }, stream, length) => {
    const data = await new Response(stream).text();
    assert.equal(data.length, length);
    map.set(savePath, data);
    await afterWrite();
  },
  meta: async key => map.has(key) ? { size: map.get(key).length } : null,
  delete: async keys => keys.forEach(k => map.delete(k)),
});
const ctx = {
  files, entities, requireUser: () => ({ id: 1 }), policies: { byId: async id => policy(id) },
  groupSettingBool: (key, fallback) => {
    assert.equal(key, 'migrate_policy');
    return fallback;
  },
  get maxStorage() { return maxStorage; }, throwCapacity() { throw Error('insufficient capacity'); },
  settings: { get: () => '{"file_transfer":false}' }, assertPolicyAllowed: async id => policy(id),
  driverFor: p => driver(p.id === 1 ? source : dest),
};
const fs = new FileSystemService(ctx);
fs.mustResolve = () => files.byId(1);
const transfer = () => fs.transferPolicy([{}], 2);
const usage = async () => Number((await sql`SELECT storage FROM users WHERE id=1`)[0].storage);
beforeEach(async () => {
  source = new Map([['old/data','abcd']]);
  dest = new Map();
  maxStorage = 8;
  afterWrite = async () => {};
  await db.exec(`
    TRUNCATE files, entities, file_entities RESTART IDENTITY CASCADE;
    UPDATE users SET storage=4;
    INSERT INTO files(id,name,type,owner_id) VALUES (99,'',1,1);
    INSERT INTO entities(type,source,size,reference_count,storage_policy_entities,created_by)
      VALUES (0,'old/data',4,2,1,1);
    INSERT INTO files(type,name,owner_id,size,primary_entity,file_children,storage_policy_files)
      VALUES (0,'a',1,4,1,99,1),(0,'b',1,4,1,99,1);
    INSERT INTO file_entities VALUES (1,1,1,4),(2,1,NULL,0);
  `);
});
async function unchanged() {
  assert.equal((await files.byId(1)).primary_entity, 1);
  assert.equal((await files.byId(1)).storage_policy_files, 1);
  assert.equal((await entities.byId(1)).reference_count, 2);
  assert.equal((await sql`SELECT id FROM entities`).length, 1);
  assert.equal(await usage(), 4);
}
test('a group with migration disabled cannot write to the destination', async t => {
  t.mock.method(ctx, 'groupSettingBool', () => false);
  await assert.rejects(transfer(), /not allowed for your group/);
  assert.equal(dest.size, 0);
  await unchanged();
});
test('moving a copy leaves the other file readable from the original bucket', async () => {
  await transfer();
  const moved = await files.byId(1);
  const retained = await files.byId(2);
  assert.equal(source.get((await entities.byId(retained.primary_entity)).source), 'abcd');
  assert.notEqual(moved.primary_entity, retained.primary_entity);
  assert.equal((await entities.byId(1)).reference_count, 1);
  assert.equal(dest.get((await entities.byId(moved.primary_entity)).source), 'abcd');
  assert.deepEqual((await entities.listByFile(1)).map(e => e.id), [moved.primary_entity]);
  assert.equal(await usage(), 8);
});
for (const chargedFile of [1, 2]) {
  test(`a split records both refunds when file ${chargedFile} paid for the original`, async () => {
    if (chargedFile === 2) {
      await db.exec('UPDATE file_entities SET quota_owner=NULL, quota_amount=0 WHERE file_id=1; UPDATE file_entities SET quota_owner=1, quota_amount=4 WHERE file_id=2');
    }
    await transfer();
    assert.equal(await usage(), 8);
    assert.deepEqual(await sql`SELECT file_id, quota_owner, quota_amount::int FROM file_entities ORDER BY file_id`, [
      { file_id: 1, quota_owner: 1, quota_amount: 4 },
      { file_id: 2, quota_owner: 1, quota_amount: 4 },
    ]);
    await entities.purgeFiles([chargedFile]);
    assert.equal(await usage(), 4);
    await entities.purgeFiles([3 - chargedFile]);
    assert.equal(await usage(), 0);
  });
}
test('two already billed links can split at the quota limit without a second debit', async () => {
  await db.exec('UPDATE file_entities SET quota_owner=1, quota_amount=4; UPDATE users SET storage=8');
  await transfer();
  assert.equal(await usage(), 8);
  await entities.purgeFiles([1, 2]);
  assert.equal(await usage(), 0);
});
test('the uploader is not charged again when the other link belongs to a paying recipient', async () => {
  await db.exec(`
    INSERT INTO users(id,email,nick,group_users,storage) VALUES (2,'recipient@example.invalid','r',1,4);
    UPDATE files SET owner_id=2 WHERE id=2;
    UPDATE file_entities SET quota_owner=2, quota_amount=4 WHERE file_id=2;
  `);
  try {
    maxStorage = 4;
    await transfer();
    assert.equal(await usage(), 4);
    assert.deepEqual((await entities.purgeFiles([1])).refunded, [1]);
    assert.equal(await usage(), 0);
    assert.equal(Number((await sql`SELECT storage FROM users WHERE id=2`)[0].storage), 4);
    assert.deepEqual((await entities.purgeFiles([2])).refunded, [2]);
  } finally {
    await db.exec('DELETE FROM files WHERE id=2; DELETE FROM users WHERE id=2');
  }
});
test('a failed storage write never splits the source or changes accounting', async () => {
  afterWrite = async () => { throw Error('write interrupted'); };
  await assert.rejects(transfer(), /write interrupted/);
  await unchanged();
});
test('missing source and incomplete destination both leave metadata intact', async () => {
  source.clear();
  await assert.rejects(transfer());
  await unchanged();
  source.set('old/data','abcd');
  afterWrite = async () => dest.set([...dest.keys()][0], 'ab');
  await assert.rejects(transfer());
  await unchanged();
  assert.equal(source.get('old/data'), 'abcd');
});
test('a replacement version published while streaming wins', async () => {
  afterWrite = () => db.exec(`
    INSERT INTO entities(type,source,size,reference_count,storage_policy_entities,created_by)
      VALUES (0,'newer',2,1,1,1);
    INSERT INTO file_entities VALUES (1,currval('entities_id_seq'));
    UPDATE files SET primary_entity=currval('entities_id_seq'),size=2 WHERE id=1;
  `);
  await assert.rejects(transfer());
  assert.equal((await files.byId(1)).storage_policy_files, 1);
  assert.equal((await entities.byId(1)).reference_count, 2);
  assert.equal(source.get('old/data'), 'abcd');
  assert.equal(await usage(), 4);
});
test('a split that requires another physical copy respects the owner quota', async () => {
  maxStorage = 7;
  await assert.rejects(transfer(), /insufficient capacity/);
  await unchanged();
  assert.equal(source.get('old/data'), 'abcd');
});
test('the entity policy locates the source even after a directory binding changed', async () => {
  await db.exec('DELETE FROM files WHERE id=2; UPDATE entities SET reference_count=1; UPDATE files SET storage_policy_files=2');
  await transfer();
  assert.equal((await entities.byId(1)).storage_policy_entities, 2);
  assert.equal(source.size, 0);
  assert.deepEqual([...dest.values()], ['abcd']);
  assert.equal(await usage(), 4);
});
test('a copy made during the write changes an exclusive move to a split', async () => {
  await db.exec('DELETE FROM files WHERE id=2; UPDATE entities SET reference_count=1');
  afterWrite = () => db.exec(`
    INSERT INTO files(type,name,owner_id,size,primary_entity,file_children,storage_policy_files)
      VALUES (0,'c',1,4,1,99,1);
    INSERT INTO file_entities VALUES (3,1);
    UPDATE entities SET reference_count=2;
  `);
  await transfer();
  assert.equal((await files.byId(3)).primary_entity, 1);
  assert.equal((await entities.byId(1)).reference_count, 1);
  assert.equal(source.get('old/data'), 'abcd');
  assert.equal(await usage(), 8);
});
test('a rejected link update rolls back both the split and its storage charge', async () => {
  await db.exec('ALTER TABLE file_entities ADD CONSTRAINT keep_old CHECK (entity_id=1)');
  try {
    await assert.rejects(transfer(), /keep_old/);
    await unchanged();
    assert.equal(source.get('old/data'), 'abcd');
  } finally {
    await db.exec('ALTER TABLE file_entities DROP CONSTRAINT keep_old');
  }
});

if (process.env.INCLUDE_PG === '1') {
  test('concurrent moves of two local copies charge one split and preserve both refunds', async () => {
    const { withLocalDatabase } = await import('../scripts/fixtures/local-postgres.mjs');
    await withLocalDatabase(async pg => {
      for (const file of migrations) {
        await pg.unsafe(await readFile('migrations/' + file + '.sql', 'utf8')).simple();
      }
      await pg.unsafe(`
        INSERT INTO groups(id,name) VALUES (1,'test');
        INSERT INTO storage_policies(id,name,type) VALUES (1,'old','s3'),(2,'new','s3');
        INSERT INTO users(id,email,nick,group_users,storage) VALUES (1,'u@example.invalid','u',1,4);
        INSERT INTO entities(type,source,size,reference_count,storage_policy_entities,created_by)
          VALUES (0,'old/data',4,2,1,1);
        INSERT INTO files(type,name,owner_id,size,primary_entity,storage_policy_files)
          VALUES (0,'a',1,4,1,1),(0,'b',1,4,1,1);
        INSERT INTO file_entities VALUES (1,1,1,4),(2,1,NULL,0);
      `).simple();
      const repo = new EntityRepo(pg);
      const fileRepo = new FileRepo(pg);
      const [a, b, original] = await Promise.all([fileRepo.byId(1), fileRepo.byId(2), repo.byId(1)]);
      const move = file => repo.commitTransfer(file, original, {
        policyId: 2, path: 'new/' + file.name, encMeta: null, maxStorage: 8,
      });
      const balance = async () => Number((await pg`SELECT storage FROM users WHERE id=1`)[0].storage);
      assert.deepEqual((await Promise.all([move(a), move(b)])).sort(), ['moved', 'split']);
      assert.equal(await balance(), 8);
      assert.notEqual((await fileRepo.byId(1)).primary_entity, (await fileRepo.byId(2)).primary_entity);
      await repo.purgeFiles([1]);
      assert.equal(await balance(), 4);
      await repo.purgeFiles([2]);
      assert.equal(await balance(), 0);
    });
  });
}
