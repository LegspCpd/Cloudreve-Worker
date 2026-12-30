import assert from 'node:assert/strict';
import { test, after, beforeEach } from 'node:test';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { build } from 'esbuild';
import { Hono } from 'hono';

const outfile = '.tmpbuild/share-save.mjs';
await build({ stdin: { resolveDir: process.cwd(), contents: `
  export * from './src/db/repo';
  export { buildPgSql } from './src/db/pgSql';
  export { FileSystemService } from './src/services/fs';
  export { ShareService } from './src/services/share';
  export { URI } from './src/services/uri';
  export { SearchService } from './src/services/search';
  export { adminContentRoutes } from './src/routes/admin-content';
` }, outfile, bundle: true, platform: 'node', format: 'esm', packages: 'external',
  loader: { '.sql': 'text' },
  alias: { 'cloudflare:sockets': './src/esa/socket-stub.ts' } });
const { EntityRepo, FileRepo, UserRepo, ShareRepo, FileSystemService, ShareService, URI, SearchService,
  adminContentRoutes, buildPgSql } = await import(pathToFileURL(outfile));
const db = new PGlite();
after(() => db.close());
const sql = (strings, ...values) => {
  const raw = typeof strings === 'string';
  const text = raw ? strings : strings.reduce((s, part, i) => s + (i ? '$' + i : '') + part, '');
  const run = async conn => (await conn.query(text, raw ? values[0] : values)).rows;
  return { run, then: (ok, fail) => run(db).then(ok, fail), catch: fail => run(db).catch(fail) };
};
sql.transaction = statements => db.transaction(async tx => {
  const results = [];
  for (const statement of statements) results.push(await statement.run(tx));
  return results;
});
const migrations = ['0001_init', '0003_dav_passkey', '0007_paid_share', '0017_entity_encryption', '0026_audit_v4b'];
for (const file of migrations) {
  await db.exec(await readFile('migrations/' + file + '.sql', 'utf8'));
}
await db.exec(`
  INSERT INTO groups(id,name) VALUES (1,'g');
  INSERT INTO users(id,email,nick,group_users) VALUES (1,'a@example.invalid','a',1),(2,'b@example.invalid','b',1);
  INSERT INTO storage_policies(id,name,type) VALUES (1,'disk','s3'),(2,'other','s3');
`);
const files = new FileRepo(sql);
const shares = new ShareRepo(sql);
const entities = new EntityRepo(sql);
const visitor = { id: 2 };
const ctx = {
  files, entities, shares, users: new UserRepo(sql), user: visitor, requireUser: () => visitor,
  maxStorage: 6, metadata: { removeAllForFiles: async () => {} },
  settings: { get: () => '', fts: { enabled: false } }, directLinks: { deleteByFileIds: async () => {} },
  policies: { byIds: async () => [{ id: 1 }] }, driverFor: () => ({ delete: async () => [] }),
};
const fs = new FileSystemService(ctx);
const service = new ShareService(ctx, fs);
const invalidated = [];
fs.invalidateDirList = (uid, parent) => invalidated.push([uid, parent]);
fs.mustResolve = () => files.byId(20);
service.resolveShareSource = async () => ({ share: await shares.byId(1), file: await files.byId(30) });
const save = () => service.saveToMyFiles('share', '', 'cloudreve://my/');
const cache = new Map();
globalThis.caches = { default: {
  async match(req) { return cache.get(req.url)?.clone(); },
  async put(req, res) { cache.set(req.url, res.clone()); },
  async delete(req) { return cache.delete(req.url); },
} };
beforeEach(async () => {
  invalidated.length = 0;
  cache.clear();
  await db.exec(`
    TRUNCATE files, entities, file_entities, shares RESTART IDENTITY CASCADE;
    UPDATE users SET storage=0;
    INSERT INTO entities(type,source,size,reference_count,storage_policy_entities,created_by,enc_meta)
      VALUES (0,'old',8,1,1,1,null),(0,'current',6,1,1,1,'{}'),(1,'thumb',3,1,1,1,null);
    INSERT INTO files(id,type,name,owner_id) VALUES (10,1,'',1),(20,1,'',2);
    INSERT INTO files(id,type,name,owner_id,size,primary_entity,file_children,storage_policy_files,encrypted)
      VALUES (30,0,'shared.txt',1,6,2,10,1,true);
    INSERT INTO file_entities VALUES (30,1,1,8),(30,2,1,6),(30,3,1,3);
    INSERT INTO shares(id,user_shares,file_shares,remain_downloads,props) VALUES (1,1,30,2,'{"writable":true}');
  `);
});
const usage = async () => Number((await sql`SELECT storage FROM users WHERE id=2`)[0].storage);
const counts = async () => (await sql`SELECT reference_count FROM entities ORDER BY id`).map(r => r.reference_count);
const copy = () => files.childByName(20, 'shared.txt');
test('saving a share retains just the current completed version and refreshes the recipient list', async () => {
  await save();
  const saved = await copy();
  assert.equal(saved.primary_entity, 2);
  assert.equal(saved.encrypted, true);
  assert.deepEqual(await sql`SELECT entity_id, quota_owner, quota_amount::int FROM file_entities WHERE file_id=${saved.id}`,
    [{ entity_id: 2, quota_owner: 2, quota_amount: 6 }]);
  assert.deepEqual((await entities.listByFile(saved.id)).map(e => e.id), [2]);
  assert.deepEqual(await counts(), [1,2,1]);
  assert.equal(await usage(), 6);
  assert.equal((await shares.byId(1)).remain_downloads, 1);
  assert.deepEqual(invalidated, [[2,20]]);
});
test('a failed link leaves no placeholder, extra reference, debit or spent download', async () => {
  await db.exec('ALTER TABLE file_entities ADD CONSTRAINT existing_only CHECK (file_id=30)');
  try {
    await assert.rejects(save(), /existing_only/);
    assert.equal(await usage(), 0);
    assert.equal((await shares.byId(1)).remain_downloads, 2);
    assert.equal(await copy(), null);
    assert.deepEqual(await counts(), [1,1,1]);
  } finally {
    await db.exec('ALTER TABLE file_entities DROP CONSTRAINT existing_only');
  }
});
test('purging the saved file refunds the recipient once while the original remains available', async () => {
  await save();
  const saved = await copy();
  await fs.purgeBatch([saved.id]);
  assert.equal(await usage(), 0);
  assert.deepEqual(await counts(), [1,1,1]);
  await db.exec('UPDATE users SET storage=3 WHERE id=2');
  await fs.purgeBatch([saved.id]);
  assert.equal(await usage(), 3);
});
test('pruning a saved version returns its charge without removing the new version', async () => {
  await save();
  const saved = await copy();
  await db.exec(`
    INSERT INTO entities(type,source,size,storage_policy_entities,created_by) VALUES (0,'new',2,1,2);
    INSERT INTO file_entities VALUES (${saved.id},4);
    UPDATE files SET primary_entity=4, size=2 WHERE id=${saved.id};
    UPDATE users SET storage=8 WHERE id=2;
  `);
  assert.equal(await entities.detachVersion(saved.id, 2), true);
  assert.equal(await entities.detachVersion(saved.id, 2), false);
  assert.equal(await usage(), 2);
  assert.equal((await files.byId(saved.id)).primary_entity, 4);
});
test('version removal and purge refund only the recorded payer and amount, once', async () => {
  await db.exec(`
    UPDATE users SET storage=20;
    UPDATE file_entities SET quota_owner=2, quota_amount=2 WHERE entity_id IN (1,2);
    UPDATE file_entities SET quota_owner=NULL, quota_amount=0 WHERE entity_id=3;
  `);
  assert.equal(await entities.detachVersion(30, 1), true);
  assert.equal(await entities.detachVersion(30, 1), false);
  assert.equal(await usage(), 18);
  assert.deepEqual((await entities.purgeFiles([30])).refunded, [2]);
  assert.deepEqual((await entities.purgeFiles([30])).refunded, []);
  assert.equal(await usage(), 16);
  assert.equal(Number((await sql`SELECT storage FROM users WHERE id=1`)[0].storage), 20);
});
// Interleave another operation at the publication boundary, after the service's preflight.
async function duringSave(intercept) {
  const publish = files.saveSharedFile;
  files.saveSharedFile = (...args) => intercept(() => publish.apply(files, args));
  try { return await save(); } finally { files.saveSharedFile = publish; }
}
async function ledger() {
  const share = (await sql`SELECT downloads, remain_downloads FROM shares WHERE id=1`)[0];
  return [await usage(), share.downloads, share.remain_downloads, ...(await counts())];
}
test('calibrating before publication cannot erase the charge for a successful save', async () => {
  await duringSave(async publish => {
    await ctx.users.recalcStorage(2);
    return publish();
  });
  assert.equal((await copy()).size, 6);
  assert.deepEqual(await ledger(), [6, 1, 1, 1, 2, 1]);
  assert.equal(await ctx.users.recalcStorage(2), 6);
});
test('losing the database reply after publication does not refund a committed save', async () => {
  await assert.rejects(duringSave(async publish => {
    await publish();
    throw Error('lost reply');
  }), /lost reply/);
  assert.equal((await copy()).primary_entity, 2);
  assert.deepEqual(await ledger(), [6, 1, 1, 1, 2, 1]);
  assert.deepEqual(invalidated, [[2, 20]]);
  await assert.rejects(save());
  assert.deepEqual(await ledger(), [6, 1, 1, 1, 2, 1]);
});
for (const [name, change] of [
  ['new version', 'UPDATE files SET primary_entity=1, size=8 WHERE id=30'],
  ['missing link', 'DELETE FROM file_entities WHERE entity_id=2'],
  ['removed destination', 'DELETE FROM files WHERE id=20'],
  ['revoked share', 'UPDATE shares SET deleted_at=now()'],
  ['expired share', "UPDATE shares SET expires=now()-interval '1 second'"],
  ['changed share target', 'UPDATE shares SET file_shares=10'],
  ['changed share options', 'UPDATE shares SET props=\'{"disable_download":true}\''],
  ['changed password', "UPDATE shares SET password='changed'"],
  ['changed price', 'UPDATE shares SET score=1'],
]) {
  test(`${name} before publication leaves both counters and references untouched`, async () => {
    await assert.rejects(duringSave(async publish => {
      await db.exec(change);
      return publish();
    }));
    assert.equal(await copy(), null);
    assert.deepEqual(await ledger(), [0, 0, 2, 1, 1, 1]);
  });
}
test('a competing insert rolls back all effects on a late name conflict', async () => {
  await assert.rejects(duringSave(async publish => {
    await db.exec("INSERT INTO files(id,type,name,owner_id,file_children) VALUES (31,0,'shared.txt',2,20)");
    return publish();
  }), { code: '23505' });
  assert.equal((await copy()).id, 31);
  assert.deepEqual(await ledger(), [0, 0, 2, 1, 1, 1]);
});
test('insufficient storage or an exhausted share does not consume the other allowance', async () => {
  await db.exec('UPDATE users SET storage=1 WHERE id=2');
  await assert.rejects(save(), /exceed your storage quota/);
  assert.deepEqual(await ledger(), [1, 0, 2, 1, 1, 1]);
  await db.exec('UPDATE shares SET remain_downloads=0');
  await assert.rejects(save(), /Download limit/);
  assert.equal(await copy(), null);
  assert.deepEqual(await ledger(), [1, 0, 0, 1, 1, 1]);
});
test('empty shares need no entity or new capacity and still count a download', async () => {
  await db.exec('UPDATE files SET primary_entity=null,size=0 WHERE id=30; UPDATE users SET storage=9 WHERE id=2');
  await save();
  assert.equal((await copy()).primary_entity, null);
  assert.deepEqual(await ledger(), [9, 1, 1, 1, 1, 1]);
});
test('unlimited shares and storage still record usage', async () => {
  await db.exec('UPDATE shares SET remain_downloads=null,props=null; UPDATE users SET storage=6 WHERE id=2');
  ctx.maxStorage = null;
  try {
    await save();
    assert.deepEqual(await ledger(), [12, 1, null, 1, 2, 1]);
  } finally { ctx.maxStorage = 6; }
});
test('a legacy JSON string containing the same share options still allows saving', async () => {
  await db.exec(`UPDATE shares SET props=to_jsonb('{"writable":true}'::text)`);
  await save();
  assert.deepEqual(await ledger(), [6, 1, 1, 1, 2, 1]);
});
test('changes to write permissions take effect without waiting for a cache TTL', async () => {
  assert.equal((await shares.infoBundle(1)).share.props.writable, true);
  await db.exec(`UPDATE shares SET props='{"writable":false}' WHERE id=1`);
  assert.equal((await shares.infoBundle(1)).share.props.writable, false);
  await db.exec('UPDATE shares SET deleted_at=now() WHERE id=1');
  assert.equal(await shares.infoBundle(1), null);
});
test('revoked and expired shares cannot reserve another download', async () => {
  await db.exec("UPDATE shares SET expires=now()-interval '1 minute'");
  assert.equal(await shares.reserveShareDownload(1), false);
  await db.exec('UPDATE shares SET expires=null, deleted_at=now()');
  assert.equal(await shares.reserveShareDownload(1), false);
});
test('retrying a purge after a database error cannot release a surviving file twice', async () => {
  await db.exec(`
    INSERT INTO files(id,type,name,owner_id,size,primary_entity,file_children,storage_policy_files)
      VALUES (31,0,'copy.txt',1,6,2,10,1);
    INSERT INTO file_entities VALUES (31,2);
    UPDATE entities SET reference_count=2 WHERE id=2;
  `);
  ctx.directLinks.deleteByFileIds = async () => { throw Error('database interrupted'); };
  await assert.rejects(fs.purgeBatch([31]), /database interrupted/);
  ctx.directLinks.deleteByFileIds = async () => {};
  await fs.purgeBatch([31]);
  assert.equal((await entities.byId(2))?.reference_count, 1);
  assert.equal(await files.byId(31), null);
  assert.equal((await files.byId(30)).primary_entity, 2);
});
test('batch deletion removes all links and combines creator and recipient refunds', async () => {
  await save();
  await db.exec('UPDATE users SET storage=17 WHERE id=1');
  const saved = await copy();
  await fs.purgeBatch([saved.id, 30, saved.id]);
  assert.deepEqual(await counts(), []);
  assert.deepEqual((await sql`SELECT storage FROM users`).map(r => Number(r.storage)), [0,0]);
});

