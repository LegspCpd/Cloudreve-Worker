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
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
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

await repo.markFailed(order.id, 'boom');
let current = await repo.byId(order.id);
check('T3 paid 状态下 markFailed 生效（旧实现 0 行）', current?.status === 'fulfillment_failed', String(current?.status));
check('T3 失败原因入库', current?.error === 'boom');

const claimed = await repo.claimFulfillment('TESTORDER1', 'p1:TRADE-1');
check('T4 失败态可重新领取 → fulfilling', claimed?.status === 'fulfilling', String(claimed?.status));
check('T4 幂等键与尝试次数落库', claimed?.fulfillment_key === 'p1:TRADE-1' && claimed.fulfill_attempts === 1, JSON.stringify(claimed));
check('T4 同一键重复领取被拒绝（防重复发货）', (await repo.claimFulfillment('TESTORDER1', 'p1:TRADE-1')) === null);

await repo.markFulfilled(order.id, 'wrong-key');
current = await repo.byId(order.id);
check('T5 错误幂等键不能标记完成', current?.status === 'fulfilling');
await repo.markFulfilled(order.id, 'p1:TRADE-1');
current = await repo.byId(order.id);
check('T5 正确键标记 fulfilled', current?.status === 'fulfilled', String(current?.status));

// 到期重试与已付未履行查询
const stuck = await repo.create({
  user_id: 1, order_no: 'STUCK1', product_type: 'credit',
  product_snapshot: { name: 'credit' }, amount: 100, provider: 'p1',
});
await repo.markPaid('STUCK1', 'TRADE-2');
await repo.markFailed(stuck.id, 'network');
await db.exec(`UPDATE orders SET next_retry_at = now() - interval '1 minute' WHERE order_no = 'STUCK1'`);
check('T6 到期失败订单进入重试队列', (await repo.listDueRetries(10)).some((o) => o.order_no === 'STUCK1'));
check('T6 已付未履行列表包含 stuck 订单', (await repo.listUnfulfilled(10)).some((o) => o.order_no === 'STUCK1'));
check('T7 手动重置 fulfillment_failed → paid', (await repo.resetForRetry(stuck.id)) === true);
check('T7 fulfilled 订单不能被重置', (await repo.resetForRetry(order.id)) === false);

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
  async claimFulfillment(){ globalThis.__PAY_CLAIMED = (globalThis.__PAY_CLAIMED||0)+1; return {...globalThis.__PAY_ORDER, status:'fulfilling'}; }
  async markFulfilled(){} async markFailed(){} async byId(){return this.order;} async listUnfulfilled(){return [];} async listDueRetries(){return [];}
}
export class GiftCodeRepo {}`,
  'payment-wal-stub.mjs': `export const walStart = async()=>({}); export const walDone = async()=>{}; export const walFail = async()=>{};`,
  'payment-mail-stub.mjs': `export class MailService { get available(){return false;} }`,
  'payment-audit-stub.mjs': `export const logAudit = ()=>{};`,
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

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
