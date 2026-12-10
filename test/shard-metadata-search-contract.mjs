// 分域部署下「按元数据搜索」的契约（PGlite = 真 Postgres 内核）。
//
// 背景：配了 DATABASE_URL_3 时 metadata 表搬到独立域库，且 domainBootstrap
// 搬迁完成后会 `DELETE FROM metadata` 清空主库侧。此时若搜索仍在主库 SQL
// 里 JOIN metadata，结果永远为空 —— 静默失效，无报错。
// 正确做法：先在域库把候选 file_id 捞出来，再拿回主库做 f.id = ANY(...)。
//
// 跑法：npm run test:shard-metadata-search
import { PGlite } from '@electric-sql/pglite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0; let failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
}

// 1) 源码契约
{
  const repo = readFileSync(path.join(ROOT, 'src/db/repo.ts'), 'utf8');
  check('searchUnder 接受 metaFileIds', /metaFileIds\?: number\[\] \| null;/.test(repo));
  check('有预解析分支', /const usePrecomputedMeta = args\.metaFileIds !== undefined/.test(repo));
  check('预解析时用 f.id = ANY', /f\.id = ANY\(\$\{add\(ids\)\}::int\[\]\)/.test(repo));
  check('空集合退化为 FALSE（不能忽略过滤）', /'FALSE'/.test(repo));
  check('有 fileIdsMatching 方法', /async fileIdsMatching\(metas: MetaFilter\[\]/.test(repo));
  const ctx = readFileSync(path.join(ROOT, 'src/services/context.ts'), 'utf8');
  check('context 暴露 metadataDomainSeparated', /metadataDomainSeparated = metaHandle\.index !== 0/.test(ctx));
  const fsSrc = readFileSync(path.join(ROOT, 'src/services/fs.ts'), 'utf8');
  check('fs 只在分域时预解析', /this\.ctx\.metadataDomainSeparated/.test(fsSrc));
}

// 2) 行为验证：两个库各建表，复现「主库清空后 JOIN 失效」
const primary = new PGlite();
const domain = new PGlite();
for (const db of [primary, domain]) {
  await db.exec(`
    CREATE TABLE files (id INTEGER PRIMARY KEY, name TEXT NOT NULL, file_children INTEGER, owner_id INTEGER DEFAULT 1, type SMALLINT DEFAULT 0);
    CREATE TABLE metadata (id SERIAL PRIMARY KEY, file_id INTEGER NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL, is_public BOOLEAN DEFAULT true, deleted_at TIMESTAMPTZ);
  `);
}
await primary.query("INSERT INTO files (id,name,file_children) VALUES (1,'root',NULL),(2,'a.png',1),(3,'b.txt',1),(4,'c.png',1)");
// 元数据只在域库里（模拟搬迁已完成、主库侧被清空）
await domain.query("INSERT INTO metadata (file_id,name,value,is_public) VALUES (2,'category','photo',true),(4,'category','photo',true),(3,'category','doc',true)");

// 旧写法：主库内 JOIN metadata
const OLD = `SELECT f.id FROM files f WHERE f.file_children = $1
  AND EXISTS (SELECT 1 FROM metadata mm WHERE mm.file_id = f.id AND mm.deleted_at IS NULL AND mm.is_public AND mm.name = 'category' AND mm.value = 'photo')`;
const oldRows = (await primary.query(OLD, [1])).rows;
check('反证：主库 JOIN 在分域后返回 0 条（复现 bug）', oldRows.length === 0, 'got ' + oldRows.length);

// 新写法：域库预解析 + 主库 ANY 过滤
const domainRows = (await domain.query(
  "SELECT DISTINCT file_id FROM metadata WHERE deleted_at IS NULL AND is_public AND name = $1 AND value = $2",
  ['category', 'photo'],
)).rows;
const ids = domainRows.map((r) => Number(r.file_id));
check('域库能查到 2 个候选', ids.length === 2, JSON.stringify(ids));
const NEW = 'SELECT f.id FROM files f WHERE f.file_children = $1 AND f.id = ANY($2::int[])';
const newRows = (await primary.query(NEW, [1, ids])).rows.map((r) => Number(r.id)).sort();
check('新写法能正确命中 a.png 与 c.png', newRows.join(',') === '2,4', JSON.stringify(newRows));

// 3) 交集语义：两个条件都满足才算
await domain.query("INSERT INTO metadata (file_id,name,value,is_public) VALUES (2,'color','red',true),(4,'color','blue',true)");
async function idsFor(name, value) {
  const r = await domain.query(
    'SELECT DISTINCT file_id FROM metadata WHERE deleted_at IS NULL AND is_public AND name = $1 AND value = $2',
    [name, value],
  );
  return new Set(r.rows.map((x) => Number(x.file_id)));
}
const s1 = await idsFor('category', 'photo');
const s2 = await idsFor('color', 'red');
const inter = [...s1].filter((x) => s2.has(x));
check('两条件取交集只剩 a.png', inter.length === 1 && inter[0] === 2, JSON.stringify(inter));

// 4) 空集合必须过滤掉全部（不能退化成忽略）
const emptyRows = (await primary.query('SELECT f.id FROM files f WHERE f.file_children = $1 AND f.id = ANY($2::int[])', [1, []])).rows;
check('空候选集合 → 0 结果', emptyRows.length === 0);

await primary.close();
await domain.close();
console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
