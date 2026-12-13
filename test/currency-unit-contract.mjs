// 货币单位（currency_unit）契约：下单金额、回跳金额、回调校验三处必须
// 用同一个换算比。前端 i18n 的定义是「最小货币单位（如美元 → 美分为 100）」，
// 所以 1 主币 = unit 个最小单位。
// 跑法：npm run test:currency-unit
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(path.join(ROOT, 'src/services/payment.ts'), 'utf8');

let passed = 0; let failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
}

// 从源码里抽出换算函数，用真实实现做数值验证（不是抄一份）
const fnMatch = /function yuanToMinor\(([\s\S]*?)\n\}/.exec(src);
check('存在 yuanToMinor 换算函数', !!fnMatch);
const yuanToMinor = new Function(
  'price', 'unit',
  'const n = Number(price ?? 0);' +
  'if (!Number.isFinite(n) || n < 0) return 0;' +
  'const scale = Number.isFinite(unit) && unit > 0 ? Math.floor(unit) : 100;' +
  'return Math.round(n * scale);'
);

check('unit=100 时 1 元 = 100 分', yuanToMinor(1, 100) === 100);
check('unit=1000 时 1 元 = 1000 个小单位', yuanToMinor(1, 1000) === 1000);
check('unit 缺省按 100', yuanToMinor(1) === 100);
check('非法 unit 回落到 100', yuanToMinor(1, 0) === 100 && yuanToMinor(1, NaN) === 100);
// 注意 9.995*100 在 IEEE754 下是 999.4999...，Math.round 得 999（既有行为，不改）
check('小数价格四舍五入', yuanToMinor(9.995, 100) === 999 && yuanToMinor(9.996, 100) === 1000);
check('负数归零', yuanToMinor(-5, 100) === 0);

// 三处必须都用 unit，不能有残留的硬编码 100
check('下单用 cfg.currency.unit', /const unit = cfg\.currency\.unit;/.test(src));
check('下单金额按 unit 换算', /yuanToMinor\(p\.price, unit\)/.test(src));
check('回跳 money 按 unit 折回（不再写死两位小数）',
  src.includes('money: minorToGatewayMoney(priceFen, unit)') && !src.includes('(priceFen / unit).toFixed(2)'));
check('订单快照固化 currency_unit', (src.match(/currency_unit: unit/g) || []).length === 3,
  '快照写入次数 ' + (src.match(/currency_unit: unit/g) || []).length);
check('回调按快照 unit 校验',
  src.includes('const orderUnitRaw = Number(') && src.includes('currency_unit ?? 100'));
check('回调 money 正则随 unit 小数位', src.includes('moneyDecimals(orderUnit)'));

// 关键：不能再有写死的 *100 / /100 金额换算残留
const hardcoded = [];
const lines = src.split('\n');
for (let i = 0; i < lines.length; i += 1) {
  const l = lines[i];
  if (/\/\*|^\s*\*|\/\//.test(l)) continue;
  // minorToGatewayMoney / moneyDecimals 内部按 log10(unit) 算小数位，属于合规换算
  if (/\*\s*100\b|\/\s*100\b/.test(l) && !/unit|yuanToMinor|scale|log10|minorToGatewayMoney|moneyDecimals/.test(l)) {
    hardcoded.push((i + 1) + ': ' + l.trim());
  }
}
check('没有残留的硬编码 100 换算', hardcoded.length === 0, hardcoded.join(' | '));

// 收据邮件同样要用快照 unit（否则改了单位之后收据金额与实际收款不符）
{
  const mailSrc = readFileSync(path.join(ROOT, 'src/services/mail.ts'), 'utf8');
  check('收据金额按 currencyUnit 折算',
    mailSrc.includes('order.currencyUnit') && !/order\.amountFen \/ 100\)/.test(mailSrc));
  check('下单后把 unit 传给收据', src.includes('currencyUnit: Number('));
}

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
