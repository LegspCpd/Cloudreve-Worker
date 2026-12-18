// WebDAV href 子路径与编码的行为测试（P0-1 / P0-2）。
//
// 之前只有「源码正则」契约测试，抓不到「账号根不是 / 时 href 多带一段账号路径」
// 与「中文根目录被双重编码」这类行为缺陷。这里直接编译 lib/davPath.ts 跑真实函数：
//   - 账号 cloudreve://my/docs：PROPFIND /dav 的根 href 应为 /dav/，子项 /dav/<name>
//   - 账号 cloudreve://my/子目录：href 只编码一次（不出现 %25E...）
//   - 请求 URL 解析回 URI 的锚点（resolveDavTarget）保持账号子路径
// 跑法：node test/dav-href-subpath.mjs
import { build } from 'esbuild';
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const outDir = path.join(ROOT, 'node_modules', '.cache', 'davhref');
mkdirSync(outDir, { recursive: true });

let pass = 0;
let fail = 0;
function check(label, ok, detail = '') {
  if (ok) { pass += 1; console.log('ok   ' + label); }
  else { fail += 1; console.log('FAIL ' + label + (detail ? ` — ${detail}` : '')); }
}

try {
  const bundle = path.join(outDir, 'davpath.mjs');
  await build({
    entryPoints: [path.join(ROOT, 'src/lib/davPath.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    outfile: bundle,
    logLevel: 'silent',
  });
  const { davRelPath, davHref, davChildHref, resolveDavTarget } = await import(`file://${bundle}`);

  // --- 1. 根账号（base = '/'）：行为与原来一致 ---
  check('根账号：davRelPath("/a", "/") === "/a"', davRelPath('/a', '/') === '/a');
  check('根账号：davHref("/", true) === "/dav/"', davHref('/', true) === '/dav/');
  check('根账号：子项 href 正常', davHref('/a.txt', false) === '/dav/a.txt');

  // --- 2. P0-1 账号根带子路径（cloudreve://my/docs）---
  check('子路径：账号根本身 → "/"', davRelPath('/docs', '/docs') === '/');
  check('子路径：根 href 是 /dav/（不是 /dav/docs/）',
    davHref(davRelPath('/docs', '/docs'), true) === '/dav/',
    davHref(davRelPath('/docs', '/docs'), true));
  check('子路径：子项 /docs/a.txt → /a.txt',
    davRelPath('/docs/a.txt', '/docs') === '/a.txt');
  check('子路径：子项 href 是 /dav/a.txt（不是 /dav/docs/a.txt）',
    davHref(davRelPath('/docs/a.txt', '/docs'), false) === '/dav/a.txt');
  check('子路径：深层子项 /docs/sub/a.txt → /sub/a.txt',
    davHref(davRelPath('/docs/sub/a.txt', '/docs'), false) === '/dav/sub/a.txt');
  check('子路径：davChildHref 以相对路径拼接',
    davChildHref(davRelPath('/docs', '/docs'), 'a.txt', false) === '/dav/a.txt');

  // --- 3. P0-2 中文/空格路径只编码一次 ---
  const base = '/子目录';
  const rootHref = davHref(davRelPath('/子目录', base), true);
  check('中文根目录：href 为 /dav/ 而非 /dav/%E5...', rootHref === '/dav/', rootHref);
  const fileHref = davHref(davRelPath('/子目录/文件 1.txt', base), false);
  check('中文子项：单次编码（正确百分号编码）',
    fileHref === `/dav/${encodeURIComponent('文件 1.txt')}`, fileHref);
  check('中文子项：不出现双重编码 %25',
    !fileHref.includes('%25'), fileHref);
  check('中文目录：davChildHref 单次编码',
    davChildHref(davRelPath('/子目录', base), '文件 1.txt', false) === fileHref);

  // --- 4. resolveDavTarget 保持账号子路径锚点，并挡住越界 ---
  const t0 = resolveDavTarget('cloudreve://my/docs', '/dav');
  check('resolveDavTarget /dav → /docs', t0 && t0.path === '/docs', t0?.path);
  const t1 = resolveDavTarget('cloudreve://my/docs', '/dav/a%20b.txt');
  check('resolveDavTarget /dav/a%20b.txt → /docs/a b.txt',
    t1 && t1.elements.join('/') === 'docs/a b.txt', t1?.elements?.join('/'));
  check('resolveDavTarget 挡住子路径逃逸',
    resolveDavTarget('cloudreve://my/docs', '/dav/../etc') === null);
  check('resolveDavTarget 挡住编码逃逸',
    resolveDavTarget('cloudreve://my/docs', '/dav/%2e%2e/etc') === null);
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