const owner = { id: 1, group: { id: 1 } };
function personalFiles(deleted, permitted = true) {
  return new FileSystemService({
    ...ctx, env: {}, user: owner, requireUser: () => owner,
    resolvePolicy: async () => ({ id: 1 }),
    requireGroupPermission() { if (!permitted) throw Error('advanced delete denied'); },
    driverFor: () => ({ delete: async keys => { deleted.push(...keys); return []; } }),
    settings: { ...ctx.settings, get: () => '{"delete_file":false,"copy_from":false,"copy_to":false}' },
  });
}
const permanent = { unlinkOnly: true, skipSoftDelete: true };
test('unlink removes records and refunds storage without issuing a storage delete, even on cleanup', async () => {
  await db.exec('UPDATE users SET storage=17 WHERE id=1');
  const deleted = [];
  const personal = personalFiles(deleted);
  await personal.delete([URI.my('/shared.txt')], permanent);
  assert.deepEqual(deleted, []);
  assert.equal(await files.byId(30), null);
  assert.deepEqual(await counts(), []);
  assert.equal(Number((await sql`SELECT storage FROM users WHERE id=1`)[0].storage), 0);
  assert.equal(await personal.collectStaleEntities(), 0);
  assert.deepEqual(deleted, []);
});
test('an interrupted unlink leaves no orphan for background deletion', async () => {
  const deleted = [];
  const personal = personalFiles(deleted);
  const result = await entities.purgeFiles([30], true);
  assert.deepEqual(result.garbage, []);
  await db.exec("UPDATE entities SET updated_at=now()-interval '2 days'");
  await personal.collectStaleEntities();
  assert.deepEqual(deleted, []);
  assert.deepEqual(await counts(), []);
});
test('unlink on a folder keeps shared content linked and a subsequent normal purge deletes it once', async () => {
  await save();
  await db.exec("INSERT INTO files(id,type,name,owner_id,file_children) VALUES (40,1,'folder',1,10); UPDATE files SET file_children=40 WHERE id=30");
  const deleted = [];
  const personal = personalFiles(deleted);
  await personal.delete([URI.my('/folder')], permanent);
  assert.deepEqual(deleted, []);
  assert.equal(await files.byId(30), null);
  assert.equal(await files.byId(40), null);
  assert.deepEqual(await counts(), [1]);
  assert.equal((await copy()).primary_entity, 2);
  await personal.purgeByIds([(await copy()).id]);
  assert.deepEqual(deleted, ['current']);
  assert.equal(await usage(), 0);
});
test('mixed shares cannot skip the group check or partially unlink personal files', async () => {
  const deleted = [];
  const personal = personalFiles(deleted, false);
  await assert.rejects(personal.delete([URI.my('/shared.txt')], permanent), /denied/);
  for (const allowed of [false, true]) {
    await assert.rejects(personalFiles(deleted, allowed).delete([URI.my('/shared.txt'), URI.share('1')], permanent));
    assert.ok(await files.byId(30));
    assert.deepEqual(deleted, []);
  }
});
test('ordinary permanent deletion still removes the physical objects', async () => {
  const deleted = [];
  await personalFiles(deleted).delete([URI.my('/shared.txt')], { skipSoftDelete: true });
  assert.deepEqual(deleted.sort(), ['current','old','thumb']);
});
test('purge retains only failed keys and a retry does not issue another refund', async () => {
  await db.exec('UPDATE users SET storage=25 WHERE id=1');
  const calls = [];
  let offline = false;
  const storage = { delete: async keys => {
    calls.push([...keys].sort());
    if (offline) throw Error('offline');
    return calls.length === 1 ? ['old'] : [];
  } };
  const service = new FileSystemService({ ...ctx, driverFor: () => storage });
  await service.purgeByIds([30]);
  assert.deepEqual(await sql`SELECT source, reference_count FROM entities`, [{ source: 'old', reference_count: 0 }]);
  assert.equal((await ctx.users.byId(1)).storage, 8);
  await db.exec("UPDATE entities SET updated_at = now() - interval '25 hours'");
  offline = true;
  assert.equal(await service.collectStaleEntities(), 0);
  offline = false;
  assert.equal(await service.collectStaleEntities(), 1);
  assert.equal(await service.collectStaleEntities(), 0);
  assert.deepEqual(calls, [['current', 'old', 'thumb'], ['old'], ['old']]);
  assert.equal((await ctx.users.byId(1)).storage, 8);
});
test('a missing policy or storage outage leaves detached versions available for cleanup', async () => {
  const service = new FileSystemService({
    ...ctx, user: owner, requireUser: () => owner, policies: { byIds: async () => [] },
  });
  service.mustResolve = () => files.byId(30);
  await service.deleteVersion(URI.my('/shared.txt'), 1);
  assert.equal((await entities.byId(1))?.reference_count, 0);
  assert.equal((await files.byId(30)).primary_entity, 2);
  await service.purgeByIds([30]);
  assert.deepEqual(await counts(), [0,0,0]);
});
test('administrative cleanup reports confirmed removals and never refunds detached objects twice', async () => {
  await db.exec(`
    DELETE FROM file_entities WHERE entity_id IN (1,3);
    UPDATE entities SET reference_count = 0 WHERE id IN (1,3);
    UPDATE users SET storage=19 WHERE id=1;
  `);
  const app = new Hono();
  const calls = [];
  const admin = { ...ctx, driverFor: () => ({
    delete: async keys => { calls.push(...keys); return ['thumb']; },
  }) };
  app.use('*', async (c, next) => { c.set('ctx', admin); await next(); });
  app.route('/', adminContentRoutes);
  const res = await app.request('/entity/batch/delete', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: [1,2,3,1] }),
  });
  const { data } = await res.json();
  assert.deepEqual([data.deleted, data.skipped], [1,2]);
  assert.deepEqual(calls.sort(), ['old','thumb']);
  assert.equal((await ctx.users.byId(1)).storage, 19);
  assert.deepEqual(await counts(), [1,0]);
});
test('explicit calibration clears legacy orphan drift without reallocating shared file charges', async () => {
  await save(); // the recipient paid 6 for a file whose entity belongs to the creator
  await db.exec(`
    DELETE FROM file_entities WHERE entity_id=1;
    UPDATE entities SET reference_count=0 WHERE id=1;
    UPDATE users SET storage=17 WHERE id=1;
  `);
  const app = new Hono();
  app.use('*', async (c, next) => { c.set('ctx', ctx); await next(); });
  app.route('/', adminContentRoutes);
  const response = await app.request('/entity/batch/delete', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: [1] }),
  });
  assert.equal((await response.json()).data.deleted, 1);
  assert.equal((await ctx.users.byId(1)).storage, 17, 'orphan deletion cannot infer the original payer');
  for (let i = 0; i < 2; i++) {
    for (const uid of [1, 2]) {
      const result = await app.request('/user/' + uid + '/calibrate', { method: 'POST' });
      assert.equal((await result.json()).code, 0);
    }
    assert.deepEqual(await sql`SELECT storage::int FROM users ORDER BY id`, [{ storage: 9 }, { storage: 6 }]);
  }
});
test('calibration ignores free copies and drops the last stale debit when no charged links remain', async () => {
  await db.exec(`
    UPDATE file_entities SET quota_owner=NULL, quota_amount=0;
    UPDATE users SET storage=17 WHERE id=1;
  `);
  assert.equal(await ctx.users.recalcStorage(1), 0);
  assert.equal((await ctx.users.byId(1)).storage, 0);
  assert.equal((await entities.listByFile(30)).length, 3);
});
test('final cleanup cannot detach live, pending or linked entities', async () => {
  await db.exec(`
    UPDATE entities SET reference_count = 0 WHERE id = 1;
    INSERT INTO entities (id,type,source,size,reference_count,storage_policy_entities,created_by,upload_session_id)
      VALUES (4,0,'pending',1,0,1,1,gen_random_uuid());
  `);
  await entities.hardDelete([1,2,3,4]);
  assert.deepEqual(await counts(), [0,1,1,0]);
  assert.equal((await entities.listByFile(30)).length, 3);
});
test('a retry never deletes a reused storage key under the same policy', async () => {
  await db.exec(`
    INSERT INTO entities (id,type,source,size,reference_count,storage_policy_entities,created_by,updated_at)
      VALUES (4,0,'current',1,0,1,1,now() - interval '25 hours');
  `);
  const calls = [];
  assert.equal(await personalFiles(calls).collectStaleEntities(), 0);
  assert.deepEqual(calls, []);
  assert.equal((await entities.byId(2)).reference_count, 1);
});
test('cleanup rechecks key ownership after storage confirms a batch', async () => {
  await db.exec(`
    INSERT INTO entities(type,source,size,reference_count,storage_policy_entities,created_by)
      VALUES (0,'reused',1,0,1,1),(0,'pending',1,0,1,1),(0,'other-policy',1,0,1,1);
  `);
  const storage = { delete: async keys => {
    assert.deepEqual(keys.sort(), ['other-policy','pending','reused']);
    // Simulate an independent writer committing during the provider round trip.
    await db.exec(`
      INSERT INTO entities(type,source,size,reference_count,storage_policy_entities,created_by,upload_session_id)
        VALUES (0,'reused',1,1,1,1,NULL),(0,'pending',1,0,1,1,gen_random_uuid()),
               (0,'other-policy',1,1,2,1,NULL);
    `);
    return [];
  } };
  const service = new FileSystemService({ ...ctx, driverFor: () => storage });
  assert.equal(await service.recycleEntities([4,5,6]), 1);
  assert.deepEqual((await sql`SELECT id FROM entities WHERE id>=4 ORDER BY id`).map(r => r.id), [4,5,7,8,9]);
});
test('an upload or import cannot claim a key while storage deletion is in flight', async () => {
  await db.exec(`INSERT INTO entities(type,source,size,reference_count,storage_policy_entities,created_by)
    VALUES (0,'retired',1,0,1,1)`);
  const write = () => entities.create({ type: 0, size: 1, source: 'retired', policyId: 1,
    createdBy: 1, uploadSessionId: crypto.randomUUID() });
  let finish, started;
  const waiting = new Promise(resolve => { started = resolve; });
  const response = new Promise(resolve => { finish = resolve; });
  const service = new FileSystemService({ ...ctx, driverFor: () => ({
    delete: async () => { started(); return response; },
  }) });
  const deletion = service.recycleEntities([4]);
  await Promise.race([waiting, deletion.then(() => assert.fail('expected a storage request'))]);
  try {
    await assert.rejects(write(), /cleanup/);
    await assert.rejects(entities.retain([2,4]), /unavailable/);
    assert.equal((await entities.byId(2)).reference_count, 1);
  } finally {
    finish([]);
    await deletion;
  }
  assert.equal(await deletion, 1);
  assert.equal((await write()).source, 'retired');
});
test('unlink cannot silently turn a soft delete into a purge, and works on existing trash', async () => {
  const deleted = [];
  const personal = personalFiles(deleted);
  await assert.rejects(personal.delete([URI.my('/shared.txt')], { unlinkOnly: true }), /permanent/);
  assert.equal((await files.byId(30)).file_children, 10);
  await db.exec("UPDATE files SET file_children=NULL,name='discarded' WHERE id=30");
  await personal.delete([URI.trash('/discarded')], { unlinkOnly: true });
  assert.equal(await files.byId(30), null);
  assert.deepEqual(deleted, []);
});

