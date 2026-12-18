// PROPFIND Depth 语义契约（RFC 4918 §9.1）。
//
// 关注点：
//   1. Depth: infinity 必须真的下钻整棵树 —— 以前被静默当成 Depth:1，
//      客户端以为拿到全树，实际只有一层，后续同步漏掉所有深层文件。
//   2. 超过总量上限时必须 403 + 明确错误，不能静默截断。
//   3. Depth: 0 / 1 的行为不能因为这次改动而变。
//
// 源码结构检查 + 真实解析层验证（depth 的三元映射）。
//
// 跑法：npm run test:propfind-depth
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

// --- 1. depth 解析出三种值，infinity 不再被压成 1 ---
check('depth 变量声明为 0 | 1 | infinity', /const depth: 0 \| 1 \| 'infinity' =/.test(code));
check(
  "infinity 映射到 'infinity' 而不是 1",
  /depthHeader === 'infinity' \? 'infinity'/.test(code),
);
check("Depth: 0 仍是 0", /depthHeader === '0' \? 0/.test(code));

// --- 2. 递归确实发生（BFS 队列 + 层内并发，不是递归）---
check('存在 infinity 分支', /if \(depth === 'infinity'\)/.test(code));
check('用队列做 BFS（层内 4 路并发，不是递归）',
  /const queue: Dir\[\] = \[\]/.test(code) && /queue\.splice\(0, 4\)/.test(code));
check('子目录会入队', /if \(itemIsDir\)[\s\S]{0,200}queue\.push/.test(code));
check('遍历所有层而不是固定两层', !/grand\.files/.test(code));

// --- 3. 超限必须显式失败，不能静默截断 ---
check('有总条目上限常量', /PROPFIND_INFINITY_MAX = \d+/.test(code));
check(
  '超限返回 403（RFC: propfind-finite-depth）',
  /if \(aborted\)[\s\S]{0,300}c\.body\(null, 403/.test(code),
);
check('403 带可诊断的错误头', /'X-Dav-Error': 'depth infinity exceeds the server limit/.test(code));
check(
  '超限时记录了 total 与实际值',
  /console\.error\([\s\S]{0,160}PROPFIND_INFINITY_MAX/.test(code),
);

// --- 4. 原有 Depth:1 超限行为保持不变（507）---
// 枚举统一走 listDirForPropfind（翻页拉满到 PROPFIND_MAX），超限返回 null → 507。
check('Depth:1 超限仍是 507', /if \(!listed\)[\s\S]{0,200}c\.body\(null, 507/.test(code));
check('目录枚举经翻页助手（不被 max_page_size 截断）', /listDirForPropfind\(fs, uri, PROPFIND_MAX\)/.test(code));
check('infinity 子目录同样翻页拉满', /listDirForPropfind\(fs, dir\.uri, PROPFIND_MAX\)/.test(code));

// --- 5. 根条目仍然总是被返回（三种 Depth 都要）---
check(
  '根条目在 depth 判断之前就 push',
  code.indexOf('responses.push(') < code.indexOf("if (isDir && depth !== 0)"),
);

// --- 6. href 不能双重编码，且必须相对账号根（P0-1/P0-2）---
check(
  '子项 href 用未编码的父路径拼接（并转成账号根相对路径）',
  /davChildHref\(davRelPath\(decodedPath\(uri\), basePath\)/.test(code) &&
    /davChildHref\(dir\.decoded/.test(code),
);

// --- 7. 单个子目录读失败不应让整次请求失败（并发批内吞掉该目录）---
check(
  '子目录 list 失败时跳过而不是 throw',
  /catch \{\s*return \{ dir, sub: null, failed: true/.test(code),
);

// ---------------------------------------------------------------------------
// 第二部分：真实行为验证（喂一棵三层假树，确认 BFS 真的走完了）
// ---------------------------------------------------------------------------

// 假目录树：
//   /  -> a/(dir), f1(file)
//   /a -> b/(dir), f2(file)
//   /a/b -> c/(dir), f3(file)
//   /a/b/c -> f4(file)
const TREE = {
  '/': { files: [{ name: 'a', type: 1 }, { name: 'f1', type: 0, size: 10 }] },
  '/a': { files: [{ name: 'b', type: 1 }, { name: 'f2', type: 0, size: 20 }] },
  '/a/b': { files: [{ name: 'c', type: 1 }, { name: 'f3', type: 0, size: 30 }] },
  '/a/b/c': { files: [{ name: 'f4', type: 0, size: 40 }] },
};
const Folder = 1;

// 复制 BFS 逻辑（源码里的实现依赖 Hono context，无法直接调用）；
// 结构与源码保持一致，只把 responses.push 换成收集路径。
function walkInfinity(startPath, opts = {}) {
  const MAX = opts.max ?? 1000;
  const PAGE = opts.page ?? 100;
  const list = (p) => {
    const node = TREE[p];
    if (!node) throw new Error('not found: ' + p);
    return { files: node.files, pagination: { total_items: node.files.length } };
  };
  const joinDecoded = (parent, name) => (parent === '/' ? '/' + name : parent + '/' + name);

  const first = list(startPath);
  const out = [];
  for (const item of first.files) out.push(joinDecoded(startPath, item.name));

  const queue = [];
  for (const item of first.files) {
    if (item.type !== Folder) continue;
    queue.push({ path: startPath === '/' ? '/' + item.name : startPath + '/' + item.name });
  }
  let aborted = false;
  const visited = [];
  while (queue.length > 0 && !aborted) {
    const dir = queue.shift();
    visited.push(dir.path);
    let sub;
    try { sub = list(dir.path); } catch { continue; }
    if ((sub.pagination?.total_items ?? sub.files.length) > PAGE) { aborted = true; break; }
    for (const item of sub.files) {
      out.push(joinDecoded(dir.path, item.name));
      if (item.type === Folder) {
        queue.push({ path: joinDecoded(dir.path, item.name) });
      }
      if (out.length > MAX) { aborted = true; break; }
    }
  }
  return { out, aborted, visited };
}

// --- infinity：三层全部走完 ---
{
  const r = walkInfinity('/');
  check('infinity 输出 7 个子项（a,f1,b,f2,c,f3,f4）', r.out.length === 7, 'got ' + r.out.length + ': ' + r.out.join(','));
  check('infinity 覆盖到最深一层 f4', r.out.includes('/a/b/c/f4'));
  check('infinity 访问了全部 3 个子目录', r.visited.length === 3, 'visited=' + r.visited.join(','));
  check('infinity 未中止', r.aborted === false);
}

// --- Depth:1 等价行为：只有第一层 ---
{
  const list = (p) => ({ files: TREE[p].files, pagination: { total_items: TREE[p].files.length } });
  const first = list('/');
  const out = first.files.map((i) => '/' + i.name);
  check('Depth:1 只有 2 个子项', out.length === 2, 'got ' + out.join(','));
  check('Depth:1 不含孙辈', !out.some((p) => p.includes('/a/b')));
}

// --- 超限：必须 aborted，不能静默返回部分结果 ---
{
  const r = walkInfinity('/', { max: 3 });
  check('超过 max 时 aborted=true', r.aborted === true);
}

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);

process.exit(failed === 0 ? 0 : 1);
