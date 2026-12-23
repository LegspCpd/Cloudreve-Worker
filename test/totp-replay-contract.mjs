// TOTP 验证码必须一次性：同一个码不能在一个有效期内用两次。
//
// `validateTotp` 按上游 `pquerna/otp` 的行为接受「当前 / 下一个 / 上一个」三个
// 30 秒窗口，于是同一个 6 位码最长约 90 秒都算「有效」。没有消费记录的话：
//   - 已经用过的码可以再登录一次（被截获的请求原样重放）；
//   - 同一个码可以既用来登录，又用来关掉 2FA。
// 这里验证 `lib/totpReplay.ts` 的消费语义（真 PGlite），以及 4 个校验点都接上了。
//
// 跑法：node test/totp-replay-contract.mjs
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { build } from 'esbuild';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const outDir = path.join(ROOT, 'node_modules', '.cache', 'totp-replay');
mkdirSync(outDir, { recursive: true });

let pass = 0;
let fail = 0;
function check(name, cond, detail) {
  if (cond) {
    pass += 1;
    console.log('ok   ' + name);
  } else {
    fail += 1;
    console.log('FAIL ' + name + (detail ? ` — ${detail}` : ''));
  }
}

/** 与 src/db/index.ts 一致的 Sql 接口（同 test/payment-grants.mjs）。 */
function makeSql(db) {
  const exec = (text, values) => db.query(text, values ?? []).then((r) => r.rows);
  const lazy = (text, values) => ({
    text,
    values,
    then: (onOk, onErr) => exec(text, values).then(onOk, onErr),
    catch: (onErr) => exec(text, values).catch(onErr),
    finally: (fn) => exec(text, values).finally(fn),
  });
  const sql = (first, ...rest) => {
    if (typeof first === 'string') {
      return lazy(first, Array.isArray(rest[0]) ? rest[0] : rest);
    }
    let text = '';
    const values = [];
    for (let i = 0; i < first.length; i += 1) {
      text += first[i];
      if (i < rest.length) {
        values.push(rest[i]);
        text += `$${values.length}`;
      }
    }
    return lazy(text, values);
  };
  sql.transaction = async (queries) => {
    await db.exec('BEGIN');
    const out = [];
    try {
      for (const q of queries) out.push(await q);
      await db.exec('COMMIT');
      return out;
    } catch (e) {
      await db.exec('ROLLBACK');
      throw e;
    }
  };
  return sql;
}

async function bundle(name, entry) {
  const outfile = path.join(outDir, `${name}.mjs`);
  await build({
    entryPoints: [path.join(ROOT, entry)],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    logLevel: 'silent',
  });
  return import(`file://${outfile}?t=${Date.now()}`);
}

const { totpCodeAt, verifyTotpStep, validateTotp, generateTotpSecret } = await bundle('totp', 'src/lib/totp.ts');
const { consumeTotpStep } = await bundle('totpReplay', 'src/lib/totpReplay.ts');

const db = new PGlite();
const sql = makeSql(db);
// key_values 由迁移 0018 建表；consumeTotpStep 内部也做幂等兜底。
await db.exec(`
  CREATE TABLE IF NOT EXISTS key_values (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    metadata TEXT,
    expire_at TIMESTAMPTZ
  )
`);

const SECRET = generateTotpSecret();
const T0 = 1_800_000_000; // 固定时间点：counter = 60_000_000
const COUNTER = Math.floor(T0 / 30);

// --- 命中时间片 ------------------------------------------------------------
const codeNow = await totpCodeAt(SECRET, T0);
check('verifyTotpStep 返回命中时间片', (await verifyTotpStep(codeNow, SECRET, T0)) === COUNTER);
check('validateTotp 仍然只是布尔封装', (await validateTotp(codeNow, SECRET, T0)) === true);
check('错误验证码不命中', (await verifyTotpStep('000000', SECRET, T0)) === null);

