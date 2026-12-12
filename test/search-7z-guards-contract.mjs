// LIKE 通配符转义 + 7z 重名拒绝的契约。
//
// 两处改动此前没有任何测试覆盖：
//
//   1. `searchQuery.escapeLike` — 把用户输入里的 % 和 _ 转成字面量，否则
//      「搜索 "a_b"」会匹配到 "axb"，是真实的错误结果而非仅性能问题。
//      它原本是模块私有函数，改成 export 就是为了能在这里直接测。
//
//   2. `sevenzip.openSevenZip` 拒绝重名条目 — 7z 允许同名条目，按名字
//      建索引时后一个会覆盖前一个，导致两个条目都读到第一份内容、静默丢文件。
//
// 跑法：npm run test:search-7z-guards
import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(ROOT, '.tmpbuild', 'sq7z');
mkdirSync(dir, { recursive: true });

let passed = 0; let failed = 0;
const check = (label, ok, detail) => {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
};

// --- 1. escapeLike 真实执行 ---
{
  const out = path.join(dir, 'sq.mjs');
  await build({
    entryPoints: [path.join(ROOT, 'src/lib/searchQuery.ts')],
    bundle: true, format: 'esm', platform: 'node', target: 'node20',
    outfile: out, logLevel: 'silent',
  });
  const M = await import(pathToFileURL(out).href);
  check('escapeLike 已导出', typeof M.escapeLike === 'function', typeof M.escapeLike);

  const esc = M.escapeLike;
  check('普通字符不变', esc('abc') === 'abc', esc('abc'));
  check('% 被转义', esc('a%b') === 'a\\%b', esc('a%b'));
  check('_ 被转义', esc('a_b') === 'a\\_b', esc('a_b'));
  check('反斜杠被转义', esc('a\\b') === 'a\\\\b', esc('a\\b'));
  check('中文不变', esc('中文') === '中文', esc('中文'));
  check('空串', esc('') === '');
  check('多个通配符', esc('%_%') === '\\%\\_\\%', esc('%_%'));

  // 端到端：searchQuery 里带通配符的 * 应变成 %，而字面 % 保持转义
  if (typeof M.buildSearchTerms === 'function' || M.parseSearchTerm) {
    const parse = M.parseSearchTerm ?? M.buildSearchTerms;
    if (typeof parse === 'function') {
      const r = parse('a*b');
      const pattern = typeof r === 'string' ? r : (r?.pattern ?? '');
      check('* 转成 % 通配', pattern.includes('%'), String(pattern));
    }
  }
}

// --- 2. sevenzip 重名拒绝（源码结构，构造真实 7z 成本过高）---
{
  const src = readFileSync(path.join(ROOT, 'src/lib/sevenzip.ts'), 'utf8');
  const code = src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  check('建索引前检查重名', /if \(streamIndexOf\.has\(f\.name\)\)/.test(code));
  check('重名时抛 ZipError', /Duplicate entry name in 7z archive/.test(code));
  check('检查在 set 之前', code.indexOf('streamIndexOf.has(f.name)') < code.indexOf('streamIndexOf.set(f.name'));
}

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
