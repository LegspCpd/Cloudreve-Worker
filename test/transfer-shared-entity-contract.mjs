// 策略间转移（transferPolicy）的共享实体安全契约（PGlite = 真 Postgres）。
// 背景：复制/转存只增加 file_entities 引用与 reference_count，不复制物理对象。
// 转移时若原地改共享实体的 source 再删旧对象，其它引用者的策略列仍指向
// 旧策略、对象却已在新位置且旧位置被删 —— 它们下载必然 404。
// 所以共享实体必须先脱钩成独立实体（reference_count = 1）再搬。
// 跑法：npm run test:transfer-shared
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

// The service must not detach a shared version or remove the original object
// until storage and the guarded SQL publication have both succeeded.
// test/transfer-storage.mjs also executes the complete path against PostgreSQL.
{
  const src = readFileSync(path.join(ROOT, 'src/services/fs.ts'), 'utf8');
  const fn = src.slice(src.indexOf('private async transferOne('), src.indexOf('async delete(uris'));
  const put = fn.indexOf('await newDriver.put(');
  const verify = fn.indexOf('await newDriver.meta(');
  const commit = fn.indexOf('await this.ctx.entities.commitTransfer(');
  const remove = fn.indexOf('await oldDriver.delete(');
  check('目标落盘后再确认大小', put > 0 && verify > put);
  check('校验后才提交新实体或转移独占实体', commit > verify);
  check('不提前修改引用', !/entities\.(create|release|unlinkFile)\(/.test(fn.slice(0, commit)));
  check('只有独占转移成功才删除原对象', remove > commit &&
    /if \(result === 'moved'\) \{\s*await oldDriver\.delete/.test(fn));
}

const db = new PGlite();
await db.exec(`
  CREATE TABLE entities (
    id SERIAL PRIMARY KEY, source TEXT NOT NULL, size BIGINT DEFAULT 0,
    reference_count INTEGER NOT NULL DEFAULT 0, storage_policy_entities INTEGER,
    enc_meta TEXT
  );
  CREATE TABLE file_entities (file_id INTEGER, entity_id INTEGER);
`);

const REL = `UPDATE entities SET reference_count = GREATEST(0, reference_count - c.n)
  FROM (SELECT u AS eid, count(*)::int AS n FROM unnest($1::int[]) AS u GROUP BY u) c
  WHERE entities.id = c.eid AND entities.reference_count > 0 RETURNING entities.*`;
const refOf = async (id) => {
  const r = await db.query('SELECT reference_count, source FROM entities WHERE id = $1', [id]);
  return r.rows[0] ?? null;
};

// 2) 场景：实体被 2 个文件共享（复制出来的副本）
const seed = await db.query("INSERT INTO entities (source, size, reference_count, storage_policy_entities) VALUES ('old/key', 1000, 2, 10) RETURNING id");
const sharedId = seed.rows[0].id;
await db.query('INSERT INTO file_entities (file_id, entity_id) VALUES (100,$1),(101,$1)', [sharedId]);
{
  const e = await refOf(sharedId);
  check('前提：实体被 2 个文件共享', Number(e.reference_count) === 2);
}

// 3) 正确的转移流程：先脱钩，再搬
{
  // 创建独占实体（指向旧对象），当前文件 100 改用新实体
  const ins = await db.query(
    "INSERT INTO entities (source, size, reference_count, storage_policy_entities) VALUES ('old/key', 1000, 1, 10) RETURNING id");
  const splitId = ins.rows[0].id;
  await db.query('DELETE FROM file_entities WHERE file_id = 100 AND entity_id = $1', [sharedId]);
  await db.query('INSERT INTO file_entities (file_id, entity_id) VALUES (100, $1)', [splitId]);
  await db.query(REL, [[sharedId]]);
  check('脱钩后新实体计数=1', Number((await refOf(splitId)).reference_count) === 1);
  check('共享实体计数减为 1（仍有另一个文件用）', Number((await refOf(sharedId)).reference_count) === 1);

  // 搬迁：只改新实体的 source
  await db.query("UPDATE entities SET source = 'new/key', storage_policy_entities = 20 WHERE id = $1", [splitId]);
  check('新实体已迁到新策略', (await refOf(splitId)).source === 'new/key');
  check('另一个文件的实体仍在旧位置（未受影响）', (await refOf(sharedId)).source === 'old/key');
}

// 4) 反证：不脱钩直接搬会毁掉另一个引用者
{
  const s2 = await db.query("INSERT INTO entities (source, size, reference_count, storage_policy_entities) VALUES ('shared/key', 500, 3, 10) RETURNING id");
  const shared2 = s2.rows[0].id;
  await db.query('INSERT INTO file_entities (file_id, entity_id) VALUES (200,$1),(201,$1),(202,$1)', [shared2]);
  // 直接改共享实体（错误做法）
  await db.query("UPDATE entities SET source = 'moved/key', storage_policy_entities = 20 WHERE id = $1", [shared2]);
  const e = await refOf(shared2);
  check('反证：不脱钩时 3 个引用者的实体都被搬走', e.source === 'moved/key');
  check('反证：旧位置对象已无人指向（若已删除则数据丢失）', e.source !== 'shared/key');
}

await db.close();
console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
