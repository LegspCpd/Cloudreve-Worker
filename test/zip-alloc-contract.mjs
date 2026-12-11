// ZIP 解压的分配上限契约。
//
// readEntry 用 `new Uint8Array(entry.size)` 一次性预分配解压缓冲，而
// entry.size 来自中央目录（声明值，zip 格式允许到 4 GiB）。伪造/损坏的条目
// 可以在**还没读到任何数据**时就把内存占满 —— Workers 上限 128 MiB。
//
// 修复加了两道闸：
//   1. entry.size > MAX_INFLATE_BYTES（128 MiB）→ 直接拒绝
//   2. entry.size > compressedSize * 1032 + 4096 → 声明量超过 deflate 的
//      理论最大压缩比，判为损坏
//
// 跑法：npm run test:zip-alloc
import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(ROOT, '.tmpbuild', 'zipalloc');
mkdirSync(dir, { recursive: true });
const out = path.join(dir, 'zipread.mjs');
await build({
  entryPoints: [path.join(ROOT, 'src/lib/zipread.ts')],
  bundle: true, format: 'esm', platform: 'node', target: 'node20',
  outfile: out, logLevel: 'silent',
});
const M = await import(pathToFileURL(out).href);

let passed = 0; let failed = 0;
const check = (label, ok, detail) => {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
};

// 构造一个最小可用的 zip：1 个条目，method=0 或 8
// 只需要 readEntry 能走到分配那一步；这里直接用 stubs 提供 read()
function mkZip({ size, compressedSize, method = 8, payload = new Uint8Array(0) }) {
  // local file header 30 字节
  const lfh = new Uint8Array(30);
  const dv = new DataView(lfh.buffer);
  dv.setUint32(0, 0x04034b50, true);   // signature
  dv.setUint16(8, method, true);       // compression method
  dv.setUint32(18, compressedSize, true);
  dv.setUint32(22, size, true);
  dv.setUint16(26, 0, true);           // name len
  dv.setUint16(28, 0, true);           // extra len
  const file = new Uint8Array(30 + payload.length + 64);
  file.set(lfh, 0);
  file.set(payload, 30);
  const read = async (from, to) => file.slice(from, Math.min(to + 1, file.length));
  return {
    entry: {
      name: 'a.txt', size, compressedSize, method,
      localHeaderOffset: 0, crc32: 0, flags: 0, isDir: false,
    },
    read,
  };
}

// --- 1. 声明超大 size（远超 128 MiB）：必须在分配前拒绝 ---
{
  for (const size of [200 * 1024 * 1024, 1024 * 1024 * 1024, 0xffffffff]) {
    const { entry, read } = mkZip({ size, compressedSize: 16, payload: new Uint8Array(16) });
    let threw = null;
    const t0 = Date.now();
    try { await M.readEntry(read, entry); } catch (e) { threw = e.message; }
    const ms = Date.now() - t0;
    check('size=' + (size / 1048576).toFixed(0) + 'MiB：被拒绝', threw !== null, 'no error');
    check('size=' + (size / 1048576).toFixed(0) + 'MiB：错误信息提到 inflate limit',
      threw && /inflate limit/.test(threw), String(threw).slice(0, 80));
    check('size=' + (size / 1048576).toFixed(0) + 'MiB：快速失败（< 200ms，说明没真去分配）',
      ms < 200, ms + 'ms');
  }
}

// --- 2. 声明量超过 deflate 理论压缩比：判为损坏 ---
{
  // compressedSize 只有 10 字节，声明 100 MiB —— 1032 倍上限远远不够
  const { entry, read } = mkZip({ size: 100 * 1024 * 1024, compressedSize: 10, payload: new Uint8Array(10) });
  let threw = null;
  try { await M.readEntry(read, entry); } catch (e) { threw = e.message; }
  check('压缩比离谱：被拒绝', threw !== null, 'no error');
  check('错误信息提到 deflate 或 corrupt',
    threw && /deflate|corrupt|forged/i.test(threw), String(threw).slice(0, 80));
}

// --- 3. 正常小条目不受影响（不能把好路径也拒了）---
{
  // method 0（stored）：直接返回
  const payload = new Uint8Array([1, 2, 3, 4, 5]);
  const { entry, read } = mkZip({ size: 5, compressedSize: 5, method: 0, payload });
  const r = await M.readEntry(read, entry);
  check('stored 条目正常返回', r.length === 5 && r[0] === 1, 'len=' + r.length);
}
{
  // method 8（deflate）：用真实压缩数据
  const raw = new TextEncoder().encode('hello hello hello hello hello');
  const cs = new CompressionStream('deflate-raw');
  const compressed = new Uint8Array(
    await new Response(new Blob([raw]).stream().pipeThrough(cs)).arrayBuffer(),
  );
  const { entry, read } = mkZip({ size: raw.length, compressedSize: compressed.length, method: 8, payload: compressed });
  const r = await M.readEntry(read, entry);
  check('deflate 条目正常解压', r.length === raw.length && new TextDecoder().decode(r) === 'hello hello hello hello hello',
    'len=' + r.length);
}

// --- 4. 解压后大小与声明不符仍然报错（原有行为不能丢）---
{
  const raw = new TextEncoder().encode('abcdefghij');
  const cs = new CompressionStream('deflate-raw');
  const compressed = new Uint8Array(
    await new Response(new Blob([raw]).stream().pipeThrough(cs)).arrayBuffer(),
  );
  // 声明 20 字节，实际 10 —— 启动时通过比例检查，但解压后 mismatch
  const { entry, read } = mkZip({ size: 20, compressedSize: compressed.length, method: 8, payload: compressed });
  let threw = null;
  try { await M.readEntry(read, entry); } catch (e) { threw = e.message; }
  check('解压量少于声明：报错', threw !== null && /mismatch/i.test(threw), String(threw).slice(0, 80));
}

// --- 5. zip bomb 检测仍在（解压超过声明）---
{
  const raw = new Uint8Array(1000).fill(65);   // 高度可压缩
  const cs = new CompressionStream('deflate-raw');
  const compressed = new Uint8Array(
    await new Response(new Blob([raw]).stream().pipeThrough(cs)).arrayBuffer(),
  );
  // 声明只有 10 字节，实际解压 1000
  const { entry, read } = mkZip({ size: 10, compressedSize: compressed.length, method: 8, payload: compressed });
  let threw = null;
  try { await M.readEntry(read, entry); } catch (e) { threw = e.message; }
  check('解压超过声明（zip bomb）：报错', threw !== null && /exceeds declared size/i.test(threw),
    String(threw).slice(0, 80));
}

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
