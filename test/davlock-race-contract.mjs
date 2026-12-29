// DAV 锁并发契约（PGlite = 真 Postgres 内核）。
//
// RFC 4918 §6.1：同一路径上不能同时存在两把 exclusive 锁。
//
// PGlite 同一连接内串行执行，无法覆盖两个事务同时看不到对方写入的情形。
// INCLUDE_PG=1 时另起两个原生 PostgreSQL 连接，持有第一笔未提交的锁再抢锁。
//
// 跑法：npm run test:davlock-race
import { PGlite } from '@electric-sql/pglite';
import assert from 'node:assert/strict';
import { makeSql } from '../scripts/fixtures/pglite-sql.mjs';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(ROOT, '.tmpbuild', 'davrace');
mkdirSync(dir, { recursive: true });
const out = path.join(dir, 'davLocks.mjs');
await build({
  entryPoints: [path.join(ROOT, 'src/lib/davLocks.ts')],
  bundle: true, format: 'esm', platform: 'node', target: 'node20',
  outfile: out, logLevel: 'silent',
});
const { acquireDavLock, removeDavPlaceholders, releaseDavLock } = await import(pathToFileURL(out).href);

const db = new PGlite();
await db.exec(`
  CREATE TABLE files (id INTEGER PRIMARY KEY);
  CREATE TABLE key_values (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    metadata TEXT,
    expire_at TIMESTAMPTZ
  );
  CREATE INDEX idx_key_values_expire ON key_values (expire_at);
`);
const sql = makeSql(db);

const mk = (token, owner) => ({
  token, principal: 1, path: '/a.txt', depth: 'infinity', scope: 'exclusive',
  owner, timeoutSeconds: 3600, expiresAt: Date.now() + 3600000,
});

let passed = 0; let failed = 0;
const check = (label, ok, detail) => {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
};

const r1 = await acquireDavLock(sql, mk('t1', 'alice'));
const r2 = await acquireDavLock(sql, mk('t2', 'bob'));
check('串行：第一把成功', r1 === true);
check('串行：第二把被拒', r2 === false);

await db.query('DELETE FROM key_values');
const [c1, c2] = await Promise.all([
  acquireDavLock(sql, mk('t3', 'alice')),
  acquireDavLock(sql, mk('t4', 'bob')),
]);
const live = await db.query("SELECT count(*)::int AS n FROM key_values WHERE key LIKE 'dav_lock:%'");
const winners = [c1, c2].filter(Boolean).length;
check('并发：恰好一把胜出', winners === 1, 'a=' + c1 + ' b=' + c2 + ' winners=' + winners);
check('并发：库里只留一把锁', live.rows[0].n === 1, 'rows=' + live.rows[0].n);

await db.close();

// One PGlite connection serializes requests. Hold a real transaction open
// so another service instance must decide while the first lock is uncommitted.
if (process.env.INCLUDE_PG === '1') {
  const { withLocalDatabase } = await import('../scripts/fixtures/local-postgres.mjs');
  const pgOut = path.join(dir, 'pgSql.mjs');
  await build({ entryPoints: ['src/db/pgSql.ts'], outfile: pgOut, bundle: true,
    format: 'esm', platform: 'node', packages: 'external' });
  const { buildPgSql } = await import(pathToFileURL(pgOut));
  await withLocalDatabase(async pg => {
    const { readFile } = await import('node:fs/promises');
    for (const name of ['0001_init', '0018_key_values']) {
      await pg.unsafe(await readFile('migrations/' + name + '.sql', 'utf8')).simple();
    }
    const other = buildPgSql(pg);
    async function race(first, start) {
      let second;
      await pg.begin(async tx => {
        const held = buildPgSql({
          unsafe: (...args) => tx.unsafe(...args),
          begin: fn => fn(tx), // hold the first writer's outer transaction until both writers overlap
        });
        assert.equal(await acquireDavLock(held, first), true);
        let finished = false;
        second = start().finally(() => { finished = true; });
        for (let i = 0; i < 200; i++) {
          if (finished) return;
          await tx`SELECT pg_stat_clear_snapshot()`;
          const [row] = await tx`
            SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock' AND state = 'active'
          `;
          if (row.n > 0) return;
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        throw Error('second DAV writer did not reach the database');
      });
      return second;
    }
    const acquired = await race(mk('first', 'alice'), () => acquireDavLock(other, mk('second', 'bob')));
    const rows = await pg`SELECT key FROM key_values WHERE key LIKE 'dav_lock:%'`;
    assert.deepEqual({ acquired, locks: rows.length }, { acquired: false, locks: 1 });
    console.log('PostgreSQL: concurrent exclusive locks on two connections have one winner');

    await pg.unsafe(`
      INSERT INTO groups(id,name) VALUES (1,'g');
      INSERT INTO users(id,email,nick,group_users) VALUES (1,'owner@example.invalid','owner',1);
      INSERT INTO files(id,type,name,owner_id,file_children,props)
        VALUES (1,1,'',1,NULL,'{}'),(2,0,'new',1,1,'{"_davPlaceholder":true}');
    `).simple();
    const lock = { ...mk('third', 'alice'), path: '/new', createdFileId: 2 };
    const removed = await race(lock, () => removeDavPlaceholders(other, [2], false));
    assert.equal(removed.length, 0);
    assert.equal((await pg`SELECT id FROM files WHERE id=2`).length, 1);
    assert.ok(await releaseDavLock(other, lock));
    assert.equal((await removeDavPlaceholders(other, [2], false)).length, 1);
    console.log('PostgreSQL: cleanup waits for a concurrent lock and sees the committed token');
  });
}
console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
