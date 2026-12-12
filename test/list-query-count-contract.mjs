// 目录列表的查询次数契约（防性能回归）。
//
// 背景：本项目跑在 Neon HTTP 驱动上，**每条 sql 都是一次 HTTPS 往返**
// （冷态 350~500ms）。所以「列一次目录要几个往返」直接决定用户感知延迟，
// 比任何微优化都重要。这个测试把当前的最优状态钉住：
//
//   list(根)        -> 1 次（COUNT(*) OVER() 把分页行与总数合成一条）
//   ancestorNames   -> 1 次（递归 CTE 一次取整条祖先链）
//   list(50 文件)   -> 1 次
//
// 任何人以后不小心加一次 per-item 查询，这里会立刻红。
//
// 跑法：npm run test:list-query-count
import { PGlite } from '@electric-sql/pglite';
import { build } from 'esbuild';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(ROOT, '.tmpbuild', 'listqc');
mkdirSync(dir, { recursive: true });
const DOLLAR = String.fromCharCode(36);

let passed = 0; let failed = 0;
const check = (label, ok, detail) => {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
};

const db = new PGlite();
let sqlCount = 0;
const sql = async (first, ...rest) => {
  let text; let params;
  if (Array.isArray(first)) {
    params = rest; let acc = '';
    for (let k = 0; k < first.length; k += 1) { acc += first[k]; if (k < params.length) acc += DOLLAR + (k + 1); }
    text = acc;
  } else { text = first; params = Array.isArray(rest[0]) ? rest[0] : rest; }
  sqlCount += 1;
  const r = await db.query(text, params);
  return r.rows;
};
sql.unsafe = sql;

const migDir = path.join(ROOT, 'migrations');
for (const f of readdirSync(migDir).filter((x) => x.endsWith('.sql')).sort()) {
  const content = readFileSync(path.join(migDir, f), 'utf8');
  for (const stmt of content.split(/;\s*$/m)) {
    const s = stmt.trim();
    if (s) { try { await db.exec(s); } catch { /* PGlite 不支持的语句跳过 */ } }
  }
}

const out = path.join(dir, 'repo.mjs');
await build({
  entryPoints: [path.join(ROOT, 'src/db/repo.ts')],
  bundle: true, format: 'esm', platform: 'node', target: 'node20',
  outfile: out, logLevel: 'silent',
});
const M = await import(pathToFileURL(out).href);
check('FileRepo 可导出', !!M.FileRepo);

await sql('INSERT INTO groups (id, name, max_storage) VALUES (1, $1, 0)', ['g']);
await sql('INSERT INTO users (id, email, nick, status, group_users) VALUES (1, $1, $2, $3, 1)', ['a@b.c', 'u', 'active']);
const mk = async (name, parent, type) => {
  const r = await sql('INSERT INTO files (name, type, owner_id, file_children, size) VALUES ($1,$2,$3,$4,0) RETURNING id', [name, type, 1, parent]);
  return r[0].id;
};
const rootId = await mk('', null, 1);
let pid = rootId;
const leafIds = [];
for (let d = 0; d < 3; d += 1) {
  pid = await mk('dir' + d, pid, 1);
  for (let i = 0; i < 30; i += 1) leafIds.push(await mk('f' + d + '_' + i, pid, 0));
}
const repo = new M.FileRepo(sql);

// --- list(根) ---
sqlCount = 0;
const r1 = await repo.list({ parentId: rootId, ownerId: 1, page: 0, pageSize: 100, orderBy: 'name', orderDirection: 'asc' });
check('list(根) 只发 1 条 SQL（窗口函数合成分页+总数）', sqlCount === 1, 'SQL=' + sqlCount);
check('list(根) 返回正确行数', r1.files.length === 1, 'files=' + r1.files.length);

// --- list(30 文件目录) ---
const deep = await sql('SELECT id FROM files WHERE name = $1 LIMIT 1', ['dir2']);
sqlCount = 0;
const r2 = await repo.list({ parentId: deep[0].id, ownerId: 1, page: 0, pageSize: 100, orderBy: 'name', orderDirection: 'asc' });
check('list(30 文件) 只发 1 条 SQL（无 per-item 查询）', sqlCount === 1, 'SQL=' + sqlCount);
check('list(30 文件) 返回 30 行', r2.files.length === 30, 'files=' + r2.files.length);
check('list(30 文件) total 正确', r2.total === 30, 'total=' + r2.total);

// --- ancestorNames ---
sqlCount = 0;
const names = await repo.ancestorNames(leafIds[leafIds.length - 1]);
check('ancestorNames 只发 1 条 SQL（递归 CTE）', sqlCount === 1, 'SQL=' + sqlCount);
check('ancestorNames 返回完整链路', names.length === 4, 'segments=' + names.length);

// --- 越界空页会补一次 COUNT（这是刻意的例外）---
sqlCount = 0;
const r3 = await repo.list({ parentId: deep[0].id, ownerId: 1, page: 999, pageSize: 100, orderBy: 'name', orderDirection: 'asc' });
check('越界空页：允许第 2 条 COUNT（保 total 不为 0）', sqlCount === 2, 'SQL=' + sqlCount);
check('越界空页 total 仍是真实值', r3.total === 30, 'total=' + r3.total);
check('越界空页 files 为空', r3.files.length === 0);

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);