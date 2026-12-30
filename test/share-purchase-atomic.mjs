// 付费分享购买的原子性契约（PGlite = 真 Postgres 内核）。
// 本地 PostgreSQL 用两个独立连接检查竞争写入。设置 INCLUDE_PG=1 REQUIRE_PG=1 启用。
// 跑法：node test/share-purchase-atomic.mjs
import { PGlite } from '@electric-sql/pglite';
import { makeSql } from '../scripts/fixtures/pglite-sql.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ⚠️ 必须在这里**自己构建**被测模块，不能依赖仓库里预置的 bundle。
//
// CI 的执行方式是 `for f in test/*.mjs; do node "$f"; done` —— 它不会先跑
// `scripts/build-share-purchase-sql.mjs`，所以任何依赖「外部预构建产物」的
// 测试在 CI 上必然 ERR_MODULE_NOT_FOUND。这里用与其它契约测试相同的做法：
// esbuild 打到临时目录、导入、用完删掉。
const buildDir = path.join(ROOT, '.tmpbuild', 'sharepurchase');
mkdirSync(buildDir, { recursive: true });
const bundlePath = path.join(buildDir, 'sharePurchase.mjs');
await build({
  stdin: { resolveDir: ROOT, contents: `
    export { SHARE_PURCHASE_SQL } from './src/db/sharePurchase';
    export { ShareRepo } from './src/db/repo';
    export { buildPgSql } from './src/db/pgSql';
  ` },
  packages: 'external',
  loader: { '.sql': 'text' },
  alias: { 'cloudflare:sockets': './src/esa/socket-stub.ts' },
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  outfile: bundlePath,
  logLevel: 'silent',
});
const { SHARE_PURCHASE_SQL, ShareRepo, buildPgSql } = await import(pathToFileURL(bundlePath).href);

const schema = ['0001_init', '0007_paid_share'].map(name =>
  readFileSync(path.join(ROOT, 'migrations', name + '.sql'), 'utf8')).join('\n');
const db = new PGlite();
const repo = new ShareRepo(makeSql(db));
await db.exec(schema + `
  INSERT INTO groups(id,name) VALUES (1,'group');
`);

function addUser(id, credit) {
  return db.query(
    'INSERT INTO users (id, settings, email, nick, group_users) VALUES ($1, $2::jsonb, $3, $4, 1)',
    [id, JSON.stringify({ credit }), id + '@example.invalid', String(id)],
  );
}
async function creditOf(id) {
  const r = await db.query('SELECT settings FROM users WHERE id = $1', [id]);
  return Number(r.rows[0] && r.rows[0].settings ? r.rows[0].settings.credit : 0);
}
async function run(shareId, buyer, seller, amount) {
  const r = await db.query(SHARE_PURCHASE_SQL, [shareId, buyer, seller, amount]);
  return r.rows[0];
}
async function purchasesOf(shareId, userId) {
  const r = await db.query(
    'SELECT count(*)::int AS c FROM share_purchases WHERE share_id = $1 AND user_id = $2',
    [shareId, userId],
  );
  return Number(r.rows[0].c);
}

let passed = 0; let failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
}

// 1) 正常购买：扣买方、加卖方、落一条记录
await addUser(100, 500);
await addUser(200, 10);
await db.exec(`
  INSERT INTO files(id,type,name,owner_id) VALUES (1,0,'test',200);
  INSERT INTO shares(id,user_shares,score,file_shares) VALUES (1,200,100,1),(2,200,100,1),(3,null,100,1);
`);
{
  const r = await run(1, 100, 200, 100);
  check('正常购买 charged=1 payee=1 purchased=1',
    Number(r.charged) === 1 && Number(r.payee) === 1 && Number(r.purchased) === 1,
    JSON.stringify(r));
  check('买方余额 500-100=400', (await creditOf(100)) === 400);
  check('卖方余额 10+100=110', (await creditOf(200)) === 110);
  check('落了一条购买记录', (await purchasesOf(1, 100)) === 1);
}

