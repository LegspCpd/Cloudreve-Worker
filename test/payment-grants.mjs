// 支付履行：租约（fulfilling 可回收）与权益发放幂等（真 Postgres / PGlite）。
//
// 两个已证实的缺陷：
//   1. 幂等键只挡「同一回调重复触发」，挡不住「权益已写、标记完成前进程被杀」
//      —— 重试会把积分/容量包再发一遍。所以发放侧必须有账本，并与权益写入同事务。
//   2. 领到履行权后进入 fulfilling 的订单，如果执行环境被切断，就永远没回收路径
//      （旧查询只扫 fulfillment_failed）。租约过期必须能判定执行者已死。
//
// 跑法：node test/payment-grants.mjs
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { build } from 'esbuild';
import { splitStatements } from '../src/lib/sql-split.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const outDir = path.join(ROOT, 'node_modules', '.cache', 'paygrants');
mkdirSync(outDir, { recursive: true });

let pass = 0;
let fail = 0;
function check(name, cond, detail) {
  if (cond) {
    pass += 1;
    console.log('ok   ' + name);
  } else {
    fail += 1;
    console.log('FAIL ' + name + (detail ? ` — ${detail}` : ''));
  }
}

/**
 * 与 src/db/index.ts 一致的 Sql 接口。
 *
 * 关键：查询必须是**惰性**的（真实现里 NeonQueryPromise 就是惰性的）。如果标签
 * 一调用就发查询，`transaction([q1,q2])` 里的语句会在 BEGIN 之前全都跑完，
 * 事务等于没开 —— 这个测试的第一版就踩了这个坑（回滚不生效）。
 */
function makeSql(db) {
  const exec = (text, values) => db.query(text, values ?? []).then((r) => r.rows);
  const lazy = (text, values) => {
    let started = null;
    const run = () => (started = started ?? exec(text, values));
    return {
      text,
      values,
      then: (onOk, onErr) => run().then(onOk, onErr),
      catch: (onErr) => run().catch(onErr),
      finally: (fn) => run().finally(fn),
    };
  };
  const sql = (first, ...rest) => {
    if (typeof first === 'string') {
      return lazy(first, Array.isArray(rest[0]) ? rest[0] : rest);
    }
    let text = '';
    const values = [];
    for (let i = 0; i < first.length; i += 1) {
      text += first[i];
      if (i < rest.length) {
        values.push(rest[i]);
        text += `$${values.length}`;
      }
    }
    return lazy(text, values);
  };
  sql.transaction = async (queries) => {
    await db.exec('BEGIN');
    const out = [];
    try {
      for (const q of queries) out.push(await q);
      await db.exec('COMMIT');
      return out;
    } catch (e) {
      await db.exec('ROLLBACK');
      throw e;
    }
  };
  return sql;
}

const db = new PGlite();
for (const f of readdirSync(path.join(ROOT, 'migrations')).filter((x) => x.endsWith('.sql')).sort()) {
  const text = readFileSync(path.join(ROOT, 'migrations', f), 'utf8');
  for (const stmt of splitStatements(text)) if (stmt.trim()) await db.exec(stmt);
}

const sql = makeSql(db);
const stubPath = path.join(outDir, 'dbindex-stub.mjs');
const stubSrc = `
export function getSql() { return globalThis.__PAY_SQL; }
export function toNum(v) {
  if (v === null || v === undefined) return 0;
  if (typeof v === 'number') return v;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'string') { const n = Number(v); return Number.isFinite(n) ? n : 0; }
  return 0;
}
export function toNumOrNull(v) { return v === null || v === undefined ? null : toNum(v); }
export function toJson(v, fallback) {
  if (v === null || v === undefined) return fallback;
  if (typeof v === 'string') { try { return JSON.parse(v); } catch { return fallback; } }
  return v;
}
export function toDate(v) {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v;
  const d = new Date(v); return Number.isNaN(d.getTime()) ? null : d;
}
export function toBytes(v) { return v; }
export function assertSameSql() {}
`;
mkdirSync(outDir, { recursive: true });
(await import('node:fs')).writeFileSync(stubPath, stubSrc);

