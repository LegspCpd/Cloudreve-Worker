// 管理端「批量删实体」的安全契约（PGlite = 真 Postgres 内核）。
// 核心：不能删仍被文件引用的实体（那些文件会立刻 404）；
//     也不能靠 release() 去删孤儿 —— release 只返回「刚减到 0」的行。
// 跑法：npm run test:entity-delete
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
await db.exec(`
  CREATE TABLE entities (
    id INTEGER PRIMARY KEY,
    source TEXT NOT NULL,
    size BIGINT NOT NULL DEFAULT 0,
    reference_count INTEGER NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ,
    deleted_at TIMESTAMPTZ
  );
`);

let passed = 0; let failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
}

const BY_IDS = 'SELECT * FROM entities WHERE id = ANY($1::int[]) AND deleted_at IS NULL';
const HARD_DELETE = 'DELETE FROM entities WHERE id = ANY($1::int[])';
// EntityRepo.release 的语义：只返回「引用刚减到 0」的行
const RELEASE = `
  UPDATE entities e
  SET reference_count = GREATEST(0, e.reference_count - c.n), updated_at = now()
  FROM (SELECT u AS eid, count(*)::int AS n FROM unnest($1::int[]) AS u GROUP BY u) c
  WHERE e.id = c.eid AND e.reference_count > 0
  RETURNING e.*
`;
const refOf = async (id) => {
  const r = await db.query('SELECT reference_count FROM entities WHERE id = $1', [id]);
  return r.rows[0] ?? null;
};

await db.query(`INSERT INTO entities (id, source, size, reference_count) VALUES
  (1, 'a', 100, 0), (2, 'b', 200, 2), (3, 'c', 300, 0)`);

// 修复后的流程：按引用计数筛孤儿，只删孤儿
{
  const ids = [1, 2, 3];
  const rows = (await db.query(BY_IDS, [ids])).rows;
  const orphans = rows.filter((e) => Number(e.reference_count) <= 0);
  check('孤儿筛选只挑出 1 和 3',
    orphans.length === 2 && orphans.map((e) => e.id).sort().join(',') === '1,3',
    JSON.stringify(orphans.map((e) => e.id)));

  await db.query(HARD_DELETE, [orphans.map((e) => e.id)]);
  check('孤儿 1 已删除', (await refOf(1)) === null);
  check('孤儿 3 已删除', (await refOf(3)) === null);
  const e2 = await refOf(2);
  check('被引用的实体 2 仍在', e2 !== null);
  check('实体 2 的引用计数完全没被动过（仍是 2）', Number(e2.reference_count) === 2,
    'reference_count=' + e2.reference_count);
}

// 反证 A：原 bug —— 直接 hardDelete 会带走仍被引用的实体
{
  await db.query("INSERT INTO entities (id, source, size, reference_count) VALUES (5, 'e', 500, 3)");
  await db.query(HARD_DELETE, [[5]]);
  check('反证：直接 hardDelete 删掉被引用 3 次的实体（文件将 404）',
    (await refOf(5)) === null);
}

// 反证 B：用 release() 去删孤儿是无效的 —— 引用已 0 的行不会被返回
{
  await db.query("INSERT INTO entities (id, source, size, reference_count) VALUES (6, 'f', 600, 0)");
  const released = (await db.query(RELEASE, [[6]])).rows;
  check('反证：release 对引用为 0 的行返回空（所以不能拿它删孤儿）',
    released.length === 0, 'returned ' + released.length);
  check('反证：实体 6 没有被 release 删掉', (await refOf(6)) !== null);
}

// 反证 C：release 只会把仍被引用的行计数减掉，不删 —— 单独调它会破坏引用
{
  await db.query("INSERT INTO entities (id, source, size, reference_count) VALUES (4, 'd', 400, 2)");
  await db.query(RELEASE, [[4]]);
  const e4 = await refOf(4);
  check('反证：裸 release 把引用从 2 减到 1', Number(e4.reference_count) === 1,
    'reference_count=' + e4.reference_count);
  check('反证：裸 release 不删行（实体还在但引用被破坏）', e4 !== null);
}

await db.close();
console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
