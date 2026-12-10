// 管理端「实体关联文件」列表的回收站过滤契约（PGlite = 真 Postgres 内核）。
// files 表没有 deleted_at：回收站判定是「file_children IS NULL 且 name <> ''」
// （进回收站时 name 被改成随机 uuid、file_children 置 NULL）。
// 不过滤的话，实体详情会把回收站文件列成「关联文件」，名字是一串 uuid。
// 跑法：npm run test:entity-files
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

// 1) 源码里那条查询必须带回收站排除条件
{
  const src = readFileSync(path.join(ROOT, 'src/routes/admin-content.ts'), 'utf8');
  const i = src.indexOf('JOIN file_entities fe ON fe.file_id = f.id');
  check('找到实体关联文件查询', i >= 0);
  const block = i < 0 ? '' : src.slice(i, i + 400);
  check('排除了回收站项', /NOT \(f\.file_children IS NULL AND f\.name <> ''\)/.test(block),
    '缺少回收站排除条件');
}

const db = new PGlite();
await db.exec(`
  CREATE TABLE files (
    id INTEGER PRIMARY KEY, type SMALLINT, name TEXT NOT NULL,
    size BIGINT DEFAULT 0, file_children INTEGER, owner_id INTEGER
  );
  CREATE TABLE file_entities (file_id INTEGER, entity_id INTEGER);
`);

const QUERY = `SELECT f.* FROM files f
  JOIN file_entities fe ON fe.file_id = f.id
  WHERE fe.entity_id = $1 AND NOT (f.file_children IS NULL AND f.name <> '')
  ORDER BY f.id ASC`;
const names = async (eid) => (await db.query(QUERY, [eid])).rows.map((r) => r.name);

await db.query(`INSERT INTO files (id,type,name,size,file_children,owner_id) VALUES
  (1,0,'report.pdf',1000,5,1),
  (2,0,'photo.jpg',2000,5,1),
  (3,0,'a1b2c3d4-e5f6-7890-abcd-ef1234567890',500,NULL,1),
  (9,1,'',0,NULL,1)`);
await db.query('INSERT INTO file_entities (file_id, entity_id) VALUES (1,77),(2,77),(3,77),(9,78)');

// 2) 正常文件保留、回收站项排除
{
  const got = await names(77);
  check('正常文件都在', got.includes('report.pdf') && got.includes('photo.jpg'), JSON.stringify(got));
  check('回收站项被排除', !got.some((n) => n.startsWith('a1b2c3d4')), JSON.stringify(got));
  check('只剩 2 个关联文件', got.length === 2, 'got ' + got.length);
}

// 3) 根目录（name='') 不能被误排除 —— 它同样是 file_children IS NULL
{
  const got = await names(78);
  check('根目录保留', got.length === 1 && got[0] === '', JSON.stringify(got));
}

// 4) 反证：不过滤时回收站项确实会混进来（证明这个条件不是多余的）
{
  const raw = 'SELECT f.* FROM files f JOIN file_entities fe ON fe.file_id = f.id WHERE fe.entity_id = $1';
  const rows = (await db.query(raw, [77])).rows;
  check('反证：不过滤会带出回收站项', rows.some((r) => r.name.startsWith('a1b2c3d4')));
}

await db.close();
console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
