// Exercise real URI parsing, file lookups and mutations with the edge cache enabled.
import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { build } from 'esbuild';
import { PGlite } from '@electric-sql/pglite';
import { pathToFileURL } from 'node:url';

const outfile = '.tmpbuild/file-paths.mjs';
await build({ stdin: { resolveDir: process.cwd(), contents: `
  export { FileSystemService } from './src/services/fs';
  export { FileRepo } from './src/db/repo';
  export { URI } from './src/services/uri';
` }, bundle: true, format: 'esm', platform: 'node', packages: 'external', outfile,
  alias: { 'cloudflare:sockets': './src/esa/socket-stub.ts' } });
const { FileSystemService, FileRepo, URI } = await import(pathToFileURL(outfile));
const cache = new Map();
globalThis.caches = { default: {
  async match(req) { return cache.get(req.url)?.clone(); },
  async put(req, res) { cache.set(req.url, res.clone()); },
  async delete(req) { return cache.delete(req.url); },
} };
const db = new PGlite();
after(() => db.close());
await db.exec(`
  CREATE TABLE files (id serial PRIMARY KEY, name text, type int DEFAULT 1, file_children int,
    created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(), owner_id int DEFAULT 1,
    size bigint DEFAULT 0, primary_entity int, storage_policy_files int, is_symbolic bool DEFAULT false,
    encrypted bool DEFAULT false, props jsonb, UNIQUE(file_children, name));
  INSERT INTO files(name, file_children) VALUES ('',null),('private',1),('shared',2),
    ('nested',3),('nested',1),('before',1),('sub',6),('shortcut',1);
  UPDATE files SET is_symbolic = true WHERE id=8;
`);
const files = new FileRepo(async (strings, ...args) => {
  if (typeof strings === 'string') return (await db.query(strings, args[0])).rows;
  return (await db.query(strings.reduce((s, p, i) => s + (i ? '$' + i : '') + p, ''), args)).rows;
});
const owner = { id: 1, status: 'active', group: { id: 1 } };
const visitor = { id: 2, group: { id: 2 } };
const marks = new Map();
const ctx = {
  files, env: {}, user: owner, requireUser() { return this.user; },
  withUser(user) { return { ...this, user }; },
  users: { byIdWithGroup: async () => owner, byId: async () => owner },
  shares: { infoBundle: async id => ({ owner, ownerGroup: { permissions: new Uint8Array([4]) },
    file: await files.byId(3), share: { id, user_shares: 1, props: { writable: id === 42 } } }) },
  viewerPermissions: async () => ({ enabled: () => true }),
  settings: { get: () => '{"file_create":false,"file_rename":false,"move_to":false,"move_to_trash":false}',
    fts: { enabled: false } },
  codec: { decodeShareID: Number, encodeFileID: String },
  resolvePolicy: async () => ({ id: 7 }),
  metadata: {
    async upsert(id, name, value) { marks.set(id, { ...marks.get(id), [name]: value }); },
    async listByFile(id) { return Object.entries(marks.get(id) ?? {}).map(([name, value]) => ({ name, value })); },
    async remove(id, name) { if (marks.has(id)) delete marks.get(id)[name]; },
  },
};
const fs = new FileSystemService(ctx);
const guest = new FileSystemService({ ...ctx, user: visitor });
test('an ancestor rename immediately retires the old path for both lookup APIs', async () => {
  const old = URI.my('/before/sub');
  assert.equal((await fs.resolve(old)).id, 7);
  assert.equal((await files.resolvePath(1, old.elements)).id, 7);
  await files.rename(6, 'after');
  assert.equal(await fs.resolve(old), null);
  assert.equal(await files.resolvePath(1, old.elements), null);
  assert.equal((await fs.resolve(URI.my('/after/sub'))).id, 7);
});
test('a share-relative path always starts at the shared folder', async () => {
  const uri = URI.share('42').join('nested', 'local');
  const created = await fs.create(uri, 'file');
  assert.equal((await files.byId(Number(created.id))).file_children, 4);
  assert.equal(await files.childByName(5, 'local'), null);
});
test('a visitor creates only inside the selected writable share, even with a matching personal path', async () => {
  const uri = URI.share('42').join('nested', 'new folder');
  const created = await guest.create(uri, 'folder');
  assert.equal((await files.byId(Number(created.id))).file_children, 4);
  assert.equal(await files.childByName(5, 'new folder'), null);
  assert.equal(created.path, uri.toString());
  assert.equal(created.owned, false);
  assert.equal((await guest.create(uri, 'folder')).id, created.id);
  await assert.rejects(guest.create(uri, 'folder', { errOnConflict: true }));
  const renamed = await guest.rename(uri, 'renamed');
  assert.equal(renamed.path, uri.parent().child('renamed').toString());
  assert.equal(renamed.owned, false);
});
test('missing and read-only share parents never fall back to the personal root', async () => {
  await assert.rejects(fs.create(URI.share('42').join('private', 'missing'), 'file'), /Parent folder/);
  await assert.rejects(guest.create(URI.share('43').child('read-only'), 'folder'), /read-only/);
  assert.equal(await files.childByName(2, 'missing'), null);
});
test('symbolic directories cannot accept files or implicit upload directories', async () => {
  await assert.rejects(fs.create(URI.my('/shortcut/file'), 'file'));
  await assert.rejects(fs.ensureFolderChain(1, ['shortcut', 'sub']));
  assert.equal(await files.childByName(8, 'file'), null);
  assert.equal(await files.childByName(8, 'sub'), null);
});
test('a stale second source ID prevents the first item of a batch from moving', async () => {
  const a = await files.create({ ownerId: 1, parentId: 1, type: 0, name: 'first' });
  const b = await files.create({ ownerId: 1, parentId: 1, type: 0, name: 'second' });
  await assert.rejects(fs.moveOrCopy([URI.my('/first'), URI.my('/second')], URI.my('/nested'),
    false, undefined, [a.id, b.id + 1]), /Source file changed/);
  assert.equal((await files.byId(a.id)).file_children, 1);
});
test('display and recovery preserve literal percent escapes, hash signs and Unicode', async () => {
  const parent = await files.create({ ownerId: 1, parentId: 1, name: '100% # 中文', type: 1 });
  const item = await files.create({ ownerId: 1, parentId: parent.id, name: 'a%20b#1.txt', type: 0 });
  const uri = URI.my().join(parent.name, item.name);
  assert.equal((await fs.buildFileResponse(item)).path, uri.toString());
  await fs.delete([uri]);
  const discarded = await files.byId(item.id);
  const saved = marks.get(item.id)['sys:restore_uri'];
  assert.equal(saved, uri.toString());
  assert.equal(fs.displayNameOf(discarded, await ctx.metadata.listByFile(item.id)), item.name);
  await fs.restore([URI.trash(discarded.name)]);
  assert.equal((await fs.mustResolve(uri)).id, item.id);
});
test('a share URI survives reserved characters in its password', () => {
  const uri = URI.share('42', 'p%20@ss:/#?').child('a # b');
  const parsed = URI.parse(uri.toString());
  assert.equal(parsed.password, uri.password);
  assert.equal(parsed.name, 'a # b');
});
test('moving out of trash restores the display name and clears both trash markers', async () => {
  const item = await files.create({ ownerId: 1, parentId: 1, name: 'report.txt', type: 0 });
  await fs.delete([URI.my('/report.txt')]);
  const discarded = await files.byId(item.id);
  await ctx.metadata.upsert(item.id, 'sys:expected_collect_time', '100');
  await fs.moveOrCopy([URI.trash(discarded.name)], URI.my('/nested'), false);
  assert.equal((await files.byId(item.id)).name, 'report.txt');
  assert.equal((await files.byId(item.id)).file_children, 5);
  assert.deepEqual(await ctx.metadata.listByFile(item.id), []);
  assert.equal(await files.restoreFromTrash(discarded, 1, 'moved-again.txt'), null);
  assert.equal((await files.byId(item.id)).file_children, 5);
});
test('a name conflict leaves the trash entry and restore marker intact', async () => {
  const item = await files.create({ ownerId: 1, parentId: 1, name: 'duplicate.txt', type: 0 });
  await fs.delete([URI.my('/duplicate.txt')]);
  const trash = URI.trash((await files.byId(item.id)).name);
  const other = await files.create({ ownerId: 1, parentId: 1, name: 'duplicate.txt', type: 0 });
  await assert.rejects(fs.moveOrCopy([trash], URI.my(), false));
  assert.equal((await fs.mustResolve(trash)).id, item.id);
  assert.equal((await files.childByName(1, 'duplicate.txt')).id, other.id);
  assert.equal(marks.get(item.id)['sys:restore_uri'], 'cloudreve://my/duplicate.txt');
});
test('restore falls back to root if a file now occupies the original parent path', async () => {
  const old = await files.create({ ownerId: 1, parentId: 1, name: 'former', type: 1 });
  const item = await files.create({ ownerId: 1, parentId: old.id, name: 'back.txt', type: 0 });
  await fs.delete([URI.my('/former/back.txt')]);
  await files.rename(old.id, 'renamed-parent');
  await files.create({ ownerId: 1, parentId: 1, name: 'former', type: 0 });
  await fs.restore([URI.trash((await files.byId(item.id)).name)]);
  assert.equal((await files.byId(item.id)).file_children, 1);
});
test('create protects lifecycle metadata while accepting a legitimate share shortcut', async () => {
  for (const key of ['sys:restore_uri', 'sys:expected_collect_time', 'sys:upload_session_id']) {
    await assert.rejects(fs.create(URI.my('/managed'), 'file', { metadata: { [key]: 'value' } }), /Reserved/);
    assert.equal(await files.childByName(1, 'managed'), null);
  }
  const shortcut = await fs.create(URI.my('/shared-link'), 'folder', {
    metadata: { 'sys:shared_redirect': 'cloudreve://42@share/', 'sys:shared_owner': 'owner' },
  });
  assert.equal((await files.byId(Number(shortcut.id))).is_symbolic, true);
});
test('batch failures identify the path without returning share credentials or query data', async () => {
  const uri = URI.share('43', 'fixture-secret').child('nested').withQuery(new URLSearchParams('q=filter-text'));
  await assert.rejects(guest.delete([uri, uri]), e =>
    e.message.includes('nested') && e.message.includes('read-only') &&
    !e.message.includes('fixture-secret') && !e.message.includes('filter-text'));
});
