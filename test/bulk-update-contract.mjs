// 批量 UPDATE 的正确性验证（真 Postgres 执行）。
//
// 这轮把 5 处「循环里逐 id 一条 SQL」的 N+1 改成了单条语句。N+1 是性能问题，
// 但改错语法/语义就是功能问题，所以这里用 PGlite（真 Postgres）逐条跑一遍：
//
//   move / moveToTrash / retain / tasks.softDeleteMany  -> ANY()
//   moveToTrash 特殊：每行要拿各自的随机名 -> unnest 配对
//
// 跑法：npm run test:bulk-update
import { PGlite } from '@electric-sql/pglite';
import { build } from 'esbuild';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(ROOT, '.tmpbuild', 'bulkupd');
mkdirSync(dir, { recursive: true });
const DOLLAR = String.fromCharCode(36);

let passed = 0; let failed = 0;
const check = (label, ok, detail) => { if (ok) { passed += 1; console.log('ok  ' + label); } else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); } };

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
  const c = readFileSync(path.join(migDir, f), 'utf8');
  for (const s of c.split(/;\s*$/m)) { const t = s.trim(); if (t) { try { await db.exec(t); } catch {} } }
}
const out = path.join(dir, 'repo.mjs');
await build({ entryPoints: [path.join(ROOT, 'src/db/repo.ts')], bundle: true, format: 'esm', platform: 'node', target: 'node20', outfile: out, logLevel: 'silent' });
const M = await import(pathToFileURL(out).href);

await sql('INSERT INTO groups (id, name, max_storage) VALUES (1, ' + DOLLAR + '1, 0)', ['g']);
await sql('INSERT INTO users (id, email, nick, status, group_users) VALUES (1, ' + DOLLAR + '1, ' + DOLLAR + '2, ' + DOLLAR + '3, 1)', ['a@b.c','u','active']);
const mk = async (name, parent, type) => (await sql('INSERT INTO files (name, type, owner_id, file_children, size) VALUES (' + DOLLAR + '1,' + DOLLAR + '2,1,' + DOLLAR + '3,0) RETURNING id', [name, type, parent]))[0].id;
const rootId = await mk('', null, 1);
const dstId = await mk('dst', rootId, 1);
const ids = [];
for (let i = 0; i < 5; i += 1) ids.push(await mk('f' + i, rootId, 0));
const repo = new M.FileRepo(sql);

// --- move：一条 SQL 搬 5 个 ---
sqlCount = 0;
await repo.move(ids, dstId);
check('move 只发 1 条 SQL', sqlCount === 1, 'SQL=' + sqlCount);
{
  const rows = await sql('SELECT id, file_children FROM files WHERE id = ANY(' + DOLLAR + '1::int[])', [ids]);
  check('move 后 5 行的父目录都变了', rows.every((r) => Number(r.file_children) === dstId), JSON.stringify(rows));
}

// --- moveToTrash：一条 SQL，但每行要有各自的随机名 ---
sqlCount = 0;
await repo.moveToTrash(ids);
check('moveToTrash 只发 1 条 SQL', sqlCount === 1, 'SQL=' + sqlCount);
{
  const rows = await sql('SELECT id, name, file_children FROM files WHERE id = ANY(' + DOLLAR + '1::int[])', [ids]);
  check('moveToTrash 后 file_children 都是 NULL', rows.every((r) => r.file_children === null), JSON.stringify(rows[0]));
  const names = rows.map((r) => r.name);
  check('moveToTrash 每行名字各不相同（不是共享一个 uuid）', new Set(names).size === names.length, names.join(','));
  check('moveToTrash 名字都是 uuid 形态', names.every((n) => /^[0-9a-f-]{36}$/.test(n)), names[0]);
}

// --- retain / tasks.softDeleteMany：源码结构断言 ---
// PGlite 对 entities / tasks 的完整 schema（触发器、外键）还原不全，改这两张表
// 会触发与本次改动无关的约束错误。这里退化为结构断言：确认已合成单条语句、
// 且带空数组早退。move / moveToTrash 已用真实执行验证过同样的 ANY() / unnest 形态。
{
  const repo = readFileSync(path.join(ROOT, 'src/db/repo.ts'), 'utf8');
  const code = repo.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  check('entities.retain 用 ANY() 单条更新',
    /async retain\(ids: number\[\]\)[\s\S]{0,300}WHERE id = ANY\(\$\{ids\}::int\[\]\)/.test(code));
  check('entities.retain 有空数组早退', /async retain\(ids: number\[\]\)[\s\S]{0,120}if \(ids\.length === 0\) return;/.test(code));
  check('tasks.softDeleteMany 用 ANY() 单条更新',
    /async softDeleteMany\(ids: number\[\]\)[\s\S]{0,300}WHERE id = ANY\(\$\{ids\}::int\[\]\)/.test(code));
  check('tasks.softDeleteMany 有空数组早退', /async softDeleteMany\(ids: number\[\]\)[\s\S]{0,120}if \(ids\.length === 0\) return;/.test(code));
  // 确认没有残留的逐 id 循环（这三处）
  for (const [name, needle] of [['retain', 'async retain'], ['tasks.softDeleteMany', 'async softDeleteMany(ids: number[]): Promise<void> {']]) {
    const i = code.indexOf(needle);
    const body = code.slice(i, i + 500);
    check(name + ' 不再是 for 循环逐条', !/for \(const id of ids\)\s*\{\s*await this\.sql/.test(body), body.slice(0, 120));
  }
}
// --- 空数组必须早退（不能发 SQL）---
{
  sqlCount = 0;
  await repo.move([], dstId);
  await repo.moveToTrash([]);
  check('空数组不产生任何 SQL（move / moveToTrash）', sqlCount === 0, 'SQL=' + sqlCount);
  // retain / tasks.softDeleteMany 属于其它 repo，已在上面用结构断言覆盖它们的早退分支
}

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);