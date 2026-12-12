// WebDAV 覆盖写（COPY/MOVE + Overwrite:T）的**数据安全**契约。
//
// 旧实现：
//     if (!overwrite) return 412;
//     await fs.delete([dstUri], { skipSoftDelete: true });   // ← 彻底删除，不可恢复
//     ...
//     await fs.moveOrCopy([srcUri], targetParent, isCopy, targetName);  // ← 可能失败
//
// skipSoftDelete 是**永久删除**：释放实体、删物理对象、退配额。而 moveOrCopy
// 完全可能失败（容量不足 507、存储驱动报错、名称冲突）。失败时用户既没拿到
// 新文件，旧文件也已经没了。
//
// 修复后：先复制到 `<name>.cr-overwrite-<ts>`，成功再删旧目标 + 改名。
// 任何一步失败，目标文件原封不动。
//
// 跑法：npm run test:dav-overwrite
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(path.join(ROOT, 'src/routes/dav.ts'), 'utf8');
const code = src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

let passed = 0; let failed = 0;
const check = (label, ok, detail) => {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
};

// --- 1. 结构：不再有「先删后复制」 ---
check('声明了 overwriteTarget 变量', /let overwriteTarget: URI \| null = null;/.test(code));
check(
  '覆盖分支不再立即彻底删除目标',
  !/if \(!overwrite\) return c\.body\(null, 412\);\s*await fs\.delete\(\[dstUri\], \{ skipSoftDelete: true \}\);/.test(code),
);
// 合并上游后赋值顺序变了（overwriteTarget 先于 targetName），只要求两者都出现
check('覆盖分支记录待删目标', /overwriteTarget = dstUri;/.test(code) && /targetName = dstUri\.name;/.test(code));

// --- 2. 顺序：复制在前，删除在后 ---
{
  const copyIdx = code.indexOf('await fs.moveOrCopy([srcUri], targetParent, isCopy, finalName)');
  const delIdx = code.indexOf('await fs.delete([overwriteTarget]');
  check('moveOrCopy 调用存在', copyIdx > 0);
  check('删除旧目标在 moveOrCopy 之后', delIdx > copyIdx, 'del@' + delIdx + ' copy@' + copyIdx);
}

// --- 3. 先落临时名 ---
check('覆盖时用临时文件名', /const finalName = overwriteTarget \?/.test(code));
check('临时名带唯一后缀', /cr-overwrite-\$\{Date\.now\(\)\}/.test(code));
check('moveOrCopy 用 finalName', /moveOrCopy\(\[srcUri\], targetParent, isCopy, finalName\)/.test(code));

// --- 4. 成功后删除并改名 ---
check('成功后删旧目标', /await fs\.delete\(\[overwriteTarget\], \{ skipSoftDelete: true \}\)/.test(code));
check('删完改名到目标名', /await fs\.rename\(targetParent\.child\(finalName\), targetName\)/.test(code));

// --- 5. 失败清理：临时副本不能变成垃圾 ---
check('删除/改名失败时有清理', /overwrite cleanup failed/.test(src));
{
  const cleanupIdx = src.indexOf('overwrite cleanup failed');
  const tryIdx = src.lastIndexOf('try {', cleanupIdx);
  const catchIdx = src.lastIndexOf('} catch (e) {', cleanupIdx);
  check('清理在 catch 分支里（不是正常路径）', tryIdx > 0 && catchIdx > tryIdx);
  check('清理后重新抛出原始错误', /throw e;/.test(src.slice(cleanupIdx, cleanupIdx + 400)));
}

// --- 6. 不破坏原有语义 ---
check('Overwrite=F 时仍返回 412', /if \(!overwrite\) return c\.body\(null, 412\);/.test(code));
check('同目录 MOVE 改名仍走 rename 快路径', /targetParent\.path === srcUri\.parent\(\)\.path/.test(code));
check('目标存在返回 204、新建返回 201', /dstExists \? 204 : 201/.test(code));

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
