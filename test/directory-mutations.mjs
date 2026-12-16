import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const outfile = path.resolve('.tmpbuild/directory-mutations.mjs');
await build({ stdin: { contents: `export * from './src/services/fs'; export * from './src/db/repo';`, resolveDir: process.cwd() },
  platform: 'node', bundle: true, format: 'esm', outfile, packages: 'external',
  alias: { 'cloudflare:sockets': './src/esa/socket-stub.ts' } });
const { FileSystemService, FileRepo } = await import(pathToFileURL(outfile));
const cold = await import(pathToFileURL(outfile).href + '?cold');
const store = new Map();
globalThis.caches = { default: {
  async match(req) { return store.get(req.url)?.clone(); },
  async put(req, res) { store.set(req.url, res.clone()); },
} };
const ctx = {
  requireUser: () => ({ id: 1 }), settings: { get: () => '{"move_to":false}' },
};
test('a second writer with no local state cannot reuse a cached generation', async () => {
  const first = new FileSystemService(ctx);
  const second = new cold.FileSystemService(ctx);
  let count = 0;
  ctx.files = { list: async () => ({ files: [], total: ++count }) };
  const list = () => first.cachedList(1, 4, { page: 1, pageSize: 10, typeFilter: 0, orderBy: 'name', orderDirection: 'asc' });
  await first.invalidateDirList(1, 4);
  assert.equal((await list()).total, 1);
  assert.equal((await list()).total, 1);
  await second.invalidateDirList(1, 4);
  assert.equal((await list()).total, 2);
});
test('move and rename uses the final name for the uniqueness constraint', async () => {
  const db = new PGlite();
  try {
    await db.exec(`CREATE TABLE files (id int primary key, name text, file_children int,
      type int, owner_id int, updated_at timestamptz, UNIQUE (file_children, name));
      INSERT INTO files VALUES (1,'',null,1,1), (2,'src',1,1,1), (3,'dst',1,1,1),
        (4,'old',2,0,1), (5,'old',3,0,1);`);
    ctx.files = new FileRepo(async (strings, ...args) => {
      const text = strings.reduce((s, p, i) => s + (i ? '$' + i : '') + p, '');
      return (await db.query(text, args)).rows;
    });
    const fs = new FileSystemService(ctx);
    fs.mustResolve = uri => ctx.files.byId(uri.id);
    const touched = [];
    fs.invalidateDirList = (uid, id) => touched.push([uid, id]);
    const uri = id => ({ fsType: 'my', id });
    await fs.moveOrCopy([uri(4)], uri(3), false, 'new');
    assert.equal((await ctx.files.byId(4)).name, 'new');
    assert.equal((await ctx.files.byId(4)).file_children, 3);
    assert.deepEqual(touched.sort(), [[1, 2], [1, 3]]);
    await assert.rejects(fs.moveOrCopy([uri(2)], uri(2), false), /itself/);
    await assert.rejects(fs.moveOrCopy([uri(2)], uri(2), true), /itself/);
    assert.equal((await ctx.files.byId(2)).file_children, 1);
  } finally {
    await db.close();
  }
});
