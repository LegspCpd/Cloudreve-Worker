// 批量删除的错误信息与回收站保留期归属契约。
// 1) 批量删除部分失败时，报错必须带**真实原因**，不能只有 URI；
// 2) 回收站保留期必须按**文件属主**的组取，不能按当前请求者（管理员）。
// 跑法：npm run test:delete-errors
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(path.join(ROOT, 'src/services/fs.ts'), 'utf8');
let passed = 0; let failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
}
const codeOnly = (s) =>
  s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
const code = codeOnly(src);

// --- 1) 批量删除错误信息 ---
{
  const i = code.indexOf('const errors: string[] = [];');
  const block = i < 0 ? '' : code.slice(i, i + 2600);
  check('找到批量删除的 errors 收集处', i >= 0);
  check('错误信息保留路径和原因，移除密码与查询参数', /errors\.push\(`\$\{uri\.withoutCredentials\(\)\}: \$\{reason\}`\)/.test(block),
    '仍然只 push uri，丢了原因');
  check('reason 兼容 AppError/Error/其他',
    /e instanceof AppError/.test(block) && /e instanceof Error/.test(block));
  check('多条错误用分号分隔（可读）', /errors\.join\('; '\)/.test(block));
  check('单个删除仍然原样抛原异常', /if \(uris\.length === 1\) throw e;/.test(block));
}

// --- 2) 回收站保留期按属主组 ---
{
  const i = code.indexOf('private async softDeleteFile(');
  const fn = i < 0 ? '' : code.slice(i, code.indexOf('private async purgeMany(', i));
  check('找到 softDeleteFile', fn.length > 0);
  check('不再直接读当前请求者的组设置',
    !/this\.ctx\.user\?\.group\.settings\?\.trash_retention/.test(fn),
    '仍在用 ctx.user 的组设置');
  check('按 file.owner_id 查属主', /file\.owner_id/.test(fn) && /users\.byId\(file\.owner_id\)/.test(fn));
  check('取属主所在组', /groups\.byId\(u\.group_users\)/.test(fn));
  check('属主缺失时保留期为 0（不自动清理）', /let retention = 0;/.test(fn));
}

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
