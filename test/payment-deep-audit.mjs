// 支付深度审计契约。
//
// 钉住四轮排查里最后剩下的真实缺陷，防止以后改回去：
//   1. 金额闭环：unit≠100 时 money 精度必须跟随 unit，回调 money 正则也要放行，
//      否则「网关确认的金额」折回最小单位时对不上订单 amount，订单永久卡单。
//   2. 交易关闭/退款：必须是 TRADE_SUCCESS+TRADE_FINISHED 才算成功；关闭类状态
//      要取消未履行订单，避免 cron retryDue 把已退款订单当已付未履行重新发货。
//   3. 下单商品校验：size/group_id/credit/duration 必须在收钱前校验，否则钱收了
//      但 fulfill() 抛错，只能人工补救。
//   4. 前端金额展示：priceLabel 与商品价都按 currency.unit 折算，不再写死 /100。
//
// 跑法：node test/payment-deep-audit.mjs
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const svc = readFileSync(path.join(ROOT, 'src/services/payment.ts'), 'utf8');
const repo = readFileSync(path.join(ROOT, 'src/db/payment.ts'), 'utf8');
const shop = readFileSync(
  path.join(ROOT, 'frontend-patches/src/component/Pages/Shop/Shop.tsx'),
  'utf8',
);

let passed = 0;
let failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
}

// --- 1. 金额闭环：从源码抽出真实函数，跑 round-trip ---
function extractFn(name) {
  const m = new RegExp(`function ${name}\\(([^)]*)\\): string \\{([\\s\\S]*?)\\n\\}`).exec(svc);
  if (!m) return null;
  return new Function(m[1].split(',').map((x) => x.trim().split(':')[0]).join(','), m[2]);
}
const minorToGatewayMoney = extractFn('minorToGatewayMoney');
check('存在 minorToGatewayMoney 实现', typeof minorToGatewayMoney === 'function');

const yuanToMinor = (price, unit) => Math.round(Number(price ?? 0) * unit);
// 端到端：下单 amount = round(price*unit)，发网关 money，回调折回 paidFen，必须相等。
for (const unit of [100, 1000, 10000]) {
  for (const price of [1, 1.23, 1.234, 12.345, 0.01]) {
    const amount = yuanToMinor(price, unit);
    const money = minorToGatewayMoney(amount, unit);
    const paidFen = Math.round(Number(money) * unit);
    check(`闭环 unit=${unit} price=${price} (${money})`, paidFen === amount, `${paidFen} != ${amount}`);
  }
}
check('money 不再写死 toFixed(2)',
  svc.includes('money: minorToGatewayMoney(priceFen, unit)') && !svc.includes("(priceFen / unit).toFixed(2)"));
check('回调 money 正则随订单 unit 放行小数位',
  svc.includes('/^\\d{1,10}(\\.\\d{1,6})?$/') &&
  svc.includes('decimalPlaces > moneyDecimals(orderUnit)'));

// --- 2. 交易成功状态 + 关闭取消 ---
check('TRADE_FINISHED 视为成功',
  svc.includes("new Set(['TRADE_SUCCESS', 'TRADE_FINISHED'])"));
check('关闭类状态集包含 TRADE_CLOSED / TRADE_REFUND',
  svc.includes("new Set(['TRADE_CLOSED', 'TRADE_REFUND', 'TRADE_FAILED', 'TRADE_CANCELED'])"));
check('关闭时调用 cancelUnpaid 取消未履行订单',
  svc.includes('await this.orders.cancelUnpaid(orderNo, status)'));
check('cancelUnpaid 只动未履行订单（fulfilled_at IS NULL）',
  repo.includes('fulfilled_at IS NULL') &&
  repo.includes("status IN ('pending', 'paid', 'fulfillment_failed')") &&
  repo.includes("status = 'canceled'"));
check('关闭通知审计记录取消结果',
  svc.includes('unfulfilled_order_canceled: canceled'));

// --- 3. 下单商品校验（收钱前）---
check('storage size 下单前校验', /if \(!Number\.isSafeInteger\(size\) \|\| size <= 0\)/.test(svc));
check('group id 下单前校验并确认组存在',
  /if \(!Number\.isSafeInteger\(groupId\) \|\| groupId <= 0\)/.test(svc) &&
  svc.includes('await this.ctx.groups.byId(groupId)'));
check('credit 下单前校验', /if \(!Number\.isSafeInteger\(credit\) \|\| credit <= 0\)/.test(svc));
check('duration 下单前校验', svc.includes('const safeDuration = (v: unknown): number =>'));
check('priceFen 必须是安全整数', svc.includes('!Number.isSafeInteger(priceFen)'));

// --- 4. 前端金额展示随 unit ---
check('前端 priceLabel 按 unit 折算',
  shop.includes('minor / unit') && shop.includes('moneyDecimals') && !shop.includes('fen / 100'));
check('前端商品价按 unit 转最小单位',
  (shop.match(/Math\.round\(p\.price \* unit\)/g) || []).length === 3,
  '出现次数 ' + (shop.match(/Math\.round\(p\.price \* unit\)/g) || []).length);
check('前端没有残留 p.price * 100', !shop.includes('p.price * 100'));

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
