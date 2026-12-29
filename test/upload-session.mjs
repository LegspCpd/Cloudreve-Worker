import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const outfile = path.resolve('.tmpbuild/upload-session.mjs');
await build({ stdin: { contents: `export * from './src/services/upload';
  export { FileSystemService } from './src/services/fs';`, resolveDir: process.cwd() }, bundle: true, platform: 'node',
  format: 'esm', packages: 'external', alias: { 'cloudflare:sockets': './src/esa/socket-stub.ts' }, outfile });
const { UploadService, FileSystemService } = await import(pathToFileURL(outfile));

function fixture() {
  const owner = { id: 11, status: 'active' };
  const policy = { id: 4, type: 's3', access_key: 'fixture' };
  const session = {
    uid: 11, id: 'session', expireAt: Date.now() + 60000, size: 4, chunkSize: 2,
    policy, callbackSecret: 'key', fileId: 21, entityId: 22,
  };
  const writes = [];
  const driver = {
    async token() { return { chunk_size: 2 }; },
    async writeChunk() { writes.push('chunk'); },
    async completeUpload() {},
    async meta() { return { size: 4 }; },
    async cancelToken() { writes.push('cancel'); },
  };
  const ctx = {
    user: owner, requireUser() { return this.user; },
    sql: async () => [],
    env: { KV: {
      async get(key) { return key.includes('upload_session:') ? JSON.stringify(session) : null; },
      async put(key, value) { if (key.includes('upload_session:')) Object.assign(session, JSON.parse(value)); },
      async delete() { writes.push('delete'); },
    } },
    codec: { encodePolicyID: () => 'fixture' },
    settings: { uploadSessionTTL: 900 }, driverFor: () => driver, preferredPolicy: () => policy,
    users: { byIdWithGroup: async () => owner }, withUser: () => ctx,
    maxStorageFor: () => 100, assertCapacity() {},
    files: { byId: async () => ({ id: 21 }), childByName: async () => null,
      createFileIfAbsent: async () => ({ row: { id: 21 }, created: true }) },
    entities: { create: async () => ({ id: 22 }), commitUpload: async () => { writes.push('claim'); return 'duplicate'; } },
  };
  const service = new UploadService(ctx, {
    resolve: async uri => uri.isRoot
      ? { id: 10, type: 1, owner_id: 11 }
      : { id: 21, type: 0, owner_id: 11, file_children: 10, name: uri.name },
    shareWriteOwner: async () => 11,
  });
  return { session, writes, driver, ctx, service };
}

test('reject malformed lengths before resolving the destination', async () => {
  const { service } = fixture();
  for (const size of [NaN, Infinity, 1.5, 2 ** 53, -1]) {
    await assert.rejects(service.createSession({ uri: 'cloudreve://my/a', size }), /Invalid file size/);
  }
});
test('sentinel retention does not extend the upload deadline', async () => {
  const { service, session } = fixture();
  session.expireAt = Date.now() - 1;
  assert.equal(await service.loadSession(session.id), null);
  await assert.rejects(service.completeByCallback(session.id, 'key'), /expired/);
});
test('recheck node storage affinity at prepare time', async () => {
  const { service, ctx } = fixture();
  ctx.preferredPolicy = async () => ({ type: 'local', node_id: 3 });
  await assert.rejects(service.createSession({
    uri: 'cloudreve://my/file', size: 4, nodeId: 2,
  }), /cannot write/);
});
test('share uploads charge the owner but bind mutations to the original visitor', async () => {
  const { service, session, ctx, writes } = fixture();
  ctx.user = { id: 7 };
  await service.createSession({ uri: 'cloudreve://share@share/a', size: 4 });
  assert.equal(session.uid, 11);
  assert.equal(session.visitorId, 7);
  const chunk = (secret = session.callbackSecret) => service.uploadChunk(session.id, 0, new Response('ok').body, 2, secret);
  await assert.rejects(chunk('wrong'), /credential/i);
  await chunk();
  ctx.user = { id: 8 };
  await assert.rejects(chunk(), /Unauthorized/);
  await assert.rejects(service.deleteSession(session.id), /Unauthorized/);
  assert.deepEqual(writes, ['chunk']);
});
function sharedCallback() {
  const { session, ctx, driver, writes } = fixture();
  const visitor = { id: 7, group: { id: 3 }, status: 'active' };
  const owner = ctx.user;
  const share = { id: 1, user_shares: owner.id, remain_downloads: null, props: { writable: true } };
  const folder = { id: 10, owner_id: owner.id, type: 1, file_children: 2 };
  const target = { id: 21, owner_id: owner.id, type: 0, name: 'a', file_children: folder.id };
  Object.assign(session, { viaShare: true, visitorId: visitor.id, shareUri: 'cloudreve://link@share/a' });
  // Direct callbacks carry a session secret and no signed-in user.
  ctx.user = undefined;
  ctx.codec.decodeShareID = () => share.id;
  ctx.shares = { infoBundle: async () => ({ share, owner, file: folder }) };
  ctx.files.childByName = async (id, name) => id === target.file_children && name === target.name ? target : null;
  ctx.files.byId = async () => target;
  ctx.users.byIdWithGroup = async id => id === visitor.id ? visitor : owner;
  ctx.withUser = user => ({ ...ctx, user });
  ctx.viewerPermissions = async () => ({ enabled: () => true });
  driver.completeUpload = async () => { writes.push('finish'); };
  ctx.entities.markRecyclable = async (entity, id) => {
    assert.deepEqual([entity, id], [session.entityId, session.id]);
    return { source: 'pending' };
  };
  ctx.entities.recyclableByIds = async ids => {
    assert.deepEqual(ids, [session.entityId]);
    return [{ source: 'pending' }];
  };
  driver.delete = async paths => { assert.deepEqual(paths, ['pending']); writes.push('remove'); return []; };
  ctx.entities.hardDelete = async ids => { assert.deepEqual(ids, [session.entityId]); writes.push('retire'); };
  const service = new UploadService(ctx, new FileSystemService(ctx));
  return { visitor, share, target, ctx, session, driver, writes, complete: () => service.completeByCallback(session.id, 'key') };
}

