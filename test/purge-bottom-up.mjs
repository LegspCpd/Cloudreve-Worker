// 大目录删除的遍历顺序（PGlite 真 Postgres）。
//
// 背景：`purgeMany` 以前是「一次 collectDescendants 拿全子树 id，几条大语句删完」。
// 上游 e31fb54f 改成自底向上分批，理由是中途中断时父目录已经删了、子文件还在，
// 于是回收站里永远留着清不掉的孤儿。移植过来以后，这段状态机是**最危险**的一块：
// 写错了不会报错，只会悄悄少删一批、或者先删父目录再删子目录。
//
// 这里用真 Postgres 建一棵 4500+ 节点的树（跨过 2000 的批大小），断言：
//   T1  翻页不重不漏：所有子节点恰好取到一次
//   T2  每个 id 只产出一次，且总数等于子树大小
//   T3  目录一定排在它的所有后代之后
//   T4  单批不超过 DELETE_BATCH_SIZE（最后一批除外）
//   T5  符号链接目录按叶子处理（不能进去遍历）
//
// 跑法：node test/purge-bottom-up.mjs
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { build } from 'esbuild';
import { splitStatements } from '../src/lib/sql-split.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const outDir = path.join(ROOT, 'node_modules', '.cache', 'bottomup');
mkdirSync(outDir, { recursive: true });

let pass = 0;
let fail = 0;
function check(name, cond, detail) {
  if (cond) {
    pass += 1;
    console.log('ok   ' + name);
  } else {
    fail += 1;
    console.log('FAIL ' + name + (detail ? ` — ${detail}` : ''));
  }
}

/** 与 src/db/index.ts 一致的 Sql 接口：模板标签 + (text, params) 两种形态。 */
function makeSql(db) {
  const run = async (text, values) => (await db.query(text, values ?? [])).rows;
  return async (first, ...rest) => {
    if (typeof first === 'string') {
      return run(first, Array.isArray(rest[0]) ? rest[0] : rest);
    }
    let text = '';
    for (let i = 0; i < first.length; i += 1) {
      text += first[i];
      if (i < rest.length) text += `$${i + 1}`;
    }
    return run(text, rest);
  };
}

const db = new PGlite();
for (const f of readdirSync(path.join(ROOT, 'migrations')).filter((x) => x.endsWith('.sql')).sort()) {
  const text = readFileSync(path.join(ROOT, 'migrations', f), 'utf8');
  for (const stmt of splitStatements(text)) if (stmt.trim()) await db.exec(stmt);
}

