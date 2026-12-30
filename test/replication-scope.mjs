import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { withLocalDatabase } from '../scripts/fixtures/local-postgres.mjs';

const outfile = '.tmpbuild/replication-scope.mjs';
await build({
  stdin: { resolveDir: process.cwd(), contents: `
    export * from './src/db/replicate';
    export * from './src/db/index';
  ` },
  outfile, platform: 'node', bundle: true, format: 'esm', packages: 'external',
});
const { syncDatabases, pullFromPrimary, sqlForUrl, createPgScope, closePgScope, enterPgScope, observeSqlForSlot } =
  await import(pathToFileURL(outfile));

function local(pg) {
  assert.match(pg.options.database, /^cre_test_[a-f0-9]+$/);
  const url = new URL('postgres://127.0.0.1');
  url.username = 'postgres';
  url.password = process.env.PGPASSWORD || '';
  url.port = String(Number(process.env.PGPORT || 5432));
  url.pathname = pg.options.database;
  return url.href;
}
const fixtures = `
  CREATE TABLE settings (id serial PRIMARY KEY, name text);
  CREATE TABLE users (id serial PRIMARY KEY, name text);
  CREATE TABLE files (id serial PRIMARY KEY, owner_id int REFERENCES users(id));
  CREATE TABLE metadata (id serial PRIMARY KEY, file_id int REFERENCES files(id), value text);
  INSERT INTO users(name) VALUES ('owner');
  INSERT INTO files(owner_id) VALUES (1);
`;
function withPair(check) {
  return withLocalDatabase(primary => withLocalDatabase(async backup => {
    await primary.unsafe(fixtures + "INSERT INTO settings(name) VALUES ('source');").simple();
    await backup.unsafe(fixtures + `
      INSERT INTO metadata(file_id,value) VALUES (1,'keep');
      INSERT INTO settings(name) VALUES ('target');
    `).simple();
    const env = { DATABASE_URL: local(primary), DATABASE_URL_2: local(backup) };
    const scope = createPgScope();
    try {
      await enterPgScope(scope, () => check(env, primary, backup));
    } finally {
      await closePgScope(scope);
    }
  }));
}
if (process.env.INCLUDE_PG === '1') {
  test('verification only requires tables selected for copying', () =>
    withPair(async (env, primary, backup) => {
      await backup`DROP TABLE metadata`;
      await assert.rejects(syncDatabases(env, { only: ['settings', 'metadata'] }), /metadata/);
      assert.equal((await backup`SELECT name FROM settings`)[0].name, 'target');
      const result = await syncDatabases(env, { only: ['settings', 'metadata'], skip: ['metadata'] });
      assert.equal(result.ok, true);
      assert.equal((await backup`SELECT name FROM settings`)[0].name, 'source');
    }));
  test('incompatible destination columns leave all selected tables untouched', () =>
    withPair(async (env, primary, backup) => {
      await primary`ALTER TABLE metadata ADD COLUMN extra text`;
      await primary`INSERT INTO metadata(file_id,value,extra) VALUES (1,'new','extra')`;
      await assert.rejects(syncDatabases(env, { only: ['settings', 'metadata'] }));
      assert.equal((await backup`SELECT name FROM settings`)[0].name, 'target');
      assert.equal((await backup`SELECT value FROM metadata`)[0].value, 'keep');
    }));
  test('a skipped metadata table remains empty when the parent data can be replaced', () =>
    withPair(async (env, primary, backup) => {
      await backup`DELETE FROM metadata`;
      await primary`UPDATE users SET name='fresh'`;
      await primary`INSERT INTO metadata(file_id,value) VALUES (1,'do not copy')`;
      const result = await syncDatabases({ ...env, METADATA_DB: 'postgres://domain.example.com/meta' });
      assert.equal(result.ok, true);
      assert.equal((await backup`SELECT name FROM users`)[0].name, 'fresh');
      assert.equal((await backup`SELECT count(*)::int AS n FROM metadata`)[0].n, 0);
    }));
  test('a configured skip also protects an indirect dependent during a direct pull', () =>
    withPair(async (env, primary, backup) => {
      const dst = sqlForUrl(env.DATABASE_URL_2);
      const result = await Promise.allSettled([pullFromPrimary({ ...env, DB_SYNC_SKIP: 'metadata' },
        dst, ['users','files','metadata'])]);
      assert.deepEqual((await backup`SELECT value FROM metadata`).map(r => r.value), ['keep']);
      assert.equal(result[0].status, 'rejected');
    }));
  test('multiple COPY chunks preserve empty fields and synchronize their sequence', () =>
    withPair(async (env, primary, backup) => {
      await primary`INSERT INTO settings(name) SELECT CASE WHEN i%2=0 THEN '' ELSE E'line\\n2' END
        FROM generate_series(1,1001) i`;
      const result = await syncDatabases(env, { only: ['settings'] });
      assert.equal(result.tables[0].chunks, 3);
      assert.equal(result.tables[0].rows, 1002);
      assert.equal((await backup`SELECT count(*)::int AS n FROM settings WHERE name=''`)[0].n, 500);
      assert.equal((await backup`INSERT INTO settings(name) VALUES ('next') RETURNING id`)[0].id, 1003);
      assert.equal((await backup`SELECT value FROM metadata`)[0].value, 'keep');
    }));
  test('partial sync cannot cascade through two foreign keys into an excluded table', () =>
    withPair(async (env, primary, backup) => {
      const result = await Promise.allSettled([syncDatabases(env, { only: ['settings','users','files'] })]);
      assert.deepEqual((await backup`SELECT value FROM metadata`).map(r => r.value), ['keep']);
      assert.equal((await backup`SELECT name FROM settings`)[0].name, 'target');
      assert.equal(result[0].status, 'rejected');
    }));
  test('a full restore still copies the declared dependency chain and advances sequences', () =>
    withPair(async (env, primary, backup) => {
      await primary`INSERT INTO metadata(id,file_id,value) VALUES (19,1,'fresh')`;
      const result = await syncDatabases(env, { only: ['users','files','metadata'] });
      assert.equal(result.ok, true);
      assert.deepEqual((await backup`SELECT value FROM metadata`).map(r => r.value), ['fresh']);
      assert.equal((await backup`INSERT INTO metadata(file_id,value) VALUES (1,'more') RETURNING id`)[0].id, 20);
    }));
  test('a direct pull cannot truncate its own source', () =>
    withPair(async (env, primary) => {
      const viaAlias = observeSqlForSlot(sqlForUrl(env.DATABASE_URL + '?application_name=other'), 1);
      const result = await Promise.allSettled([pullFromPrimary(env, viaAlias, ['settings'])]);
      assert.deepEqual((await primary`SELECT name FROM settings`).map(r => r.name), ['source']);
      assert.equal(result[0].status, 'rejected');
    }));
}
