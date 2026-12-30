import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { build } from 'esbuild';
import { makeSql } from '../scripts/fixtures/pglite-sql.mjs';

// Run the real bootstrap entry point. Substitute only the environment bindings,
// so the test never needs a provider URL, KV namespace or external service.
const outfile = '.tmpbuild/domain-migration.mjs';
await build({
  stdin: { resolveDir: process.cwd(), contents: `
    export { ensureDomainShards } from './src/db/domainBootstrap';
    export { buildPgSql } from './src/db/pgSql';
    export { connect } from 'fixture:domains';
  ` },
  outfile, bundle: true, packages: 'external', format: 'esm', platform: 'node',
  plugins: [{
    name: 'local-domains',
    setup(b) {
      b.onResolve({ filter: /.*/ }, args => {
        if (args.path === 'fixture:domains' || /domainBootstrap\.ts$/.test(args.importer)) {
          return { path: 'domains', namespace: 'fixture' };
        }
      });
      b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: `
        let handles;
        export function connect(db) { handles = db; }
        export const kvFor = env => env.kv;
        export const sqlForUrl = target => handles[target];
        export const primaryRuntimeUrl = () => 'primary';
        export const resolveProviderForUrl = () => 'postgres';
        export const isHyperdriveRuntimeUrl = () => false;
        export const auditDomainUrl = env => env.audit;
        export const metadataDomainUrl = env => env.metadata;
        export const persistDomainDown = env => { env.down = true; };
        export const clearDomainDown = env => { env.down = false; };
      ` }));
    },
  }],
});
const { ensureDomainShards, buildPgSql, connect } = await import(pathToFileURL(outfile));
const source = new PGlite(), target = new PGlite();
after(async () => { await source.close(); await target.close(); });
const schema = await readFile('migrations/0006_audit_log.sql', 'utf8');
const src = makeSql(source), dst = makeSql(target);
const auditSeed = `INSERT INTO audit_logs(id,type,meta,created_at)
  VALUES (1,42,'{"key":"value"}','2026-01-01 12:34:56.123456+00')`;
