// 支付履行状态机（PGlite 真 Postgres）。
//
// 原缺陷：回调把 pending → paid 后履行失败，markFailed() 的 WHERE 是
// status='pending' —— 更新 0 行；后续重复通知遇到 paid 又直接返回。
// 结果：钱收了、货没发、重试无效。本测试钉住可恢复的状态机：
//   pending → paid → fulfilling → fulfilled / fulfillment_failed → retry
// 并验证幂等键阻止重复发货。
//
// 跑法：node test/payment-state-machine.mjs
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { build } from 'esbuild';
import { splitStatements } from '../src/lib/sql-split.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const outDir = path.join(ROOT, 'node_modules', '.cache', 'paytest');
mkdirSync(outDir, { recursive: true });

let pass = 0;
let fail = 0;
function check(name, cond, detail) {
  if (cond) { pass += 1; console.log('ok   ' + name); }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ` — ${detail}` : '')); }
}

function makeSql(db) {
  const run = async (text, values) => (await db.query(text, values ?? [])).rows;
  return async (first, ...rest) => {
    if (typeof first === 'string') return run(first, Array.isArray(rest[0]) ? rest[0] : rest);
    let text = '';
    for (let i = 0; i < first.length; i += 1) {
      text += first[i];
      if (i < rest.length) text += `$${i + 1}`;
    }
    return run(text, rest);
  };
}

const db = new PGlite();
for (const f of readdirSync(path.join(ROOT, 'migrations')).filter((x) => x.endsWith('.sql')).sort()) {
  const text = readFileSync(path.join(ROOT, 'migrations', f), 'utf8');
  for (const stmt of splitStatements(text)) if (stmt.trim()) await db.exec(stmt);
}
globalThis.__PAY_SQL = makeSql(db);