// --- 消费语义 --------------------------------------------------------------
check('首次使用通过', (await consumeTotpStep(sql, 7, COUNTER)) === true);
check('同一个码重放被拒', (await consumeTotpStep(sql, 7, COUNTER)) === false);
check('更早的时间片被拒', (await consumeTotpStep(sql, 7, COUNTER - 1)) === false);
check('下一个时间片放行', (await consumeTotpStep(sql, 7, COUNTER + 1)) === true);
check('已经过去的时间片再回来仍被拒', (await consumeTotpStep(sql, 7, COUNTER)) === false);

// 时间片 +1 的码（客户端时钟快一点）也能用，且用后同样失效
const codeNext = await totpCodeAt(SECRET, T0 + 30);
const stepNext = await verifyTotpStep(codeNext, SECRET, T0 + 30);
check('窗口内的下一个码可用', (await consumeTotpStep(sql, 8, stepNext)) === true);
check('同一个下一个码重放被拒', (await consumeTotpStep(sql, 8, stepNext)) === false);

// --- 不同用户互不影响 ------------------------------------------------------
check('另一个用户的时间片独立计数', (await consumeTotpStep(sql, 9, COUNTER)) === true);

// --- 并发重放只有一个赢 ----------------------------------------------------
{
  const results = await Promise.all(
    Array.from({ length: 5 }, () => consumeTotpStep(sql, 42, COUNTER + 100)),
  );
  check('并发 5 次同一时间片只成功一次', results.filter(Boolean).length === 1, JSON.stringify(results));
}

// --- 过期记录视同不存在 ----------------------------------------------------
{
  await consumeTotpStep(sql, 55, COUNTER);
  await db.query(`UPDATE key_values SET expire_at = now() - interval '1 minute' WHERE key = $1`, [
    'totp_step:55',
  ]);
  check('记录过期后旧时间片可以重新使用', (await consumeTotpStep(sql, 55, COUNTER - 5)) === true);
  check('过期清理后新时间片照常', (await consumeTotpStep(sql, 55, COUNTER + 1)) === true);
}

// --- 记录本身 --------------------------------------------------------------
{
  const rows = await db.query(`SELECT value, expire_at FROM key_values WHERE key = $1`, ['totp_step:7']);
  check('只留一行（不会按码累积）', rows.rows.length === 1);
  check('记录的是最新的时间片', Number(rows.rows[0].value) === COUNTER + 1);
  const ttlMs = new Date(rows.rows[0].expire_at).getTime() - Date.now();
  check('TTL 是 24 小时量级', ttlMs > 23 * 3600_000 && ttlMs < 25 * 3600_000, `${Math.round(ttlMs / 3600_000)}h`);
}

// --- 源码级：4 个校验点都走消费版 ------------------------------------------
{
  const src = readFileSync(path.join(ROOT, 'src/services/user.ts'), 'utf8');
  const consumeCalls = src.match(/await this\.consumeTotp\(/g) ?? [];
  check('user.ts 有 4 处消费调用（登录 / 二次验证 / 开启 / 关闭）', consumeCalls.length === 4, `${consumeCalls.length}`);
  check('user.ts 不再直接调用裸 validateTotp', !/validateTotp\(/.test(src));
  check('consumeTotp 里同时校验并消费', src.includes('await verifyTotpStep(code, secret)')
    && src.includes('await consumeTotpStep(this.ctx.sql, userId, step)'));
  const replaySrc = readFileSync(path.join(ROOT, 'src/lib/totpReplay.ts'), 'utf8');
  check('消费是「判定 + 写入」单条 SQL（UPDATE ... RETURNING / INSERT ... NOT EXISTS）',
    replaySrc.includes('RETURNING key') && replaySrc.includes('WHERE NOT EXISTS'));
}

console.log(`\n${pass} passed, ${fail} failed`);
assert.equal(fail, 0, `${fail} assertion(s) failed`);
