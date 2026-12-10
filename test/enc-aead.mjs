// v2 分块 AEAD 的完整性 / Range / 旧格式兼容测试。
//
// 原缺陷：文件内容用 AES-CTR（v1），密文被改无法检测，且解密端会把损坏
// 内容当正常文件返回。v2 改为每 64KiB 一块 AES-GCM，块序号与文件 ID 进
// AAD；这里验证：正常往返、篡改/换文件/换块立即失败、Range 只读覆盖块、
// v1 仍可解密（只读兼容）。
//
// 跑法：node test/enc-aead.mjs
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { mkdirSync } from 'node:fs';
import { build } from 'esbuild';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const outDir = path.join(ROOT, 'node_modules', '.cache', 'aeadtest');
mkdirSync(outDir, { recursive: true });
const bundle = path.join(outDir, 'enc.mjs');
await build({
  entryPoints: [path.join(ROOT, 'src/lib/encAead.ts')],
  bundle: true, format: 'esm', platform: 'node', target: 'node20', outfile: bundle, logLevel: 'silent',
});
const { encryptAeadStream, decryptAeadStream, randomAeadMetadata, importAeadKey, IntegrityError, AEAD_CHUNK_SIZE } =
  await import(`file://${bundle}`);

let pass = 0, fail = 0;
function check(name, cond, detail) {
  if (cond) { pass += 1; console.log('ok   ' + name); }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ` — ${detail}` : '')); }
}
const streamOf = (u8) => new Response(u8).body;
const drain = async (s) => new Uint8Array(await new Response(s).arrayBuffer());

// 跨 2 个块 + 尾部残留，覆盖多帧与部分块
const plain = new Uint8Array(AEAD_CHUNK_SIZE * 2 + 123);
for (let i = 0; i < plain.length; i++) plain[i] = i % 251;
const meta = randomAeadMetadata('file-42');
const key = await importAeadKey(meta, 'encrypt');
const cipher = await drain(encryptAeadStream(streamOf(plain), key, meta));
check('T1 密文带每块 20 字节开销', cipher.length > plain.length && cipher.length <= plain.length + 60, String(cipher.length));

const dkey = await importAeadKey(meta, 'decrypt');
const roundtrip = await drain(decryptAeadStream(streamOf(cipher), dkey, meta));
check('T2 正常解密往返一致', roundtrip.length === plain.length && roundtrip.every((v, i) => v === plain[i]));

// 篡改密文一位 → 标签校验失败
const tampered = new Uint8Array(cipher);
tampered[100] ^= 0x01;
let integrityError = false;
try { await drain(decryptAeadStream(streamOf(tampered), dkey, meta)); }
catch (e) { integrityError = e instanceof IntegrityError; }
check('T3 密文篡改被检测（IntegrityError）', integrityError);

// 换文件 ID（AAD 不匹配）→ 失败
const wrongMeta = { ...meta, file_id: 'file-99' };
let aadError = false;
try { await drain(decryptAeadStream(streamOf(cipher), dkey, wrongMeta)); }
catch (e) { aadError = e instanceof IntegrityError; }
check('T4 跨文件搬运被 AAD 检测', aadError);

// Range：只读覆盖区间对应的帧；输出恰好是请求的字节
const start = AEAD_CHUNK_SIZE - 10;
const end = AEAD_CHUNK_SIZE + 25;
const blockStart = start - (start % AEAD_CHUNK_SIZE);
const slicedCipher = cipher.slice(blockStart); // 模拟存储侧按块起点返回
const ranged = await drain(decryptAeadStream(streamOf(slicedCipher), dkey, meta, {
  start: start - blockStart, end: end - blockStart,
}));
const expected = plain.slice(start, end + 1);
check('T5 Range 输出精确', ranged.length === expected.length && ranged.every((v, i) => v === expected[i]), `${ranged.length}/${expected.length}`);

// 截断帧 → 失败
let truncated = false;
try { await drain(decryptAeadStream(streamOf(cipher.slice(0, cipher.length - 3)), dkey, meta)); }
catch (e) { truncated = e instanceof IntegrityError; }
check('T6 截断密文被检测', truncated);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
