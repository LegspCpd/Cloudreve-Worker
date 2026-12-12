// DAV 锁并发契约（PGlite = 真 Postgres 内核）。
//
// RFC 4918 §6.1：同一路径上不能同时存在两把 exclusive 锁。
//
// acquireDavLock 是单条 `INSERT ... SELECT ... WHERE NOT EXISTS`。这个形状常被
// 误当成有写偏斜（两个事务都通过 NOT EXISTS 然后都插入），所以这里**实测**它：
// 串行两次必须一胜一负，并发两次也必须恰好一把胜出、库里只留一行。
//
// 结论（本测试固定下来）：Postgres 在单语句内对 NOT EXISTS 子查询命中的行加锁，
// 并发 INSERT 会串行化，不存在双写。若以后把判定拆成「先 SELECT 再 INSERT」，
// 这个测试立刻变红。
//
// 跑法：npm run test:davlock-race
import { PGlite } from '@electric-sql/pglite';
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
const { acquireDavLock } = await import(pathToFileURL(out).href);

const db = new PGlite();
await db.exec(`
  CREATE TABLE key_values (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    metadata TEXT,
    expire_at TIMESTAMPTZ
  );
  CREATE INDEX idx_key_values_expire ON key_values (expire_at);
`);
// 同时支持两种调用形式：sql`...` 和 sql('...', [params])，
// 与生产里 Sql 的签名一致（davLocks 两种都用到）。
// 生产代码用两种形式：
//   sql`...`                      → 标签形式，参数是可变参数
//   sql(`...`, [a, b])            → 模板 + 显式数组
// 两者都要支持，并且**必须返回行数组**（生产里的 Sql 就是返回 rows，
// 不是 PGlite 的 {rows, affectedRows} 对象 —— 直接返回对象会让
// `rows.length` 恒为 undefined，代码静默走到「抢锁失败」分支）。
const sql = async (first, ...rest) => {
  if (typeof first === 'string') return (await db.query(first, rest[0] ?? [])).rows;
  const text = first.join('');
  const params = rest.length === 1 && Array.isArray(rest[0]) ? rest[0] : rest;
  return (await db.query(text, params)).rows;
};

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
console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