const bundlePath = path.join(outDir, 'walker.mjs');
await build({
  entryPoints: [path.join(ROOT, 'src/lib/deleteWalker.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  outfile: bundlePath,
  logLevel: 'silent',
});
const { walkForDelete, DELETE_BATCH_SIZE } = await import(`file://${bundlePath}`);

const repoBundle = path.join(outDir, 'repo.mjs');
await build({
  entryPoints: [path.join(ROOT, 'src/db/repo.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  outfile: repoBundle,
  logLevel: 'silent',
});
const { FileRepo } = await import(`file://${repoBundle}`);
const filesRepo = new FileRepo(makeSql(db));

// 外键：files.owner_id → users.id
await db.exec(`INSERT INTO groups (id, name, max_storage, permissions) VALUES (1, 'g', 1000, '\\x00') ON CONFLICT DO NOTHING`);
await db.exec(
  `INSERT INTO users (id, email, nick, group_users) VALUES (1, 't@example.com', 'tester', 1) ON CONFLICT DO NOTHING`,
);

// ---------------------------------------------------------------------------
// 建树：root(1) ─┬ a(2) ─ 1200 files
//               ├ b(3) ─┬ c(4) ─ 2400 files   ← 单目录超过 2000，必须翻页
//               │        └ 300 files
//               └ sym(5, is_symbolic) ─ 10 files（不该被遍历进去）
//   root 下另有 600 个直属文件
// ---------------------------------------------------------------------------
const insert = async (rows) => {
  const values = rows
    .map(
      (r) =>
        `(${r.id}, ${r.type}, '${r.name}', 1, 0, NULL, ${r.parent === null ? 'NULL' : r.parent}, ${r.symbolic ? 'true' : 'false'})`,
    )
    .join(',');
  await db.exec(
    `INSERT INTO files (id, type, name, owner_id, size, primary_entity, file_children, is_symbolic) VALUES ${values}`,
  );
};

const rows = [];
let nextId = 1;
const makeDir = (parent, symbolic = false) => {
  const id = nextId++;
  rows.push({ id, type: 1, name: symbolic ? 'sym' : `dir${id}`, parent, symbolic });
  return id;
};
const makeFiles = (parent, n) => {
  const ids = [];
  for (let i = 0; i < n; i += 1) {
    const id = nextId++;
    rows.push({ id, type: 0, name: `f${id}.bin`, parent, symbolic: false });
    ids.push(id);
  }
  return ids;
};

const root = makeDir(null);
const dirA = makeDir(root);
const dirB = makeDir(root);
const dirC = makeDir(dirB);
const symDir = makeDir(root, true);
const rootFiles = makeFiles(root, 600);
const aFiles = makeFiles(dirA, 1200);
const cFiles = makeFiles(dirC, 2400);
const bFiles = makeFiles(dirB, 300);
// 符号目录里塞几个文件：如果遍历错误地进到符号目录，这些 id 会出现在结果里
makeFiles(symDir, 10);

await insert(rows);

// 一次插入 4500 行会超出单条语句上限，分批写
await db.exec('DELETE FROM files');
for (let i = 0; i < rows.length; i += 500) await insert(rows.slice(i, i + 500));

const all = rows.map((r) => r.id).sort((x, y) => x - y);
const subtree = all.filter((id) => {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const walk = (nid) => {
    const node = byId.get(nid);
    if (!node) return false;
    if (node.id === root) return true;
    return node.parent !== null && walk(node.parent);
  };
  return walk(id);
});

// ---------------------------------------------------------------------------
// T1 翻页不重不漏
// ---------------------------------------------------------------------------
const dirIds = rows.filter((r) => r.type === 1 && !r.symbolic && r.id !== root).map((r) => r.id);
const paged = [];
let afterId = 0;
for (;;) {
  const page = await filesRepo.listChildrenForDelete(dirIds, afterId, DELETE_BATCH_SIZE);
  if (page.length === 0) break;
  paged.push(...page.map((r) => r.id));
  afterId = page[page.length - 1].id;
  if (page.length < DELETE_BATCH_SIZE) break;
}
const expectedChildren = rows
  .filter((r) => dirIds.includes(r.parent))
  .map((r) => r.id)
  .sort((a, b) => a - b);
check(
  'T1 翻页覆盖所有子节点、且不重复',
  JSON.stringify(paged.slice().sort((a, b) => a - b)) === JSON.stringify(expectedChildren),
  `got ${paged.length} / want ${expectedChildren.length}`,
);
check('T1 翻页确实翻了多页（>2000 子节点）', expectedChildren.length > DELETE_BATCH_SIZE);

const symChildren = rows.filter((r) => r.parent === symDir).map((r) => r.id);

// ---------------------------------------------------------------------------
// 遍历顺序
// ---------------------------------------------------------------------------
const walk = async (rootRows) => {
  const order = [];
  const batches = [];
  for await (const batch of walkForDelete(
    (parentIds, cursor, limit) => filesRepo.listChildrenForDelete(parentIds, cursor, limit),
    rootRows,
  )) {
    batches.push(batch.length);
    order.push(...batch);
  }
  return { order, batches };
};

const descendantsOf = (dir) =>
  subtree.filter((id) => {
    if (id === dir) return false;
    let cur = rows.find((r) => r.id === id).parent;
    while (cur !== null) {
      if (cur === dir) return true;
      cur = rows.find((r) => r.id === cur).parent;
    }
    return false;
  });

// 场景 A：一次删一个目录（最常见）—— 顺序、覆盖、分批都要对
const single = await walk([{ id: root, type: 1, is_symbolic: false }]);
check(
  'T2 单目录：每个 id 恰好产出一次',
  new Set(single.order).size === single.order.length,
  `${single.order.length}/${new Set(single.order).size}`,
);
check(
  'T2 单目录：覆盖全树减去符号目录内部',
  JSON.stringify(single.order.slice().sort((a, b) => a - b)) ===
    JSON.stringify(subtree.filter((id) => !symChildren.includes(id)).sort((a, b) => a - b)),
);
check('T5 符号链接目录本身被删（作为叶子）', single.order.includes(symDir));
check('T5 符号链接目录的内部文件没有被遍历进去', symChildren.every((id) => !single.order.includes(id)));
check('T4 单批不超过 2000', single.batches.every((n) => n <= DELETE_BATCH_SIZE), single.batches.join(','));
check('T4 至少产生 3 批（确实分批了）', single.batches.length >= 3, single.batches.join(','));

const pos = new Map(single.order.map((id, i) => [id, i]));
let orderOk = true;
let badDir = '';
for (const dir of [dirA, dirB, dirC, root]) {
  const ds = descendantsOf(dir).filter((id) => !symChildren.includes(id));
  const dirPos = pos.get(dir);
  const maxDesc = Math.max(...ds.map((id) => pos.get(id)));
  if (!(dirPos > maxDesc)) {
    orderOk = false;
    badDir = `dir ${dir} at ${dirPos}, descendant at ${maxDesc}`;
  }
}
check('T3 目录排在所有后代之后（自底向上）', orderOk, badDir);

// 场景 B：一次删同一层的多个目录
const siblings = await walk([
  { id: dirA, type: 1, is_symbolic: false },
  { id: dirB, type: 1, is_symbolic: false },
]);
const union = [...new Set([...descendantsOf(dirA), ...descendantsOf(dirB), dirA, dirB])]
  .filter((id) => !symChildren.includes(id))
  .sort((a, b) => a - b);
check(
  'T6 多选同级目录：并集完整、不重复',
  new Set(siblings.order).size === siblings.order.length &&
    JSON.stringify(siblings.order.slice().sort((a, b) => a - b)) === JSON.stringify(union),
  `${siblings.order.length} vs ${union.length}`,
);

// 场景 C：防御性输入 —— 同时选了一个目录和它里面的子目录（真实 UI 造不出来，
// 但接口层可以）。要求：不重复删、覆盖完整。
const nested = await walk([
  { id: root, type: 1, is_symbolic: false },
  { id: dirB, type: 1, is_symbolic: false },
]);
check(
  'T7 顶层互相嵌套时不重复产出',
  new Set(nested.order).size === nested.order.length,
  `${nested.order.length}/${new Set(nested.order).size}`,
);
check(
  'T7 顶层互相嵌套时覆盖仍然完整',
  JSON.stringify(nested.order.slice().sort((a, b) => a - b)) ===
    JSON.stringify(subtree.filter((id) => !symChildren.includes(id)).sort((a, b) => a - b)),
);

rmSync(outDir, { recursive: true, force: true });
await db.close();

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
