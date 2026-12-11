// inverseRle1 的正确性与内存契约。
//
// bzip2 的 RLE1：连续 4 个相同字节后跟一个计数字节 c，表示「再重复 c 次」。
// 这是解压后的**中间产物**，高度可压缩的输入（大量 4 字节重复 + 计数 255）
// 会把一块 900KB 的 BWT 数据展开到几十 MB。
//
// 修复前的实现用 `number[]` 累加再 Uint8Array.from()：
//   实测 push 64M 个元素 → heapUsed 增长 955 MiB（~15 字节/元素），
//   而 maxOut 默认就是 64Mi 个元素，Workers 的 128MiB 上限必然 OOM。
//
// 修复后用预分配 Uint8Array + 按需倍增：1 字节/元素。
//
// 跑法：npm run test:bz2-rle
import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(ROOT, '.tmpbuild', 'bz2rle');
mkdirSync(dir, { recursive: true });
const out = path.join(dir, 'bzip2.mjs');
await build({
  entryPoints: [path.join(ROOT, 'src/lib/bzip2.ts')],
  bundle: true, format: 'esm', platform: 'node', target: 'node20',
  outfile: out, logLevel: 'silent',
});
const M = await import(pathToFileURL(out).href);

let passed = 0; let failed = 0;
const check = (label, ok, detail) => {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
};

// inverseRle1 不是导出的，从源码里抽出来执行
import { readFileSync } from 'node:fs';
// 先让 esbuild 把 TS 编译成 JS，再从编译产物里抽函数 —— 直接抽 .ts 会带上
// 参数/返回值类型标注，new Function 无法解析。
const srcTs = readFileSync(path.join(ROOT, 'src/lib/bzip2.ts'), 'utf8');
const jsOut = path.join(dir, 'bzip2.plain.mjs');
await build({
  entryPoints: [path.join(ROOT, 'src/lib/bzip2.ts')],
  bundle: true, format: 'esm', platform: 'node', target: 'node20',
  outfile: jsOut, logLevel: 'silent', minify: false,
});
const src = readFileSync(jsOut, 'utf8');
function grab(name) {
  const start = src.indexOf('function ' + name + '(');
  if (start < 0) throw new Error('not found ' + name);
  const parenEnd = src.indexOf(')', start);
  const lineEnd = src.indexOf('\n', parenEnd);
  const i = src.lastIndexOf('{', lineEnd);
  let d = 0, j = i;
  for (; j < src.length; j += 1) {
    if (src[j] === '{') d += 1;
    else if (src[j] === '}') { d -= 1; if (d === 0) { j += 1; break; } }
  }
  // 参数名从源码里取
  const sig = src.slice(start + ('function ' + name + '(').length, parenEnd);
  const params = sig
    .split(',')
    .map((p) => p.trim().split(':')[0].trim())
    .filter(Boolean)
    .join(', ');
  return new Function('ZipError', 'function ' + name + '(' + params + ')' + src.slice(i, j) + '; return ' + name + ';')(class ZipError extends Error {});
}
const inverseRle1 = grab('inverseRle1');


// --- 1. 正确性：基本形态 ---
{
  // "AAA" 后面没有 4 连，原样输出
  const b = Uint8Array.from([65, 66, 67]);
  const r = inverseRle1(b, 1024);
  check('无 RLE：原样输出', r.length === 3 && r[0] === 65 && r[1] === 66 && r[2] === 67,
    [...r].join(','));
}
{
  // 4 个 A + 计数 3 => AAAAAAA (4+3)
  const b = Uint8Array.from([65, 65, 65, 65, 3]);
  const r = inverseRle1(b, 1024);
  check('RLE 展开 4+3=7 个 A', r.length === 7 && [...r].every((x) => x === 65), 'len=' + r.length);
}
{
  // 4 个 A + 计数 0 => 只有 4 个
  const b = Uint8Array.from([65, 65, 65, 65, 0]);
  const r = inverseRle1(b, 1024);
  check('计数 0：4 个', r.length === 4, 'len=' + r.length);
}
{
  // 重复段之后还有其他字符
  const b = Uint8Array.from([65, 65, 65, 65, 2, 66, 67]);
  const r = inverseRle1(b, 1024);
  check('RLE 段后接其他字符', r.length === 8 && r[6] === 66 && r[7] === 67,
    'len=' + r.length + ' tail=' + [...r.slice(-3)].join(','));
}

// --- 2. 边界 ---
{
  let threw = null;
  try { inverseRle1(Uint8Array.from([65, 65, 65, 65]), 1024); } catch (e) { threw = e.message; }
  check('4 连后缺计数字节：抛错', threw !== null, String(threw));
}
{
  let threw = null;
  try { inverseRle1(Uint8Array.from([65, 65, 65, 65, 255]), 100); } catch (e) { threw = e.message; }
  check('超出 maxOut：抛错', threw !== null && /in-memory limit/.test(threw), String(threw));
}
{
  const r = inverseRle1(new Uint8Array(0), 1024);
  check('空输入：空输出', r.length === 0);
}

// --- 3. 内存：展开到 4 MiB 时的增量必须远小于 number[] 的量级 ---
{
  // 构造：每 5 字节展开成 4+255=259 字节
  const target = 4 * 1024 * 1024;
  const reps = Math.ceil(target / 259);
  const block = new Uint8Array(reps * 5);
  for (let i = 0; i < reps; i += 1) {
    block[i * 5] = 65; block[i * 5 + 1] = 65; block[i * 5 + 2] = 65; block[i * 5 + 3] = 65;
    block[i * 5 + 4] = 255;
  }
  if (global.gc) global.gc();
  const before = process.memoryUsage().heapUsed;
  const t0 = Date.now();
  const r = inverseRle1(block, 8 * 1024 * 1024);
  const ms = Date.now() - t0;
  const deltaMiB = (process.memoryUsage().heapUsed - before) / 1048576;
  check('展开 ' + r.length + ' 字节成功', r.length === reps * 259, 'len=' + r.length);
  check('全部是 A', r.every((x) => x === 65));
  // Uint8Array 方案：4MiB 输出约 4MiB 内存。number[] 方案会是它的 ~15 倍。
  check('堆增量 < 输出大小的 3 倍（Uint8Array 方案）', deltaMiB < (r.length / 1048576) * 3,
    'delta=' + deltaMiB.toFixed(1) + 'MiB output=' + (r.length / 1048576).toFixed(1) + 'MiB');
  check('耗时可接受（< 2s）', ms < 2000, ms + 'ms');
}

// --- 4. 源码不再用 number[] 累加 ---
{
  const code = srcTs.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  check('inverseRle1 不再用 number[] 收集', !/const out: number\[\] = \[\]/.test(code));
  check('改用预分配 Uint8Array', /let out = new Uint8Array\(cap\)/.test(code));
  check('用 fill 批量填充而不是逐字节 push', /\.fill\(b, len, len \+ extra\)/.test(code));
}

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
