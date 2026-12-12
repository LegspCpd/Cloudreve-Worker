// 分享下载配额的「预占 / 退还」契约。
//
// 背景（上游 review 两处）：
//
//   1. share.save() 里 reserveShareDownload() 原本排在五处「已知会失败」的检查
//      之前，且不在 try 内。非文件分享 / 自己的分享 / 目标类型不对 / 目标不是
//      目录 / 名字冲突 —— 这五种什么都没保存的请求会白白吃掉一次限次。
//
//   2. download.getUrls() 预占成功后，策略缺失或取直链失败仍扣着配额。
//
// 两条都违反同一个规则：**预占式记账必须在预占成功后的所有失败路径上退还**。
// 这里的测试检查源码结构（真实行为需要 DB，见 test/share-rules-contract.mjs）。
//
// 跑法：npm run test:quota-refund
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const share = readFileSync(path.join(ROOT, 'src/services/share.ts'), 'utf8');
const dl = readFileSync(path.join(ROOT, 'src/services/download.ts'), 'utf8');
const strip = (s) => s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
const S = strip(share);
const D = strip(dl);

let passed = 0; let failed = 0;
const check = (label, ok, detail) => {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
};

// --- share.save(): 预占必须在 try 内，且在所有已知失败检查之后 ---
{
  const iReserve = S.indexOf('reserveShareDownload(share.id)');
  const iTry = S.indexOf('let reservedDownload = false;');
  check('save(): 声明了 reservedDownload', iTry > 0);
  check('save(): 预占在 try 之后（进到了 try 里）', iReserve > iTry, `reserve@${iReserve} try@${iTry}`);

  // 五种已知失败的检查都必须在预占之前
  const checks = [
    ["非文件分享", "Saving a shared folder is not supported"],
    ["自己的分享", 'Cannot save your own share'],
    ["目标不是我的文件系统", 'Destination must be your own file system'],
    ["目标不是目录", 'Destination is not a folder'],
    ["名字冲突", 'Err.objectExist'],
  ];
  for (const [name, needle] of checks) {
    const i = S.indexOf(needle);
    check(`save(): ${name} 的检查在预占之前`, i > 0 && i < iReserve, `needle@${i} reserve@${iReserve}`);
  }
}

// --- share.save(): catch 里退还，且有 reservedDownload 守卫 ---
{
  const iGuard = S.indexOf('if (reservedDownload) {');
  const iRefund = S.indexOf('refundShareDownload(share.id)');
  check('save(): catch 里有 reservedDownload 守卫', iGuard > 0);
  check('save(): 退还调用在守卫之内', iRefund > iGuard && iGuard > 0, `guard@${iGuard} refund@${iRefund}`);
  // 不能是「无条件退还」——那会在预占失败时把别人的配额加回去
  const before = S.slice(Math.max(0, iRefund - 200), iRefund);
  check('save(): 退还不是无条件的', before.includes('if (reservedDownload)'), before.slice(-80));
}

// --- download.getUrls(): 记录预占，失败时退还 ---
{
  check('getUrls(): 声明了 reservedShares 记录', /const reservedShares: number\[\] = \[\]/.test(D));
  const iPush = D.indexOf('reservedShares.push(shareId)');
  check('getUrls(): 预占成功后入账', iPush > 0);
  const iReserve = D.indexOf('reserveShareDownload(shareId)');
  check('getUrls(): push 在 reserve 之后', iPush > iReserve, `push@${iPush} reserve@${iReserve}`);

  const iCatch = D.indexOf('for (const shareId of reservedShares)');
  check('getUrls(): 失败路径遍历已预占集合', iCatch > 0);
  check('getUrls(): 遍历里调用 refundShareDownload',
    /for \(const shareId of reservedShares\) \{[\s\S]{0,200}refundShareDownload\(shareId\)/.test(D));
  check('getUrls(): 退还后重新抛出', /refundShareDownload\(shareId\)[\s\S]{0,120}throw e;/.test(D));
}

// --- 两处语义一致：都在「没发出内容」时退还 ---
check('两条路径用的是同一个退款原语',
  S.includes('refundShareDownload') && D.includes('refundShareDownload'));

// --- 回归：预占失败时不能误退 ---
check('预占失败（!reserved）时直接抛错，不入账',
  D.includes('if (!reserved) {') && D.includes('CodeRateLimited'),
  'missing guarded throw');

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
