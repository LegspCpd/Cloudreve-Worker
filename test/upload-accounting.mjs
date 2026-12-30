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
    export * from './src/services/fs';
    export { OneDriveDriver } from './src/storage/onedrive';`, resolveDir: process.cwd() },
  platform: 'node', format: 'esm', bundle: true, packages: 'external', outfile,
  alias: { 'cloudflare:sockets': './src/esa/socket-stub.ts' },
});
const { EntityRepo, FileRepo, UserRepo, ShareRepo, UploadService, FileSystemService, OneDriveDriver } = await import(pathToFileURL(outfile));
const db = new PGlite();
const sql = (strings, ...values) => {
  const raw = typeof strings === 'string';
  const text = raw ? strings : strings.reduce((s, part, i) => s + (i ? '$' + i : '') + part, '');
  if (raw) values = values[0] ?? [];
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
    driverFor: () => driver, policies: { byId: async () => ({ id: 1 }), byIds: async ids => ids.map(id => ({ id })) },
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
  const deleted = [];
  driver.delete = async paths => { deleted.push(...paths); return []; };
  driver.cancelToken = async () => { canceled++; };
  await upload.discardSession(first);
  await upload.discardUploadedSession(first, driver);
  assert.deepEqual(deleted, [], 'a late rejection cannot remove the published object');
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

  deleted.length = 0; // Version retention already removed earlier objects.
  const denied = await make(9, 1, null);
  denied.newFileCreated = false;
  ctx.maxStorageFor = () => 10;
  await assert.rejects(upload.completeStatelessSession(denied), /quota/);
  await upload.discardUploadedSession(denied, driver);
  assert.deepEqual(deleted, [denied.savePath], 'only one request may delete a rejected object');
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

  // Exercise the OneDrive driver, replacing only its Graph transport.
  const policy = { id: 1, type: 'onedrive', settings: {} };
  const drive = new OneDriveDriver(env, policy);
  const objects = new Set();
  const removed = [];
  let failDelete = false;
  drive.request = async (method, url, init) => {
    if (method === 'PUT') {
      assert.equal(await new Response(init.body).text(), 'small');
      objects.add(url.split('/root:/')[1].split(':/content')[0]);
      return new Response(null, { status: 201 });
    }
    assert.equal(method, 'POST');
    assert.ok(url.endsWith('/$batch'));
    if (failDelete === 'offline') throw Error('Graph offline');
    const responses = JSON.parse(init.body).requests.map(r => {
      assert.equal(r.method, 'DELETE');
      const key = r.url.split('/root:/')[1];
      if (failDelete) return { id: r.id, status: 503 };
      removed.push(key);
      objects.delete(key);
      return { id: r.id, status: 204 };
    });
    return Response.json({ responses });
  };
  ctx.driverFor = () => drive;
  ctx.resolvePolicy = async () => policy;
  ctx.policies.byIds = async () => [policy];
  ctx.maxStorageFor = () => 16;
  drive.meta = async () => ({ size: 5 });
  const before = await snapshot();
  for (const uploadId of [undefined, 'completed-session']) {
    const session = { ...await make(5, 1, null), policy, uploadId, newFileCreated: false };
    objects.add(session.savePath);
    await assert.rejects(upload.completeStatelessSession(session), /quota/);
    assert.equal(objects.size, 0, 'OneDrive still contains the rejected object');
    assert.equal(removed.at(-1), session.savePath);
    assert.equal(await ctx.entities.byId(session.entityId), null);
    assert.deepEqual(await snapshot(), before);
  }
  await fs.setCurrentVersion({}, last.entityId);
  const overwrite = () => upload.overwriteContent({ parent: () => ({ isRoot: true }) },
    new Response('small').body, 5, 'text/plain');
  await assert.rejects(overwrite(), /quota/);
  assert.equal(objects.size, 0);
  assert.equal(removed.length, 3);
  assert.equal((await snapshot()).storage, 16);
  failDelete = true;
  await assert.rejects(overwrite(), /quota/);
  assert.equal(objects.size, 1);
  await db.exec("UPDATE entities SET updated_at=now()-interval '7 hours' WHERE size=5");
  assert.equal(await fs.collectStaleEntities(), 0);
  assert.equal((await ctx.entities.listStale()).length, 1);
  failDelete = 'offline';
  assert.equal(await fs.collectStaleEntities(), 0);
  assert.equal((await ctx.entities.listStale()).length, 1);
  failDelete = false;
  assert.equal(await fs.collectStaleEntities(), 1);
  assert.equal(objects.size, 0);
  assert.equal((await snapshot()).storage, 16);
  assert.equal(canceled, 0, 'a completed object must be deleted instead of aborting an upload token');
  console.log('OneDrive quota cleanup, simple PUT, completed sessions and retry passed');
  console.log('Upload replay, cancellation, rollback, retention, quota and version restoration passed');

  // Create as a signed-in visitor, then complete through a fresh callback
  // context with no login. Resolve the ACL, user, path and charge through SQL.
  await db.exec(`
    UPDATE groups SET permissions = decode('84', 'hex') WHERE id = 1;
    INSERT INTO users (id,email,nick,group_users) VALUES (2,'visitor@example.invalid','v',1);
    INSERT INTO files (id,name,type,owner_id,file_children) VALUES (13,'shared',1,1,12);
    INSERT INTO shares (id,user_shares,file_shares,props)
      VALUES (1,1,13,'{"writable":true,"acl":{"users":[2]}}');
  `);
  const kv = new Map();
  const shared = {
    ...ctx, shares: new ShareRepo(sql), user: await ctx.users.byIdWithGroup(2),
    env: { KV: { get: async k => kv.get(k), put: async (k,v) => kv.set(k,v), delete: async k => kv.delete(k) } },
    codec: { decodeShareID: () => 1, encodePolicyID: () => 'test' },
    withUser(user) { return { ...this, user }; },
    requireUser() { return this.user; },
    viewerPermissions: async () => ({ enabled: () => true }),
    maxStorageFor: () => 100,
    driverFor: () => ({ ...driver, token: async () => ({ chunk_size: 0 }), meta: async () => ({ size: 7 }) }),
  };
  const visitorUpload = new UploadService(shared, new FileSystemService(shared));
  const ticket = await visitorUpload.createSession({ uri: 'cloudreve://link@share/test%23file', size: 7 });
  const callback = { ...shared, user: undefined };
  await new UploadService(callback, new FileSystemService(callback))
    .completeByCallback(ticket.session_id, ticket.callback_secret);
  const saved = await ctx.files.childByName(13, 'test#file');
  assert.ok(saved.primary_entity);
  assert.deepEqual(await sql`SELECT quota_owner, quota_amount::int FROM file_entities WHERE file_id = ${saved.id}`,
    [{ quota_owner: 1, quota_amount: 7 }]);
  assert.deepEqual(await sql`SELECT storage::int FROM users ORDER BY id`, [{ storage: 23 }, { storage: 0 }]);
  console.log('A signed-out share callback publishes the visitor upload and debits only the owner');

  // A rejected version may resolve to a key that another file still uses.
  const live = await ctx.entities.byId(saved.primary_entity);
  const duplicate = await make(7, live.storage_policy_entities, null);
  await sql`UPDATE entities SET source = ${live.source} WHERE id = ${duplicate.entityId}`;
  deleted.length = 0;
  await upload.discardUploadedSession({ ...duplicate, newFileCreated: false, savePath: live.source }, driver);
  assert.deepEqual(deleted, [], 'rejecting a reused key must not delete published content');
  assert.equal((await ctx.entities.byId(duplicate.entityId)).reference_count, 0);
  assert.equal((await ctx.entities.byId(live.id)).reference_count, 1);
  assert.equal((await ctx.files.byId(saved.id)).primary_entity, live.id);
  assert.equal((await snapshot()).storage, 23);
} finally {
  await db.close();
}

// PGlite serializes queries. Run the row-lock races on separate connections
// when the optional PostgreSQL integration suite is enabled.
if (process.env.INCLUDE_PG === '1') {
  const { withLocalDatabase } = await import('../scripts/fixtures/local-postgres.mjs');
  await withLocalDatabase(async pg => {
    for (const migration of ['0001_init', '0003_dav_passkey', '0017_entity_encryption', '0026_audit_v4b']) {
      await pg.unsafe(await readFile('migrations/' + migration + '.sql', 'utf8')).simple();
    }
    await pg.unsafe(`
      INSERT INTO groups(id,name) VALUES (1,'g');
      INSERT INTO users(id,email,nick,group_users) VALUES (1,'test@example.invalid','test',1);
      INSERT INTO storage_policies(id,name,type) VALUES (1,'test','s3');
      INSERT INTO files(id,name,type,owner_id) VALUES (1,'a',0,1),(2,'b',0,1),(3,'c',0,1);
    `).simple();
    const repo = new EntityRepo(pg);
    async function pending(fileId) {
      const id = crypto.randomUUID();
      const entity = await repo.create({ type: 0, size: 7, source: id, policyId: 1, createdBy: 1, uploadSessionId: id });
      return { id, uid: 1, fileId, entityId: entity.id, size: 7 };
    }
    async function waitForWriters(tx, count) {
      for (let i = 0; i < 200; i++) {
        await tx`SELECT pg_stat_clear_snapshot()`;
        const [row] = await tx`
          SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock' AND state = 'active'
        `;
        if (row.n === count) return;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      throw Error('upload writers did not overlap');
    }
    async function race(sessions, limit) {
      let results;
      await pg.begin(async tx => {
        await tx`SELECT id FROM users WHERE id = 1 FOR UPDATE`;
        results = Promise.all(sessions.map(s => repo.commitUpload(s, limit)));
        // Hold the quota row until all clients are in their first statement.
        await waitForWriters(tx, sessions.length);
      });
      return results;
    }
    const first = await pending(1);
    const repeated = await race(Array(6).fill(first), 100);
    assert.deepEqual(repeated.sort(), [...Array(5).fill('duplicate'), 'ok']);
    const competing = await race([await pending(2), await pending(3)], 14);
    assert.deepEqual(competing.sort(), ['ok', 'quota']);
    assert.equal(Number((await pg`SELECT storage FROM users`)[0].storage), 14);
    assert.equal((await pg`SELECT * FROM file_entities`).length, 2);
    console.log('PostgreSQL: one debit across six finalizers and one winner for the remaining quota');

    await pg`INSERT INTO files(id,name,type,owner_id,file_children)
      VALUES (4,'shared',1,1,NULL),(5,'other',1,1,NULL),(6,'draft',0,1,4)`;
    const moved = await pending(6);
    const location = { parentId: 4, name: 'draft' };
    let publishing;
    await pg.begin(async tx => {
      await tx`UPDATE files SET file_children = 5 WHERE id = 6`;
      publishing = repo.commitUpload(moved, 100, undefined, location);
      await waitForWriters(tx, 1);
    });
    assert.equal(await publishing, 'stale', 'a move won the file lock before the share callback');
    await pg`UPDATE files SET file_children = 4, name = 'renamed' WHERE id = 6`;
    assert.equal(await repo.commitUpload(moved, 100, undefined, location), 'stale');
    assert.equal(Number((await pg`SELECT storage FROM users`)[0].storage), 14);
    assert.equal((await pg`SELECT * FROM file_entities WHERE file_id = 6`).length, 0);
    await pg`UPDATE files SET name = 'draft' WHERE id = 6`;
    assert.equal(await repo.commitUpload(moved, 100, undefined, location), 'ok');
    assert.equal(Number((await pg`SELECT storage FROM users`)[0].storage), 21);
    console.log('PostgreSQL: share publication rechecks the name and parent after waiting for a move');
  });
}
