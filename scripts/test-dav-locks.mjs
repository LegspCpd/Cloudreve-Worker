/**
 * DAV 锁（DB 原子 CAS）与跨 isolate 缓存版本号的回归测试。
 * 用 PGlite（真 Postgres WASM）跑，验证：
 *   - acquireDavLock 的 overlap 判定与插入是一条 SQL，并发只有一个成功
 *   - 路径覆盖语义（根、子树、Depth 0）
 *   - shared/exclusive 冲突规则
 *   - release/refresh 的 CAS
 *   - 过期锁不阻塞
 *   - bumpDbGeneration 并发递增不重号
 */
import { PGlite } from '@electric-sql/pglite';
import { build } from 'esbuild';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(ROOT, 'node_modules', '.cache', 'davlocks');
mkdirSync(outDir, { recursive: true });

let passed = 0;
let failed = 0;
function check(label, ok, detail = '') {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${label}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${label}${detail ? ` → ${detail}` : ''}`);
  }
}

function makeSql(db) {
  const run = async (text, values) => {
    const res = await db.query(text, values ?? []);
    return res.rows;
  };
  const sql = async (first, ...rest) => {
    if (typeof first === 'string') {
      const values = Array.isArray(rest[0]) ? rest[0] : rest;
      return run(first, values);
    }
    let text = '';
    for (let i = 0; i < first.length; i += 1) {
      text += first[i];
      if (i < rest.length) text += `$${i + 1}`;
    }
    return run(text, rest);
  };
  return sql;
}

const tmp = mkdtempSync(path.join(tmpdir(), 'davlocks-'));
try {
  // bundle davLocks + cacheFence（TypeScript → ESM）
  const davOut = path.join(outDir, 'davLocks.mjs');
  const fenceOut = path.join(outDir, 'cacheFence.mjs');
  await build({
    entryPoints: [path.join(ROOT, 'src/lib/davLocks.ts')],
    outfile: davOut,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
  });
  await build({
    entryPoints: [path.join(ROOT, 'src/lib/cacheFence.ts')],
    outfile: fenceOut,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
  });
  const locks = await import(pathToFileURL(davOut).href);
  const fence = await import(pathToFileURL(fenceOut).href);

  const db = new PGlite();
  const sql = makeSql(db);
  await sql(`
    CREATE TABLE key_values (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      metadata TEXT,
      expire_at TIMESTAMPTZ
    )
  `);
  await sql(`
    CREATE TABLE site_state (
      name TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT '',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);

  console.log('\n[1] lockCovers 路径语义');
  check('同路径覆盖', locks.lockCovers('/a', '0', '/a') === true);
  check('Depth:0 不覆盖子路径', locks.lockCovers('/a', '0', '/a/b') === false);
  check('Depth:infinity 覆盖子路径', locks.lockCovers('/a', 'infinity', '/a/b') === true);
  check('根锁覆盖任意路径', locks.lockCovers('/', 'infinity', '/a/b') === true);
  check('前缀相同但不是子路径（/a vs /ab）不覆盖', locks.lockCovers('/a', 'infinity', '/ab') === false);

  console.log('\n[2] 抢锁的互斥语义');
  const mk = (over = {}) => ({
    token: crypto.randomUUID(),
    path: '/docs',
    isDir: true,
    depth: 'infinity',
    scope: 'exclusive',
    owner: '',
    principal: 1,
    createdAt: Date.now(),
    expiresAt: Date.now() + 600_000,
    ...over,
  });

  const first = mk({ scope: 'shared' });
  check('第一把 shared 抢到', await locks.acquireDavLock(sql, first));
  check('第二把 shared 可以共存', await locks.acquireDavLock(sql, mk({ scope: 'shared' })));
  check('exclusive 与 shared 冲突', !(await locks.acquireDavLock(sql, mk({ scope: 'exclusive' }))));
  // P2-5：互斥按资源域（realm），不再按 principal —— 同一分享被两个用户挂载时
  // 共享同一组锁；不同资源域（不同分享 / 不同用户的 my）互不影响。
  check('同资源域、不同 principal 也互斥（P2-5）', !(await locks.acquireDavLock(sql, mk({ principal: 2, scope: 'exclusive' }))));
  check('不同资源域互不影响', await locks.acquireDavLock(sql, mk({ principal: 2, scope: 'exclusive', realm: 'share:other' })));

  console.log('\n[3] 并发抢锁：只有一个成功');
  await sql(`DELETE FROM key_values`);
  const racers = Array.from({ length: 4 }, (_, i) =>
    locks.acquireDavLock(sql, mk({ token: `race-${i}`, principal: 7, scope: 'exclusive' })),
  );
  const results = await Promise.all(racers);
  check('4 个并发 exclusive 恰好 1 个成功', results.filter(Boolean).length === 1, JSON.stringify(results));

  console.log('\n[4] 父子路径冲突');
  await sql(`DELETE FROM key_values`);
  check('先锁 /a/b', await locks.acquireDavLock(sql, mk({ path: '/a/b', depth: '0', principal: 3 })));
  check('再锁 /a 被 /a/b 阻挡（新锁 Depth:infinity 覆盖它）', !(await locks.acquireDavLock(sql, mk({ path: '/a', depth: 'infinity', principal: 3 }))));
  check('锁 /c 不受影响', await locks.acquireDavLock(sql, mk({ path: '/c', depth: 'infinity', principal: 3 })));

  console.log('\n[5] 过期锁不阻塞');
  await sql(`DELETE FROM key_values`);
  const expired = mk({ path: '/old', scope: 'exclusive', principal: 4, expiresAt: Date.now() - 1000 });
  await sql(`INSERT INTO key_values (key, value, metadata, expire_at)
             VALUES ($1, $2, $3, now() - interval '1 second')`, [
    `dav_lock:${expired.token}`,
    JSON.stringify(expired),
    JSON.stringify({ path: expired.path, depth: expired.depth, scope: expired.scope, principal: expired.principal, expiresAt: expired.expiresAt }),
  ]);
  check('过期锁不阻挡新 exclusive', await locks.acquireDavLock(sql, mk({ path: '/old', scope: 'exclusive', principal: 4 })));

  console.log('\n[6] refresh / release 的 CAS');
  await sql(`DELETE FROM key_values`);
  const lockA = mk({ path: '/x', depth: '0', scope: 'exclusive', principal: 5 });
  await locks.acquireDavLock(sql, lockA);
  const next = { ...lockA, expiresAt: Date.now() + 1200_000 };
  check('续期成功', await locks.refreshDavLock(sql, lockA, next));
  check('用旧值再续期失败（CAS）', !(await locks.refreshDavLock(sql, lockA, next)));
  check('用旧值解锁失败（CAS）', !(await locks.releaseDavLock(sql, lockA)));
  check('用新值解锁成功', await locks.releaseDavLock(sql, next));
  check('解锁后无锁', (await locks.loadDavLocks(sql, 5)).length === 0);

  console.log('\n[7] rebaseDavLocks 移动锁根');
  await sql(`DELETE FROM key_values`);
  const rootLock = mk({ path: '/from', depth: 'infinity', scope: 'exclusive', principal: 6 });
  await locks.acquireDavLock(sql, rootLock);
  await locks.rebaseDavLocks(sql, 6, '/from', '/to');
  const moved = await locks.loadDavLocks(sql, 6);
  check('锁根已移动', moved.length === 1 && moved[0].path === '/to');

  console.log('\n[8] bumpDbGeneration 并发递增');
  const vals = await Promise.all([
    fence.bumpDbGeneration(sql, 't'),
    fence.bumpDbGeneration(sql, 't'),
    fence.bumpDbGeneration(sql, 't'),
  ]);
  check('三次并发 bump 得到三个不同值', new Set(vals).size === 3, JSON.stringify(vals));
  check('最终值为 3', (await fence.readDbGeneration(sql, 't')) === 3);

  console.log('\n[9] beginRefill：跨 isolate 的失效能被发现');
  const f = await fence.beginRefill(sql, 't');
  check('刚开栅栏有效', f.valid() && (await f.validDb(sql)));
  await fence.bumpDbGeneration(sql, 't');
  check('DB 版本变了 → validDb 失败（跨 isolate）', !(await f.validDb(sql)));
  check('进程内代际没变 → valid 仍真（说明两级独立）', f.valid() === true);
  fence.bumpCacheGeneration('t');
  check('进程内 bump 后 valid 失败', f.valid() === false);

  await db.close();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed === 0 ? 0 : 1;
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