// 2) 重复购买：幂等，不再扣钱
{
  const before = await creditOf(100);
  const r = await run(1, 100, 200, 100);
  check('重复购买什么都不动 charged=0 payee=0 purchased=0',
    Number(r.charged) === 0 && Number(r.payee) === 0 && Number(r.purchased) === 0,
    JSON.stringify(r));
  check('重复购买不重复扣款', (await creditOf(100)) === before);
  check('购买记录仍只有一条', (await purchasesOf(1, 100)) === 1);
}

// 3) 余额不足：一分不扣、不给卖方、不落记录（无脏状态）
await addUser(300, 50);
{
  const r = await run(2, 300, 200, 100);
  check('余额不足 charged=0', Number(r.charged) === 0, JSON.stringify(r));
  check('余额不足不落购买记录', (await purchasesOf(2, 300)) === 0);
  check('余额不足买方余额不变', (await creditOf(300)) === 50);
  const sellerBefore = await creditOf(200);
  check('余额不足卖方余额不变', sellerBefore === 110);
}

// 4) 卖方不存在：整体不生效，买方不被扣、不留记录
await addUser(400, 500);
{
  const r = await run(3, 400, 9999, 100);
  // 卖方不存在时整条语句都不生效：charged 也必须是 0，否则钱被扣了没人收。
  check('卖方不存在 charged=0 payee=0 purchased=0',
    Number(r.charged) === 0 && Number(r.payee) === 0 && Number(r.purchased) === 0,
    JSON.stringify(r));
  check('卖方不存在不留购买记录（关键：否则可免费拿文件）',
    (await purchasesOf(3, 400)) === 0);
  check('卖方不存在时买方余额不减少（不能白扣钱）',
    (await creditOf(400)) === 500, String(await creditOf(400)));
}

// 5) 并发：同一用户对同一分享同时发起两次，只应扣一次
await addUser(500, 1000);
await addUser(600, 0);
await db.exec(`
  INSERT INTO files(id,type,name,owner_id) VALUES (2,0,'second',600);
  INSERT INTO shares(id,user_shares,score,file_shares) VALUES (4,600,300,2);
`);
{
  const [a, b] = await Promise.all([run(4, 500, 600, 300), run(4, 500, 600, 300)]);
  const totalCharged = Number(a.charged) + Number(b.charged);
  check('并发购买只扣一次', totalCharged <= 1, 'charged=' + totalCharged);
  check('并发购买后余额正确', (await creditOf(500)) === 700, String(await creditOf(500)));
  check('并发购买只一条记录', (await purchasesOf(4, 500)) === 1);
}

for (const [id, change] of [
  [5, 'score=120'], [6, 'user_shares=600'], [7, 'deleted_at=now()'],
  [8, "expires=now()-interval '1 minute'"], [9, 'remain_downloads=0'], [10, 'file_shares=null'],
]) {
  await db.exec(`UPDATE users SET settings='{"credit":400}' WHERE id=100`);
  await db.exec(`INSERT INTO shares(id,user_shares,score,file_shares) VALUES (${id},200,100,1);
    UPDATE shares SET ${change} WHERE id=${id}`);
  const before = [await creditOf(100), await creditOf(200)];
  const result = await repo.deductForSharePurchase(id, 100, 200, 100);
  check(`changed offer (${change}) leaves balances and purchases alone`,
    result === 'stale' &&
    await purchasesOf(id, 100) === 0 && await creditOf(100) === before[0] && await creditOf(200) === before[1]);
}
await db.exec(`UPDATE users SET settings='{"credit":0}' WHERE id=100`);
check('an existing purchase stays idempotent with insufficient remaining credit',
  await repo.deductForSharePurchase(1, 300, 200, 100) === 'insufficient' &&
  await repo.deductForSharePurchase(1, 100, 200, 100) === 'already');
const sellerBalance = await creditOf(200);
await db.exec(`ALTER TABLE users ADD CONSTRAINT reject_credit
  CHECK (id <> 200 OR (settings->>'credit')::int <= ${sellerBalance})`);
await assert.rejects(repo.deductForSharePurchase(1, 400, 200, 100), /reject_credit/);
await db.exec('ALTER TABLE users DROP CONSTRAINT reject_credit');
check('a rejected credit rolls back the debit and receipt',
  await creditOf(200) === sellerBalance && await creditOf(400) === 500 && await purchasesOf(1, 400) === 0);
