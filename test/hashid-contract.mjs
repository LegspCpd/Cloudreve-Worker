// HashID 编解码契约。
// 关键点：hashids 对负数/小数/NaN/超安全整数的输入**不抛错**，而是静默返回
// 空字符串。空串当成 hashid 下发，客户端后续请求全会失败且服务端无日志。
// 跑法：npm run test:hashid
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { mkdirSync, rmSync } from 'node:fs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dir = path.join(ROOT, '.tmpbuild', 'hashid');
mkdirSync(dir, { recursive: true });
const out = path.join(dir, 'hashid.mjs');
await build({
  entryPoints: [path.join(ROOT, 'src/lib/hashid.ts')],
  bundle: true, format: 'esm', platform: 'node', target: 'node20',
  outfile: out, logLevel: 'silent',
});
const { HashIDCodec, IDType } = await import(pathToFileURL(out).href);

let passed = 0; let failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
}
const codec = new HashIDCodec('unit-test-salt');

// 1) 正常往返
{
  const h = codec.encodeUserID(42);
  check('编码非空', h.length > 0, JSON.stringify(h));
  check('往返一致', codec.decodeUserID(h) === 42);
  check('类型位不符则解不出', codec.decode(h, IDType.File) === null);
}

// 2) 0 是合法 id（不少地方用 0 表示「无」）
{
  const h = codec.encodeUserID(0);
  check('0 能编码', h.length > 0);
  check('0 能解回', codec.decodeUserID(h) === 0);
}

// 3) 非法输入必须抛错，不能静默返回空串（这就是本次修的问题）
for (const [label, v] of [
  ['负数', -1],
  ['小数', 1.5],
  ['NaN', NaN],
  ['Infinity', Infinity],
  ['超出安全整数', 2 ** 53 + 2],
]) {
  let threw = false;
  let got = null;
  try { got = codec.encodeUserID(v); } catch { threw = true; }
  check(label + ' 抛错而不是返回空串', threw, 'returned ' + JSON.stringify(got));
}

// 4) 畸形 hashid 解码必须安全返回 null（不能抛）
for (const bad of ['', 'a', '123', '!!!!!!!!', 'zzzzzzzzzzzzzzzzzz', '带中文']) {
  let ok = true;
  let res = 'unset';
  try { res = codec.decodeUserID(bad); } catch { ok = false; }
  check('畸形输入 ' + JSON.stringify(bad) + ' 不抛且返回 null', ok && res === null, String(res));
}

// 5) 空盐必须拒绝构造（否则等于无盐混淆，可离线枚举伪造）
{
  let threw = false;
  try { new HashIDCodec(''); } catch { threw = true; }
  check('空盐构造抛错', threw);
}

// 6) 不同盐产出不同 id（盐真的生效）
{
  const a = new HashIDCodec('salt-a').encodeUserID(7);
  const b = new HashIDCodec('salt-b').encodeUserID(7);
  check('不同盐编码不同', a !== b);
  check('跨盐解不出', new HashIDCodec('salt-b').decodeUserID(a) === null);
}

rmSync(dir, { recursive: true, force: true });
console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
