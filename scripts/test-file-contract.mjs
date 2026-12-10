#!/usr/bin/env node
/**
 * `GET /api/v4/file` 的响应契约（官方桌面客户端枚举同步根时依赖的那几项）。
 *
 * 背景：Windows 客户端挂载成功后打开同步根报「云操作不成功」，多数不是登录
 * 或存储策略问题，而是 ListResponse 里的 `path` / `parent` / `total_items`
 * 不符合它的反序列化与分页假设。这里把三条硬契约钉住：
 *
 *   1. 根目录 `path` 必须是 `cloudreve://my`（不带尾斜杠，带 query 也不行）；
 *   2. `parent` 必须存在（包括 dir 为空的冷启动窗口）；
 *   3. 翻到空页时 `total_items` 不能退化成 0。
 *
 * 跑法：`npm run test:file-contract`
 */
import { build } from 'esbuild';
import { readFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(ROOT, 'node_modules', '.cache', 'filecontract');
mkdirSync(outDir, { recursive: true });

let passed = 0;
let failed = 0;
function check(label, ok, detail = '') {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${label}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${label}${detail ? ` → ${detail}` : ''}`);
  }
}

const uriBundle = path.join(outDir, 'uri.mjs');
await build({
  entryPoints: [path.join(ROOT, 'src/services/uri.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  outfile: uriBundle,
  logLevel: 'silent',
});
const { URI } = await import(`file://${uriBundle}`);

// --- 1. 根 URI 的两种写法必须完全等价 -------------------------------------
for (const raw of ['cloudreve://my', 'cloudreve://my/', 'cloudreve://my//']) {
  const u = URI.parse(raw);
  check(`${raw} → isRoot`, u.isRoot === true, `path=${u.path}`);
  check(`${raw} → elements 为空`, Array.isArray(u.elements) && u.elements.length === 0, JSON.stringify(u.elements));
  check(`${raw} → path 归一为 /`, u.path === '/', u.path);
}

// --- 2. 下发给客户端的根 path 形态 ---------------------------------------
const rootUri = URI.parse('cloudreve://my/');
const rootPath = rootUri.isRoot ? rootUri.toString().replace(/\/+$/, '') : rootUri.toString();
check('根 path 为 cloudreve://my（无尾斜杠）', rootPath === 'cloudreve://my', rootPath);

const nonRoot = URI.parse('cloudreve://my/docs');
check('子目录 path 保留完整路径', nonRoot.toString() === 'cloudreve://my/docs', nonRoot.toString());

// --- 3. query 不能混进 path ----------------------------------------------
const withQuery = URI.parse('cloudreve://my/?category=image');
const stripped = withQuery.withQuery(new URLSearchParams());
check('剥掉 query 后 path 无 ?', !stripped.toString().includes('?'), stripped.toString());
check('剥掉 query 后仍是根', stripped.isRoot === true && stripped.path === '/', stripped.path);

// --- 4. 源码契约（这两条是 sql/上下文相关的，无法纯函数跑） ----------------
const fsSrc = readFileSync(path.join(ROOT, 'src/services/fs.ts'), 'utf8');
check(
  'buildFileResponse 根 path 去尾斜杠',
  /pathUri\.isRoot\s*\n?\s*\?\s*pathUri\.toString\(\)\.replace\(\/\\\/\+\$\/,\s*''\)/.test(fsSrc.replace(/\s+/g, ' ')) ||
    /pathUri\.toString\(\)\.replace\(\/\\\/\+\$\/, ''\)/.test(fsSrc),
);
check(
  'path 已剥离 query（withQuery）',
  /const pathUri = userViewUri\.withQuery\(new URLSearchParams\(\)\)/.test(fsSrc),
);
check(
  '列表 parent 有 ensureRoot 兜底',
  /const parentDir =\s*\n?\s*dir \?\?/.test(fsSrc) && /ensureRoot\(viewer\.id\)/.test(fsSrc),
);

const repoSrc = readFileSync(path.join(ROOT, 'src/db/repo.ts'), 'utf8');
check(
  '空页补 COUNT（不把 total 退化成 0）',
  /rows\.length === 0 && args\.page > 0/.test(repoSrc),
);
check(
  '空页 COUNT 只带 where 参数（whereParams）',
  /const whereParams = params\.slice\(\)/.test(repoSrc),
);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
