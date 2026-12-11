// 付费分享购买的原子性契约（PGlite = 真 Postgres 内核）。
// 覆盖 deductForSharePurchase 的四种结局，并证明「记了购买却没扣钱」的
// 中间态不可能存在。
// 跑法：node test/share-purchase-atomic.mjs
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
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
  entryPoints: [path.join(ROOT, 'src/db/sharePurchase.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  outfile: bundlePath,
  logLevel: 'silent',
});
const { SHARE_PURCHASE_SQL } = await import(pathToFileURL(bundlePath).href);

const db = new PGlite();
await db.exec(`
  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    settings JSONB,
    updated_at TIMESTAMPTZ DEFAULT now()
  );
  CREATE TABLE share_purchases (
    id SERIAL PRIMARY KEY,
    share_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    amount INTEGER NOT NULL,
    UNIQUE (share_id, user_id)
  );
`);

function addUser(id, credit) {
  return db.query(
    'INSERT INTO users (id, settings) VALUES ($1, $2::jsonb)',
    [id, JSON.stringify({ credit })],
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
{
  const [a, b] = await Promise.all([run(4, 500, 600, 300), run(4, 500, 600, 300)]);
  const totalCharged = Number(a.charged) + Number(b.charged);
  check('并发购买只扣一次', totalCharged <= 1, 'charged=' + totalCharged);
  check('并发购买后余额正确', (await creditOf(500)) === 700, String(await creditOf(500)));
  check('并发购买只一条记录', (await purchasesOf(4, 500)) === 1);
}

await db.close();
rmSync(buildDir, { recursive: true, force: true });
console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