const bundlePath = path.join(outDir, 'payment-repo.mjs');
// `src/db/index.ts` 会连带撑进整个 repo 层，还会要求 DATABASE_URL。这里换成
// 只保留 payment 用到的那几个工具函数的最小桩，连接走下面的 PGlite。
// 以前这个文件没写，靠 node_modules/.cache 里上一次的残留蒙混过关 —— 干净的
// CI 环境会直接 esbuild 失败（本地 Windows 有过缓存就一直没暴露）。
writeFileSync(
  path.join(outDir, 'dbindex-stub.mjs'),
  `export function getSql() { return globalThis.__PAY_SQL; }
export function toNum(v) {
  if (v === null || v === undefined) return 0;
  if (typeof v === 'number') return v;
  if (typeof v === 'bigint') return Number(v);
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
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
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}
`,
);
await build({
  entryPoints: [path.join(ROOT, 'src/db/payment.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  outfile: bundlePath,
  plugins: [{
    name: 'stub-db-index',
    setup(builder) {
      builder.onResolve({ filter: /^\.\/index$/ }, () => ({ path: path.join(outDir, 'dbindex-stub.mjs') }));
    },
  }],
  logLevel: 'silent',
});
const { OrderRepo } = await import(`file://${bundlePath}`);
const repo = new OrderRepo({});

const order = await repo.create({
  user_id: 1, order_no: 'TESTORDER1', product_type: 'storage',
  product_snapshot: { name: 'test', size: 1024 }, amount: 1234, provider: 'p1',
});
check('T1 新订单 pending', order.status === 'pending');

const paid = await repo.markPaid('TESTORDER1', 'TRADE-1');
check('T2 pending → paid', paid?.status === 'paid', String(paid?.status));

// T3 旧的失败更新条件是 status='pending'，但此刻已是 paid，因此永远 0 行。
// 现在的规则是：只有「已领取履行权（fulfilling）」才能被标记失败 —— 没领过权
// 的 paid 订单直接标失败是错的（那等于跳过发货）。两条都要钉住。
const paidMarkFailed = await repo.markFailed(order.id, 'TOK-OLD', 'boom');
let current = await repo.byId(order.id);
check('T3 未领取的 paid 订单不能被标记失败', paidMarkFailed === false && current?.status === 'paid', String(current?.status));

const firstClaim = await repo.claimFulfillment('TESTORDER1', 'p1:TRADE-1', 'TOK-OLD', 600);
check('T3b paid → fulfilling 领取成功', firstClaim?.status === 'fulfilling', String(firstClaim?.status));
await repo.markFailed(order.id, 'TOK-OLD', 'boom');
current = await repo.byId(order.id);
check('T3c fulfilling 状态下 markFailed 生效（旧实现 0 行）', current?.status === 'fulfillment_failed', String(current?.status));
check('T3d 失败原因入库', current?.error === 'boom');

const claimed = await repo.claimFulfillment('TESTORDER1', 'p1:TRADE-1', 'TOK-NEW', 600);
check('T4 失败态可重新领取 → fulfilling', claimed?.status === 'fulfilling', String(claimed?.status));
check('T4 幂等键与尝试次数落库', claimed?.fulfillment_key === 'p1:TRADE-1' && claimed.fulfill_attempts === 2, JSON.stringify(claimed));
check('T4 租约有效期内重复领取被拒绝（防重复发货）', (await repo.claimFulfillment('TESTORDER1', 'p1:TRADE-1', 'TOK-OTHER')) === null);

await repo.markFulfilled(order.id, 'wrong-token');
current = await repo.byId(order.id);
check('T5 错误幂等键不能标记完成', current?.status === 'fulfilling');
await repo.markFulfilled(order.id, 'TOK-NEW');
current = await repo.byId(order.id);
check('T5 正确键标记 fulfilled', current?.status === 'fulfilled', String(current?.status));

// 到期重试与已付未履行查询
const stuck = await repo.create({
  user_id: 1, order_no: 'STUCK1', product_type: 'credit',
  product_snapshot: { name: 'credit' }, amount: 100, provider: 'p1',
});
await repo.markPaid('STUCK1', 'TRADE-2');
await repo.claimFulfillment('STUCK1', 'p1:TRADE-2', 'TOK-STUCK', 600);
await repo.markFailed(stuck.id, 'TOK-STUCK', 'network');
await db.exec(`UPDATE orders SET next_retry_at = now() - interval '1 minute' WHERE order_no = 'STUCK1'`);
check('T6 到期失败订单进入重试队列', (await repo.listDueRetries(10)).some((o) => o.order_no === 'STUCK1'));
check('T6 已付未履行列表包含 stuck 订单', (await repo.listUnfulfilled(10)).some((o) => o.order_no === 'STUCK1'));
check('T7 手动重置 fulfillment_failed → paid', (await repo.resetForRetry(stuck.id)) === true);
check('T7 fulfilled 订单不能被重置', (await repo.resetForRetry(order.id)) === false);

// T7b 同步回跳丢异步通知：订单永久停在 paid，也必须能被自动/手动重试恢复。
const syncStuck = await repo.create({
  user_id: 1, order_no: 'SYNC-STUCK', product_type: 'credit',
  product_snapshot: { name: 'credit' }, amount: 100, provider: 'p1',
});
await repo.markPaid('SYNC-STUCK', 'TRADE-SYNC');
check('T7b paid 卡单进入自动重试队列', (await repo.listDueRetries(10)).some((o) => o.order_no === 'SYNC-STUCK'));
check('T7b 管理员可手动重置 paid 卡单', (await repo.resetForRetry(syncStuck.id)) === true);
check('T7b 重置后仍可领取履行',
  (await repo.claimFulfillment('SYNC-STUCK', 'p1:TRADE-SYNC', 'TOK-SYNC', 600))?.status === 'fulfilling');

// ---------------------------------------------------------------------------
// T8-T12 回调校验：pid 回退 / 必需字段 / 金额格式 / 跨商户订单 / 重复通知
// 用桩替换仓储与 WAL，只验回调入口的安全判定。
// ---------------------------------------------------------------------------
const svcBundle = path.join(outDir, 'payment-service.mjs');
const stub = (name, code) => ({ path: path.join(outDir, name), contents: code });
const stubFiles = {
  'payment-db-stub.mjs': `export class OrderRepo {
  constructor(){}
  async byOrderNo(){ return globalThis.__PAY_ORDER; }
  async markPaid(){ return this.order; }
  async grantStorageOnce(_no, _id, _pack, token){
    globalThis.__PAY_GRANT_TOKEN = token;
    globalThis.__PAY_GRANTS = (globalThis.__PAY_GRANTS||0)+1;
    if (globalThis.__PAY_LOST) throw new Error('lost grant response');
    return globalThis.__PAY_GRANT_RESULT || 'applied';
  }
  async grantCreditOnce(){ globalThis.__PAY_GRANTS = (globalThis.__PAY_GRANTS||0)+1; return globalThis.__PAY_GRANT_RESULT || 'applied'; }
  async grantGroupOnce(){ globalThis.__PAY_GRANTS = (globalThis.__PAY_GRANTS||0)+1; return globalThis.__PAY_GRANT_RESULT || 'applied'; }
  async claimFulfillment(_no, _key, token){ globalThis.__PAY_CLAIMED = (globalThis.__PAY_CLAIMED||0)+1; globalThis.__PAY_TOKEN = token; return {...globalThis.__PAY_ORDER, status:'fulfilling', fulfill_token: token}; }
  async markFulfilled(_id, token){ return token === globalThis.__PAY_TOKEN; }
  async markFailed(_id, token){ return token === globalThis.__PAY_TOKEN; }
  async byId(){return globalThis.__PAY_ORDER;} async listUnfulfilled(){return [];} async listDueRetries(){return [];}
  async reclaimExpiredLeases(){return 0;} async resetForRetry(){return true;}
  async cancelUnpaid(_no, reason){ globalThis.__PAY_CANCELED = reason; return 1; }
}
export class GiftCodeRepo {}`,
  'payment-wal-stub.mjs': `export const walStart = async()=>({}); export const walDone = async()=>{}; export const walFail = async()=>{};`,
  'payment-mail-stub.mjs': `export class MailService { get available(){return false;} }`,
  'payment-audit-stub.mjs': `export const logAudit = ()=>{};`,
  'payment-cache-stub.mjs': `export const invalidateUser = async (_env, id) => { globalThis.__PAY_EVICTED = id; };`,
};
for (const [name, code] of Object.entries(stubFiles)) {
  const { writeFileSync } = await import('node:fs');
  writeFileSync(path.join(outDir, name), code);
}
await build({
  entryPoints: [path.join(ROOT, 'src/services/payment.ts')],
  bundle: true,
  format: 'esm', platform: 'node', target: 'node20', outfile: svcBundle, logLevel: 'silent',
  plugins: [{
    name: 'payment-stubs',
    setup(builder) {
      const map = {
        '^\\.\\./db/payment$': 'payment-db-stub.mjs',
        '^\\./wal$': 'payment-wal-stub.mjs',
        '^\\./mail$': 'payment-mail-stub.mjs',
        '^\\./audit$': 'payment-audit-stub.mjs',
        '^\\./userCache$': 'payment-cache-stub.mjs',
      };
      for (const [pattern, file] of Object.entries(map)) {
        builder.onResolve({ filter: new RegExp(pattern) }, () => ({ path: path.join(outDir, file) }));
      }
    },
  }],
});
const { PaymentService, epaySign } = await import(`file://${svcBundle}`);
const provider = { id: 'p1', name: 'pay', type: 'epay', enabled: true, epay_url: 'https://pay.example.com', pid: 'PID1', key: 'SECRET', channel: 'alipay' };
const settings = {
  get: (k, fallback) => (k === 'payment' ? JSON.stringify([provider]) : fallback),
  getInt: (_k, d) => d, getBool: () => false, siteUrl: 'https://site.example.com',
};
const ctx = {
  settings, env: {}, requireUser: () => ({ id: 1 }),
  users: { byId: async (id) => ({ id }), addQuotaPack: async () => {}, applyGroupPack: async () => {}, adjustCredit: async () => {} },
  groups: { byId: async () => ({ id: 1, name: 'g' }) },
};
const svc = new PaymentService(ctx);
const base = (overrides = {}) => {
  const p = { pid: 'PID1', trade_status: 'TRADE_SUCCESS', out_trade_no: 'TESTORDER1', money: '12.34', trade_no: 'TRADE-9', ...overrides };
  return { ...p, sign: epaySign(p, 'SECRET') };
};
const setOrder = (o) => { globalThis.__PAY_ORDER = o; globalThis.__PAY_CLAIMED = 0; };
const goodOrder = () => ({ id: 1, user_id: 1, order_no: 'TESTORDER1', product_type: 'storage', product_snapshot: { size: 1024, name: 'x' }, amount: 1234, status: 'paid', provider: 'p1', provider_trade_no: null, paid_at: new Date(), fulfilled_at: null, error: null, fulfillment_key: null, fulfill_attempts: 0, next_retry_at: null, created_at: new Date(), updated_at: new Date() });

async function rejects(params, fragment) {
  try { await svc.handleEpayCallback(params); return false; }
  catch (e) { return String(e.message).includes(fragment); }
}
setOrder(goodOrder());
check('T8 错误 pid 被拒（不再回退第一个提供商）', await rejects({ ...base(), pid: 'WRONG' }, 'provider'));
setOrder(goodOrder());
check('T9 缺 trade_no 被拒', await rejects(base({ trade_no: undefined }), 'trade_no'));
setOrder(goodOrder());
check('T9 金额格式非法被拒', await rejects(base({ money: '12.345' }), 'money'));
setOrder({ ...goodOrder(), provider: 'p2' });
check('T10 跨商户订单被拒', await rejects(base(), 'provider does not match'));
setOrder({ ...goodOrder(), amount: 999 });
check('T10 金额不一致被拒', await rejects(base(), 'amount mismatch'));
setOrder({ ...goodOrder(), status: 'fulfilled' });
await svc.handleEpayCallback(base());
check('T10 重复通知不再发货', globalThis.__PAY_CLAIMED === 0);
setOrder(goodOrder());
await svc.handleEpayCallback(base());
check('T11 合法通知正常领取履行', globalThis.__PAY_CLAIMED === 1);
check('T11b grant uses the acquired lease and clears the user cache',
  globalThis.__PAY_GRANT_TOKEN === globalThis.__PAY_TOKEN && globalThis.__PAY_EVICTED === 1);
globalThis.__PAY_EVICTED = null;
globalThis.__PAY_LOST = true;
check('T11c an ambiguous grant still clears the user cache',
  await rejects(base(), 'lost grant response') && globalThis.__PAY_EVICTED === 1);
globalThis.__PAY_LOST = false;

// T13 已付款订单换一个交易号再回调：签名字面上有效，但不是同一笔交易。
// 状态机在早返回之前必须先比交易号，否则订单的审计记录会与真实交易脱节。
setOrder({ ...goodOrder(), status: 'fulfilled', provider_trade_no: 'TRADE-REAL' });
globalThis.__PAY_CLAIMED = 0;
check('T13 已履行订单 + 不同 trade_no 被拒绝', await rejects(base({ trade_no: 'TRADE-OTHER' }), 'trade_no'));
setOrder({ ...goodOrder(), status: 'fulfilled', provider_trade_no: 'TRADE-9' });
await svc.handleEpayCallback(base());
check('T13b 同一 trade_no 重复通知仍幂等放行', globalThis.__PAY_CLAIMED === 0);

// T14 非成功状态（退款/关闭）只留痕、不履行、不抛错
setOrder(goodOrder());
globalThis.__PAY_CLAIMED = 0;
globalThis.__PAY_CANCELED = null;
const refund = await svc.handleEpayCallback(base({ trade_status: 'TRADE_CLOSED' }));
check('T14 退款/关闭通知不触发履行', refund === null && globalThis.__PAY_CLAIMED === 0);
check('T14b 关闭通知取消未履行订单（避免钱退了还发货）', globalThis.__PAY_CANCELED === 'TRADE_CLOSED');

// T14c TRADE_FINISHED 也是成功终态，必须正常发货（旧实现当成非成功直接忽略）
setOrder(goodOrder());
globalThis.__PAY_CLAIMED = 0;
const finished = await svc.handleEpayCallback(base({ trade_status: 'TRADE_FINISHED' }));
check('T14c TRADE_FINISHED 正常领取履行', finished !== null && globalThis.__PAY_CLAIMED === 1);

// T15 账本命中（权益已发过）时不重复发放、也不报错
setOrder(goodOrder());
globalThis.__PAY_CLAIMED = 0;
globalThis.__PAY_GRANTS = 0;
globalThis.__PAY_GRANT_RESULT = 'already';
await svc.handleEpayCallback(base());
check('T15 账本已发放时权益不重复写', globalThis.__PAY_GRANTS === 1);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