const duplicate = () => personalFiles([]).moveOrCopy([URI.my('/shared.txt')], URI.my(), true, 'second.txt');
test('a failed personal copy rolls back the file and all its reference counts', async t => {
  const index = t.mock.method(SearchService.prototype, 'copy', async () => {});
  await db.exec('ALTER TABLE file_entities ADD CONSTRAINT no_duplicate CHECK (file_id=30 OR entity_id<>2)');
  try {
    await assert.rejects(duplicate(), /no_duplicate/);
    assert.equal(index.mock.callCount(), 0);
    assert.equal(await files.childByName(10, 'second.txt'), null);
    assert.deepEqual(await counts(), [1,1,1]);
  } finally { await db.exec('ALTER TABLE file_entities DROP CONSTRAINT no_duplicate'); }
});
test('personal copies include completed versions and thumbnails but never live uploads or another charge', async t => {
  const index = t.mock.method(SearchService.prototype, 'copy', async ({ dstFileId, dstEntityId }) => {
    assert.equal((await files.byId(dstFileId)).primary_entity, dstEntityId);
    assert.ok((await entities.listByFile(dstFileId)).some(e => e.id === dstEntityId));
  });
  await db.exec(`
    UPDATE files SET props='{"color":"blue"}' WHERE id=30;
    INSERT INTO entities(type,source,size,reference_count,storage_policy_entities,created_by,upload_session_id)
      VALUES (0,'pending',1,1,1,1,'d2c94ab6-50fc-4a54-8e55-65436f46fa25');
    INSERT INTO file_entities VALUES (30,4);
  `);
  await duplicate();
  const second = await files.childByName(10, 'second.txt');
  assert.equal(index.mock.callCount(), 1);
  assert.deepEqual(index.mock.calls[0].arguments[0], {
    srcFileId: 30, dstFileId: second.id, dstOwnerId: 1, dstEntityId: 2,
  });
  assert.equal(second.primary_entity, 2);
  assert.equal(second.encrypted, true);
  assert.deepEqual(second.props, { color: 'blue' });
  assert.deepEqual(await sql`SELECT DISTINCT quota_owner, quota_amount::int FROM file_entities WHERE file_id=${second.id}`,
    [{ quota_owner: null, quota_amount: 0 }]);
  assert.deepEqual((await entities.listByFile(second.id)).map(e => e.id).sort(), [1,2,3]);
  assert.deepEqual(await counts(), [2,2,2,1]);
});
test('a missing primary version cannot leave a copy pointing at an unrelated entity', async () => {
  await db.exec('DELETE FROM file_entities WHERE file_id=30 AND entity_id=2');
  await assert.rejects(duplicate());
  assert.equal(await files.childByName(10, 'second.txt'), null);
  assert.deepEqual(await counts(), [1,1,1]);
});
test('a stale copy cannot publish an old version after the source changes', async () => {
  const source = await files.byId(30);
  assert.equal(await files.selectVersion(30, 1), true);
  await assert.rejects(personalFiles([]).copyRecursive(source, 10, 1, 'second.txt'));
  assert.equal(await files.childByName(10, 'second.txt'), null);
  assert.deepEqual(await counts(), [1,1,1]);
});
test('empty files can still be copied without allocating an entity', async () => {
  await db.exec("INSERT INTO files(id,type,name,owner_id,file_children) VALUES (40,0,'empty',1,10)");
  await personalFiles([]).moveOrCopy([URI.my('/empty')], URI.my(), true, 'second.txt');
  assert.equal((await files.childByName(10, 'second.txt')).primary_entity, null);
  assert.deepEqual(await counts(), [1,1,1]);
});

