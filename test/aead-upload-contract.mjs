// S11 客户端 AEAD（aes-256-gcm-chunked）上传契约。
//
// 行为级验证：前端补丁 `EncryptedBlob`（aes-256-gcm-chunked 分支）产出的密文，
// 必须能被后端 `src/lib/encAead.ts` 的 decryptAeadStream 原样解回明文 ——
// 帧格式（[u32 LE len][ct+tag]）、nonce（IV ⊕ 大端块序号）、AAD
// （`cloudreve-edge/aead/v2|fileId|blockIndex`）两侧必须逐字节一致。
//
// 另验证：分片切片对齐 64KiB 时两片密文拼接 == 整文件密文；
// 未对齐 offset 直接抛错；ciphertextSizeFor 与实际密文长度一致。
//
// 跑法：node test/aead-upload-contract.mjs
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const outDir = path.join(ROOT, 'node_modules', '.cache', 'aead-upload');
mkdirSync(outDir, { recursive: true });

// 前端 blob.ts 依赖 api/explorer（UI 侧一大串类型/组件），给个最小 stub。
const stubExplorer = path.join(outDir, 'explorer-stub.ts');
writeFileSync(
  stubExplorer,
  `export enum EncryptionCipher {
  aes256ctr = "aes-256-ctr",
  aes256gcmchunked = "aes-256-gcm-chunked",
}
export interface EncryptMetadata {
  algorithm: EncryptionCipher;
  key_plain_text: string;
  iv: string;
  version?: number;
  file_id?: string;
}
`,
);

const blobBundle = path.join(outDir, 'blob.mjs');
await build({
  entryPoints: [path.join(ROOT, 'frontend-patches/src/component/Uploader/core/uploader/encrypt/blob.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  outfile: blobBundle,
  logLevel: 'silent',
  plugins: [
    {
      name: 'stub-explorer',
      setup(b) {
        b.onResolve({ filter: /api\/explorer(\.ts)?$/ }, () => ({ path: stubExplorer }));
      },
    },
  ],
});
const encBundle = path.join(outDir, 'encAead.mjs');
await build({
  entryPoints: [path.join(ROOT, 'src/lib/encAead.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  outfile: encBundle,
  logLevel: 'silent',
});

const { EncryptedBlob, ciphertextSizeFor } = await import(pathToFileURL(blobBundle).href);
const Backend = await import(pathToFileURL(encBundle).href);

const b64 = (bytes) => Buffer.from(bytes).toString('base64');
const key = crypto.getRandomValues(new Uint8Array(32));
const iv = crypto.getRandomValues(new Uint8Array(12));
const meta = {
  algorithm: 'aes-256-gcm-chunked',
  version: 2,
  file_id: 'file-42',
  key_plain_text: b64(key),
  iv: b64(iv),
};
const plain = new Uint8Array(64 * 1024 * 2 + 1234);
for (let i = 0; i < plain.length; i += 1) plain[i] = i % 251;

const drain = async (s) => new Uint8Array(await new Response(s).arrayBuffer());
const streamOf = (u8) => new Response(u8).body;
const blob = new Blob([plain]);

const cipher = await drain(new EncryptedBlob(blob, meta).stream());
const expectedLen = plain.length + 20 * Math.ceil(plain.length / (64 * 1024));
assert.equal(cipher.length, expectedLen, 'ciphertext length follows aeadCipherLength formula');
assert.equal(cipher.length, ciphertextSizeFor(plain.length, meta), 'ciphertextSizeFor matches');

const dkey = await Backend.importAeadKey(meta, 'decrypt');
const back = await drain(Backend.decryptAeadStream(streamOf(cipher), dkey, meta, undefined, plain.length));
assert.equal(back.length, plain.length);
for (let i = 0; i < plain.length; i += 1) assert.equal(back[i], plain[i]);

// 分片切片（对齐 64KiB）：两片密文拼接 == 整文件密文
const root = new EncryptedBlob(blob, meta);
const c1 = await drain(root.slice(0, 64 * 1024).stream());
const c2 = await drain(root.slice(64 * 1024, plain.length).stream());
assert.equal(c1.length + c2.length, cipher.length, 'aligned slice ciphertext lengths add up');
const joined = new Uint8Array(cipher.length);
joined.set(c1, 0);
joined.set(c2, c1.length);
for (let i = 0; i < cipher.length; i += 1) assert.equal(joined[i], cipher[i]);

// 未对齐 offset 必须抛错（不能静默产出对不上的帧流）
let threw = false;
try {
  await drain(root.slice(1000, plain.length).stream());
} catch {
  threw = true;
}
assert.ok(threw, 'misaligned slice offset must throw');

// CTR 元数据下 ciphertextSizeFor 恒等（旧行为不变）
assert.equal(
  ciphertextSizeFor(1234, { algorithm: 'aes-256-ctr', key_plain_text: '', iv: '' }),
  1234,
);

console.log('aead-upload-contract: all assertions passed');
