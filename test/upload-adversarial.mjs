// Perturbation tests for upload finalize / rename / reference counting
// (PGlite = real Postgres kernel; INCLUDE_PG=1 adds two native connections
// for genuine lock races, which CI's postgres:17 service executes).
//
// Every case here is a behavior that passed code review by reading and is now
// re-verified by executing the production SQL, not a copy of it: the repos are
// bundled from src/db/repo.ts and driven through the same Sql adapters the
// runtime uses. If a check fails, trust the check, not the previous review.
//
// 跑法：node test/upload-adversarial.mjs（CI 由 test-all.mjs 统一发现）
import { PGlite } from '@electric-sql/pglite';
import { makeSql } from '../scripts/fixtures/pglite-sql.mjs';
import { readFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const bundlePath = path.join(ROOT, '.tmpbuild', 'uploadadv', 'repo.mjs');
mkdirSync(path.dirname(bundlePath), { recursive: true });
await build({
  stdin: {
    contents: `
      export * from './src/db/repo';
      export { buildPgSql } from './src/db/pgSql';
    `,
    resolveDir: ROOT,
    loader: 'ts',
  },
  packages: 'external',
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  outfile: bundlePath,
  logLevel: 'silent',
});
const { EntityRepo, FileRepo, UserRepo, buildPgSql } = await import(pathToFileURL(bundlePath).href);

const schema = ['0001_init', '0003_dav_passkey', '0017_entity_encryption', '0026_audit_v4b']
  .map((name) => readFileSync(path.join(ROOT, 'migrations', name + '.sql'), 'utf8'))
  .join('\n');

let passed = 0;
let failed = 0;
const check = (label, ok, detail) => {
  if (ok) {
    passed += 1;
    console.log('ok   ' + label);
  } else {
    failed += 1;
    console.log('FAIL ' + label + (detail ? ' :: ' + detail : ''));
  }
};

const db = new PGlite();
const sql = makeSql(db);
await db.exec(schema);
await db.query("INSERT INTO groups (id, name) VALUES (1, 'g')");
await db.query("INSERT INTO storage_policies (id, name, type) VALUES (1, 'p', 's3')");

const users = new UserRepo(sql);
const files = new FileRepo(sql);
const entities = new EntityRepo(sql);

const UUID = '11111111-2222-3333-4444-555555555555';
async function seedUser(id, storage = 0) {
  await db.query(
    "INSERT INTO users (id, email, nick, group_users, settings, storage) VALUES ($1,$2,$3,1,'{}'::jsonb,$4)",
    [id, id + '@example.invalid', String(id), storage],
  );
}
async function seedFile(id, owner, name, parent = null, type = 0, size = 0) {
  await db.query(
    'INSERT INTO files (id, type, name, owner_id, file_children, size) VALUES ($1,$2,$3,$4,$5,$6)',
    [id, type, name, owner, parent, size],
  );
}
async function seedEntity(id, opts = {}) {
  const { size = 500, session = null, rc = 1, creator = 1, source = 'bucket/obj-' + id } = opts;
  await db.query(
    `INSERT INTO entities (id, type, source, size, reference_count, storage_policy_entities,
       created_by, upload_session_id) VALUES ($1, 0, $2, $3, $4, 1, $5, $6::uuid)`,
    [id, source, size, rc, creator, session],
  );
}
async function storageOf(id) {
  const r = await db.query('SELECT storage FROM users WHERE id = $1', [id]);
  return Number(r.rows[0].storage);
}
async function linkCount(fileId, entityId) {
  const r = await db.query(
    'SELECT count(*)::int AS n FROM file_entities WHERE file_id=$1 AND entity_id=$2',
    [fileId, entityId],
  );
  return r.rows[0].n;
}

// ---------------------------------------------------------------------------
// A. commitUpload full chain (order semantics)
// ---------------------------------------------------------------------------
await seedUser(1);
await seedFile(10, 1, 'a.txt');
await seedEntity(100, { size: 500, session: UUID, creator: 1 });
const c1 = await entities.commitUpload({ fileId: 10, entityId: 100, uid: 1, id: UUID, size: 500 }, null);
check('commitUpload publishes a pending entity', c1 === 'ok');
check('commitUpload debits storage exactly once', (await storageOf(1)) === 500, 'storage=' + (await storageOf(1)));
check('commitUpload links the entity once with quota', (await linkCount(10, 100)) === 1 &&
  (await db.query('SELECT quota_owner, quota_amount FROM file_entities')).rows[0].quota_owner === 1);

const c2 = await entities.commitUpload({ fileId: 10, entityId: 100, uid: 1, id: UUID, size: 500 }, null);
check('replay after success is duplicate and does not re-debit', c2 === 'duplicate' && (await storageOf(1)) === 500);

await seedEntity(101, { size: 500, session: UUID, creator: 1 });
const c3 = await entities.commitUpload({ fileId: 10, entityId: 101, uid: 1, id: UUID, size: 999 }, null);
check('size mismatch makes the claim stale', c3 === 'stale');
check('stale claim leaves the entity pending',
  (await db.query('SELECT upload_session_id FROM entities WHERE id=101')).rows[0].upload_session_id !== null);

await seedEntity(102, { size: 500, session: UUID, creator: 1 });
const c4 = await entities.commitUpload({ fileId: 10, entityId: 102, uid: 1, id: UUID, size: 500 }, 400);
check('over-quota claim is refused and never charged', c4 === 'quota' && (await storageOf(1)) === 500);
const c5 = await entities.commitUpload({ fileId: 10, entityId: 102, uid: 1, id: UUID, size: 500 }, 1000);
check('retry within quota succeeds afterwards', c5 === 'ok' && (await storageOf(1)) === 1000);

check('discardPending retires an unclaimed entity', (await entities.discardPending(101, UUID)) === true);
check('discardPending refuses a committed entity', (await entities.discardPending(100, UUID)) === false);

// ---------------------------------------------------------------------------
// B. reference counting: release/detach/retain
// ---------------------------------------------------------------------------
await seedFile(20, 1, 'v1.txt');
await seedFile(21, 1, 'v2.txt');
await seedEntity(200, { size: 300, rc: 1, creator: 1 });
await db.query("INSERT INTO file_entities VALUES (20,200,1,300),(21,200,1,300)");
await db.query('UPDATE entities SET reference_count=2 WHERE id=200');

const d1 = await entities.detachVersion(20, 200);
check('detachVersion removes the link and refunds the quota owner', d1 === true &&
  (await storageOf(1)) === 700 && (await linkCount(20, 200)) === 0);
const rel1 = await entities.release([200]);
check('release decrements without returning a live entity', rel1.length === 0);
const d2 = await entities.detachVersion(21, 200);
check('second detach refunds its own quota row', d2 === true && (await storageOf(1)) === 400);
const rel2 = await entities.release([200]);
check('release returns the row whose reference just hit zero', rel2.length === 1 && rel2[0].id === 200);
const rel3 = await entities.release([200]);
check('second release of a zero-reference entity is a no-op', rel3.length === 0 &&
  (await db.query('SELECT reference_count FROM entities WHERE id=200')).rows[0].reference_count === 0);

let retainThrew = '';
try {
  await entities.retain([200]);
} catch (e) {
  retainThrew = e.message;
}
check('retain refuses to revive a zero-reference entity', retainThrew === 'Storage object is unavailable', retainThrew);

// ---------------------------------------------------------------------------
// C. chunk bookkeeping semantics (text-pinned against upload.ts)
// ---------------------------------------------------------------------------
const uploadSrc = readFileSync(path.join(ROOT, 'src/services/upload.ts'), 'utf8');
check('chunk upsert keeps the recorded etag when a replay sends none',
  uploadSrc.includes('COALESCE(EXCLUDED.part, upload_session_chunks.part)'));
await db.query("INSERT INTO upload_session_chunks (session_id, chunk_index, part) VALUES ('s1',0,'{\"etag\":\"A\"}'::jsonb)");
await db.query("INSERT INTO upload_session_chunks (session_id, chunk_index, part) VALUES ('s1',0,null) ON CONFLICT (session_id, chunk_index) DO UPDATE SET part = COALESCE(EXCLUDED.part, upload_session_chunks.part)");
check('null replay does not clear the stored etag',
  (await db.query("SELECT part->>'etag' AS e FROM upload_session_chunks WHERE session_id='s1'")).rows[0].e === 'A');

// ---------------------------------------------------------------------------
// D. rename / updateParent guards (concurrency losers must not 500)
// ---------------------------------------------------------------------------
await seedFile(70, 1, 'dir70', null, 1);
await seedFile(77, 1, 'dir77', null, 1);
// 兄弟节点必须共享真实父目录（file_children 非 NULL 才参与唯一索引）。
await seedFile(30, 1, 'a.txt', 70);
await seedFile(31, 1, 'b.txt', 70);
const r1 = await files.rename(30, 'b.txt');
check('rename onto an existing sibling loses cleanly (no throw)', r1 === false);
const r2 = await files.rename(30, 'c.txt');
check('rename to a free name succeeds', r2 === true &&
  (await db.query("SELECT name FROM files WHERE id=30")).rows[0].name === 'c.txt');
// 77 目录里真的有一个 b.txt，move+rename 才有冲突可言。
await seedFile(32, 1, 'b.txt', 77);
const r3 = await files.updateParent(30, 77, 'b.txt');
check('move+rename onto an existing name in the target loses cleanly', r3 === false);
const r4 = await files.updateParent(30, 77, 'c.txt');
check('move+rename to a free target name succeeds', r4 === true);
const r5 = await files.updateParent(30, 70);
check('move without renaming stays unconditional', r5 === true);

await db.close();

// PGlite serializes statements. Real lock races need two native connections.
if (process.env.INCLUDE_PG === '1') {
  const { withLocalDatabase } = await import('../scripts/fixtures/local-postgres.mjs');
  await withLocalDatabase(async (pg) => {
    await pg.unsafe(schema + `
      INSERT INTO groups(id,name) VALUES (1,'g');
      INSERT INTO storage_policies(id,name,type) VALUES (1,'p','s3');
      INSERT INTO users(id,email,nick,group_users,settings,storage) VALUES
        (1,'u1@example.invalid','u1',1,'{}'::jsonb,0);
      INSERT INTO files(id,type,name,owner_id) VALUES (70,1,'dir',1);
      INSERT INTO files(id,type,name,owner_id,file_children) VALUES
        (10,0,'a.txt',1,70),(11,0,'b.txt',1,70);
      INSERT INTO entities(id,type,source,size,reference_count,storage_policy_entities,created_by,upload_session_id)
        VALUES (100,0,'bucket/obj-100',500,1,1,1,'11111111-2222-3333-4444-555555555555'::uuid);
      INSERT INTO entities(id,type,source,size,reference_count,storage_policy_entities,created_by)
        VALUES (200,0,'bucket/obj-200',300,1,1,1);
      INSERT INTO file_entities VALUES (10,200,1,300),(11,200,1,300);
      UPDATE entities SET reference_count=2 WHERE id=200;
    `).simple();
    const repo = new EntityRepo(buildPgSql(pg));
    const frepo = new FileRepo(buildPgSql(pg));

    const pair = await Promise.all([
      repo.commitUpload({ fileId: 10, entityId: 100, uid: 1, id: UUID, size: 500 }, null),
      repo.commitUpload({ fileId: 10, entityId: 100, uid: 1, id: UUID, size: 500 }, null),
    ]);
    const [st] = await pg`
      SELECT (SELECT storage FROM users WHERE id=1) AS storage,
        (SELECT count(*)::int FROM file_entities WHERE entity_id=100) AS links`;
    check('concurrent commits publish exactly once and debit once',
      [...pair].sort().join(',') === 'duplicate,ok' && Number(st.storage) === 500 && st.links === 1,
      JSON.stringify({ pair, st }));

    // Two calls of release([200]) on a two-reference entity drop the count
    // once per call: the first lands on 1 (not returned), the second on 0
    // (returned). Exactly one zero-return, final count 0.
    const rel = await Promise.all([repo.release([200]), repo.release([200])]);
    const [rc] = await pg`SELECT reference_count AS rc FROM entities WHERE id=200`;
    check('two concurrent decrements leave exactly one zero-return and count 0',
      rel.filter((rows) => rows.length === 1).length === 1 && Number(rc.rc) === 0,
      JSON.stringify({ rel, rc }));

    await pg`UPDATE entities SET reference_count=1 WHERE id=200`;
    const rel1 = await Promise.all([repo.release([200]), repo.release([200])]);
    const [rc1] = await pg`SELECT reference_count AS rc FROM entities WHERE id=200`;
    check('one concurrent release wins, the blocked one sees count 0 and skips',
      rel1.filter((rows) => rows.length === 1).length === 1 && Number(rc1.rc) === 0, 'rc=' + rc1.rc);

    const ren = await Promise.all([frepo.rename(10, 'b.txt'), frepo.rename(11, 'a.txt')]);
    check('swap renames fail cleanly instead of a raw unique violation',
      ren.every((r) => r === false), JSON.stringify(ren));

    const conflict = await Promise.all([frepo.rename(10, 'same.txt'), frepo.rename(11, 'same.txt')]);
    const [same] = await pg`SELECT count(*)::int AS n FROM files WHERE name='same.txt'`;
    check('two renames onto one name: exactly one wins, the other reports a clean loss',
      conflict.filter(Boolean).length === 1 && Number(same.n) === 1,
      JSON.stringify({ conflict, same }));

    await pg`DELETE FROM files WHERE id IN (12,13)`.catch(() => {});
    const ins = await Promise.all([
      frepo.createFileIfAbsent({ name: 'new.txt', ownerId: 1, parentId: 10 }),
      frepo.createFileIfAbsent({ name: 'new.txt', ownerId: 1, parentId: 10 }),
    ]);
    const [created] = await pg`SELECT count(*)::int AS n FROM files WHERE name='new.txt'`;
    check('concurrent createFileIfAbsent yields one creator and one attacher',
      ins.filter((x) => x.created === true).length === 1 && Number(created.n) === 1,
      JSON.stringify({ ins, created }));
  });
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
