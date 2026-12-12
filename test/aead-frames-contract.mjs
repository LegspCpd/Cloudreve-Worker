// AEAD 分块加解密的边界契约（真实执行 crypto.subtle）。
//
// 关注点：
//   1. 帧长度公式 aeadCipherLength 与真实密文长度必须逐字节一致 —— 它被用来
//      声明存储对象的 size、算 Range 右端；算错就会截断或越界读取。
//   2. 最后一帧是短帧（不是补零到 64KiB），解密端不能假设满帧。
//   3. 截断的密文必须报错，不能被当成正常 EOF（否则残缺内容会当完整文件下发）。
//   4. Range 窗口取中间某几帧时，块序号必须由调用方给，不能从流内偏移反推。
//
// 跑法：npm run test:aead-frames
import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(ROOT, '.tmpbuild', 'aeadf');
mkdirSync(dir, { recursive: true });
const out = path.join(dir, 'encAead.mjs');
await build({
  entryPoints: [path.join(ROOT, 'src/lib/encAead.ts')],
  bundle: true, format: 'esm', platform: 'node', target: 'node20',
  outfile: out, logLevel: 'silent',
});
const M = await import(pathToFileURL(out).href);

let passed = 0; let failed = 0;
const check = (label, ok, detail) => {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
};

const AEAD = M.AEAD_CHUNK_SIZE ?? 65536;
const FRAME = 20;

// --- 1. 长度公式与真实密文一致 ---
const sizes = [0, 1, 15, 16, 100, AEAD - 1, AEAD, AEAD + 1, AEAD * 2, AEAD * 2 + 7, AEAD * 3];
for (const size of sizes) {
  const want = size === 0 ? 0 : size + FRAME * Math.ceil(size / AEAD);
  check('aeadCipherLength(' + size + ') = ' + want, M.aeadCipherLength(size) === want, 'got ' + M.aeadCipherLength(size));
}

// --- 2. 真实加解密往返，且密文长度等于公式 ---
const drain = async (stream) => {
  const chunks = [];
  const reader = stream.getReader();
  for (;;) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); }
  let n = 0; for (const c of chunks) n += c.byteLength;
  const out = new Uint8Array(n); let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.byteLength; }
  return out;
};

for (const size of [0, 1, 100, AEAD - 1, AEAD, AEAD + 1, AEAD * 2 + 7]) {
  const plain = new Uint8Array(size);
  for (let i = 0; i < size; i += 1) plain[i] = (i * 37 + 11) & 0xff;
  const meta = M.randomAeadMetadata('42');
  const key = await M.importAeadKey(meta, 'encrypt');
  const key2 = await M.importAeadKey(meta, 'decrypt');
  const ct = await drain(M.encryptAeadStream(new Blob([plain]).stream(), key, meta));
  check('size ' + size + ': 密文长度 == 公式', ct.byteLength === M.aeadCipherLength(size), 'ct=' + ct.byteLength + ' formula=' + M.aeadCipherLength(size));
  const back = await drain(M.decryptAeadStream(new Blob([ct]).stream(), key2, meta));
  check('size ' + size + ': 往返一致', back.byteLength === size && back.every((b, i) => b === plain[i]));
}

// --- 3. 截断密文必须抛 IntegrityError ---
{
  const size = AEAD + 100;
  const plain = new Uint8Array(size).fill(7);
  const meta = M.randomAeadMetadata('7');
  const key = await M.importAeadKey(meta, 'encrypt');
  const key2 = await M.importAeadKey(meta, 'decrypt');
  const ct = await drain(M.encryptAeadStream(new Blob([plain]).stream(), key, meta));
  const cut = ct.slice(0, ct.byteLength - 10);   // 砍掉半截 tag
  let threw = false; let name = '';
  try { await drain(M.decryptAeadStream(new Blob([cut]).stream(), key2, meta)); }
  catch (e) { threw = true; name = e.name || e.constructor.name; }
  check('截断密文必须抛错', threw, 'no error thrown');
  check('抛的是 IntegrityError', name === 'IntegrityError', 'got ' + name);
}

// --- 4. Range 窗口：中间帧取用 ---
{
  const size = AEAD * 3 + 500;
  const plain = new Uint8Array(size);
  for (let i = 0; i < size; i += 1) plain[i] = i & 0xff;
  const meta = M.randomAeadMetadata('9');
  const key = await M.importAeadKey(meta, 'encrypt');
  const key2 = await M.importAeadKey(meta, 'decrypt');
  const ct = await drain(M.encryptAeadStream(new Blob([plain]).stream(), key, meta));
  // 取第 1 块到第 2 块的范围
  const start = AEAD + 10;
  const end = AEAD * 2 + 20;
  const firstBlock = Math.floor(start / AEAD);
  const lastBlock = Math.floor(end / AEAD);
  const from = M.aeadFrameOffset(firstBlock);
  const to = Math.min(M.aeadFrameOffset(lastBlock + 1) - 1, M.aeadCipherLength(size) - 1);
  const slice = ct.slice(from, to + 1);
  const win = { firstBlock, skip: start - firstBlock * AEAD, take: end - start + 1 };
  const got = await drain(M.decryptAeadStream(new Blob([slice]).stream(), key2, meta, win));
  check('Range 窗口长度正确', got.byteLength === end - start + 1, 'got ' + got.byteLength);
  check('Range 窗口内容正确', got.every((b, i) => b === plain[start + i]));
}

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
