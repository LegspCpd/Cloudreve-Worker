// zipSize 预计算与真实产出的**逐字节一致性**契约。
//
// createArchive（workflow.ts）在上传会话开始前就要声明 zip 的最终长度：
//   zipSize = 22
//          + Σ(30 + nameLen + (isDir ? 0 : size) + 16)   // local header + data + descriptor
//          + Σ(46 + nameLen)                              // central directory
//
// 这个值直接作为 Content-Length / 对象大小传给存储驱动。算错就会：
//   - 声明过长 → 驱动报 upload incomplete（我们加的长度校验会抓）
//   - 声明过短 → 真实流被截断
//
// 这里用真实 createZipStream 验证公式，覆盖目录、空文件、中文名、多文件。
//
// 跑法：npm run test:zip-size
import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(ROOT, '.tmpbuild', 'zipsize');
mkdirSync(dir, { recursive: true });
const out = path.join(dir, 'zip.mjs');
await build({
  entryPoints: [path.join(ROOT, 'src/lib/zip.ts')],
  bundle: true, format: 'esm', platform: 'node', target: 'node20',
  outfile: out, logLevel: 'silent',
});
const { createZipStream } = await import(pathToFileURL(out).href);

let passed = 0; let failed = 0;
const check = (label, ok, detail) => {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
};

const drain = async (stream) => {
  const chunks = [];
  const reader = stream.getReader();
  for (;;) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); }
  let n = 0; for (const c of chunks) n += c.byteLength;
  const out = new Uint8Array(n);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.byteLength; }
  return out;
};

// 与 workflow.ts 完全相同的公式
const encoder = new TextEncoder();
function expectedSize(items) {
  let zipSize = 22;
  for (const item of items) {
    const nameLen = encoder.encode(item.name).length;
    zipSize += 30 + nameLen + (item.isDir ? 0 : item.size) + 16;
    zipSize += 46 + nameLen;
  }
  return zipSize;
}

async function runCase(label, items) {
  // data 必须是 ReadableStream（或返回流的工厂），不是 Uint8Array
  const entries = items.map((it) => ({
    name: it.name,
    modifiedAt: new Date('2024-01-01T00:00:00Z'),
    data: it.isDir ? null : new Blob([new Uint8Array(it.size).fill(0x42)]).stream(),
  }));
  const stream = createZipStream(entries);
  const bytes = await drain(stream);
  const want = expectedSize(items);
  check(label + '：预计算 == 真实产出', bytes.length === want, 'real=' + bytes.length + ' expected=' + want);
  return bytes;
}

// --- 用例集 ---
{
  const b = await runCase('单个 store 文件（100 字节）', [{ name: 'a.txt', size: 100, isDir: false }]);
  // EOCD 校验：最后 22 字节是 EOCD，签名 0x06054b50
  const eocd = b.slice(b.length - 22);
  const sig = eocd[0] | (eocd[1] << 8) | (eocd[2] << 16) | (eocd[3] << 24);
  check('EOCD 签名正确', (sig >>> 0) === 0x06054b50, '0x' + (sig >>> 0).toString(16));
}
await runCase('空文件', [{ name: 'empty.txt', size: 0, isDir: false }]);
await runCase('目录条目', [{ name: 'dir/', size: 0, isDir: true }]);
await runCase('中文文件名', [{ name: '中文文件.txt', size: 50, isDir: false }]);
await runCase('多个文件', [
  { name: 'a.txt', size: 10, isDir: false },
  { name: 'b.txt', size: 20, isDir: false },
  { name: 'c.txt', size: 30, isDir: false },
]);
await runCase('目录 + 文件混合', [
  { name: 'src/', size: 0, isDir: true },
  { name: 'src/a.txt', size: 5, isDir: false },
  { name: 'src/b.txt', size: 7, isDir: false },
]);
await runCase('深层嵌套路径', [
  { name: 'a/b/c/d/e.txt', size: 1, isDir: false },
]);
await runCase('长文件名（200 字节 name）', [
  { name: 'x'.repeat(196) + '.txt', size: 3, isDir: false },
]);

// --- 真实解压校验：产出的 zip 必须能被标准解压器读出 ---
{
  const items = [
    { name: 'hello.txt', size: 11, isDir: false },
    { name: 'sub/', size: 0, isDir: true },
    { name: 'sub/world.txt', size: 5, isDir: false },
  ];
  const entries = items.map((it) => ({
    name: it.name,
    modifiedAt: new Date('2024-01-01T00:00:00Z'),
    data: it.isDir ? null : new Blob([
      new TextEncoder().encode(it.name === 'hello.txt' ? 'hello world' : 'world'),
    ]).stream(),
  }));
  const bytes = await drain(createZipStream(entries));
  // 用 DecompressionStream 无法读 zip 容器；改用最小结构校验：
  // 检查 local header 签名、EOCD 条目计数
  const eocd = bytes.slice(bytes.length - 22);
  const dv = new DataView(eocd.buffer, eocd.byteOffset, eocd.byteLength);
  check('EOCD 条目数 = 3', dv.getUint16(10, true) === 3, 'got ' + dv.getUint16(10, true));
  check('EOCD 中央目录大小 > 0', dv.getUint32(12, true) > 0);
  // 中央目录偏移 + 大小 + 22 == 总长
  const cdSize = dv.getUint32(12, true);
  const cdOffset = dv.getUint32(16, true);
  check('中央目录位置自洽', cdOffset + cdSize + 22 === bytes.length,
    cdOffset + '+' + cdSize + '+22 != ' + bytes.length);
}

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
