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
const { consumeTotpStep, consumeTotpStepOnce } = await bundle('totpReplay', 'src/lib/totpReplay.ts');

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

// 首次使用（表里还没有行）的并发：这是三步写法会撞 23505 的路径。
// PGlite 只有一条连接、查询天然串行，所以这里真正钉住的是「不抛异常且只成功
// 一次」；跨连接的原子性由单条 `INSERT ... ON CONFLICT` 语句本身保证
// （见文件末尾的源码级断言）。
{
  await db.query(`DELETE FROM key_values WHERE key = $1`, ['totp_step:77']);
  const results = await Promise.all(
    Array.from({ length: 8 }, () => consumeTotpStep(sql, 77, COUNTER + 200)),
  );
  check('首次使用并发 8 次：不抛异常、只成功一次',
    results.filter(Boolean).length === 1, JSON.stringify(results));
}

// --- 脏行不能变成后门 ------------------------------------------------------
{
  // value 不是数字：既不能比较大小，也不该被覆盖放行
  await db.query(
    `INSERT INTO key_values (key, value, metadata, expire_at) VALUES ($1, 'not-a-number', NULL, now() + interval '1 hour')
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, expire_at = EXCLUDED.expire_at`,
    ['totp_step:88'],
  );
  check('value 非数字的脏行按「已用过」处理', (await consumeTotpStep(sql, 88, COUNTER + 300)) === false);
}
{
  // expire_at 为 NULL：没有过期时间不等于「可以覆盖」
  await db.query(
    `INSERT INTO key_values (key, value, metadata, expire_at) VALUES ($1, $2, NULL, NULL)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, expire_at = NULL`,
    ['totp_step:99', String(COUNTER + 400)],
  );
  check('expire_at 为 NULL 的同一时间片被拒', (await consumeTotpStep(sql, 99, COUNTER + 400)) === false);
  check('expire_at 为 NULL 但时间片更新时放行', (await consumeTotpStep(sql, 99, COUNTER + 401)) === true);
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
    && /consumeTotpStep\(this\.ctx\.sql, userId, s\)/.test(src));
  const replaySrc = readFileSync(path.join(ROOT, 'src/lib/totpReplay.ts'), 'utf8');
  // 只看代码，不看注释：注释里会提到旧的三步写法（NOT EXISTS / DELETE）作为背景。
  const replayCode = replaySrc
    .split('\n')
    .filter((line) => {
      const t = line.trim();
      return !(t.startsWith('*') || t.startsWith('//') || t.startsWith('/*'));
    })
    .join('\n');
  // 判定与写入必须是**同一条**语句。三步写法（DELETE 过期行 → UPDATE → INSERT …
  // WHERE NOT EXISTS）在首次使用时会让两个并发请求都看到「没有行」：
  // 一个插进去，另一个撞主键 23505 → 500 而不是 false。
  check('消费用单条 INSERT ... ON CONFLICT',
    replayCode.includes('ON CONFLICT (key) DO UPDATE') && replayCode.includes('RETURNING key'));
  check('不再有 NOT EXISTS 的「先查后插」', !replayCode.includes('WHERE NOT EXISTS'));
  check('不再有需要单独清理的过期行 DELETE', !replayCode.includes('DELETE FROM'));
  check('只有一条写语句（update/insert 合并后仅剩一次 sql(...) 调用）',
    (replayCode.match(/await sql\(/g) ?? []).length === 1,
    JSON.stringify(replayCode.match(/await sql\(/g)));
}

// --- 单请求内「一个码过两道闸」只落一次库 ---------------------------------
// 关 2FA + 改密码（站点开了 reauth_2fa）会用同一个码验两次。第一次消费把它
// 写进库，第二次必须被认成「本请求已验过的人」，而不是重放。
{
  const state = { step: null };
  let calls = 0;
  const consume = async () => {
    calls += 1;
    return true;
  };
  const first = await consumeTotpStepOnce(state, consume, COUNTER);
  const second = await consumeTotpStepOnce(state, consume, COUNTER);
  check('同一请求内同一个码两次都通过', first === true && second === true);
  check('但只落一次库', calls === 1, `calls=${calls}`);
  check('状态记的是这个时间片', state.step === COUNTER);
}
{
  // 不同的码在同一请求里仍然要各自落库（不是「本请求只消费一次」）
  const state = { step: null };
  let calls = 0;
  const consume = async () => {
    calls += 1;
    return true;
  };
  await consumeTotpStepOnce(state, consume, COUNTER);
  await consumeTotpStepOnce(state, consume, COUNTER + 1);
  check('同一请求里换一个码会重新落库', calls === 2, `calls=${calls}`);
}
{
  // 库拒绝（跨请求重放 / 更早的码）时必须如实返回 false，且不推进状态
  const state = { step: null };
  let calls = 0;
  const deny = async () => {
    calls += 1;
    return false;
  };
  const got = await consumeTotpStepOnce(state, deny, COUNTER);
  check('库拒绝时返回 false', got === false);
  check('被拒后状态不推进', state.step === null);
  const next = await consumeTotpStepOnce(state, async () => {
    calls += 1;
    return true;
  }, COUNTER + 1);
  check('被拒后下一个码照常落库', next === true && calls === 2, `calls=${calls}`);
}

// --- 源码级：UserService 用单请求闸门，而不是模块级缓存 ---------------------
{
  const src = readFileSync(path.join(ROOT, 'src/services/user.ts'), 'utf8');
  check('user.ts 用 consumeTotpStepOnce', src.includes('consumeTotpStepOnce('));
  check('闸门状态挂在实例上（每请求新建）', src.includes('this.totpStepState'));
  check('没有模块级可变状态（跨请求共享就等于不消费）', !/^let\s+totp\w*\s*[:=]/m.test(src));
}

console.log(`\n${pass} passed, ${fail} failed`);
assert.equal(fail, 0, `${fail} assertion(s) failed`);
