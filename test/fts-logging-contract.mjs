// 全文检索同步的「禁吞错」契约：
// 这些路径都是尽力而为（不能因为搜索后端挂了就让文件操作失败），
// 但**吞掉异常之后必须留日志** —— 否则线上只表现为「搜不到/显示旧名字」，
// 一行线索都没有。
// 跑法：npm run test:fts-logging
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(path.join(ROOT, 'src/services/search.ts'), 'utf8');

let passed = 0; let failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
}
const sliceFrom = (anchor, len) => {
  const i = src.indexOf(anchor);
  return i < 0 ? '' : src.slice(i, i + len);
};
/** 去掉注释行后再判定，避免把说明文字里提到的 catch(() => undefined) 当成代码。 */
const codeOnly = (block) =>
  block
    .split('\n')
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .join('\n');

// 1) 三个同步点都必须有 console.error
check('copy 同步失败有日志', src.includes('FTS copy after file copy failed'));
check('rename 同步失败有日志', src.includes('FTS rename after file rename failed'));
check('delete 同步失败有日志', src.includes('FTS delete after purge failed'));

// 2) copy / rename 不能是裸吞错（类里 rename 定义在 copy 之前，各自正向切片）
{
  const copyBlock = sliceFrom('/** 文件复制后同步索引。 */', 800);
  check('copy 切片非空', copyBlock.length > 0);
  check('copy 不是裸吞错', !/catch\(\(\) => undefined\)/.test(codeOnly(copyBlock)));
  check('copy 的 catch 记录了错误', /console\.error/.test(copyBlock));

  // 注意：indexer 内部也有一个 rename（无 catch），这里要锚 SearchService 的
  // 那个 —— 它在全文中是最后一处，用 lastIndexOf 定位。
  const renameAt = src.lastIndexOf('async rename(fileId: number, entityId: number');
  const renameBlock = renameAt < 0 ? '' : src.slice(renameAt, renameAt + 1200);
  check('rename 切片非空', renameBlock.length > 0);
  check('rename 不是裸吞错', !/catch\(\(\) => undefined\)/.test(codeOnly(renameBlock)));
  check('rename 的 catch 记录了错误', /console\.error/.test(renameBlock));
}

// 3) indexFile 自身必须兜住异常并记录（调用方普遍是静默 catch）
{
  const idx = sliceFrom('async indexFile(file: FileRow)', 700);
  check('indexFile 有 try/catch', /try \{/.test(idx) && /catch \(e\)/.test(idx));
  check('indexFile 记录失败', /console\.error/.test(idx));
  check('indexFile 失败返回 false', /return false;/.test(idx));
}

// 4) 整个文件不该再有裸 catch(() => undefined)（注释里提到的不算）
{
  const bare = [];
  const lines = src.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const l = lines[i];
    if (/^\s*(\/\/|\*)/.test(l)) continue;
    if (/catch\(\(\) => undefined\)/.test(l)) bare.push((i + 1) + ': ' + l.trim());
  }
  check('search.ts 没有裸吞错', bare.length === 0, bare.join(' | '));
}

// 5) 幂等忽略必须按状态码精确匹配，不能整段吞掉
check('有按状态码忽略的辅助', src.includes('private async ignoreStatus('));
check('建索引只忽略 409', src.includes('[409]'));
check('关向量检索只忽略 400/404/409', src.includes('[400, 404, 409]'));

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