await db.exec(`UPDATE users SET deleted_at=now() WHERE id=200`);
const missing = await repo.deductForSharePurchase(1, 400, 200, 100);
check('soft-deleted seller is not credited', missing === 'payee_missing' &&
  await creditOf(400) === 500 && await purchasesOf(1, 400) === 0);
await db.close();

// PGlite runs requests on a single connection. Use two independent statements
// on PostgreSQL, and release the row lock only once both have started.
if (process.env.INCLUDE_PG === '1') {
  const { withLocalDatabase } = await import('../scripts/fixtures/local-postgres.mjs');
  await withLocalDatabase(async pg => {
    await pg.unsafe(schema + `
      INSERT INTO groups(id,name) VALUES (1,'group');
      INSERT INTO users(id,email,nick,group_users,settings) VALUES
        (1,'one@example.invalid','one',1,'{"credit":90}'),
        (2,'two@example.invalid','two',1,'{"credit":0}');
      INSERT INTO files(id,type,name,owner_id) VALUES (1,0,'test',2);
      INSERT INTO shares(id,user_shares,score,file_shares) VALUES (1,2,60,1),(2,2,60,1);
    `).simple();
    async function waitForWriters(tx, count) {
      for (let i = 0; i < 200; i++) {
        await tx`SELECT pg_stat_clear_snapshot()`;
        const [row] = await tx`
          SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database()
          AND wait_event_type='Lock' AND state='active'
        `;
        if (row.n === count) return;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      throw Error(`expected ${count} blocked writer(s)`);
    }
    const buy = id => pg.unsafe(SHARE_PURCHASE_SQL, [id, 1, 2, 60]);
    let pair;
    await pg.begin(async tx => {
      await tx`SELECT id FROM users WHERE id=1 FOR UPDATE`;
      pair = Promise.all([buy(1), buy(2)]);
      await waitForWriters(tx, 2);
    });
    const rows = (await pair).flat();
    const [state] = await pg`
      SELECT (SELECT count(*)::int FROM share_purchases) AS receipts,
        (SELECT sum(amount)::int FROM share_purchases) AS total,
        (SELECT (settings->>'credit')::int FROM users WHERE id=1) AS buyer,
        (SELECT (settings->>'credit')::int FROM users WHERE id=2) AS seller
    `;
    check('concurrent purchases have one receipt per successful debit and credit',
      rows.every(r => r.charged === r.purchased && r.payee === r.charged) &&
      state.receipts === 1 && state.total === 60 && state.buyer === 30 && state.seller === 60, JSON.stringify(state));

    await pg`TRUNCATE share_purchases`;
    await pg`UPDATE users SET settings='{"credit":90}'`;
    const pgRepo = new ShareRepo(buildPgSql(pg));
    const duplicate = await Promise.all([1, 1].map(id => pgRepo.deductForSharePurchase(id, 1, 2, 60)));
    check('duplicate purchases return one success and one idempotent result',
      duplicate.sort().join(',') === 'already,ok' && (await pg`SELECT id FROM share_purchases`).length === 1);

    await pg`TRUNCATE share_purchases`;
    await pg`UPDATE users SET settings='{"credit":90}' WHERE id=1`;
    let pending;
    await pg.begin(async tx => {
      await tx`DELETE FROM files WHERE owner_id=2`;
      await tx`DELETE FROM users WHERE id=2`;
      pending = buy(1).execute();
      await waitForWriters(tx, 1);
    });
    const [r] = await pending;
    check('seller removal while waiting cannot leave a debit or receipt',
      r.charged === 0 && r.purchased === 0 && r.payee === 0, JSON.stringify(r));
    check('the buyer keeps the full balance and no receipt on removal',
      (await pg`SELECT settings FROM users WHERE id=1`)[0].settings.credit === 90 &&
      (await pg`SELECT id FROM share_purchases`).length === 0);
  });
}
rmSync(buildDir, { recursive: true, force: true });
console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
