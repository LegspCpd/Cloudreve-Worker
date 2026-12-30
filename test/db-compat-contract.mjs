// Database provider compatibility contract: per-URL driver resolution, URL
// normalization, postgres.js COPY streams, Node connection reuse, CLI scripts
// using neon 1.x `.query()`, and Vercel DB env mapping.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  // index + dbOnce 必须在同一个 bundle 里（SQL_DB_KEY 是 Symbol，分两次打包会得到不同实例）
  const combinedEntry = path.join(outDir, 'db-combined-entry.ts');
  writeFileSync(
    combinedEntry,
    `export * from ${JSON.stringify(path.join(ROOT, 'src/db/index.ts'))};\n` +
      `export * from ${JSON.stringify(path.join(ROOT, 'src/db/dbOnce.ts'))};\n`,
  );
  const combinedOut = path.join(outDir, 'db-combined.mjs');
  await build({
    entryPoints: [combinedEntry],
    outfile: combinedOut,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    logLevel: 'silent',
  });
  const dbOnce = await import(pathToFileURL(combinedOut).href);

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

  await check('Neon rejects a mixed-client transaction before sending any requests', async () => {
    const original = globalThis.fetch;
    const batches = [];
    try {
      globalThis.fetch = async (_, init) => {
        const { queries } = JSON.parse(init.body);
        batches.push(queries);
        return Response.json({ results: queries.map(() => ({ fields: [], rows: [], command: 'SELECT' })) });
      };
      // Use a fresh module so the Neon fetch wrapper captures this local stub.
      const db = await bundle('src/db/index.ts', 'neon-batches.mjs');
      const primary = db.sqlForUrl('postgres://u:p@one.example.com/main', 'neon');
      const other = db.sqlForUrl('postgres://u:p@two.example.com/other', 'neon');
      const observed = db.observeSqlForSlot(primary, 0);
      const foreign = db.observeSqlForSlot(other, 1);
      const rejected = await Promise.allSettled([
        observed.transaction([observed`SELECT 1`, foreign('SELECT $1::int', [2])]),
        primary.transaction([other`SELECT 3`]),
      ]);
      assert.equal(batches.length, 0, 'foreign batches sent over HTTP');
      assert.ok(rejected.every(r => r.status === 'rejected' && /same client/.test(r.reason.message)));
      const peer = db.observeSqlForSlot(primary, 0);
      assert.deepEqual(await observed.transaction([peer`SELECT 1`, primary('SELECT $1::int', [2])]), [[], []]);
      assert.equal(batches.length, 1);
      assert.equal(batches[0].length, 2);
    } finally {
      globalThis.fetch = original;
    }
  });

  await check('Neon does not replay ambiguous writes and still retries ordinary reads', async () => {
    const original = globalThis.fetch;
    const received = [];
    let failure;
    try {
      globalThis.fetch = async (_, init) => {
        const body = JSON.parse(init.body);
        received.push(body);
        const fail = failure;
        failure = null;
        if (fail === 'lost') throw new TypeError('connection closed after commit');
        if (fail) return new Response('gateway unavailable', { status: fail });
        const result = { fields: [], rows: [], command: 'SELECT' };
        return Response.json(body.queries ? { results: body.queries.map(() => result) } : result);
      };
      const db = await bundle('src/db/index.ts', 'neon-replay.mjs');
      const sql = db.sqlForUrl('postgres://u:p@one.example.com/main', 'neon');
      const attempts = async (error, operation) => {
        failure = error;
        received.length = 0;
        const [outcome] = await Promise.allSettled([operation()]);
        return [outcome.status, received.length];
      };
      const writes = [];
      writes.push(await attempts('lost', () => sql`UPDATE counters SET value = value + 1`));
      writes.push(await attempts(502, () => sql('WITH added AS (INSERT INTO t VALUES (1) RETURNING *) SELECT * FROM added')));
      writes.push(await attempts(503, () => sql.transaction([sql`SELECT 1`, sql`DELETE FROM t`])));
      writes.push(await attempts(504, () => sql`SELECT nextval('events_id_seq')`));
      writes.push(await attempts(503, () => sql('SELECT refresh_state()')));
      writes.push(await attempts(503, () => sql('SELECT custom.count()')));
      writes.push(await attempts(503, () => sql('SELECT * FROM jobs FOR UPDATE')));
      writes.push(await attempts(503, () => sql('SELECT 1 INTO copy_of_result')));
      writes.push(await attempts(408, () => sql('SELECT 1; UPDATE counters SET value = 0')));
      writes.push(await attempts(502, () => sql.copyInText('COPY events FROM STDIN', 'one\\n')));
      assert.deepEqual(writes, writes.map(() => ['rejected', 1]));
      assert.deepEqual(await attempts('lost', () => sql`SELECT id FROM files WHERE id=${1}`), ['fulfilled', 2]);
      assert.deepEqual(await attempts(429, () => sql`SELECT count(*) FROM files`), ['fulfilled', 2]);
      assert.deepEqual(await attempts(503, () => sql.transaction([sql`SELECT 1`, sql('SELECT 2')])), ['fulfilled', 2]);
      assert.deepEqual(await attempts(400, () => sql`SELECT 1`), ['rejected', 1]);
    } finally {
      globalThis.fetch = original;
    }
  });

  await check('replication never appends an unacknowledged COPY chunk twice', async () => {
    const original = globalThis.fetch;
    try {
      globalThis.fetch = async (_, init) => {
        const { query } = JSON.parse(init.body);
        const [name, value] = query.includes('to_regclass') ? ['reg', 'settings']
          : query.includes('information_schema') ? ['column_name', 'id'] : ['copy', '42\n'];
        return Response.json({ fields: [{ name, dataTypeID: 25 }], rows: [[value]], command: 'SELECT' });
      };
      const db = await bundle('src/db/replicate.ts', 'replication-replay.mjs');
      const env = { DATABASE_URL: 'postgres://u:p@one.example.com/main', DB_PROVIDER: 'neon' };
      for (const streaming of [true, false]) {
        let appended = '';
        const write = async (_, chunk) => {
          appended += chunk;
          throw new Error('fetch failed after append');
        };
        const target = async first => {
          const text = String(first);
          if (text.includes('to_regclass')) return [{ reg: 'settings' }];
          if (text.includes('TRUNCATE')) return [];
          if (text.includes('FROM STDIN')) return write(null, text.split('\n')[1] + '\n');
          throw new Error('unexpected destination statement');
        };
        if (streaming) target.copyInText = write;
        await assert.rejects(db.pullFromPrimary(env, target, ['settings']), /fetch failed after append/);
        assert.equal(appended, '42\n');
      }
    } finally {
      globalThis.fetch = original;
    }
  });

  await check('postgres.js checks the whole batch before starting a transaction', async () => {
    let starts = 0;
    const client = () => ({
      begin: fn => { starts++; return fn({ unsafe: async () => [] }); },
    });
    const a = pgSql.buildPgSql(client());
    const b = pgSql.buildPgSql(client());
    const result = await Promise.allSettled([a.transaction([a`SELECT 1`, b('SELECT 2')])]);
    assert.equal(starts, 0, 'transaction opened for queries from distinct clients');
    assert.equal(result[0].status, 'rejected');
    assert.match(result[0].reason.message, /same client/);
    assert.deepEqual(await a.transaction([a('SELECT 1'), a`SELECT 2`]), [[], []]);
    assert.equal(starts, 1);
  });

  if (process.env.INCLUDE_PG === '1') {
    await check('a lost HTTP acknowledgement after a real commit increments only once', async () => {
      const { withLocalDatabase } = await import('../scripts/fixtures/local-postgres.mjs');
      await withLocalDatabase(async pg => {
        await pg`CREATE TABLE counter (n int)`;
        await pg`INSERT INTO counter VALUES (0)`;
        const original = globalThis.fetch;
        try {
          globalThis.fetch = async (_, init) => {
            const { query } = JSON.parse(init.body);
            assert.equal(query, 'UPDATE counter SET n = n + 1');
            await pg`UPDATE counter SET n = n + 1`;
            throw new TypeError('connection closed after commit');
          };
          const db = await bundle('src/db/index.ts', 'native-replay.mjs');
          const sql = db.sqlForUrl('postgres://u:p@one.example.com/main', 'neon');
          await assert.rejects(async () => await sql`UPDATE counter SET n = n + 1`);
          assert.equal((await pg`SELECT n FROM counter`)[0].n, 1);
        } finally {
          globalThis.fetch = original;
        }
      });
    });
    await check('statements from a second PostgreSQL database never run on the first', async () => {
      const { withLocalDatabase } = await import('../scripts/fixtures/local-postgres.mjs');
      await withLocalDatabase(one => withLocalDatabase(async two => {
        for (const pg of [one, two]) await pg`CREATE TABLE events (id serial PRIMARY KEY, label text)`;
        const a = dbIndex.observeSqlForSlot(pgSql.buildPgSql(one), 0);
        const b = dbIndex.observeSqlForSlot(pgSql.buildPgSql(two), 1);
        const result = await Promise.allSettled([a.transaction([
          a`INSERT INTO events(label) VALUES ('local')`,
          b('INSERT INTO events(label) VALUES ($1)', ['other']),
        ])]);
        const counts = await Promise.all([one, two].map(async pg =>
          (await pg`SELECT count(*)::int AS n FROM events`)[0].n));
        assert.deepEqual(counts, [0, 0]);
        assert.equal(result[0].status, 'rejected');
        const [rows] = await b.transaction([b`INSERT INTO events(label) VALUES ('ok') RETURNING id`]);
        assert.equal(rows[0].id, 1);
        assert.equal((await one`SELECT is_called FROM events_id_seq`)[0].is_called, false);
      }));
    });
  }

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
    const idx = read('src/db/index.ts');
    const shard = read('src/db/shard.ts');
    // 选库（含 failover）集中在 index.ts 的 resolveActiveDb，getSql 与 resolveDb 共用
    assert.ok(idx.includes('export function resolveActiveDb(env: Env)'));
    assert.ok(idx.includes('sql: sqlForUrl(backup.url)'));
    assert.ok(idx.includes('sql: sqlForUrl(primaryUrl, resolveProvider(env), { prepare: prepared })'));
    assert.ok(!idx.includes('sqlForUrl(failoverCandidates[backupIndex]!.url, provider)'));
    assert.ok(shard.includes('resolveActiveDb(env)'));
    assert.ok(shard.includes('observeSqlForSlot(active.sql, active.index)'));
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
    // Copied rows carry explicit ids, so target sequences must be re-aligned.
    assert.ok(rep.includes('resetSequences(to, table)'));
    assert.ok(rep.includes('pg_get_serial_sequence'));
  });

  await check('runtime DDL readiness is keyed per database target', () => {
    for (const rel of [
      'src/db/kvStore.ts',
      'src/db/auditTables.ts',
      'src/lib/davLocks.ts',
      'src/lib/atomicLock.ts',
      'src/lib/cacheFence.ts',
    ]) {
      const src = read(rel);
      assert.ok(src.includes('oncePerDatabase('), rel);
      assert.ok(!src.includes('let readyPromise'), rel);
      assert.ok(!src.includes('let tableReady'), rel);
      assert.ok(!/let ready: Promise<void> \| null/.test(src), rel);
    }
  });

  await check('CLI scripts use neon 1.x query(), shared URL helpers and close postgres clients', () => {
    const migrate = read('scripts/migrate.mjs');
    const rotate = read('scripts/rotate-master-key.mjs');
    const seed = read('scripts/seed.mjs');
    assert.ok(migrate.includes('sql.query(text, params)'));
    assert.ok(migrate.includes('await end()'));
    assert.ok(rotate.includes('sql.query(text, params)'));
    assert.ok(rotate.includes('await exec.end()'));
    assert.ok(seed.includes('raw.query(strings, params)'));
    assert.ok(seed.includes('await sql.end()'));
    assert.ok(!rotate.includes('sql(text, params)'));
    assert.ok(!migrate.includes('return (text) => sql(text)'));
    for (const rel of ['scripts/migrate.mjs', 'scripts/seed.mjs', 'scripts/rotate-master-key.mjs']) {
      const src = read(rel);
      assert.ok(src.includes("from '../src/lib/db-url.mjs'"), rel);
      assert.ok(!/function normalizeUrl\b/.test(src), rel);
    }
    // migrate.mjs tracks applied migrations in schema_migrations (shared ledger
    // with runtime provisioning) instead of replaying every file on each run.
    assert.ok(migrate.includes('CREATE TABLE IF NOT EXISTS schema_migrations'));
    assert.ok(migrate.includes('SELECT name FROM schema_migrations'));
    assert.ok(migrate.includes('INSERT INTO schema_migrations (name)'));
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
  await check('toBytes turns driver Buffers into plain Uint8Arrays that survive JSON cache round-trips', () => {
    for (const raw of [Buffer.from([1, 2, 3]), new Uint8Array([1, 2, 3])]) {
      const bytes = dbIndex.toBytes(raw);
      assert.equal(Object.getPrototypeOf(bytes), Uint8Array.prototype);
      const revived = dbIndex.toBytes(JSON.parse(JSON.stringify(bytes)));
      assert.deepEqual(Array.from(revived), [1, 2, 3]);
    }
    // Buffer.toJSON shape written by older cache entries must revive too.
    assert.deepEqual(Array.from(dbIndex.toBytes({ type: 'Buffer', data: [4, 5] })), [4, 5]);
    assert.deepEqual(Array.from(dbIndex.toBytes('\\x0a0b')), [10, 11]);
  });

  await check('permission / bytea readers use toBytes instead of base64 fallbacks', () => {
    assert.ok(read('src/services/context.ts').includes('new BooleanSet(toBytes(group.permissions))'));
    assert.ok(read('src/services/user.ts').includes('new BooleanSet(toBytes(g.permissions))'));
    assert.ok(read('src/db/repo.ts').includes('options: toBytes(r.options)'));
  });

  await check('primaryDatabaseUrl only reads slot 1 and backups keep normalized names', () => {
    assert.equal(
      dbIndex.primaryDatabaseUrl({ DATABASE_URL: '"postgres://u:p@h1/db?schema=public"' }),
      'postgres://u:p@h1/db',
    );
    // Hyperdrive-only runtime: DATABASE_URL_2 must stay a backup, not become primary.
    assert.equal(dbIndex.primaryDatabaseUrl({ DATABASE_URL_2: 'postgres://u:p@h2/db' }), undefined);
    assert.deepEqual(
      dbIndex.backupDatabaseUrls({
        DATABASE_URL_2: '"postgres://u:p@h2/db?pgbouncer=true"',
        DATABASE_URL_3: 'postgres://u:p@h3/db',
      }),
      [
        { url: 'postgres://u:p@h2/db', name: 'DATABASE_URL_2' },
        { url: 'postgres://u:p@h3/db', name: 'DATABASE_URL_3' },
      ],
    );
    assert.deepEqual(
      dbIndex.backupDatabaseUrls({
        DATABASE_URL: 'postgres://u:p@h1/db',
        DATABASE_URL_2: 'postgres://u:p@h1/db',
        DATABASE_URL_3: 'postgres://u:p@h3/db',
      }),
      [{ url: 'postgres://u:p@h3/db', name: 'DATABASE_URL_3' }],
    );
  });

  await check('isAvailabilityError distinguishes outages from SQL errors', () => {
    const conn = Object.assign(new Error('too many connections'), { code: '53300' });
    assert.equal(dbIndex.isAvailabilityError(conn), true);
    assert.equal(dbIndex.isAvailabilityError(new Error('write CONNECTION_CLOSED h:5432')), true);
    assert.equal(dbIndex.isAvailabilityError(new Error('Server error (HTTP status 522): x')), true);
    assert.equal(dbIndex.isAvailabilityError(Object.assign(new Error('x'), { code: '57P01' })), true);
    assert.equal(dbIndex.isAvailabilityError(Object.assign(new Error('dup'), { code: '23505' })), false);
    assert.equal(dbIndex.isAvailabilityError(new Error('syntax error at or near "x"')), false);
    assert.equal(dbIndex.isAvailabilityError(new Error('rate limit 429')), false);
  });

  await check('observeSql reports outcomes and reports failover-triggering failures only', async () => {
    const inner = (value, err) => ({
      then(onf, onr) {
        const p = err ? Promise.reject(err) : Promise.resolve(value);
        return p.then(onf, onr);
      },
      catch(f) {
        return (err ? Promise.reject(err) : Promise.resolve(value)).catch(f);
      },
      finally(f) {
        return (err ? Promise.reject(err) : Promise.resolve(value)).finally(f);
      },
      get [Symbol.toStringTag]() {
        return 'Promise';
      },
    });
    const makeBase = (fn) => {
      const b = ((first, ...rest) => fn(first, rest)) ;
      b.transaction = async (queries) => queries.map(() => []);
      return b;
    };
    let mode = 'ok';
    const base = makeBase(() => (mode === 'ok' ? inner([{ ok: 1 }]) : inner(null, mode)));
    dbIndex.resetPrimaryHealth();
    const sql = dbIndex.observeSqlForSlot(base, 0);
    await sql`SELECT 1`;
    assert.equal(dbIndex.isDegraded(), false);
    // Availability error on primary → degraded; next success clears it.
    mode = Object.assign(new Error('gone'), { code: '08006' });
    await assert.rejects(() => sql`SELECT 1`);
    assert.equal(dbIndex.isDegraded(), true);
    mode = 'ok';
    await sql`SELECT 1`;
    assert.equal(dbIndex.isDegraded(), false);
    // SQL errors must not trigger failover, and backup failures never do.
    dbIndex.resetPrimaryHealth();
    mode = Object.assign(new Error('dup'), { code: '23505' });
    await assert.rejects(() => sql`SELECT 1`);
    assert.equal(dbIndex.isDegraded(), false);
    const backup = dbIndex.observeSqlForSlot(base, 1);
    mode = Object.assign(new Error('down'), { code: '08006' });
    await assert.rejects(() => backup`SELECT 1`);
    assert.equal(dbIndex.isDegraded(), false);
  });

  await check('observeSql.transaction unwraps observed queries and reports once', async () => {
    const reports = [];
    const received = [];
    const inner = {
      marker: 'inner',
      then(onf, onr) {
        return Promise.resolve([]).then(onf, onr);
      },
      catch(f) {
        return Promise.resolve([]).catch(f);
      },
      finally(f) {
        return Promise.resolve([]).finally(f);
      },
      get [Symbol.toStringTag]() {
        return 'Promise';
      },
    };
    const base = (() => inner);
    base.transaction = async (queries) => {
      received.push(...queries);
      return queries.map(() => []);
    };
    const observed = dbIndex.observeSql(base, (ok) => reports.push(ok));
    const q = observed`SELECT 1`;
    assert.notEqual(q, inner);
    await observed.transaction([q]);
    assert.equal(received.length, 1);
    assert.equal(received[0], inner);
    assert.deepEqual(reports, [true]);
  });

  await check('oncePerDatabase runs setup once per database across request-scoped handles', async () => {
    dbOnce.resetOncePerDatabase();
    const handle = (key) => {
      const f = () => undefined;
      if (key) Object.defineProperty(f, dbOnce.SQL_DB_KEY, { value: key });
      return f;
    };
    let same = 0;
    await dbOnce.oncePerDatabase(handle('pg\0db1'), async () => {
      same += 1;
    });
    await dbOnce.oncePerDatabase(handle('pg\0db1'), async () => {
      same += 1;
    });
    assert.equal(same, 1, 'same database → setup once even for new handles');
    let other = 0;
    await dbOnce.oncePerDatabase(handle('pg\0db2'), async () => {
      other += 1;
    });
    assert.equal(other, 1, 'different database → runs its own setup');
    let retried = 0;
    const flaky = handle('pg\0db3');
    await assert.rejects(() =>
      dbOnce.oncePerDatabase(flaky, async () => {
        retried += 1;
        throw new Error('boom');
      }),
    );
    await dbOnce.oncePerDatabase(flaky, async () => {
      retried += 1;
    });
    assert.equal(retried, 2, 'failed setup is retried');
    let untagged = 0;
    const fake = () => undefined;
    await dbOnce.oncePerDatabase(fake, async () => {
      untagged += 1;
    });
    await dbOnce.oncePerDatabase(fake, async () => {
      untagged += 1;
    });
    assert.equal(untagged, 1, 'untagged handles fall back to object identity');
  });

  await check('postgres.js skips the per-connection type catalog query', async () => {
    const client = pgSql.createPgClient('postgres://u:p@db.example.com/db');
    try {
      assert.equal(client.options.fetch_types, false);
    } finally {
      await client.end();
    }
    for (const rel of ['scripts/migrate.mjs', 'scripts/seed.mjs', 'scripts/rotate-master-key.mjs']) {
      assert.ok(read(rel).includes('fetch_types: false'), rel);
    }
  });

  await check('scheduled cron runs inside a request PG scope', () => {
    const idx = read('src/index.ts');
    assert.ok(idx.includes('async function runInPgScope<T>'));
    assert.ok(idx.includes('await runInPgScope(async () => {'));
    assert.ok(idx.includes('await closePgScope(scope)'));
  });

  await check('audit domain falls back to primary on availability errors', () => {
    const audit = read('src/db/audit.ts');
    assert.ok(audit.includes("noteDomainFailure('audit')"));
    assert.ok(audit.includes('isAvailabilityError(err)'));
    assert.ok(audit.includes('this.fallback'));
  });

  await check('normalizeDbUrl strips Supabase Vercel workaround and keeps channel_binding', () => {
    assert.equal(
      dbIndex.normalizeDbUrl(
        'postgres://postgres.ref:pw@aws-0-us-east-1.pooler.supabase.com:6543/postgres?workaround=supabase-pooler.vercel',
      ),
      'postgres://postgres.ref:pw@aws-0-us-east-1.pooler.supabase.com:6543/postgres',
    );
    assert.equal(
      dbIndex.normalizeDbUrl(
        'postgres://u:p@ep-test-pooler.us-east-2.aws.neon.tech/db?sslmode=require&channel_binding=require',
      ),
      'postgres://u:p@ep-test-pooler.us-east-2.aws.neon.tech/db?sslmode=require&channel_binding=require',
    );
    assert.equal(dbIndex.providerOfUrl('postgres://u:p@db.neon.com/db'), 'neon');
  });

  await check('POSTGRES_URL falls back as the primary connection string', () => {
    assert.equal(
      dbIndex.primaryDatabaseUrl({ POSTGRES_URL: 'postgres://u:p@pooler.supabase.com:6543/postgres?pgbouncer=true' }),
      'postgres://u:p@pooler.supabase.com:6543/postgres',
    );
    assert.equal(
      dbIndex.primaryDatabaseUrl({
        POSTGRES_URL: 'postgres://u:p@pooler.supabase.com:6543/postgres',
        POSTGRES_URL_NON_POOLING: 'postgres://u:p@db.supabase.co:5432/postgres',
      }),
      'postgres://u:p@pooler.supabase.com:6543/postgres',
    );
    // DATABASE_URL still wins when both are set.
    assert.equal(
      dbIndex.primaryDatabaseUrl({
        DATABASE_URL: 'postgres://u:p@primary.example/db',
        POSTGRES_URL: 'postgres://u:p@fallback.example/db',
      }),
      'postgres://u:p@primary.example/db',
    );
    assert.equal(dbIndex.primaryDatabaseSource({ POSTGRES_URL: 'postgres://u:p@h/db' }), 'POSTGRES_URL');
    assert.equal(dbIndex.primaryDatabaseSource({ DATABASE_URL: 'postgres://u:p@h/db' }), 'DATABASE_URL');
    // backups stay separate from the POSTGRES_URL primary and dedupe works
    assert.deepEqual(
      dbIndex.databaseUrls({
        POSTGRES_URL: 'postgres://u:p@h1/db',
        DATABASE_URL_2: 'postgres://u:p@h2/db',
        DATABASE_URL_3: 'postgres://u:p@h1/db',
      }),
      ['postgres://u:p@h1/db', 'postgres://u:p@h2/db'],
    );
  });

  await check('sqlForUrl rejects non-postgres schemes with an actionable error', () => {
    assert.throws(
      () => dbIndex.sqlForUrl('prisma+postgres://accelerate.prisma-data.net/?api_key=x'),
      /prisma\+postgres/,
    );
    assert.throws(() => dbIndex.sqlForUrl('mysql://u:p@h/db'), /postgresql/);
  });

  { const urlLib = await import(pathToFileURL(path.join(ROOT, 'src/lib/db-url.mjs')).href);
  await check('runtime URL adaptation handles PlanetScale and Neon default strings', () => {
    const planet =
      'postgres://postgres.xxx|write-pool:pw@aws-us-east-1-3.pg.psdb.cloud:6432/postgres?sslmode=verify-full&sslrootcert=system&sslnegotiation=direct';
    const workers = urlLib.adaptPgUrlForRuntime(planet, { workers: true });
    assert.deepEqual(workers.adjustments, ['sslnegotiation']);
    assert.ok(!workers.url.includes('sslnegotiation='), workers.url);
    assert.ok(workers.url.includes('sslrootcert=system'), workers.url);
    assert.ok(workers.url.includes('sslmode=verify-full'), workers.url);
    const node = urlLib.adaptPgUrlForRuntime(planet, { workers: false });
    assert.equal(node.url, planet);
    assert.equal(node.adjustments.length, 0);
    // Workers: client cert files cannot be read; only sslrootcert=system survives.
    const certs = urlLib.adaptPgUrlForRuntime(
      'postgres://u:p@db.example.com/db?sslmode=require&sslcert=/tmp/c.pem&sslkey=/tmp/k.pem&sslrootcert=/tmp/ca.pem',
      { workers: true },
    );
    assert.deepEqual(certs.adjustments.sort(), ['sslcert', 'sslkey', 'sslrootcert']);
    assert.ok(!/sslcert|sslkey|sslrootcert/.test(certs.url), certs.url);
    // Neon's default channel_binding=require is reported for downgrade.
    const neonUrl =
      'postgres://u:p@ep-test-pooler.us-east-2.aws.neon.tech/db?sslmode=require&channel_binding=require';
    assert.equal(urlLib.adaptPgUrlForRuntime(neonUrl, { workers: true }).channelBindingRequired, true);
    assert.equal(urlLib.adaptPgUrlForRuntime(neonUrl, { workers: false }).channelBindingRequired, true);
  });

  await check('same-database detection dedupes pooled/direct spellings', () => {
    // Neon: -pooler vs direct endpoint of the same compute.
    assert.equal(
      urlLib.sameDatabaseTarget(
        'postgres://u:p@ep-test-1-pooler.us-east-2.aws.neon.tech/db',
        'postgres://u:p@ep-test-1.us-east-2.aws.neon.tech/db',
      ),
      true,
    );
    // Supabase: direct db.<ref> vs shared pooler with postgres.<ref> user.
    assert.equal(
      urlLib.sameDatabaseTarget(
        'postgres://postgres:secret@db.abcdefghijklmnop.supabase.co:5432/postgres',
        'postgres://postgres.abcdefghijklmnop:pw@aws-0-us-east-1.pooler.supabase.com:6543/postgres',
      ),
      true,
    );
    // Different databases on one host stay distinct.
    assert.equal(
      urlLib.sameDatabaseTarget('postgres://u:p@h.example/db1', 'postgres://u:p@h.example/db2'),
      false,
    );
    // A domain DB that is the primary in another spelling is ignored...
    assert.equal(
      dbIndex.metadataDomainUrl({
        DATABASE_URL: 'postgres://u:p@ep-test-1.us-east-2.aws.neon.tech/db',
        METADATA_DB: 'postgres://u:p@ep-test-1-pooler.us-east-2.aws.neon.tech/db',
      }),
      null,
    );
    // ...and a same-database backup does not survive dedupe.
    assert.deepEqual(
      dbIndex.backupDatabaseUrls({
        DATABASE_URL: 'postgres://u:p@ep-test-1.aws.neon.tech/db',
        DATABASE_URL_2: 'postgres://u:p@ep-test-1-pooler.aws.neon.tech/db',
        DATABASE_URL_3: 'postgres://u:p@ep-y.aws.neon.tech/db',
      }),
      [{ url: 'postgres://u:p@ep-y.aws.neon.tech/db', name: 'DATABASE_URL_3' }],
    );
  }); }

  await check('createPgClient downgrades channel_binding on Workers and keeps it elsewhere', async () => {
    const original = globalThis.caches;
    try {
      delete globalThis.caches;
      const node = pgSql.createPgClient(
        'postgres://u:p@ep-x.aws.neon.tech/db?sslmode=require&channel_binding=require',
      );
      const planet = pgSql.createPgClient(
        'postgres://p.xxx|pool:pw@aws-us-east-1-3.pg.psdb.cloud:6432/postgres?sslmode=verify-full&sslrootcert=system&sslnegotiation=direct',
      );
      try {
        assert.equal(node.options.channel_binding, 'require');
        assert.equal(planet.options.sslnegotiation, 'direct');
      } finally {
        await Promise.all([node.end(), planet.end()]);
      }
      globalThis.caches = { default: { match() {} } };
      const workersCb = pgSql.createPgClient(
        'postgres://u:p@ep-x.aws.neon.tech/db?sslmode=require&channel_binding=require',
      );
      const workersPlanet = pgSql.createPgClient(
        'postgres://p.xxx|pool:pw@aws-us-east-1-3.pg.psdb.cloud:6432/postgres?sslmode=verify-full&sslrootcert=system&sslnegotiation=direct',
      );
      try {
        assert.equal(workersCb.options.channel_binding, 'prefer');
        assert.notEqual(workersPlanet.options.sslnegotiation, 'direct');
        assert.equal(workersPlanet.options.ssl, 'verify-full');
      } finally {
        await Promise.all([workersCb.end(), workersPlanet.end()]);
      }
    } finally {
      if (original === undefined) delete globalThis.caches;
      else globalThis.caches = original;
    }
  });

  await check('Hyperdrive connections enable prepared statements and are marked prepared', () => {
    const env = {
      DATABASE_URL: 'postgres://u:p@db.example.com/db',
      HYPERDRIVE: { connectionString: 'postgres://user:pass@abcdef.hyperdrive.local:5432/db' },
    };
    assert.equal(dbIndex.resolveProvider(env), 'postgres');
    assert.equal(
      dbIndex.primaryRuntimeUrl(env),
      'postgres://user:pass@abcdef.hyperdrive.local:5432/db',
    );
    const handle = dbIndex.resolveActiveDb(env);
    assert.equal(handle.prepared, true);
    assert.equal(handle.source, 'HYPERDRIVE');
    const direct = dbIndex.resolveActiveDb({ DATABASE_URL: 'postgres://u:p@db.example.com/db' });
    assert.equal(direct.prepared, false);
    assert.equal(direct.source, 'DATABASE_URL');
  });

  await check('buildPgSql forwards prepare:true to unsafe() only when enabled', async () => {
    const calls = [];
    const client = {
      unsafe: (...args) => {
        calls.push(args);
        return Promise.resolve([]);
      },
      begin: async () => [],
    };
    const plain = pgSql.buildPgSql(client);
    await plain`SELECT ${1}`;
    assert.equal(calls[0].length, 2);
    const prepared = pgSql.buildPgSql(client, { prepare: true });
    await prepared`SELECT ${2}`;
    assert.deepEqual(calls[1][2], { prepare: true });
  });

  await check('domain failover clears its degrade window on a successful query', () => {
    assert.ok(read('src/services/context.ts').includes("noteDomainSuccess('metadata')"));
    assert.ok(read('src/db/audit.ts').includes('noteDomainSuccess('));
  });

  await check('db-status probes the real domain env names', () => {
    const site = read('src/routes/site.ts');
    assert.ok(site.includes("['audit', 'audit_logs', 'AUDIT_DB']"));
    assert.ok(site.includes("['metadata', 'metadata', 'METADATA_DB']"));
    assert.ok(!site.includes("['audit', 'audit_logs', 'DATABASE_URL_2']"));
  });
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