const bundlePath = path.join(outDir, 'payment.mjs');
await build({
  entryPoints: [path.join(ROOT, 'src/db/payment.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  outfile: bundlePath,
  logLevel: 'silent',
  plugins: [
    {
      name: 'stub-db-index',
      setup(builder) {
        builder.onResolve({ filter: /^\.\/index$/ }, () => ({ path: stubPath }));
      },
    },
  ],
});

globalThis.__PAY_SQL = sql;
const { OrderRepo } = await import(`file://${bundlePath}`);
const orders = new OrderRepo({});

// ---------------------------------------------------------------------------
// 基础数据
// ---------------------------------------------------------------------------
await db.exec(
  `INSERT INTO groups (id, name, max_storage, permissions) VALUES (1, 'g', 1000000000, '\\x00')`,
);
await db.exec(
  `INSERT INTO users (id, email, nick, group_users, settings) VALUES (7, 'u@example.com', 'u', 1, '{}'::jsonb)`,
);

async function newOrder(orderNo, productType = 'storage', snapshot = '{"size":100,"duration":0}') {
  await db.exec(
    `INSERT INTO orders (user_id, order_no, product_type, product_snapshot, amount, provider, status, provider_trade_no, paid_at)
     VALUES (7, '${orderNo}', '${productType}', '${snapshot}'::jsonb, 100, 'p1', 'paid', 'T-${orderNo}', now())`,
  );
}

function one(sqlText, values = []) {
  return db.query(sqlText, values).then((r) => r.rows[0]);
}

// ---------------------------------------------------------------------------
// T1-T5 履行租约
// ---------------------------------------------------------------------------
await newOrder('ORD-LEASE');

const c1 = await orders.claimFulfillment('ORD-LEASE', 'p1:T-ORD-LEASE', 'tok-A', 600);
check('T1 首次领取成功（paid → fulfilling）', c1?.status === 'fulfilling' && c1?.fulfill_token === 'tok-A');

const c2 = await orders.claimFulfillment('ORD-LEASE', 'p1:T-ORD-LEASE', 'tok-B', 600);
check('T1b 租约未过期时别人抢不到', c2 === null);

const stale = await orders.reclaimExpiredLeases(10);
check('T2 租约未过期不回收', stale === 0);

// 人为让租约过期，模拟「领取后进程被切断」
await db.exec(`UPDATE orders SET fulfill_lease_until = now() - interval '1 minute' WHERE order_no = 'ORD-LEASE'`);
const reclaimed = await orders.reclaimExpiredLeases(10);
const afterReclaim = await one(`SELECT status, fulfill_token FROM orders WHERE order_no = 'ORD-LEASE'`);
check(
  'T3 租约过期被回收为失败态（可重试）',
  reclaimed === 1 && afterReclaim.status === 'fulfillment_failed' && afterReclaim.fulfill_token === null,
  JSON.stringify(afterReclaim),
);
await db.exec(`UPDATE orders SET next_retry_at = now() - interval '1 second' WHERE order_no = 'ORD-LEASE'`);

const c3 = await orders.claimFulfillment('ORD-LEASE', 'p1:T-ORD-LEASE', 'tok-C', 600);
check('T4 回收后能重新领取', c3?.status === 'fulfilling' && c3?.fulfill_token === 'tok-C');

const staleMark = await orders.markFulfilled(c3.id, 'tok-A');
const nowStatus = await one(`SELECT status FROM orders WHERE order_no = 'ORD-LEASE'`);
check(
  'T5 旧执行者的「完成」被令牌挡掉',
  staleMark === false && nowStatus.status === 'fulfilling',
  JSON.stringify(nowStatus),
);

const okMark = await orders.markFulfilled(c3.id, 'tok-C');
check('T5b 持令牌的完成生效', okMark === true);

// ---------------------------------------------------------------------------
// T6-T9 权益发放幂等
// ---------------------------------------------------------------------------
await newOrder('ORD-STORAGE', 'storage', '{"size":500,"duration":0}');
const g1 = await orders.grantStorageOnce('ORD-STORAGE', 7, { size: 500, expire_at: null });
const packs1 = await one(`SELECT jsonb_array_length(COALESCE(settings->'quota_packs','[]'::jsonb)) AS n FROM users WHERE id = 7`);
check('T6 首次发放写账本并追加容量包', g1 === 'applied' && Number(packs1.n) === 1, JSON.stringify(packs1));

// 模拟「权益已提交、标记完成前进程被杀」→ 重试
const g2 = await orders.grantStorageOnce('ORD-STORAGE', 7, { size: 500, expire_at: null });
const packs2 = await one(`SELECT jsonb_array_length(COALESCE(settings->'quota_packs','[]'::jsonb)) AS n FROM users WHERE id = 7`);
check(
  'T7 重试不再重复加容量包（账本命中）',
  g2 === 'already' && Number(packs2.n) === 1,
  `${g2} / n=${packs2.n}`,
);

await newOrder('ORD-CREDIT', 'credit', '{"credit":250}');
await orders.grantCreditOnce('ORD-CREDIT', 7, 250);
await orders.grantCreditOnce('ORD-CREDIT', 7, 250);
await orders.grantCreditOnce('ORD-CREDIT', 7, 250);
const credit = await one(`SELECT (settings->>'credit')::int AS c FROM users WHERE id = 7`);
check('T8 积分重试三次只加一次', Number(credit.c) === 250, JSON.stringify(credit));

await newOrder('ORD-GROUP', 'group', '{"group_id":1,"duration":0}');
await db.exec(`INSERT INTO groups (id, name, max_storage, permissions) VALUES (2, 'vip', 2000000000, '\\x00') ON CONFLICT DO NOTHING`);
await orders.grantGroupOnce('ORD-GROUP', 7, 2, null);
await orders.grantGroupOnce('ORD-GROUP', 7, 2, null);
const grp = await one(`SELECT group_users, settings->'group_pack'->>'group_id' AS pack FROM users WHERE id = 7`);
check(
  'T9 用户组重试不重复切换（且记录 group_pack）',
  Number(grp.group_users) === 2 && String(grp.pack) === '2',
  JSON.stringify(grp),
);

const ledger = await one(`SELECT count(*)::int AS n FROM payment_grants WHERE applied_at IS NOT NULL`);
check('T10 三笔订单各一条已发放账本', Number(ledger.n) === 3, JSON.stringify(ledger));

// 权益写入失败时账本必须一起回滚（不留「已发放」假记录）
await newOrder('ORD-ROLLBACK', 'storage', '{"size":1,"duration":0}');
let rolledBack = false;
try {
  await sql.transaction([
    sql`INSERT INTO payment_grants (order_no, user_id, product_type) VALUES ('ORD-ROLLBACK', 999999, 'storage')`,
    sql`UPDATE users SET nick = 'x' WHERE id = 999999`,
    sql`SELECT 1/0 AS boom`,
  ]);
} catch {
  rolledBack = true;
}
const phantom = await one(`SELECT count(*)::int AS n FROM payment_grants WHERE order_no = 'ORD-ROLLBACK'`);
check('T11 事务失败时账本不留痕', rolledBack && Number(phantom.n) === 0, JSON.stringify(phantom));

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
