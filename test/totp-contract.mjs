// TOTP（RFC 6238）契约：与上游 pquerna/otp 对齐 + 脏密钥不炸。
//
// 关键修复：base32Decode 对「解不出字节」的输入（''/'====='/'   '）必须返回
// null 而不是空 Uint8Array —— 空数组进 crypto.subtle.importKey 会抛
// 'Zero-length key is not supported'，让 validateTotp 抛 500 而不是 false。
// 而 validateTotp 有 4 处直接吃数据库里的 two_factor_secret，脏值会把用户
// 永久锁在登录页。
//
// 跑法：npm run test:totp
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { mkdirSync, rmSync } from 'node:fs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dir = path.join(ROOT, '.tmpbuild', 'totp');
mkdirSync(dir, { recursive: true });
const out = path.join(dir, 'totp.mjs');
await build({
  entryPoints: [path.join(ROOT, 'src/lib/totp.ts')],
  bundle: true, format: 'esm', platform: 'node', target: 'node20',
  outfile: out, logLevel: 'silent',
});
const t = await import(pathToFileURL(out).href);

let passed = 0; let failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
}

// 1) RFC 6238 附录 B 测试向量（secret = ASCII '12345678901234567890'）
const secret = t.base32Encode(new TextEncoder().encode('12345678901234567890'));
check('base32 编码与 RFC 一致', secret === 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', secret);
for (const [ts, want] of [[59, '287082'], [1111111109, '081804'], [1234567890, '005924']]) {
  const got = await t.totpCodeAt(secret, ts);
  check('RFC 向量 T=' + ts, got === want, 'got ' + got);
}

// 2) 校验语义
check('正确码通过', await t.validateTotp('081804', secret, 1111111109));
check('错误码被拒', (await t.validateTotp('000000', secret, 1111111109)) === false);
check('长度 5 被拒', (await t.validateTotp('12345', secret, 1111111109)) === false);
check('长度 7 被拒', (await t.validateTotp('1234567', secret, 1111111109)) === false);
check('前后空白被 trim 后仍可校验', await t.validateTotp('  081804  ', secret, 1111111109));

// 3) ±1 窗口（SKEW=1）：当前 / 下一 / 上一
{
  const now = 1111111109;
  const cur = await t.totpCodeAt(secret, now);
  const nxt = await t.totpCodeAt(secret, now + 30);
  const prv = await t.totpCodeAt(secret, now - 30);
  check('当前窗口通过', await t.validateTotp(cur, secret, now));
  check('下一窗口通过', await t.validateTotp(nxt, secret, now));
  check('上一窗口通过', await t.validateTotp(prv, secret, now));
  const far = await t.totpCodeAt(secret, now + 120);
  check('窗口外（+120s）被拒', (await t.validateTotp(far, secret, now)) === false);
}

// 4) 脏密钥必须返回 false，不能抛（本次修的核心）
for (const bad of ['', '=', '==', '=========', '   ', '\t\n']) {
  let threw = false;
  let got = null;
  try { got = await t.validateTotp('123456', bad, 1111111109); } catch { threw = true; }
  check('脏密钥不抛 ' + JSON.stringify(bad), !threw);
  check('脏密钥返回 false ' + JSON.stringify(bad), got === false, String(got));
}

// 5) base32Decode：解不出字节一律 null
for (const bad of ['', '=', '=====', '   ', '\t']) {
  check('decode(' + JSON.stringify(bad) + ') => null', t.base32Decode(bad) === null);
}
check('decode 非法字符 => null', t.base32Decode('!!!') === null);
check('decode 0/O 之类不在字母表 => null', t.base32Decode('0189') === null);

// 6) 兼容性：大小写、填充、空白都应能解出同一密钥
{
  const a = t.base32Decode(secret);
  const b = t.base32Decode(secret.toLowerCase());
  const c = t.base32Decode(secret + '========');
  const d = t.base32Decode('  ' + secret + '  ');
  check('小写等价', a && b && a.length === b.length && a.every((v, i) => v === b[i]));
  check('填充等价', a && c && a.length === c.length && a.every((v, i) => v === c[i]));
  check('空白等价', a && d && a.length === d.length && a.every((v, i) => v === d[i]));
}

// 7) 生成的密钥是 20 字节 base32 无填充（32 字符）
{
  const s = t.generateTotpSecret();
  check('默认密钥 32 字符', s.length === 32, String(s.length));
  check('默认密钥可解码为 20 字节', t.base32Decode(s)?.length === 20);
  check('无填充字符', !s.includes('='));
  check('两次生成不同', t.generateTotpSecret() !== t.generateTotpSecret());
}

rmSync(dir, { recursive: true, force: true });
console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
