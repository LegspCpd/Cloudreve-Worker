// 转存按同一条 SQL 发布文件并计费，直接下载仍在发放直链前预占、失败后退还。
// 实际转存结果与并发行为见 test/share-save.mjs。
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

// --- share.save(): 五种已知失败都在数据库写入之前，失败不单独退款 ---
{
  const save = S.slice(S.indexOf('async saveToMyFiles('), S.indexOf('private static readonly REPORT_REASONS'));
  const publish = save.indexOf('files.saveSharedFile(');
  check('save(): 一次提交转存', publish > 0 && save.lastIndexOf('files.saveSharedFile(') === publish);
  check('save(): 不在事务外扣减或退还次数和容量',
    !/reserveShareDownload|refundShareDownload|reserveStorage|addStorage/.test(save));
  const checks = [
    ["非文件分享", "Saving a shared folder is not supported"],
    ["自己的分享", 'Cannot save your own share'],
    ["目标不是我的文件系统", 'Destination must be your own file system'],
    ["目标不是目录", 'Destination is not a folder'],
    ["名字冲突", 'Err.objectExist'],
  ];
  for (const [name, needle] of checks) {
    const i = save.indexOf(needle);
    check(`save(): ${name} 的检查在提交之前`, i > 0 && i < publish);
  }
  const repo = readFileSync(path.join(ROOT, 'src/db/repo.ts'), 'utf8');
  const statement = repo.split('async saveSharedFile(')[1]?.split('  async ')[0] ?? '';
  check('save(): 锁定当前分享并核对下载次数', statement.includes('FOR NO KEY UPDATE OF sh') &&
    statement.includes('remain_downloads IS NULL OR remain_downloads > 0'));
  check('save(): 成功扣容量才扣次数，成功扣次数才写文件',
    statement.includes('FROM available a') && statement.includes('FROM charged c') &&
    statement.includes('remain_downloads = sh.remain_downloads - 1') &&
    statement.includes('CROSS JOIN counted') && statement.includes('INSERT INTO file_entities'));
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

check('save(): 保留限次和容量错误',
  S.includes("result === 'limited'") && S.includes('CodeRateLimited') &&
  S.includes("result === 'quota'") && S.includes('CodeFeatureNotEnabled'));

// --- 回归：预占失败时不能误退 ---
check('预占失败（!reserved）时直接抛错，不入账',
  D.includes('if (!reserved) {') && D.includes('CodeRateLimited'),
  'missing guarded throw');

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