test('a direct callback checks the original visitor against the current share ACL', async () => {
  const { visitor, share, ctx, writes, complete } = sharedCallback();
  share.props.acl = { users: [visitor.id] };
  ctx.entities.commitUpload = async (session, limit, previous, location) => {
    assert.equal(session.uid, 11);
    assert.deepEqual(location, { parentId: 10, name: 'a' });
    writes.push('claim');
    return 'duplicate';
  };
  await complete();
  assert.deepEqual(writes, ['finish', 'claim', 'delete']);
});
test('a direct callback cannot replace the original visitor with an anonymous viewer', async () => {
  for (const change of ['disabled', 'missing', 'unavailable']) {
    const { visitor, ctx, session, writes, complete } = sharedCallback();
    if (change === 'disabled') visitor.status = 'manual_banned';
    if (change === 'missing') delete session.visitorId;
    if (change === 'unavailable') ctx.users.byIdWithGroup = async id => {
      if (id === visitor.id) throw Error('visitor lookup offline');
      return { id };
    };
    await assert.rejects(complete(), /Unauthorized|visitor lookup offline|expired/i);
    assert.deepEqual(writes, [], change);
  }
});
test('share callbacks stop when a file leaves the shared folder or its name is reused', async () => {
  for (const change of ['moved', 'replaced']) {
    const { target, writes, complete } = sharedCallback();
    if (change === 'moved') target.file_children = 42;
    else target.id = 42;
    await assert.rejects(complete(), /writable|expired|changed/i);
    assert.deepEqual(writes, [], change);
  }
});
test('a share made read-only during storage completion stops publication', async () => {
  const { share, driver, writes, complete } = sharedCallback();
  driver.completeUpload = async () => { writes.push('finish'); share.props.writable = false; };
  await assert.rejects(complete(), /read-only/);
  assert.deepEqual(writes, ['finish', 'remove', 'retire', 'delete']);
});
test('a move that wins the file lock only retires a still-pending upload', async () => {
  for (const pending of [true, false]) {
    const { ctx, writes, complete } = sharedCallback();
    ctx.entities.commitUpload = async () => 'stale';
    if (!pending) ctx.entities.markRecyclable = async () => null;
    await assert.rejects(complete(), /stale/);
    assert.deepEqual(writes, pending ? ['finish', 'remove', 'retire', 'delete'] : ['finish']);
  }
});
test('a temporary final share lookup failure leaves the upload retryable', async () => {
  const { ctx, driver, writes, complete } = sharedCallback();
  const lookup = ctx.shares.infoBundle;
  driver.completeUpload = async () => {
    writes.push('finish');
    ctx.shares.infoBundle = async () => { throw Error('share lookup offline'); };
  };
  await assert.rejects(complete(), /share lookup offline/);
  assert.deepEqual(writes, ['finish']);
  ctx.shares.infoBundle = lookup;
  driver.completeUpload = async () => {};
  await complete();
  assert.deepEqual(writes, ['finish', 'claim', 'delete']);
});
test('an expired session cannot remove an unrelated empty file by URI', async () => {
  const { service, ctx, writes } = fixture();
  ctx.env.KV.get = async () => null;
  ctx.files.resolvePath = async () => ({ id: 99, type: 0, primary_entity: null });
  ctx.files.deleteMany = async () => writes.push('unrelated file');
  await assert.rejects(service.deleteSession('gone', 'cloudreve://my/empty'), /expired/);
  assert.deepEqual(writes, []);
});
test('a direct callback requires exact storage metadata, including zero bytes', async () => {
  for (const [declared, actual] of [[4, null], [4, 3], [0, 1], [4, NaN], [4, 'offline']]) {
    const { session, driver, service, writes } = fixture();
    session.size = declared;
    driver.meta = async () => {
      if (actual === 'offline') throw Error('storage offline');
      return actual === null ? null : { size: actual };
    };
    await assert.rejects(service.completeByCallback(session.id, 'key'), /size mismatch|missing at the storage backend|offline/i);
    assert.deepEqual(writes, []);
  }
});
test('owner lookup failure stops a callback before accounting', async () => {
  const { ctx, session, service, writes } = fixture();
  ctx.user = null;
  ctx.users.byIdWithGroup = async () => { throw Error('database offline'); };
  await assert.rejects(service.completeByCallback(session.id, 'key'), /database offline/);
  assert.deepEqual(writes, []);
});
test('node direct uploads check access before completion and again before accounting', async () => {
  for (const change of ['removed', 'suspended', 'revoked', 'group', 'disabled', 'allowed', 'legacy', 'during']) {
    const { ctx, session, service, writes, driver } = fixture();
    session.nodeId = 3;
    const user = { id: session.uid, status: change === 'disabled' ? 'banned' : 'active' };
    const node = {
      id: 3, type: 'slave', status: change === 'suspended' ? 'suspended' : 'active',
      settings: change === 'legacy' ? null : { allowed_users: change === 'revoked' ? [] : [11] },
      capabilities: change === 'legacy' ? '{"allowed_users":[11]}' : 'CA==',
    };
    ctx.user = null;
    ctx.users.byIdWithGroup = async () => user;
    ctx.nodes = { byId: async id => {
      assert.equal(id, 3);
      return change === 'removed' ? null : node;
    } };
    ctx.withUser = user => ({ user, groupSettingIdList: () => change === 'group' ? [5] : [3] });
    driver.completeUpload = async () => {
      writes.push('finish');
      if (change === 'during') node.status = 'suspended';
    };
    ctx.entities.markRecyclable = async (entityId, id) => {
      assert.deepEqual([entityId, id], [session.entityId, session.id]);
      return { source: 'node-output' };
    };
    ctx.entities.recyclableByIds = async ids => {
      assert.deepEqual(ids, [session.entityId]);
      return [{ source: 'node-output' }];
    };
    driver.delete = async paths => { assert.deepEqual(paths, ['node-output']); writes.push('remove'); return []; };
    ctx.entities.hardDelete = async ids => { assert.deepEqual(ids, [session.entityId]); writes.push('retire'); };
    if (change === 'allowed' || change === 'legacy') {
      await service.completeByCallback(session.id, 'key');
      assert.deepEqual(writes, ['finish', 'claim', 'delete']);
    } else {
      await assert.rejects(service.completeByCallback(session.id, 'key'), /Unauthorized action/);
      assert.deepEqual(writes, change === 'during'
        ? ['finish', 'remove', 'retire', 'delete']
        : ['remove', 'retire', 'delete'], change);
    }
  }
});
test('a failed permission lookup is retryable and cannot finish or delete a node upload', async () => {
  const { ctx, session, service, writes, driver } = fixture();
  session.nodeId = 3;
  ctx.nodes = { byId: async () => { throw Error('scope unavailable'); } };
  driver.completeUpload = async () => { writes.push('finish'); };
  driver.delete = async () => { writes.push('remove'); return []; };
  await assert.rejects(service.completeByCallback(session.id, 'key'), /scope unavailable/);
  assert.deepEqual(writes, []);
});
