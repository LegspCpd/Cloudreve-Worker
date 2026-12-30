// Storage imports must publish the files, references and quota together.
import assert from 'node:assert/strict';
import { test, after, beforeEach } from 'node:test';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { build } from 'esbuild';

const outfile = '.tmpbuild/import-accounting.mjs';
await build({ stdin: { resolveDir: process.cwd(), contents: `
  export * from './src/db/repo';
  export { WorkflowService } from './src/services/workflow';
  export { FileSystemService } from './src/services/fs';
  export { AppContext } from './src/services/context';
  export { buildPgSql } from './src/db/pgSql';
` }, outfile, bundle: true, platform: 'node', format: 'esm', packages: 'external',
  loader: { '.sql': 'text' }, alias: { 'cloudflare:sockets': './src/esa/socket-stub.ts' } });
const { FileRepo, UserRepo, EntityRepo, WorkflowService, FileSystemService, AppContext, buildPgSql } =
  await import(pathToFileURL(outfile));
const db = new PGlite();
after(() => db.close());
const sql = (strings, ...values) => {
  const text = strings.reduce((s, part, i) => s + (i ? '$' + i : '') + part, '');
  const run = async conn => (await conn.query(text, values)).rows;
  return { run, then: (ok, fail) => run(db).then(ok, fail), catch: fail => run(db).catch(fail) };
};
sql.transaction = statements => db.transaction(async tx => {
  const results = [];
  for (const statement of statements) results.push(await statement.run(tx));
  return results;
});
const migrations = ['0001_init', '0003_dav_passkey', '0017_entity_encryption', '0026_audit_v4b'];
for (const name of migrations) await db.exec(await readFile('migrations/' + name + '.sql', 'utf8'));
await db.exec(`
  INSERT INTO groups(id,name,max_storage) VALUES (1,'test',20);
  INSERT INTO storage_policies(id,name,type) VALUES (1,'test','s3');
  INSERT INTO users(id,email,nick,group_users) VALUES (1,'owner@example.invalid','owner',1);
`);
const files = new FileRepo(sql);
const entities = new EntityRepo(sql);
const item = (name, size) => ({ key: 'bucket/' + name, size });
const run = async (keys, dst = 'cloudreve://my/') => {
  const task = { id: 1 };
  const ctx = {
    env: { KV: { get: async () => null, put: async () => {} } },
    requireUser: () => ({ id: 1 }), isAdmin: true, users: new UserRepo(sql), files, entities,
    maxStorageFor: AppContext.prototype.maxStorageFor, policies: { byId: async () => ({ id: 1 }) },
    driverFor: () => ({ list: typeof keys === 'function' ? keys : async () => ({ keys, continuation: null }) }),
    tasks: { create: async () => task, byId: async () => task,
      updateStatus: async (_, status, state) => Object.assign(task, { status, state }) },
  };
  const workflow = new WorkflowService(ctx, new FileSystemService(ctx));
  return workflow.createImport({ src: 'bucket', dst, policyId: 1, recursive: true });
};
const snapshot = async () => (await sql`
  SELECT storage::int, (SELECT count(*)::int FROM files WHERE type=0) AS files,
    (SELECT count(*)::int FROM entities) AS entities,
    (SELECT sum(reference_count)::int FROM entities) AS refs,
    (SELECT sum(quota_amount)::int FROM file_entities) AS charged
  FROM users WHERE id=1`)[0];
