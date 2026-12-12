/**
 * 文件加密原语的单元测试（`src/lib/encCrypto.ts`）。
 *
 * 重点验证与上游前端 `EncryptedBlob` 的兼容性，共 8 组约 25 项断言：
 *   [1] 元数据形态（算法 / 密钥长度 / IV 长度）
 *   [2] 前端块对齐分片加密 == 单流 AES-CTR
 *   [3] 任意块边界流式解密还原（单流 + 分片密文）
 *   [4] encryptStream / decryptStream 互逆，CTR 不扩展密文
 *   [5] Range 整段解密（decryptFull）还原
 *   [6] 损坏/短密钥的元数据被拒绝
 *   [7] Range 按块偏移解密 == 整段解密后切片（8 个窗口）
 *   [8] 密钥信封加密，及主密钥轮换过渡（PREVIOUS 可解旧信封）
 *
 * 跑法：`npm run test:enc`
 * 退出码：0 = 全部通过；1 = 存在失败或运行期错误。
 */
import { build } from 'esbuild';
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(ROOT, 'node_modules', '.cache', 'enccryptotest');
mkdirSync(outDir, { recursive: true });

let passed = 0;
let failed = 0;
function check(label, ok, detail = '') {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${label}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${label}${detail ? ` → ${detail}` : ''}`);
  }
}

function concat(a, b) {
  const out = new Uint8Array(a.byteLength + b.byteLength);
  out.set(a, 0);
  out.set(b, a.byteLength);
  return out;
}

function inc(counter, blocks) {
  const out = new Uint8Array(counter);
  let carry = blocks;
  for (let i = out.length - 1; i >= 0 && carry > 0; i--) {
    const s = out[i] + carry;
    out[i] = s & 0xff;
    carry = s >>> 8;
  }
  return out;
}

/** 把字节按指定块大小序列转成 ReadableStream（模拟 HTTP 流的任意分块）。 */
function streamOf(bytes, sizes) {
  let off = 0;
  let i = 0;
  return new ReadableStream({
    pull(controller) {
      if (off >= bytes.byteLength) {
        controller.close();
        return;
      }
      const size = sizes[i % sizes.length];
      const end = Math.min(off + size, bytes.byteLength);
      controller.enqueue(bytes.slice(off, end));
      off = end;
      i += 1;
    },
  });
}

async function collect(stream) {
  const reader = stream.getReader();
  const parts = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
  }
  return parts.reduce((acc, p) => concat(acc, p), new Uint8Array(0));
}

const plainBytes = new Uint8Array(100003);
for (let i = 0; i < plainBytes.byteLength; i += 1) plainBytes[i] = (i * 31 + 7) & 0xff;

try {
  const bundlePath = path.join(outDir, 'encCrypto.mjs');
  await build({
    entryPoints: [path.join(ROOT, 'src/lib/encCrypto.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    outfile: bundlePath,
    logLevel: 'silent',
  });
  const {
    randomEncryptMetadata,
    importCtrKey,
    encryptStream,
    decryptStream,
    decryptFull,
    deriveFileMasterKey,
    deriveFileMasterKeys,
    wrapEncryptMetadata,
    unwrapEncryptMetadata,
    newEncryptMetadata,
    resolveFileKey,
  } = await import(`file://${bundlePath}`);

  console.log('\n[1] 元数据形态');
  const meta = randomEncryptMetadata();
  check('算法为 aes-256-ctr', meta.algorithm === 'aes-256-ctr', meta.algorithm);
  check('key 为 32 字节 base64', atob(meta.key_plain_text).length === 32, String(atob(meta.key_plain_text).length));
  check('iv 为 16 字节 base64', atob(meta.iv).length === 16, String(atob(meta.iv).length));

  console.log('\n[2] 前端块对齐分片加密 == 单流 AES-CTR');
  const { key: encKey, iv: encIv } = await importCtrKey(meta, 'encrypt');
  // 单流加密
  const single = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-CTR', counter: encIv, length: 128 }, encKey, plainBytes),
  );
  // 按 16 倍数分片加密（chunk_size=4096）
  let off = 0;
  let counter = new Uint8Array(encIv);
  const aligned = [];
  while (off < plainBytes.byteLength) {
    const end = Math.min(off + 4096, plainBytes.byteLength);
    const c = new Uint8Array(
      await crypto.subtle.encrypt(
        { name: 'AES-CTR', counter, length: 128 },
        encKey,
        plainBytes.slice(off, end),
      ),
    );
    aligned.push(c);
    counter = inc(counter, Math.ceil((end - off) / 16));
    off = end;
  }
  const alignedBytes = aligned.reduce((acc, p) => concat(acc, p), new Uint8Array(0));
  check('两者字节一致', Buffer.from(single).equals(Buffer.from(alignedBytes)));

  console.log('\n[3] 任意块边界流式解密还原');
  const { key: decKey, iv: decIv } = await importCtrKey(meta, 'decrypt');
  const weirdSizes = [1, 7, 15, 16, 17, 1000, 333, 4095, 2, 8191];
  const dec1 = await collect(decryptStream(streamOf(single, weirdSizes), decKey, decIv));
  check('单流密文 → 明文', Buffer.from(dec1).equals(Buffer.from(plainBytes)));
  const dec2 = await collect(decryptStream(streamOf(alignedBytes, weirdSizes), decKey, decIv));
  check('分片密文 → 明文', Buffer.from(dec2).equals(Buffer.from(plainBytes)));

  console.log('\n[4] encryptStream 与 decryptStream 互逆');
  const encKey2 = await importCtrKey(meta, 'encrypt');
  const cipher2 = await collect(encryptStream(streamOf(plainBytes, [3, 500, 17, 4096]), encKey2.key, encKey2.iv));
  const decKey2 = await importCtrKey(meta, 'decrypt');
  const dec3 = await collect(decryptStream(streamOf(cipher2, [9, 1024, 5]), decKey2.key, decKey2.iv));
  check('往返一致', Buffer.from(dec3).equals(Buffer.from(plainBytes)));
  check('密文长度不变（CTR 不扩展）', cipher2.byteLength === plainBytes.byteLength);

  console.log('\n[5] Range 路径整段解密（decryptFull）');
  const decKey3 = await importCtrKey(meta, 'decrypt');
  const full = await decryptFull(streamOf(single, [777, 4096, 31]), decKey3.key, decKey3.iv);
  check('decryptFull 还原', Buffer.from(full).equals(Buffer.from(plainBytes)));

  console.log('\n[6] 损坏的元数据被拒绝');
  let rejected = false;
  try {
    await importCtrKey({ ...meta, key_plain_text: btoa('short') }, 'decrypt');
  } catch {
    rejected = true;
  }
  check('短密钥被拒绝', rejected);

  // ---------------------------------------------------------------------
  // [7] 下载侧 Range 路径：只取「起始块对齐位置 → end」这一段密文，
  //     用对齐后的计数器解密，再丢掉前导字节。
  //
  // 这是 `DownloadService.serveEntity` 里加密 + Range 的实际算法：
  // 不再整段解密（大文件会 OOM），但必须与「整段解密后切片」逐字节一致。
  // ---------------------------------------------------------------------
  console.log('\n[7] Range 按块偏移解密 == 整段解密后切片');
  const total = plainBytes.byteLength;
  const cases = [
    { start: 0, end: 15 },
    { start: 0, end: 4095 },
    { start: 1, end: 16 },
    { start: 7, end: 100 },
    { start: 16, end: 31 },
    { start: 12345, end: 23456 },
    { start: total - 100, end: total - 1 },
    { start: total - 3, end: total - 1 }, // 尾部不足一块
  ];
  let rangeOk = 0;
  for (const { start, end } of cases) {
    const alignedStart = start - (start % 16);
    // 模拟驱动返回的 206 片段
    const seg = single.slice(alignedStart, end + 1);
    const rKey = await importCtrKey(meta, 'decrypt');
    const counter = inc(rKey.iv, alignedStart / 16);
    const plain = new Uint8Array(
      await crypto.subtle.decrypt({ name: 'AES-CTR', counter, length: 128 }, rKey.key, seg),
    );
    const skip = start - alignedStart;
    const slice = plain.slice(skip, skip + (end - start + 1));
    const want = plainBytes.slice(start, end + 1);
    if (Buffer.from(slice).equals(Buffer.from(want))) rangeOk += 1;
    else console.log(`      mismatch at ${start}-${end}`);
  }
  check(`${cases.length} 个 Range 窗口全部一致`, rangeOk === cases.length, `${rangeOk}/${cases.length}`);

  console.log('\n[5] 密钥信封加密（落库不再有明文密钥）');
  const masterA = await deriveFileMasterKey({ ENCRYPTION_MASTER_KEY: 'master-key-A' }, 'fallback');
  const masterB = await deriveFileMasterKey({ ENCRYPTION_MASTER_KEY: 'master-key-B' }, 'fallback');
  const wrapped = await wrapEncryptMetadata(meta, masterA);
  check('落库形态不含 key_plain_text', !('key_plain_text' in wrapped), JSON.stringify(wrapped).slice(0, 80));
  check('落库形态含 key_wrapped / wrap_iv / 版本',
    !!wrapped.key_wrapped && !!wrapped.wrap_iv && wrapped.wrap_version === 1);
  const unwrapped = await unwrapEncryptMetadata(wrapped, masterA);
  check('解封还原出原始文件密钥', unwrapped.key_plain_text === meta.key_plain_text);
  const { key: wrappedKey } = await importCtrKey(wrapped, 'encrypt', masterA);
  const { key: plainKey } = await importCtrKey(meta, 'encrypt');
  const probe = new TextEncoder().encode('wrapped-key-equivalence');
  const c1 = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CTR', counter: new Uint8Array(16), length: 64 }, wrappedKey, probe));
  const c2 = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CTR', counter: new Uint8Array(16), length: 64 }, plainKey, probe));
  check('信封解出的密钥与原密钥等价', Buffer.from(c1).equals(Buffer.from(c2)));
  let wrongKeyRejected = false;
  try { await unwrapEncryptMetadata(wrapped, masterB); } catch { wrongKeyRejected = true; }
  check('换主密钥解不开（AES-GCM 认证）', wrongKeyRejected);
  let missingKeyRejected = false;
  try { await importCtrKey(wrapped, 'decrypt'); } catch { missingKeyRejected = true; }
  check('缺主密钥时明确报错，不拿密文当密钥', missingKeyRejected);
  check('历史明文记录仍可读（向后兼容）', (await importCtrKey(meta, 'decrypt')).key !== undefined);

  console.log('\n[8] 主密钥轮换过渡：用上一把密钥也能解旧信封');
  const prevA = await deriveFileMasterKey({ ENCRYPTION_MASTER_KEY: 'master-key-A' }, 'fallback');
  const curB = await deriveFileMasterKey({ ENCRYPTION_MASTER_KEY: 'master-key-B' }, 'fallback');
  const keySet = await deriveFileMasterKeys(
    { ENCRYPTION_MASTER_KEY: 'master-key-B', ENCRYPTION_MASTER_KEY_PREVIOUS: 'master-key-A' },
    'fallback',
  );
  check('deriveFileMasterKeys 返回 primary + previous',
    keySet.primary !== undefined && keySet.previous !== undefined);
  check('PREVIOUS 缺省时只返回 primary', (await deriveFileMasterKeys({ ENCRYPTION_MASTER_KEY: 'master-key-B' }, 'fallback')).previous === undefined);
  const wrappedByA = await wrapEncryptMetadata(meta, prevA);
  // 只用当前密钥 B 解旧信封 A → 应失败
  let curAloneRejected = false;
  try { await unwrapEncryptMetadata(wrappedByA, curB); } catch { curAloneRejected = true; }
  check('仅当前密钥解不开旧信封', curAloneRejected);
  // 用「当前+上一把」集合 → 回退到上一把应能解开
  const unwrappedViaSet = await unwrapEncryptMetadata(wrappedByA, keySet.primary, keySet.previous);
  check('带上一把密钥的集合能解旧信封', unwrappedViaSet.key_plain_text === meta.key_plain_text);
  // importCtrKey 走集合也能读旧信封
  const { key: setKey } = await importCtrKey(wrappedByA, 'decrypt', keySet);
  check('importCtrKey 接受密钥集合解旧信封', setKey !== undefined);
  // 单把 CryptoKey 仍兼容（不破坏既有调用）
  const { key: singleKey } = await importCtrKey(wrappedByA, 'decrypt', prevA);
  check('importCtrKey 仍接受单把密钥', singleKey !== undefined);
  // 集合里没有正确的上一把 → 仍失败（不静默错解）
  let wrongSetRejected = false;
  try { await unwrapEncryptMetadata(wrappedByA, curB, curB); } catch { wrongSetRejected = true; }
  check('集合里无正确上一把密钥时仍报错', wrongSetRejected);

  console.log('\n[9] v2 AEAD 信封元数据保留（version / file_id / AAD 绑定）');
  const aeadMeta = newEncryptMetadata('file-aead-42', true);
  const wrappedAead = await wrapEncryptMetadata(aeadMeta, masterA);
  const unwrappedAead = await unwrapEncryptMetadata(wrappedAead, masterA);
  check('解封保留 version=2', unwrappedAead.version === 2, String(unwrappedAead.version));
  check('解封保留 file_id', unwrappedAead.file_id === 'file-aead-42', String(unwrappedAead.file_id));
  check('解封形态无残留 key_wrapped/wrap_iv',
    !('key_wrapped' in unwrappedAead) && !('wrap_iv' in unwrappedAead));
  let resolved = null;
  try { resolved = await resolveFileKey(wrappedAead, 'decrypt', masterA); } catch (e) { check('信封 AEAD 元数据可解析', false, String(e)); }
  check('信封 AEAD 元数据可解析为 aead', resolved?.kind === 'aead');
  check('解析出的 AAD 元数据 file_id 完整', resolved?.meta?.file_id === 'file-aead-42');
} catch (e) {
  failed += 1;
  console.error('  ERROR', e);
} finally {
  rmSync(outDir, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