test('recursive copies retain their completed child versions and reject symbolic targets', async () => {
  await db.exec(`
    INSERT INTO files(id,type,name,owner_id,file_children) VALUES (40,1,'folder',1,10),(41,1,'shortcut',1,10);
    UPDATE files SET file_children=40 WHERE id=30;
    UPDATE files SET is_symbolic=true WHERE id=41;
  `);
  const personal = personalFiles([]);
  await personal.moveOrCopy([URI.my('/folder')], URI.my(), true, 'another');
  const folder = await files.childByName(10, 'another');
  assert.equal((await files.childByName(folder.id, 'shared.txt')).primary_entity, 2);
  assert.deepEqual(await counts(), [2,2,2]);
  await assert.rejects(personal.moveOrCopy([URI.my('/shortcut')], URI.my(), true, 'broken'));
  assert.equal(await files.childByName(10, 'broken'), null);
  assert.equal(await files.copyEntry(await files.byId(30), 41, 'broken', 1), null);
  assert.equal(await files.copyEntry(await files.byId(30), 20, 'foreign', 1), null);
  assert.deepEqual(await counts(), [2,2,2]);
});

if (process.env.INCLUDE_PG === '1') {
  async function waitForBlockedWriters(tx, count) {
    for (let i = 0; i < 200; i++) {
      await tx`SELECT pg_stat_clear_snapshot()`;
      const [row] = await tx`
        SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock' AND state = 'active'
      `;
      if (row.n === count) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw Error(`expected ${count} blocked writer(s)`);
  }
  async function withShareDatabase(check) {
    const { withLocalDatabase } = await import('../scripts/fixtures/local-postgres.mjs');
    await withLocalDatabase(async pg => {
      for (const file of migrations) {
        await pg.unsafe(await readFile('migrations/' + file + '.sql', 'utf8')).simple();
      }
      await pg.unsafe(`
        INSERT INTO groups(id,name) VALUES (1,'group');
        INSERT INTO users(id,email,nick,group_users) VALUES
          (1,'a@example.invalid','a',1),(2,'b@example.invalid','b',1);
        INSERT INTO storage_policies(id,name,type) VALUES (1,'bucket','s3');
        INSERT INTO entities(type,source,size,storage_policy_entities) VALUES (0,'x',6,1);
        INSERT INTO files(id,type,name,owner_id) VALUES (10,1,'',1),(20,1,'',2);
        INSERT INTO files(id,type,name,owner_id,size,primary_entity,file_children)
          VALUES (30,0,'shared.txt',1,6,1,10),(21,1,'sub',2,0,null,20);
        INSERT INTO file_entities VALUES (30,1,1,6);
        INSERT INTO shares(id,user_shares,file_shares,remain_downloads) VALUES (1,1,30,2);
      `).simple();
      const sql = buildPgSql(pg);
      const users = new UserRepo(sql), files = new FileRepo(sql), shares = new ShareRepo(sql);
      const save = (parent, maxStorage) => {
        const service = new ShareService({ ...ctx, files, users, shares, maxStorage }, {
          mustResolve: () => files.byId(parent), invalidateDirList: async () => {},
        });
        service.resolveShareSource = async () => ({ share: await shares.byId(1), file: await files.byId(30) });
        return service.saveToMyFiles('share', '', 'cloudreve://my/');
      };
      await check(pg, save, users);
    });
  }
  test('calibration while a save waits for its destination cannot erase a debit', () =>
    withShareDatabase(async (pg, save, users) => {
      let saving;
      await pg.begin(async tx => {
        await tx`SELECT id FROM files WHERE id=20 FOR UPDATE`;
        saving = save(20, 6);
        await waitForBlockedWriters(tx, 1);
        assert.equal(await users.recalcStorage(2), 0);
      });
      await saving;
      assert.equal(Number((await pg`SELECT storage FROM users WHERE id=2`)[0].storage), 6);
      assert.equal(await users.recalcStorage(2), 6);
    }));
  test('a direct download can take the last slot while a save waits for the share lock', () =>
    withShareDatabase(async (pg, save) => {
      await pg`UPDATE shares SET remain_downloads=1`;
      let saving;
      await pg.begin(async tx => {
        assert.equal(await new ShareRepo(tx).reserveShareDownload(1), true);
        saving = assert.rejects(save(20, 6), /Download limit/);
        await waitForBlockedWriters(tx, 1);
      });
      await saving;
      const [row] = await pg`
        SELECT storage::int, downloads, remain_downloads, reference_count,
          (SELECT count(*)::int FROM files WHERE type=0 AND owner_id=2) AS copies
        FROM users CROSS JOIN shares CROSS JOIN entities WHERE users.id=2
      `;
      assert.deepEqual(row, { storage: 0, downloads: 1, remain_downloads: 0, reference_count: 1, copies: 0 });
    }));
  for (const [remaining, limit, error] of [[1, 12, /Download limit/], [2, 6, /storage quota/]]) {
    test(`two saves compete for ${remaining} download(s) and ${limit} bytes`, () =>
      withShareDatabase(async (pg, save, users) => {
        let attempts;
        await pg`UPDATE shares SET remain_downloads=${remaining}`;
        await pg.begin(async tx => {
          await tx`SELECT id FROM users WHERE id=2 FOR UPDATE`;
          attempts = Promise.allSettled([save(20, limit), save(21, limit)]);
          await waitForBlockedWriters(tx, 2);
        });
        const results = await attempts;
        assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
        assert.match(results.find(r => r.status === 'rejected').reason.message, error);
        const [row] = await pg`
          SELECT storage::int, downloads, remain_downloads, reference_count,
            (SELECT count(*)::int FROM files WHERE type=0 AND owner_id=2) AS copies,
            (SELECT sum(quota_amount)::int FROM file_entities WHERE quota_owner=2) AS billed
          FROM users CROSS JOIN shares CROSS JOIN entities WHERE users.id=2
        `;
        assert.deepEqual(row, { storage: 6, downloads: 1, remain_downloads: remaining - 1,
          reference_count: 2, copies: 1, billed: 6 });
        assert.equal(await users.recalcStorage(2), 6);
      }));
  }
  test('calibration sees changes committed while waiting for the account lock', async () => {
    const { withLocalDatabase } = await import('../scripts/fixtures/local-postgres.mjs');
    await withLocalDatabase(async pg => {
      for (const file of migrations) {
        await pg.unsafe(await readFile('migrations/' + file + '.sql', 'utf8')).simple();
      }
      await pg.unsafe(`
        INSERT INTO groups(id,name) VALUES (1,'group');
        INSERT INTO users(id,email,nick,group_users,storage) VALUES (1,'u@example.invalid','u',1,8);
        INSERT INTO storage_policies(id,name,type) VALUES (1,'bucket','s3');
        INSERT INTO entities(type,source,size,reference_count,storage_policy_entities) VALUES (0,'x',4,1,1);
        INSERT INTO files(type,name,owner_id,size,primary_entity) VALUES (0,'file',1,4,1);
      `).simple();
      const users = new UserRepo(buildPgSql(pg));
      let calibration;
      await pg.begin(async tx => {
        await tx`UPDATE users SET storage=storage+4 WHERE id=1`;
        await tx`INSERT INTO file_entities(file_id,entity_id,quota_owner,quota_amount) VALUES (1,1,1,4)`;
        calibration = users.recalcStorage(1);
        await waitForBlockedWriters(tx, 1);
      });
      assert.equal(await calibration, 4);
      assert.equal(Number((await pg`SELECT storage FROM users WHERE id=1`)[0].storage), 4);
    });
  });
  test('native PostgreSQL writers wait for a final release and respect the retired key', async () => {
    const { withLocalDatabase } = await import('../scripts/fixtures/local-postgres.mjs');
    await withLocalDatabase(async pg => {
      for (const file of migrations) {
        await pg.unsafe(await readFile('migrations/' + file + '.sql', 'utf8')).simple();
      }
      await pg.unsafe(`
        INSERT INTO storage_policies(id,name,type) VALUES (1,'bucket','s3');
        INSERT INTO entities(type,source,size,reference_count,storage_policy_entities)
          VALUES (0,'same',4,1,1);
      `).simple();
      const repo = new EntityRepo(buildPgSql(pg));
      const write = () => repo.create({ type: 0, size: 4, source: 'same', policyId: 1,
        createdBy: null, uploadSessionId: crypto.randomUUID() });
      let attempts;
      await pg.begin(async tx => {
        await new EntityRepo(tx).release([1]);
        attempts = Promise.allSettled([write(), repo.retain([1])]);
        await waitForBlockedWriters(tx, 2);
      });
      const [upload, retain] = await attempts;
      assert.match(upload.reason.message, /cleanup/);
      assert.match(retain.reason.message, /unavailable/);
      assert.equal((await repo.recyclableByIds([1])).length, 1);
      assert.equal(await repo.hardDelete([1]), 1);
      assert.equal((await write()).source, 'same');
    });
  });
  test('selection, personal copy and WebDAV overwrite all wait for a concurrent detach', async () => {
    const { withLocalDatabase } = await import('../scripts/fixtures/local-postgres.mjs');
    await withLocalDatabase(async pg => {
      for (const file of migrations) {
        await pg.unsafe(await readFile('migrations/' + file + '.sql', 'utf8')).simple();
      }
      await pg.unsafe(`
        INSERT INTO groups(id,name) VALUES (1,'group');
        INSERT INTO users(id,email,nick,group_users) VALUES (1,'u@example.invalid','u',1);
        INSERT INTO storage_policies(id,name,type) VALUES (1,'bucket','s3');
        INSERT INTO entities(type,source,size,reference_count,storage_policy_entities)
          VALUES (0,'old',4,2,1),(0,'current',5,1,1);
        INSERT INTO files(type,name,owner_id,size,primary_entity) VALUES (0,'one',1,5,2),(0,'two',1,4,1);
        INSERT INTO files(id,type,name,owner_id) VALUES (10,1,'',1);
        UPDATE files SET file_children=10 WHERE type=0;
        INSERT INTO file_entities VALUES (1,1),(1,2),(2,1);
      `).simple();
      const repo = new FileRepo(pg);
      const first = await repo.byId(1);
      const second = await repo.byId(2);
      let operations;
      await pg.begin(async tx => {
        assert.equal(await new EntityRepo(tx).detachVersion(1, 1), true);
        operations = Promise.all([
          repo.selectVersion(1, 1),
          repo.copyEntry(first, 10, 'duplicate', 1),
          repo.replaceFile(first, second, true),
        ]);
        await waitForBlockedWriters(tx, 3);
      });
      const [selected, duplicate, replacement] = await operations;
      assert.equal(selected, false);
      assert.equal((await repo.byId(1)).primary_entity, 2);
      assert.equal((await repo.byId(2)).primary_entity, 1);
      for (const published of [duplicate, replacement]) {
        assert.equal(published.primary_entity, 2);
        assert.deepEqual((await new EntityRepo(pg).listByFile(published.id)).map(e => e.id), [2]);
      }
    });
  });
  test('concurrent purge requests cannot release the other copy on native PostgreSQL', async () => {
    const { withLocalDatabase } = await import('../scripts/fixtures/local-postgres.mjs');
    await withLocalDatabase(async pg => {
      for (const file of migrations) {
        await pg.unsafe(await readFile('migrations/' + file + '.sql', 'utf8')).simple();
      }
      await pg.unsafe(`
        INSERT INTO groups(id,name) VALUES (1,'group');
        INSERT INTO users(id,email,nick,group_users,storage) VALUES (1,'u@example.invalid','u',1,4);
        INSERT INTO storage_policies(id,name,type) VALUES (1,'bucket','s3');
        INSERT INTO entities(type,source,size,reference_count,storage_policy_entities,created_by)
          VALUES (0,'original',4,2,1,1);
        INSERT INTO files(type,name,owner_id,size,primary_entity) VALUES (0,'one',1,4,1),(0,'two',1,4,1);
        INSERT INTO file_entities VALUES (1,1,NULL,0),(2,1,1,4);
      `).simple();
      const repo = new EntityRepo(pg);
      const remove = id => Promise.all(Array.from({ length: 6 }, () => repo.purgeFiles([id])));
      const first = await remove(1);
      assert.equal(first.flatMap(r => r.garbage).length, 0);
      assert.equal((await repo.byId(1)).reference_count, 1);
      assert.equal(Number((await pg`SELECT storage FROM users`)[0].storage), 4);
      const last = await remove(2);
      assert.equal(last.flatMap(r => r.garbage).length, 1);
      assert.deepEqual(last.flatMap(r => r.refunded), [1]);
      assert.equal(Number((await pg`SELECT storage FROM users`)[0].storage), 0);
      await pg.unsafe(`
        INSERT INTO entities(type,source,size,reference_count,storage_policy_entities,created_by)
          VALUES (0,'keep',4,2,1,1);
        INSERT INTO files(type,name,owner_id,size,primary_entity) VALUES (0,'a',1,4,2),(0,'b',1,4,2);
        INSERT INTO file_entities VALUES (3,2,NULL,0),(4,2,1,4);
        UPDATE users SET storage=4;
      `).simple();
      const unlink = await Promise.all([3,4].map(id => repo.purgeFiles([id], true)));
      assert.deepEqual(unlink.flatMap(r => r.garbage), []);
      assert.deepEqual(unlink.flatMap(r => r.refunded), [1]);
      assert.equal(await repo.byId(2), null);
      assert.equal(Number((await pg`SELECT storage FROM users`)[0].storage), 0);
    });
  });
}
