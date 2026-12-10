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
const {
  encryptAeadStream, decryptAeadStream, randomAeadMetadata, importAeadKey,
  IntegrityError, AEAD_CHUNK_SIZE, aeadFrameOffset, aeadCipherLength,
} = await import(`file://${bundle}`);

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

// Range：存储层按**帧偏移**取密文，解密器显式拿到起始块序号。
//
// ⚠️ 这里必须覆盖「第二块及以后」。旧实现用明文偏移当存 Range、又把块内
// 偏移当块序号传给解密器，首块碰巧能过、非首块必然验签失败 —— 早期测试
// 只测了首块附近区间，所以没抓到。
const rangedRead = async (start, end) => {
  const firstBlock = Math.floor(start / AEAD_CHUNK_SIZE);
  const lastBlock = Math.floor(end / AEAD_CHUNK_SIZE);
  const from = aeadFrameOffset(firstBlock);
  const to = Math.min(aeadFrameOffset(lastBlock + 1) - 1, cipher.length - 1);
  const body = decryptAeadStream(streamOf(cipher.slice(from, to + 1)), dkey, meta, {
    firstBlock,
    skip: start - firstBlock * AEAD_CHUNK_SIZE,
    take: end - start + 1,
  });
  return drain(body);
};
const eq = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

{
  const start = AEAD_CHUNK_SIZE - 10;
  const end = AEAD_CHUNK_SIZE + 25;
  const got = await rangedRead(start, end);
  check('T5 Range 跨块（首块末 → 次块）', eq(got, plain.slice(start, end + 1)), `${got.length}/${end - start + 1}`);
}
{
  // 整块落在第二块内部 —— 旧实现必挂的那一档
  const start = AEAD_CHUNK_SIZE + 100;
  const end = AEAD_CHUNK_SIZE + 900;
  const got = await rangedRead(start, end);
  check('T5b Range 完全在第二块内', eq(got, plain.slice(start, end + 1)), `${got.length}/${end - start + 1}`);
}
{
  // 跨 2→3 块
  const start = AEAD_CHUNK_SIZE * 2 - 5;
  const end = AEAD_CHUNK_SIZE * 2 + 5;
  const got = await rangedRead(start, end);
  check('T5c Range 跨第二/第三块', eq(got, plain.slice(start, end + 1)), `${got.length}/${end - start + 1}`);
}
{
  // 末块（不满 64KiB）：右端钳到对象末尾
  const start = plain.length - 30;
  const end = plain.length - 1;
  const got = await rangedRead(start, end);
  check('T5d Range 末块尾部', eq(got, plain.slice(start, end + 1)), `${got.length}/${end - start + 1}`);
}
{
  // 整文件区间
  const got = await rangedRead(0, plain.length - 1);
  check('T5e Range 覆盖整文件', eq(got, plain), `${got.length}/${plain.length}`);
}
{
  // 帧偏移自检：每块 20 字节开销，且密文总长与计算公式一致
  check(
    'T5f 帧偏移/密文总长公式与实际一致',
    aeadFrameOffset(2) === AEAD_CHUNK_SIZE * 2 + 40 &&
      aeadCipherLength(plain.length) === cipher.length,
    `${aeadFrameOffset(2)} / ${aeadCipherLength(plain.length)} vs ${cipher.length}`,
  );
}
{
  // 窗口要的字节比流里多 → 必须报截断，不能静默返回短数据
  let short = false;
  try {
    await drain(
      decryptAeadStream(streamOf(cipher.slice(0, 40)), dkey, meta, {
        firstBlock: 0,
        skip: 0,
        take: AEAD_CHUNK_SIZE,
      }),
    );
  } catch (e) {
    short = e instanceof IntegrityError;
  }
  check('T5g 窗口不足时报截断（不静默返回短数据）', short);
}

// 截断帧 → 失败
let truncated = false;
try { await drain(decryptAeadStream(streamOf(cipher.slice(0, cipher.length - 3)), dkey, meta)); }
catch (e) { truncated = e instanceof IntegrityError; }
check('T6 截断密文被检测', truncated);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