await source.exec(schema);
await target.exec(schema);
beforeEach(async () => {
  await source.exec('TRUNCATE audit_logs RESTART IDENTITY');
  await target.exec('TRUNCATE audit_logs RESTART IDENTITY');
});
async function migrate(name, primary = src, domain = dst, failMarker = false) {
  connect({ primary, domain });
  const flags = new Map();
  const env = { [name]: 'domain', kv: {
    get: async k => flags.get(k),
    put: async (k, v) => {
      if (failMarker && k.startsWith('shard:migrated:')) throw Error('marker unavailable');
      flags.set(k, v);
    },
  } };
  await ensureDomainShards(env);
  const done = [...flags.keys()].some(key => key.startsWith('shard:migrated:'));
  assert.equal(env.down, failMarker ? false : !done);
  return done;
}
const count = async sql => (await sql`SELECT count(*)::int AS n FROM audit_logs`)[0].n;
test('migrate multiple pages without rounding bigint IDs, JSON numbers or timestamps', async () => {
  await source.exec(`${auditSeed};
    INSERT INTO audit_logs(id,type) SELECT g,1 FROM generate_series(2,501) g;
    INSERT INTO audit_logs(id,type,meta) VALUES (9007199254740995,3,'{"n":9007199254740993}')`);
  assert.equal(await migrate('audit'), true);
  assert.equal(await count(src), 0);
  assert.equal(await count(dst), 502);
  assert.equal((await dst`SELECT meta->>'n' AS n FROM audit_logs WHERE id=9007199254740995`)[0]?.n, '9007199254740993');
  assert.equal((await dst`SELECT extract(microseconds FROM created_at)::int AS us FROM audit_logs WHERE id=1`)[0].us, 56123456);
  assert.equal(String((await dst`INSERT INTO audit_logs(type) VALUES (1) RETURNING id::text`)[0].id), '9007199254740996');
});
test('a conflicting event ID preserves both databases and leaves the migration pending', async () => {
  await source.exec(auditSeed);
  await target.exec('INSERT INTO audit_logs(id,type) VALUES (1,99)');
  assert.equal(await migrate('audit'), false);
  assert.equal((await src`SELECT type FROM audit_logs`)[0].type, 42);
  assert.equal((await dst`SELECT type FROM audit_logs`)[0].type, 99);
});
test('a retry accepts identical data and does not rewind a sequence already ahead', async () => {
  await source.exec(auditSeed);
  await target.exec(auditSeed + "; SELECT setval('audit_logs_id_seq', 200)");
  assert.equal(await migrate('audit'), true);
  assert.equal(await count(src), 0);
  assert.equal(await count(dst), 1);
  assert.equal(String((await dst`INSERT INTO audit_logs(type) VALUES (1) RETURNING id`)[0].id), '201');
});
test('a sequence failure happens before cleanup and is retryable', async () => {
  await source.exec(auditSeed);
  const fail = (first, ...values) => {
    if (/setval/i.test(String(first))) throw Error('simulated sequence error');
    return dst(first, ...values);
  };
  fail.transaction = dst.transaction;
  assert.equal(await migrate('audit', src, fail), false);
  assert.equal(await count(src), 1);
  assert.equal(await migrate('audit'), true);
  assert.equal(await count(dst), 1);
  assert.equal(await count(src), 0);
});
test('a target alias must never purge its own rows', async () => {
  await source.exec(auditSeed);
  assert.equal(await migrate('audit', src, makeSql(source)), false);
  assert.equal(await count(src), 1);
});
test('an unavailable completion marker cannot redirect reads to the emptied primary', async () => {
  await source.exec(auditSeed);
  assert.equal(await migrate('audit', src, dst, true), false);
  assert.equal(await count(src), 0);
  assert.equal(await count(dst), 1);
  assert.equal(await migrate('audit'), true);
  assert.equal(await count(dst), 1);
});
test('unexpected destination changes are detected before cleanup', async () => {
  await source.exec(auditSeed);
  await target.exec(`
    CREATE FUNCTION change_event() RETURNS TRIGGER AS $$ BEGIN NEW.type = 99; RETURN NEW; END $$ LANGUAGE plpgsql;
    CREATE TRIGGER change_event BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION change_event();
  `);
  try {
    assert.equal(await migrate('audit'), false);
    assert.equal(await count(src), 1);
  } finally {
    await target.exec('DROP TRIGGER change_event ON audit_logs; DROP FUNCTION change_event()');
  }
});
test('an older domain schema cannot silently drop source columns', async () => {
  await source.exec(auditSeed + "; ALTER TABLE audit_logs ADD COLUMN extra text DEFAULT 'retained'");
  try {
    assert.equal(await migrate('audit'), false);
    assert.equal((await src`SELECT extra FROM audit_logs`)[0].extra, 'retained');
  } finally {
    await source.exec('ALTER TABLE audit_logs DROP COLUMN extra');
  }
});
test('a missing sequence cannot mark the migration as complete', async () => {
  await source.exec(auditSeed);
  await target.exec('ALTER SEQUENCE audit_logs_id_seq OWNED BY NONE');
  try {
    assert.equal(await migrate('audit'), false);
    assert.equal(await count(src), 1);
  } finally {
    await target.exec('ALTER SEQUENCE audit_logs_id_seq OWNED BY audit_logs.id');
  }
});
function beforeCleanup(sql, change) {
  let seen = false;
  const wrapped = (first, ...rest) => {
    const q = sql(first, ...rest);
    if (!/DELETE FROM audit_logs/i.test(String(first))) return q;
    seen = true;
    const run = q.then.bind(q);
    return Object.assign(q, { then: (ok, fail) => change().then(() => run(ok, fail), fail) });
  };
  wrapped.transaction = async statements => {
    if (seen) await change();
    return sql.transaction(statements);
  };
  return wrapped;
}
for (const [operation, mutation] of [
  ['insert', 'INSERT INTO audit_logs(id,type) VALUES (2,9)'],
  ['edit', 'UPDATE audit_logs SET type=9 WHERE id=1'],
]) {
  test(`a late ${operation} prevents cleanup of the entire source`, async () => {
    await source.exec(auditSeed);
    const primary = beforeCleanup(src, () => source.exec(mutation));
    assert.equal(await migrate('audit', primary), false);
    assert.equal(await count(src), operation === 'insert' ? 2 : 1);
    assert.equal((await src`SELECT type FROM audit_logs ORDER BY id DESC LIMIT 1`)[0].type, 9);
  });
}
test('a different metadata value with the same key is not a successful replay', async () => {
  await source.exec(`CREATE TABLE metadata (
    id SERIAL PRIMARY KEY, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(),
    deleted_at timestamptz, name text, value text, file_id int, is_public boolean DEFAULT false);
    INSERT INTO metadata(file_id,name,value) VALUES (42,'title','new')`);
  assert.equal(await migrate('metadata'), true);
  await source.exec("INSERT INTO metadata(file_id,name,value) VALUES (42,'title','different')");
  assert.equal(await migrate('metadata'), false);
  assert.equal((await src`SELECT value FROM metadata`)[0].value, 'different');
  assert.equal((await dst`SELECT value FROM metadata`)[0].value, 'new');
});

if (process.env.INCLUDE_PG === '1') {
  const { withLocalDatabase } = await import('../scripts/fixtures/local-postgres.mjs');
  test('PostgreSQL rechecks a late commit behind the cursor before removing any source rows', () =>
    withLocalDatabase(pg => withLocalDatabase(async remote => {
      const primary = buildPgSql(pg), domain = buildPgSql(remote);
      await pg.unsafe(schema + '; INSERT INTO audit_logs(id,type) VALUES (10,3)').simple();
      let migrating;
      await pg.begin(async tx => {
        await tx`INSERT INTO audit_logs(id,type) VALUES (5,2)`;
        migrating = migrate('audit', primary, domain);
        for (let i = 0; i < 200; i++) {
          await tx`SELECT pg_stat_clear_snapshot()`;
          const [blocked] = await tx`
            SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
              AND pg_backend_pid() = ANY(pg_blocking_pids(pid)) LIMIT 1
          `;
          if (blocked) return;
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        throw Error('expected cleanup to wait for the active writer');
      });
      assert.equal(await migrating, false);
      assert.equal(await count(primary), 2);
      assert.equal(await count(domain), 1);
      assert.equal(await migrate('audit', primary, domain), true);
      assert.equal(await count(primary), 0);
      assert.deepEqual((await remote`SELECT id::int FROM audit_logs ORDER BY id`).map(r => r.id), [5,10]);
      assert.equal((await remote`INSERT INTO audit_logs(type) VALUES (4) RETURNING id::int`)[0].id, 11);
    })));
}
