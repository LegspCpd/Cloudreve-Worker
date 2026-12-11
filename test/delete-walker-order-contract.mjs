// walkForDelete 的自底向上顺序契约（真实执行生成器）。
//
// 为什么必须自底向上：purgeBatch 每一批都假设「子节点已经删过了」——
// 它按批释放实体引用、删物理对象。如果父目录先于子项被删，子项的
// file_children 会指向不存在的行，实体引用永远释放不掉，物理对象成为孤儿，
// 用户的容量也退不回来。
//
// 这里喂一棵多层树，验证：
//   1. 任何一批里出现的目录，其所有子项都在**更早**的批里出现过
//   2. 根叶子（非目录的顶层节点）最先产出
//   3. 同时勾选目录和它内部文件时不重复处理
//   4. 空目录也能被删掉
//
// 跑法：npm run test:delete-walker
import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(ROOT, '.tmpbuild', 'delwalk');
mkdirSync(dir, { recursive: true });
const out = path.join(dir, 'deleteWalker.mjs');
await build({
  entryPoints: [path.join(ROOT, 'src/lib/deleteWalker.ts')],
  bundle: true, format: 'esm', platform: 'node', target: 'node20',
  outfile: out, logLevel: 'silent',
});
const { walkForDelete } = await import(pathToFileURL(out).href);

let passed = 0; let failed = 0;
const check = (label, ok, detail) => {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
};

const Folder = 1, File = 0;

// 构造一棵树：
//   /A (dir)          id 1
//     /A/x (file)     id 2
//     /A/B (dir)      id 3
//       /A/B/y (file) id 4
//       /A/B/C (dir)  id 5
//         /A/B/C/z    id 6
//   /leaf (file)      id 7
const NODES = {
  1: { id: 1, type: Folder, parent: null, is_symbolic: false },
  2: { id: 2, type: File,   parent: 1,    is_symbolic: false },
  3: { id: 3, type: Folder, parent: 1,    is_symbolic: false },
  4: { id: 4, type: File,   parent: 3,    is_symbolic: false },
  5: { id: 5, type: Folder, parent: 3,    is_symbolic: false },
  6: { id: 6, type: File,   parent: 5,    is_symbolic: false },
  7: { id: 7, type: File,   parent: null, is_symbolic: false },
};
// 加一个空目录
NODES[8] = { id: 8, type: Folder, parent: null, is_symbolic: false };

const mkList = () => async (parentIds, afterId, limit) => {
  const out = [];
  for (const pid of parentIds) {
    for (const n of Object.values(NODES)) {
      if (n.parent === pid && n.id > afterId) out.push(n);
    }
  }
  out.sort((a, b) => a.id - b.id);
  return out.slice(0, limit);
};

const collect = async (roots) => {
  const batches = [];
  for await (const b of walkForDelete(mkList(), roots)) batches.push([...b]);
  return batches;
};

// --- 1. 自底向上：每批的目录，其子项必须更早出现 ---
{
  const roots = [{ id: 1, type: Folder, is_symbolic: false }, { id: 7, type: File, is_symbolic: false }, { id: 8, type: Folder, is_symbolic: false }];
  const batches = await collect(roots);
  const pos = new Map();
  batches.forEach((b, i) => b.forEach((id) => pos.set(id, i)));
  check('所有 8 个节点都被处理', pos.size === 8, 'got ' + pos.size + ': ' + [...pos.keys()].join(','));

  const childrenOf = (id) => Object.values(NODES).filter((n) => n.parent === id).map((n) => n.id);
  let orderOk = true; let bad = '';
  for (const n of Object.values(NODES)) {
    if (n.type !== Folder) continue;
    for (const c of childrenOf(n.id)) {
      const pc = pos.get(c), pn = pos.get(n.id);
      if (pc === undefined || pn === undefined) { orderOk = false; bad = 'missing ' + c + '/' + n.id; break; }
      if (pc > pn) { orderOk = false; bad = 'child ' + c + ' after parent ' + n.id; break; }
    }
    if (!orderOk) break;
  }
  check('自底向上：子项一律早于父目录', orderOk, bad);
}

// --- 2. 根叶子最先产出 ---
{
  const roots = [{ id: 1, type: Folder, is_symbolic: false }, { id: 7, type: File, is_symbolic: false }];
  const batches = await collect(roots);
  check('根叶子（7）在第一批', batches[0].includes(7), 'first=' + batches[0].join(','));
}

// --- 3. 同时勾选目录和内部文件：不重复处理 ---
{
  const roots = [
    { id: 1, type: Folder, is_symbolic: false },
    { id: 6, type: File, is_symbolic: false },  // 已在 A/B/C 内部
  ];
  const batches = await collect(roots);
  const all = batches.flat();
  const dup = all.filter((id, i) => all.indexOf(id) !== i);
  check('没有重复 id', dup.length === 0, 'dups=' + dup.join(','));
  check('内部文件 6 只处理一次', all.filter((x) => x === 6).length === 1);
}

// --- 4. 空目录也能被删掉 ---
{
  const batches = await collect([{ id: 8, type: Folder, is_symbolic: false }]);
  check('空目录 8 被产出', batches.flat().includes(8));
}

// --- 5. 符号目录不展开（只删它自己）---
{
  const symNodes = { 10: { id: 10, type: Folder, parent: null, is_symbolic: true } };
  const listSym = async () => [];
  const batches = [];
  for await (const b of walkForDelete(listSym, [{ id: 10, type: Folder, is_symbolic: true }])) batches.push([...b]);
  check('符号目录当叶子处理', batches.flat().includes(10));
}

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
