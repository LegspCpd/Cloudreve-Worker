// WebDAV PROPFIND 的目录枚举上限契约。
// PROPFIND 是客户端枚举目录的唯一入口，超上限时**必须显式失败**；
// 静默截断会让 Windows 资源管理器 / rclone 以为目录就这么多项，同步漏文件。
// 跑法：npm run test:dav-propfind-limit
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(path.join(ROOT, 'src/routes/dav.ts'), 'utf8');
const fsSrc = readFileSync(path.join(ROOT, 'src/services/fs.ts'), 'utf8');
let passed = 0; let failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
}
const codeOnly = (s) =>
  s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
const code = codeOnly(src);

// 0) 前提：pagination.total_items 是完整总数（不是当页数）
check('fs.list 的 total_items 取自完整 COUNT', /total_items: total,/.test(fsSrc));

// 1) 有上限常量与被消费
check('定义了 PROPFIND_MAX', /const PROPFIND_MAX = \d+;/.test(src));
check('PROPFIND 用 PROPFIND_MAX 作为 pageSize', /pageSize: PROPFIND_MAX/.test(code));

// 2) 超限时必须显式失败
{
  const i = code.indexOf("davRoutes.on('PROPFIND'");
  const fn = i < 0 ? '' : code.slice(i, code.indexOf("davRoutes.on(['GET', 'HEAD']", i));
  check('找到 PROPFIND 处理器', fn.length > 0);
  // 枚举走 listDirForPropfind：翻页取满到 PROPFIND_MAX（fs.list 单页被
  // max_page_size clamp 到 2000），超过上限返回 null → 显式 507。
  check('取了完整总数', /total = chunk\.pagination\?\.total_items/.test(code) && /total > cap\) return null/.test(code));
  check('超限时 return（不继续渲染）', /if \(!listed\)[\s\S]{0,200}return c\.body\(null, 507/.test(fn));
  check('超限时有服务端日志', /console\.error\([\s\S]{0,120}webdav PROPFIND too large/.test(fn));
  check('响应带可诊断头', /X-Dav-Error/.test(fn));
}

// 3) 未超限时照常渲染子项（不能误伤正常目录）
check('正常路径仍遍历文件列表', /for \(const item of list\.files\)/.test(code));

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
