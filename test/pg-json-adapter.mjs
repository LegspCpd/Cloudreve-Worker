// Exercise the same postgres.js configuration as non-Neon deployments.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { withLocalDatabase } from '../scripts/fixtures/local-postgres.mjs';

const outfile = '.tmpbuild/pg-json-adapter.mjs';
await build({ stdin: { resolveDir: process.cwd(), contents: `
  export { createPgClient, buildPgSql } from './src/db/pgSql';
  export { UserRepo, FileRepo } from './src/db/repo';
` }, outfile, bundle: true, platform: 'node', format: 'esm', packages: 'external',
  loader: { '.sql': 'text' }, alias: { 'cloudflare:sockets': './src/esa/socket-stub.ts' } });
const { createPgClient, buildPgSql, UserRepo, FileRepo } = await import(pathToFileURL(outfile));

test('JSON and JSONB parameters are serialized exactly once without a database connection', async () => {
  const client = createPgClient('postgres://postgres@127.0.0.1/test');
  try {
    for (const oid of [114, 3802]) {
      const serialize = client.options.serializers[oid];
      for (const input of [{ a: 1 }, ['item'], true, 42]) {
        const text = JSON.stringify(input);
        assert.equal(serialize(text), text);
        assert.equal(serialize(input), text);
      }
      assert.equal(serialize('"ok"'), '"ok"');
    }
  } finally {
    await client.end();
  }
});

test('the PostgreSQL adapter preserves serialized JSON in SQL and repository writes',
  { skip: process.env.INCLUDE_PG !== '1' }, async () => {
    await withLocalDatabase(async pg => {
      for (const name of ['0001_init', '0017_entity_encryption']) {
        await pg.unsafe(await readFile(`migrations/${name}.sql`, 'utf8')).simple();
      }
      await pg.unsafe(`
        INSERT INTO groups(id,name,max_storage) VALUES (1,'test',20);
        INSERT INTO users(id,email,nick,group_users) VALUES (1,'owner@example.invalid','owner',1);
        INSERT INTO files(id,type,name,owner_id) VALUES (100,1,'',1);
      `).simple();
      const port = Number(process.env.PGPORT || 5432);
      const client = createPgClient(`postgres://postgres@127.0.0.1:${port}/${pg.options.database}`);
      try {
        const sql = buildPgSql(client);
        const users = new UserRepo(sql);
        await users.updateSettings(1, { locale: 'en', quota_packs: [{ size: 5 }] });
        await users.mergeSettings(1, { locale: 'zh-CN' });
        const [row] = await pg`
          SELECT settings, jsonb_typeof(settings) AS kind, settings->>'locale' AS locale FROM users
        `;
        assert.equal(row.kind, 'object');
        assert.equal(row.locale, 'zh-CN');
        assert.deepEqual(row.settings.quota_packs, [{ size: 5 }]);
        const file = await new FileRepo(sql).create({
          type: 0, name: 'empty', ownerId: 1, parentId: 100, props: { _davPlaceholder: true },
        });
        const [placeholder] = await pg`SELECT props->>'_davPlaceholder' AS flag FROM files WHERE id=${file.id}`;
        assert.equal(placeholder.flag, 'true');
        const json = JSON.stringify([{ a: null, b: false, c: 'quoted "value"' }]);
        const [[first], [second]] = await sql.transaction([
          sql`SELECT ${json}::json AS parsed, ${json}::text AS unparsed, ${null}::jsonb AS missing`,
          sql('SELECT $1::jsonb AS obj, $2::jsonb AS scalar, $3::int[] AS ids', [{ x: 2 }, '"ok"', [2, 3]]),
        ]);
        assert.deepEqual(first.parsed, JSON.parse(json));
        assert.equal(first.unparsed, json);
        assert.equal(first.missing, null);
        assert.deepEqual(second.obj, { x: 2 });
        assert.equal(second.scalar, 'ok');
        assert.deepEqual(second.ids, [2, 3]);
        await assert.rejects(async () => sql`SELECT ${'{invalid'}::jsonb`, { code: '22P02' });
      } finally {
        await client.end({ timeout: 5 });
      }
    });
  });