beforeEach(async () => {
  await db.exec(`
    TRUNCATE files, entities, file_entities RESTART IDENTITY CASCADE;
    UPDATE users SET storage=0, settings='{}' WHERE id=1;
    INSERT INTO files(id,type,name,owner_id) VALUES (100,1,'',1);
  `);
});
test('invalid entries do not consume quota or block a smaller valid import', async () => {
  const result = await run([item('../ignored', 21), item('ok', 6)]);
  assert.equal(result.state.summary.props.imported, 1);
  assert.deepEqual(await snapshot(), { storage: 6, files: 1, entities: 1, refs: 1, charged: 6 });
});
test('a nested import uses the active quota pack and charges only unique listed keys', async () => {
  await db.exec(`UPDATE users SET settings='{"quota_packs":[{"size":5}]}' WHERE id=1`);
  const first = item('new/dir/data', 25);
  const result = await run(async (_, { continuation }) => continuation
    ? { keys: [first, item('new/dir/empty', 0)], continuation: null }
    : { keys: [first, { key: 'other/skip', size: 42 }], continuation: 'more' });
  assert.equal(result.state.summary.props.imported, 2);
  const dir = await files.resolvePath(1, ['new', 'dir']);
  assert.equal((await files.childByName(dir.id, 'empty')).size, 0);
  assert.equal((await files.childByName(dir.id, 'data')).size, 25);
  assert.deepEqual(await snapshot(), { storage: 25, files: 2, entities: 2, refs: 2, charged: 25 });
});
test('a repeated listing cursor or invalid size aborts before publishing', async () => {
  let pages = 0;
  await assert.rejects(run(async () => {
    assert.ok(++pages <= 2);
    return { keys: [item('a', 2)], continuation: 'same' };
  }), /listing did not advance/);
  await assert.rejects(run([item('negative', -1)]), /Invalid object size/);
  assert.equal(pages, 2);
  assert.deepEqual(await snapshot(), { storage: 0, files: 0, entities: 0, refs: null, charged: null });
});
test('a destination conflict rolls back earlier files, folders and retained references', async () => {
  await run([item('exists', 4)]);
  const before = await snapshot();
  await assert.rejects(run([item('new/child', 6), item('exists', 4)]));
  assert.equal(await files.childByName(100, 'new'), null);
  assert.deepEqual(await snapshot(), before);
});
test('a concurrent quota debit cannot leave uncharged files or entities', async () => {
  const keys = [item('one', 5), item('two', 4)];
  const original = files.resolvePath.bind(files);
  files.resolvePath = async (...args) => {
    await db.exec('UPDATE users SET storage=15 WHERE id=1');
    return original(...args);
  };
  try { await assert.rejects(run(keys)); } finally { files.resolvePath = original; }
  assert.deepEqual(await snapshot(), { storage: 15, files: 0, entities: 0, refs: null, charged: null });
});
test('only active completed objects can be reused by import', async () => {
  await db.exec(`
    INSERT INTO entities(type,source,size,reference_count,storage_policy_entities,created_by,upload_session_id)
    VALUES (0,'bucket/pending',5,1,1,1,gen_random_uuid()),(0,'bucket/removed',3,0,1,1,NULL);
  `);
  const before = await snapshot();
  await assert.rejects(run([item('pending',5)]));
  await assert.rejects(run([item('removed',3)]));
  assert.deepEqual(await snapshot(), before);
});
test('a non-folder cannot become the parent of imported files', async () => {
  await run([item('plain',1)]);
  const before = await snapshot();
  await assert.rejects(run([item('plain/child',3)]));
  assert.deepEqual(await snapshot(), before);
});
test('re-importing into another directory retains one object and charges each file once', async () => {
  await db.exec("INSERT INTO files(type,name,owner_id,file_children) VALUES (1,'other',1,100)");
  await run([item('original',6)]);
  await run([item('original',6)], 'cloudreve://my/other');
  assert.deepEqual(await snapshot(), { storage: 12, files: 2, entities: 1, refs: 2, charged: 12 });
  const other = await files.childByName(100, 'other');
  await entities.purgeFiles([(await files.childByName(other.id, 'original')).id]);
  assert.deepEqual(await snapshot(), { storage: 6, files: 1, entities: 1, refs: 1, charged: 6 });
});

if (process.env.INCLUDE_PG === '1') {
  const { withLocalDatabase } = await import('../scripts/fixtures/local-postgres.mjs');
  test('PostgreSQL serializes shared objects and competing quota debits', async () => {
    await withLocalDatabase(async pg => {
      for (const name of migrations) await pg.unsafe(await readFile('migrations/' + name + '.sql', 'utf8')).simple();
      await pg.unsafe(`
        INSERT INTO groups(id,name,max_storage) VALUES (1,'test',20);
        INSERT INTO storage_policies(id,name,type) VALUES (1,'first','s3'), (2,'second','s3');
        INSERT INTO users(id,email,nick,group_users) VALUES (1,'owner@example.invalid','owner',1);
        INSERT INTO files(id,type,name,owner_id,file_children) VALUES (100,1,'',1,NULL),(101,1,'other',1,100);
      `).simple();
      const repo = new FileRepo(buildPgSql(pg));
      const save = (parent, policyId, name) => repo.importObjects({
        ownerId: 1, policyId, maxStorage: 20, folders: [],
        objects: [{ parent, name, source: 'bucket/' + name, size: 6 }],
      });
      async function race(lock, start) {
        let results;
        await pg.begin(async tx => {
          await lock(tx);
          results = Promise.all(start());
          for (let i = 0; i < 200; i++) {
            await tx`SELECT pg_stat_clear_snapshot()`;
            const [row] = await tx`
              SELECT count(*)::int AS n FROM pg_stat_activity
              WHERE datname = current_database() AND wait_event_type = 'Lock' AND state = 'active'
            `;
            if (row.n === 2) return;
            await new Promise(resolve => setTimeout(resolve, 10));
          }
          throw Error('import writers did not overlap');
        });
        return (await results).map(rows => rows.length).sort();
      }
      const shared = await race(tx => tx`SELECT id FROM storage_policies WHERE id=1 FOR NO KEY UPDATE`,
        () => [save(100, 1, 'shared'), save(101, 1, 'shared')]);
      assert.deepEqual(shared, [1, 1]);
      assert.deepEqual([...(await pg`SELECT reference_count FROM entities`)], [{ reference_count: 2 }]);
      const competing = await race(tx => tx`SELECT id FROM users WHERE id=1 FOR UPDATE`,
        () => [save(100, 1, 'first'), save(101, 2, 'second')]);
      assert.deepEqual(competing, [0, 1]);
      assert.equal(Number((await pg`SELECT storage FROM users`)[0].storage), 18);
      assert.equal((await pg`SELECT id FROM files WHERE type=0`).length, 3);
      assert.equal((await pg`SELECT id FROM entities`).length, 2);
      assert.equal((await pg`SELECT file_id FROM file_entities`).length, 3);
    });
  });
}
