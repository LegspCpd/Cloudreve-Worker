// 付费分享的积分转账：扣付款人、加收款人必须在一条语句里完成。
//
// 真跑在 PGlite（WASM 真 Postgres）上，不是文本断言 —— 这条 SQL 涉及钱，
// 语法/CTE 语义错了就是「扣了钱没发货」。SQL 从 src/db/creditTransfer.ts
// 打包出来，保证测的就是线上跑的那一份。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { build } from 'esbuild';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const outDir = path.join(ROOT, 'node_modules', '.cache', 'credit-transfer');
mkdirSync(outDir, { recursive: true });
const bundle = path.join(outDir, 'sql.mjs');
await build({
  entryPoints: [path.join(ROOT, 'src/db/creditTransfer.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  outfile: bundle,
  logLevel: 'silent',
});
const { CREDIT_TRANSFER_SQL } = await import(`file://${bundle}`);

let pass = 0;
let fail = 0;
function check(name, cond, detail) {
  if (cond) {
    pass += 1;
    console.log(`ok   ${name}`);
  } else {
    fail += 1;
    console.log(`FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const db = new PGlite();
await db.exec(`
  CREATE TABLE users (
    id integer PRIMARY KEY,
    settings jsonb,
    updated_at timestamptz NOT NULL DEFAULT now()
  );
`);
const run = async (sql, params) => (await db.query(sql, params ?? [])).rows;
const creditOf = async (id) =>
  (await run(`SELECT settings->>'credit' AS c FROM users WHERE id = $1`, [id]))[0]?.c;

// —— 场景 1：正常转账 ——
await db.exec(
  `INSERT INTO users (id, settings) VALUES
     (1, '{"credit": 100}'::jsonb),
     (2, '{"credit": 5}'::jsonb)`,
);
let r = (await run(CREDIT_TRANSFER_SQL, [1, 2, 30]))[0];
check('T1 正常转账 charged=1 payee=1', Number(r.charged) === 1 && Number(r.payee) === 1, JSON.stringify(r));
check('T2 付款人扣 30', (await creditOf(1)) === '70', await creditOf(1));
check('T3 收款人加 30', (await creditOf(2)) === '35', await creditOf(2));

// —— 场景 2：余额不足，两边都不许动 ——
r = (await run(CREDIT_TRANSFER_SQL, [1, 2, 1000]))[0];
check('T4 余额不足 charged=0', Number(r.charged) === 0, JSON.stringify(r));
check('T5 余额不足不扣款', (await creditOf(1)) === '70', await creditOf(1));
check('T6 余额不足不入账', (await creditOf(2)) === '35', await creditOf(2));

// —— 场景 3：收款人不存在 ——
r = (await run(CREDIT_TRANSFER_SQL, [1, 999, 10]))[0];
check('T7 收方不存在 charged=1 payee=0', Number(r.charged) === 1 && Number(r.payee) === 0, JSON.stringify(r));
check('T8 该情况下付款人已扣，由调用方回滚', (await creditOf(1)) === '60', await creditOf(1));

// —— 场景 4：settings 为 null 也能入账 ——
await db.exec(`INSERT INTO users (id, settings) VALUES (3, NULL)`);
await run(CREDIT_TRANSFER_SQL, [1, 3, 10]);
check('T9 settings 为 null 时按 0 起算', (await creditOf(3)) === '10', await creditOf(3));

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
