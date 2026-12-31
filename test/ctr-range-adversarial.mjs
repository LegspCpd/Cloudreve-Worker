// CTR Range 流式解密的逐字节一致性测试（PGlite 不需要，纯 Web Crypto）。
//
// decryptFull（旧实现：整段进内存解密再切片）与
// sliceCipherStream + decryptStream（新实现：流式解密）
// 必须在任意 Range 窗口、任意流分块边界下产出完全相同的字节。
// 这里用随机明文把两条路径全窗口对比，包括「驱动忽略 Range 回整个对象」
// 的情形 —— 这是把 4GB 视频拖动变 OOM 的原始现场。
//
// 跑法：node test/ctr-range-adversarial.mjs
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const buildDir = path.join(ROOT, '.tmpbuild', 'ctrrange');
mkdirSync(buildDir, { recursive: true });
const out = path.join(buildDir, 'encCrypto.mjs');
await build({
  entryPoints: [path.join(ROOT, 'src/lib/encCrypto.ts')],
  bundle: true, format: 'esm', platform: 'node', target: 'node20',
  outfile: out, logLevel: 'silent',
});
const enc = await import(pathToFileURL(out).href);
const { encryptStream, decryptStream, decryptFull, sliceCipherStream, incrementCounter, importCtrKey, randomEncryptMetadata, resolveFileKey } = enc;

let passed = 0;
let failed = 0;
const check = (label, ok, detail) => {
  if (ok) { passed += 1; console.log('ok   ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
};

const meta = randomEncryptMetadata();
const { key, iv } = await resolveFileKey(meta, 'encrypt');
// Web Crypto 的 key usage 是单向的：解密路径要用 decrypt usage 的同一把密钥。
const decKey = (await resolveFileKey(meta, 'decrypt')).key;

// 明文长度故意跨块边界：非 16 倍数尾、远超单块
const PLAIN_LEN = 300_000;
const plain = new Uint8Array(PLAIN_LEN);
for (let i = 0; i < PLAIN_LEN; i++) plain[i] = (i * 31 + 7) & 0xff;

const cipherBuf = await new Response(encryptStream(new Response(plain).body, key, iv)).arrayBuffer();
const cipher = new Uint8Array(cipherBuf);
assert.equal(cipher.byteLength, PLAIN_LEN, 'CTR cipher length must equal plaintext length');

const fromChunks = (buf, chunkSize) =>
  new ReadableStream({
    start(controller) {
      for (let i = 0; i < buf.byteLength; i += chunkSize) {
        controller.enqueue(buf.subarray(i, Math.min(i + chunkSize, buf.byteLength)));
      }
      controller.close();
    },
  });

async function streamToBytes(stream) {
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** 新实现：模拟 serveEntity 的 CTR Range 路径。driverHonors=true 时驱动返回
 *  「从 alignedStart 起的精确密文段」（contentRange 语义）；false 时驱动忽略
 *  Range 回整个对象，需要流式跳过前导。两条分支走同一解密 + 明文截取管线。 */
async function rangedDecrypt(start, end, { driverHonors, chunkSize }) {
  const alignedStart = start - (start % 16);
  const cipherLen = end - alignedStart + 1;
  const wanted = end - start + 1;
  const skipPlain = start - alignedStart;
  const wire = driverHonors ? cipher.subarray(alignedStart) : cipher;
  const seg = sliceCipherStream(fromChunks(wire, chunkSize), driverHonors ? 0 : alignedStart, cipherLen);
  const plain = await streamToBytes(decryptStream(seg, decKey, incrementCounter(iv, alignedStart / 16)));
  return streamToBytes(sliceCipherStream(await new Response(plain).body, skipPlain, wanted));
}

// 窗口覆盖：块内偏移、跨块、非对齐起点/终点、全文件、单字节
const windows = [
  [0, 99], [1, 100], [7, 8], [15, 16], [16, 31], [17, 4096],
  [65535, 65536 + 17], [100_000, 299_999], [0, PLAIN_LEN - 1], [PLAIN_LEN - 1, PLAIN_LEN - 1],
];

for (const [start, end] of windows) {
  const expected = plain.slice(start, end + 1);
  // 小窗口才做逐字节分块的极端组合；全文件窗口用真实istic 块大小，
  // 否则 chunk=1 × 30 万次 pull 的组合会把测试拖到分钟级。
  const isBig = end - start + 1 > 50_000;
  const chunks = isBig ? [4096, 65536, 1_000_000] : [1, 13, 16, 4096, 65536, 1_000_000];
  for (const driverHonors of [true, false]) {
    for (const chunkSize of chunks) {
      const got = await rangedDecrypt(start, end, { driverHonors, chunkSize });
      const ok = got.byteLength === expected.byteLength && got.every((b, i) => b === expected[i]);
      check(
        `range ${start}-${end} ${driverHonors ? 'honored' : 'ignored'} chunk=${chunkSize}`,
        ok,
        `len ${got.byteLength} vs ${expected.byteLength}`,
      );
      if (ok) continue;
    }
  }
}

// 旧实现等价性抽查：decryptFull(整个对象) 再切片 == 新实现
{
  const start = 123_456, end = 123_789;
  const full = await decryptFull(fromChunks(cipher, 997), decKey, iv);
  const legacy = full.slice(start, end + 1);
  const fresh = await rangedDecrypt(start, end, { driverHonors: false, chunkSize: 4096 });
  check('streaming output matches the legacy in-memory decrypt byte for byte',
    legacy.every((b, i) => b === fresh[i]));
}

// take 截断后上游取消：take < 输入长度时不再读取余下数据
{
  let pulled = 0;
  const body = new ReadableStream({
    pull(controller) {
      pulled += 1;
      controller.enqueue(new Uint8Array(16).fill(pulled));
      if (pulled > 1000) controller.close();
    },
  });
  const got = await streamToBytes(sliceCipherStream(body, 0, 32));
  check('sliceCipherStream stops pulling after the take budget is spent',
    got.byteLength === 32 && pulled <= 3, `pulled=${pulled}`);
}

// skip 超过输入长度：输出为空且不挂起
{
  const got = await streamToBytes(sliceCipherStream(fromChunks(cipher, 1024), cipher.byteLength + 5, 10));
  check('skip beyond the stream end yields an empty body', got.byteLength === 0, `len=${got.byteLength}`);
}

// 空明文窗口（end < start 不该出现，但 take=0 必须安全）
{
  const got = await streamToBytes(sliceCipherStream(fromChunks(cipher, 1024), 5, 0));
  check('take=0 yields an empty body', got.byteLength === 0, `len=${got.byteLength}`);
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
