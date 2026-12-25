// 恒定时间比较不能因为长度不同就提前返回。
//
// 原实现 `if (a.length !== b.length) return false;` 少做一整轮比较 —— 同一个
// 响应里这就是可测的信号，能二分出被比较值的长度（分享密码 / 口令的长度本身
// 就是信息）。现在长度差异折进 diff，循环走 max(len)，只有内容与长度都相同
// 才返回 true。
//
// 跑法：node test/timing-safe-contract.mjs
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, readFileSync } from 'node:fs';
import { build } from 'esbuild';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const outDir = path.join(ROOT, 'node_modules', '.cache', 'timing-safe');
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

const { timingSafeEqual } = await bundle('crypto', 'src/lib/crypto.ts');

/** 统计一次比较里 charCodeAt 被调用多少次（等价于逐位比较了几位）。 */
function countCharReads(fn) {
  const original = String.prototype.charCodeAt;
  let calls = 0;
  String.prototype.charCodeAt = function (index) {
    calls += 1;
    return original.call(this, index);
  };
  try {
    const result = fn();
    return { result, calls };
  } finally {
    String.prototype.charCodeAt = original;
  }
}

// --- 语义：只有完全相同才算命中 -------------------------------------------
check('相同字符串 → true', timingSafeEqual('correct horse', 'correct horse') === true);
check('等长但不同 → false', timingSafeEqual('abcdef', 'abcdeg') === false);
check('长度不同 → false', timingSafeEqual('abcdef', 'abc') === false);
check('前缀相同、长度不同 → false', timingSafeEqual('secret', 'secretsecret') === false);
check('空 vs 空 → true', timingSafeEqual('', '') === true);
check('空 vs 非空 → false', timingSafeEqual('', 'a') === false);
check('单字符差异 → false', timingSafeEqual('a', 'b') === false);
check('非 ASCII（中文）相同 → true', timingSafeEqual('口令密码', '口令密码') === true);
check('非 ASCII 差一个字 → false', timingSafeEqual('口令密码', '口令密玛') === false);
check('代理对（emoji）相同 → true', timingSafeEqual('🔐🔑', '🔐🔑') === true);
check('代理对 vs 半个代理对 → false', timingSafeEqual('🔐', '\ud83d') === false);
check('NUL 字符参与比较', timingSafeEqual('a\u0000b', 'a\u0000c') === false);

// --- 长值：全文参与比较，不是只比前缀 -------------------------------------
{
  const long = 'k'.repeat(4096);
  check('4096 字节相同 → true', timingSafeEqual(long, long) === true);
  check('4096 字节末位不同 → false', timingSafeEqual(long, 'k'.repeat(4095) + 'j') === false);
  check('4096 vs 4095 → false', timingSafeEqual(long, 'k'.repeat(4095)) === false);
  const mid = 'k'.repeat(2048) + 'x' + 'k'.repeat(2047);
  check('4096 字节中段不同 → false', timingSafeEqual(long, mid) === false);
}

// --- 关键：长度不同也必须逐位走完全程（不提前返回） -----------------------
{
  const { result, calls } = countCharReads(() => timingSafeEqual('abcdef', 'ab'));
  check('长度不同时结果为 false', result === false);
  check('长度不同仍逐位比较（每轮两侧各取一次，共 2×max(len)）', calls === 12, `calls=${calls}`);

  const shortVsLong = countCharReads(() => timingSafeEqual('ab', 'abcdef'));
  check('短的在前同样走 2×max(len) 次', shortVsLong.calls === 12, `calls=${shortVsLong.calls}`);

  const sameLength = countCharReads(() => timingSafeEqual('abcd', 'abce'));
  check('等长不同走 2×max(len) 次', sameLength.calls === 8, `calls=${sameLength.calls}`);

  const equal = countCharReads(() => timingSafeEqual('abcd', 'abcd'));
  check('完全相等同样走 2×max(len) 次（无短路）', equal.result === true && equal.calls === 8,
    `calls=${equal.calls}`);

  // 读次数只应随「输入更长的那一侧」增长：攻击者能控制的只有自己的输入
  const huge = countCharReads(() => timingSafeEqual('k'.repeat(1000), 'k'));
  check('1000 字符输入读取 2000 次（上限由调用方输入决定）', huge.calls === 2000, `calls=${huge.calls}`);
}

// --- 源码级：实现只有一份，且不再有长度短路 -------------------------------
{
  const cryptoSrc = readFileSync(path.join(ROOT, 'src/lib/crypto.ts'), 'utf8');
  const fnAt = cryptoSrc.indexOf('export function timingSafeEqual');
  const body = cryptoSrc.slice(fnAt, cryptoSrc.indexOf('\n}', fnAt) + 2);
  check('crypto.ts 的 timingSafeEqual 不再长度短路', !/length\s*!==\s*b\.length\)\s*return false/.test(body), body);
  check('crypto.ts 的 timingSafeEqual 用 max(len) 做循环上限', body.includes('a.length > b.length ? a.length : b.length'));
  check('长度差异折进 diff', body.includes('a.length ^ b.length'));

  const signSrc = readFileSync(path.join(ROOT, 'src/lib/sign.ts'), 'utf8');
  check('sign.ts 不再自带第二份恒时比较', !signSrc.includes('timingSafeEqualStr'));
  check('sign.ts 复用 lib/crypto 的实现', /import \{[^}]*timingSafeEqual[^}]*\} from '\.\/crypto'/.test(signSrc));
}

console.log(`\n${pass} passed, ${fail} failed`);
assert.equal(fail, 0, `${fail} assertion(s) failed`);
