// Database provider compatibility contract: per-URL driver resolution, URL
// normalization, postgres.js COPY streams, Node connection reuse, CLI scripts
// using neon 1.x `.query()`, and Vercel DB env mapping.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');
const outDir = path.join(ROOT, 'node_modules', '.cache', 'db-compat-contract');
mkdirSync(outDir, { recursive: true });

let passed = 0;
let failed = 0;
const check = async (label, fn) => {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${label}`);
  } catch (e) {
    failed += 1;
    console.error(`  FAIL  ${label} — ${e instanceof Error ? e.message : String(e)}`);
  }
};

async function bundle(entry, name) {
  const outfile = path.join(outDir, name);
  await build({
    entryPoints: [path.join(ROOT, entry)],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    logLevel: 'silent',
  });
  return import(pathToFileURL(outfile).href);
}

try {
  const dbIndex = await bundle('src/db/index.ts', 'db-index.mjs');
  const pgSql = await bundle('src/db/pgSql.ts', 'pg-sql.mjs');

  await check('normalizeDbUrl trims quotes and adds missing scheme', () => {
    assert.equal(
      dbIndex.normalizeDbUrl('  "postgresql://u:p@host:5432/db?sslmode=require"  '),
      'postgresql://u:p@host:5432/db?sslmode=require',
    );
    assert.equal(dbIndex.normalizeDbUrl('u:p@host:5432/db'), 'postgres://u:p@host:5432/db');
  });

  await check('normalizeDbUrl strips ORM-only params and maps unsupported sslmode', () => {
    const out = dbIndex.normalizeDbUrl(
      'postgresql://u:p@db.example.com:6543/postgres?schema=public&pgbouncer=true&sslmode=verify-ca&connection_limit=5',
    );
    assert.ok(out.includes('sslmode=require'), out);
    assert.ok(!/schema=|pgbouncer=|connection_limit=/.test(out), out);
    assert.equal(
      dbIndex.normalizeDbUrl('postgres://u:p@host/db?sslmode=no-verify'),
      'postgres://u:p@host/db?sslmode=require',
    );
  });

  await check('providerOfUrl detects Neon vs standard PostgreSQL', () => {
    assert.equal(dbIndex.providerOfUrl('postgres://u:p@ep-x.aws.neon.tech/db'), 'neon');
    assert.equal(dbIndex.providerOfUrl('postgres://u:p@aws-0-us-east-1.pooler.supabase.com:6543/postgres'), 'postgres');
    assert.equal(dbIndex.providerOfUrl('postgres://u:p@ep-x.aws.neon.tech/db'), 'neon');
  });

  await check('provider resolution is per URL (mixed providers do not leak)', () => {
    const env = { DATABASE_URL: 'postgres://u:p@ep-x.aws.neon.tech/db' };
    assert.equal(dbIndex.resolveProviderForUrl(env, env.DATABASE_URL), 'neon');
    assert.equal(
      dbIndex.resolveProviderForUrl(env, 'postgres://u:p@db.example.com/db'),
      'postgres',
    );
    // Explicit DB_PROVIDER still covers a Neon custom domain or a forced wire protocol.
    assert.equal(
      dbIndex.resolveProviderForUrl(
        { DATABASE_URL: 'postgres://u:p@db.custom.example/db', DB_PROVIDER: 'neon' },
        'postgres://u:p@db.custom.example/db',
      ),
      'neon',
    );
    assert.equal(
      dbIndex.resolveProviderForUrl(
        { DATABASE_URL: 'postgres://u:p@ep-x.aws.neon.tech/db', DB_PROVIDER: 'postgres' },
        'postgres://u:p@ep-x.aws.neon.tech/db',
      ),
      'postgres',
    );
  });

  await check('databaseUrls normalizes each slot and dedupes after normalization', () => {
    const env = {
      DATABASE_URL: '"postgres://u:p@host/db?schema=public"',
      DATABASE_URL_2: 'postgres://u:p@host/db',
      DATABASE_URL_3: 'postgres://u:p@other/db',
      DATABASE_URL_4: '',
    };
    assert.deepEqual(dbIndex.databaseUrls(env), [
      'postgres://u:p@host/db',
      'postgres://u:p@other/db',
    ]);
  });

  await check('request-scoped PG sockets are only used on Workers', () => {
    const original = globalThis.caches;
    try {
      delete globalThis.caches;
      assert.equal(dbIndex.needsRequestPgScope(), false);
      globalThis.caches = { default: { match() {} } };
      assert.equal(dbIndex.needsRequestPgScope(), true);
    } finally {
      if (original === undefined) delete globalThis.caches;
      else globalThis.caches = original;
    }
  });

  await check('sqlForUrl creates separate clients per driver and exposes COPY helpers', () => {
    const a = dbIndex.sqlForUrl('postgres://u:p@ep-a.aws.neon.tech/db');
    const b = dbIndex.sqlForUrl('postgres://u:p@db.example.com/db');
    assert.notEqual(a, b);
    assert.equal(typeof a.copyOutText, 'function');
    assert.equal(typeof a.copyInText, 'function');
    assert.equal(typeof b.copyOutText, 'function');
    assert.equal(typeof b.copyInText, 'function');
  });

  await check('postgres.js adapter normalizes undefined parameters to null', async () => {
    const calls = [];
    const client = {
      unsafe: (text, values) => {
        calls.push({ text, values });
        return Promise.resolve([]);
      },
      begin: async () => [],
    };
    const sql = pgSql.buildPgSql(client);
    await sql`SELECT ${undefined}::text, ${1}::int`;
    assert.deepEqual(calls[0].values, [null, 1]);
  });

  // Standalone fake client for COPY stream verification.
  {
    const copies = [];
    const written = [];
    const client = {
      unsafe: (text, values) => {
        if (text.includes('TO STDOUT')) {
          return {
            readable: async () =>
              (async function* () {
                yield Buffer.from('1\talice\n');
                yield '2\tbob\n';
              })(),
            then: (ok, fail) => Promise.resolve([]).then(ok, fail),
          };
        }
        if (text.includes('FROM STDIN')) {
          return {
            writable: async () => {
              const handlers = new Map();
              const stream = {
                once(event, cb) {
                  handlers.set(event, cb);
                  return stream;
                },
                end(data) {
                  written.push({ text, data });
                  const cb = handlers.get('finish');
                  if (cb) setImmediate(() => cb());
                },
              };
              return stream;
            },
            then: (ok, fail) => Promise.resolve([]).then(ok, fail),
          };
        }
        if (Array.isArray(values) && values.length === 0) {
          copies.push(text);
          return Promise.resolve([{ copy: 'fallback' }]);
        }
        return Promise.resolve([]);
      },
      begin: async () => [],
    };
    const sql = pgSql.buildPgSql(client);
    await check('postgres.js copyOutText drains the readable stream', async () => {
      const out = await sql.copyOutText('COPY (SELECT 1) TO STDOUT');
      assert.equal(out, '1\talice\n2\tbob\n');
    });
    await check('postgres.js copyInText writes data to the writable stream', async () => {
      await sql.copyInText('COPY t (a, b) FROM STDIN WITH (FORMAT text)', '1\ta\n2\tb\n');
      assert.equal(written.length, 1);
      assert.equal(written[0].text, 'COPY t (a, b) FROM STDIN WITH (FORMAT text)');
      assert.equal(written[0].data, '1\ta\n2\tb\n');
    });
    const sql2 = pgSql.buildPgSql({
      unsafe: (text) => Promise.resolve(text.includes('TO STDOUT') ? [{ copy: 'x\ty\n' }] : []),
      begin: async () => [],
    });
    await check('copyOutText keeps a result-row fallback for minimal clients', async () => {
      const fallback = await sql2.copyOutText('COPY t TO STDOUT');
      assert.equal(fallback, 'x\ty\n');
    });
  }

  await check('postgres client defaults to TLS prefer for remote hosts only', async () => {
    const remote = pgSql.createPgClient('postgres://u:p@db.example.com/db');
    const local = pgSql.createPgClient('postgres://u:p@127.0.0.1/db');
    const explicit = pgSql.createPgClient('postgres://u:p@db.example.com/db?sslmode=require');
    const disabled = pgSql.createPgClient('postgres://u:p@db.example.com/db?sslmode=disable');
    try {
      assert.equal(remote.options.ssl, 'prefer');
      assert.equal(local.options.ssl, false);
      assert.equal(explicit.options.ssl, 'require');
      assert.equal(disabled.options.ssl, false);
    } finally {
      await Promise.all([remote.end(), local.end(), explicit.end(), disabled.end()]);
    }
  });

  await check('withRetry treats PostgreSQL connection SQLSTATEs as transient', async () => {
    let attempts = 0;
    await assert.rejects(
      () =>
        dbIndex.withRetry(async () => {
          attempts += 1;
          const err = new Error('too many connections');
          err.code = '53300';
          throw err;
        }, 2),
      /too many connections/,
    );
    assert.equal(attempts, 2);
  });

  await check('worker middleware skips request-scoped sockets on Node runtimes', () => {
    const src = read('src/index.ts');
    assert.ok(src.includes('needsRequestPgScope()'));
    assert.ok(src.includes('if (!needsRequestPgScope()) return next();'));
  });

  await check('failover and domain handles resolve the driver per URL', () => {
    const shard = read('src/db/shard.ts');
    assert.ok(shard.includes('sql: sqlForUrl(backupUrl)'));
    assert.ok(!shard.includes('sqlForUrl(failoverCandidates[backupIndex]!.url, provider)'));
    assert.ok(shard.includes("domain === 'audit' ? auditDomainUrl(env) : metadataDomainUrl(env)"));
    assert.ok(shard.includes('sql: sqlForUrl(url)'));
  });

  await check('replication uses driver-neutral COPY helpers and preserves empty lines', () => {
    const rep = read('src/db/replicate.ts');
    assert.ok(rep.includes('from.copyOutText'));
    assert.ok(rep.includes('to.copyInText'));
    assert.ok(rep.includes('resolveProviderForUrl(env, primaryUrl)'));
    assert.ok(rep.includes("lines[lines.length - 1] === ''") && rep.includes('lines.pop()'));
    assert.ok(!rep.includes(".filter((l) => l.length > 0)"));
  });

  await check('kvStore keeps table readiness per Sql handle', () => {
    const kv = read('src/db/kvStore.ts');
    assert.ok(kv.includes('new WeakMap<Sql, Promise<void>>()'));
    assert.ok(!kv.includes('let readyPromise'));
  });

  await check('CLI scripts use neon 1.x query() and close postgres clients', () => {
    const migrate = read('scripts/migrate.mjs');
    const rotate = read('scripts/rotate-master-key.mjs');
    const seed = read('scripts/seed.mjs');
    assert.ok(migrate.includes('sql.query(text, [])'));
    assert.ok(migrate.includes('await end()'));
    assert.ok(rotate.includes('sql.query(text, params)'));
    assert.ok(rotate.includes('await exec.end()'));
    assert.ok(seed.includes('raw.query(strings, params)'));
    assert.ok(seed.includes('await sql.end()'));
    assert.ok(!rotate.includes('sql(text, params)'));
    assert.ok(!migrate.includes('return (text) => sql(text)'));
  });

  await check('Vercel env sync maps standard DB variable names', () => {
    const deploy = read('scripts/deploy-vercel.mjs');
    const ci = read('.github/workflows/ci.yml');
    for (const pair of [
      "['VERCEL_DB_PROVIDER', 'DB_PROVIDER']",
      "['VERCEL_AUDIT_DB', 'AUDIT_DB']",
      "['VERCEL_METADATA_DB', 'METADATA_DB']",
      "['VERCEL_DB_SYNC_SKIP', 'DB_SYNC_SKIP']",
    ]) {
      assert.ok(deploy.includes(pair), pair);
    }
    for (const name of ['VERCEL_DB_PROVIDER', 'VERCEL_AUDIT_DB', 'VERCEL_METADATA_DB']) {
      assert.ok(ci.includes(name), name);
    }
  });
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
