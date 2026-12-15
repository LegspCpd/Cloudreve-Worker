// Exercise the real repository SQL, including rollback after a failed link.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { build } from 'esbuild';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const outfile = path.resolve('.tmpbuild/upload-accounting.mjs');
await build({
  stdin: { contents: `export * from './src/db/repo'; export * from './src/services/upload';
    export * from './src/services/fs';`, resolveDir: process.cwd() },
  platform: 'node', format: 'esm', bundle: true, packages: 'external', outfile,
  alias: { 'cloudflare:sockets': './src/esa/socket-stub.ts' },
});
const { EntityRepo, FileRepo, UserRepo, UploadService, FileSystemService } = await import(pathToFileURL(outfile));
const db = new PGlite();
const sql = (strings, ...values) => {
  const text = strings.reduce((s, part, i) => s + (i ? '$' + i : '') + part, '');
  const run = async conn => (await conn.query(text, values)).rows;
  return { run, then: (ok, fail) => run(db).then(ok, fail), catch: fail => run(db).catch(fail) };
};
sql.transaction = statements => db.transaction(async tx => {
  for (const s of statements) await s.run(tx);
});
try {
  for (const migration of ['0001_init', '0003_dav_passkey', '0017_entity_encryption', '0026_audit_v4b']) {
    await db.exec(await readFile('migrations/' + migration + '.sql', 'utf8'));
  }
  await db.exec(`
    INSERT INTO groups (id, name) VALUES (1, 'g');
    INSERT INTO users (id, email, nick, group_users) VALUES (1, 'u@example.invalid', 'u', 1);
    INSERT INTO storage_policies (id, name, type) VALUES (1, 'test', 's3'), (2, 'v2', 's3');
    INSERT INTO files (id, name, type, owner_id, storage_policy_files) VALUES (10, 'video', 0, 1, 1);
  `);
  const owner = { id: 1 };
  const driver = { completeUpload: async () => {}, meta: async () => ({ size: 7 }),
    cancelToken: async () => { throw Error('must not cancel committed data'); }, delete: async () => [] };
  const env = { KV: { get: async () => null, put: async () => {}, delete: async () => {} } };
  const ctx = {
    user: owner, requireUser: () => owner, settings: { get: () => '{"entity_uploaded":false}' },
    files: new FileRepo(sql), entities: new EntityRepo(sql), users: new UserRepo(sql),
    driverFor: () => driver, policies: { byId: async () => ({ id: 1 }) },
    maxStorageFor: () => 100, throwCapacity() { throw Error('quota'); }, env, sql,
  };
  const fs = new FileSystemService(ctx);
  fs.mustResolve = () => ctx.files.byId(10);
  const upload = new UploadService(ctx, fs);
  const make = async (size, policyId, encMeta) => {
    const id = crypto.randomUUID();
    const e = await ctx.entities.create({ type: 0, size, policyId, encMeta,
      source: id, createdBy: 1, uploadSessionId: id });
    return { id, uid: 1, entityId: e.id, fileId: 10, newFileCreated: true,
      policy: { id: policyId }, size, savePath: id, expireAt: Date.now() + 90000 };
  };
  const snapshot = async () => (await sql`
    SELECT f.primary_entity, f.size::int, f.encrypted, f.storage_policy_files, u.storage::int
    FROM files f JOIN users u ON u.id = f.owner_id WHERE f.id = 10`)[0];
  const first = await make(7, 1, null);
  await upload.completeStatelessSession(first);
  const initial = await snapshot();
  assert.deepEqual(await sql`SELECT quota_owner, quota_amount::int FROM file_entities`,
    [{ quota_owner: 1, quota_amount: 7 }]);
  assert.deepEqual(initial, { primary_entity: first.entityId, size: 7, encrypted: false, storage_policy_files: 1, storage: 7 });
  await upload.completeStatelessSession(first);
  assert.deepEqual(await snapshot(), initial, 'a replay cannot charge twice');
  let canceled = 0;
  driver.cancelToken = async () => { canceled++; };
  await upload.discardSession(first);
  assert.equal(canceled, 0, 'a stale cancellation must not touch committed bytes');
  assert.deepEqual(await snapshot(), initial);

  // Start two versions and complete the higher id first.
  const older = await make(9, 2, '{}');
  const newer = await make(7, 1, null);
  newer.newFileCreated = older.newFileCreated = false;
  await upload.completeStatelessSession(newer);
  assert.equal((await snapshot()).storage, 7);
  driver.meta = async () => ({ size: 9 });
  await db.exec("ALTER TABLE file_entities ADD CONSTRAINT fail_link CHECK (entity_id <> " + older.entityId + ")");
  await assert.rejects(upload.completeStatelessSession(older), /fail_link/);
  assert.equal((await ctx.entities.byId(older.entityId)).upload_session_id, older.id);
  assert.equal((await snapshot()).storage, 7, 'failed link rolled back quota');
  await db.exec('ALTER TABLE file_entities DROP CONSTRAINT fail_link');
  await upload.completeStatelessSession(older);
  const current = { primary_entity: older.entityId, size: 9, encrypted: true, storage_policy_files: 2, storage: 9 };
  assert.deepEqual(await snapshot(), current);
  assert.deepEqual((await ctx.entities.listByFile(10)).map(e => e.id), [older.entityId]);

  const denied = await make(9, 1, null);
  denied.newFileCreated = false;
  ctx.maxStorageFor = () => 10;
  await assert.rejects(upload.completeStatelessSession(denied), /quota/);
  assert.deepEqual(await snapshot(), current);
  assert.equal(await ctx.entities.byId(denied.entityId), null);

  // Selecting a retained version must also restore its size, policy and encryption.
  await db.exec("UPDATE users SET settings = '{\"version_retention\":true}'");
  ctx.maxStorageFor = () => 0; // unlimited, same semantics as assertCapacity
  const last = await make(7, 1, null);
  driver.meta = async () => ({ size: 7 });
  await upload.completeStatelessSession(last);
  assert.equal((await snapshot()).storage, 16);
  await fs.setCurrentVersion({}, older.entityId);
  assert.deepEqual(await snapshot(), { ...current, storage: 16 });

  // Race an editor save with another change between reading and committing.
  await fs.setCurrentVersion({}, last.entityId);
  fs.shareWriteOwner = async () => null;
  ctx.codec = { decodeEntityID: () => last.entityId };
  ctx.settings.getInt = () => 100;
  ctx.resolvePolicy = async () => ({ id: 1, type: 's3' });
  ctx.assertCapacity = () => {};
  driver.put = async (_file, body) => {
    assert.equal(await new Response(body).text(), 'edit');
    await fs.setCurrentVersion({}, older.entityId);
  };
  await assert.rejects(upload.overwriteContent({ parent: () => ({ isRoot: true }) },
    new Response('edit').body, 4, 'text/plain', { previous: 'v1' }), /modified/);
  assert.deepEqual(await snapshot(), { ...current, storage: 16 });
  const [abandoned] = await sql`SELECT * FROM entities WHERE size = 4`;
  assert.equal(abandoned.reference_count, 0);
  assert.equal(abandoned.recycle_options.recyclable, true);

  // Token allocation fails after both placeholders have been created.
  await db.exec("INSERT INTO files (id, name, type, owner_id) VALUES (12, '', 1, 1)");
  ctx.preferredPolicy = ctx.resolvePolicy;
  ctx.settings.uploadSessionTTL = 600;
  driver.token = async () => { throw Error('storage unavailable'); };
  await assert.rejects(upload.createSession({ uri: 'cloudreve://my/new.bin', size: 42 }), /storage unavailable/);
  assert.equal((await sql`SELECT id FROM files WHERE name = 'new.bin'`).length, 0);
  assert.equal((await sql`SELECT id FROM entities WHERE size = 42`).length, 0);
  assert.equal(canceled, 1, 'only the rejected quota reservation canceled a remote token');
  console.log('Upload replay, cancellation, rollback, retention, quota and version restoration passed');
} finally {
  await db.close();
}
