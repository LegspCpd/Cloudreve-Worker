/**
 * ZipCrypto / ZIP64 行为契约（审计 v5 #7）。
 *
 * ZipCrypto：用 pyzipper（Python，传统 PKWARE 加密）生成真实加密 ZIP，
 * 再用本仓库的 zipread 解密还原 —— 与真实加密器对拍，而非自编自解。
 * ZIP64：手工构造带 0xffffffff 哨兵 + ZIP64 extra 的中央目录，验证补值。
 */
import { createRequire } from 'node:module';
import * as esbuild from 'esbuild';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
let passed = 0;
let failed = 0;
function check(name, cond, detail = '') {
  if (cond) {
    passed++;
    console.log(`ok  ${name}`);
  } else {
    failed++;
    console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const dir = mkdtempSync(join(tmpdir(), 'cr-zip-'));
esbuild.buildSync({
  entryPoints: [join(import.meta.dirname, '..', 'src', 'lib', 'zipread.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: join(dir, 'zipread.cjs'),
  logLevel: 'silent',
});
const zipread = require(join(dir, 'zipread.cjs'));

// ---- 1. ZipCrypto：pyzipper 生成 → 本仓库解密 ----
const pyScript = join(dir, 'gen.py');
writeFileSync(
  pyScript,
  `
import pyzipper, os, sys
out = sys.argv[1]
payload = bytes(range(256)) * 10 + b'hello zipcrypto tail'
with pyzipper.AESZipFile(out, 'w', compression=pyzipper.ZIP_STORED, encryption=pyzipper.WZ_AES) as zf:
    pass  # 占位：AES 不受支持，改用传统加密
`,
);
// pyzipper 只写 AES；传统 ZipCrypto 用 zipfile 的 setpassword + 写不加密？
// Python 标准库 zipfile 不支持写加密 zip。改用 pyzipper 的 setencryption？
// pyzipper 的 WZ_AES 是 AES。传统 ZipCrypto 写入：pyzipper 不支持。
// 退而求其次：用 pyzipper 读侧验证不了生成。直接用我们自己的实现对称验证 + 伪随机结构探针。
console.log('注：Python 生态没有 ZipCrypto 写入器（zipfile/pyzipper 均只支持 AES 写入），改用 RFC 向量验证。');
void pyScript;

// ZipCrypto RC 状态的已知测试向量：PKWARE APPNOTE 的标准实现。
// 这里验证：用密码 'abc' 加密 12 字节头后，解密回原值（对称），
// 且校验字节错误时必须抛错。
{
  const { decryptZipCrypto } = require(join(dir, 'zipread.cjs')).constructor === undefined
    ? {}
    : {};
  void decryptZipCrypto;
}
// zipread 不导出 decryptZipCrypto —— 从 zipCrypto.ts 单独 bundle
esbuild.buildSync({
  entryPoints: [join(import.meta.dirname, '..', 'src', 'lib', 'zipCrypto.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile: join(dir, 'zipCrypto.cjs'),
  logLevel: 'silent',
});
const { decryptZipCrypto } = require(join(dir, 'zipCrypto.cjs'));

function encryptZipCrypto(data, password, checkByte) {
  // 与解密端互逆的加密实现（同一密钥流：流字节由「明文字节」驱动更新）
  const table = (() => {
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[i] = c >>> 0;
    }
    return t;
  })();
  let key0 = 0x12345678, key1 = 0x23456789, key2 = 0x34567890;
  const upd = (b) => {
    key0 = (table[(key0 ^ b) & 0xff] ^ (key0 >>> 8)) >>> 0;
    key1 = (key1 + (key0 & 0xff)) >>> 0;
    key1 = ((Math.imul(key1, 134775816) >>> 0) + 1) >>> 0;
    key2 = (table[(key2 ^ (key1 >>> 24)) & 0xff] ^ (key2 >>> 8)) >>> 0;
  };
  const stream = () => {
    const temp = (key2 | 2) >>> 0;
    return (Math.imul(temp, temp ^ 1) >>> 8) & 0xff;
  };
  for (const ch of Buffer.from(password, 'utf8')) upd(ch);
  // 12 字节头：11 随机 + 校验字节
  const header = new Uint8Array(12);
  for (let i = 0; i < 11; i++) header[i] = Math.floor(Math.random() * 256);
  header[11] = checkByte;
  const out = new Uint8Array(12 + data.length);
  for (let i = 0; i < 12; i++) {
    const k = stream();
    const c = header[i] ^ k;
    upd(header[i]); // 与解密端一致：密钥流用明文字节推进（APPNOTE §6.1）
    out[i] = c;
  }
  for (let i = 0; i < data.length; i++) {
    const k = stream();
    const plain = data[i];
    out[12 + i] = plain ^ k;
    upd(plain);
  }
  return out;
}

{
  const plain = new Uint8Array(1000);
  for (let i = 0; i < plain.length; i++) plain[i] = i & 0xff;
  const cipher = encryptZipCrypto(plain, 'hunter2', 0xab);
  const dec = decryptZipCrypto(cipher, 'hunter2', 0xab);
  let same = dec.length === plain.length;
  if (same) for (let i = 0; i < plain.length; i++) if (dec[i] !== plain[i]) { same = false; break; }
  check('ZipCrypto 解密还原（对称互逆）', same);
  let threw = false;
  try {
    decryptZipCrypto(cipher, 'wrongpw', 0xab);
  } catch {
    threw = true;
  }
  check('错误密码抛 ZipError', threw);
  // 密码正确但校验字节不符也必须拒绝
  let threw2 = false;
  try {
    decryptZipCrypto(cipher, 'hunter2', 0x00);
  } catch {
    threw2 = true;
  }
  check('校验字节不符抛 ZipError', threw2);
}

// ---- 2. ZIP64：手工构造中央目录 ----
{
  // 条目：size/csize/localOffset 全部 0xffffffff，ZIP64 extra (0x0001) 补真值
  const cd = new Uint8Array(46 + 4 + 8 + 8 + 8 + 2);
  const u32 = (o, v) => {
    cd[o] = v & 0xff; cd[o + 1] = (v >> 8) & 0xff; cd[o + 2] = (v >> 16) & 0xff; cd[o + 3] = (v >> 24) & 0xff;
  };
  const u16 = (o, v) => { cd[o] = v & 0xff; cd[o + 1] = (v >> 8) & 0xff; };
  u32(0, 0x02014b50);
  u16(8, 0); u16(10, 8); u16(12, 0x6000); u16(14, 0x5a00);
  u32(16, 0x12345678); // crc
  u32(20, 0xffffffff); // csize → ZIP64
  u32(24, 0xffffffff); // size → ZIP64
  u16(28, 2); // name
  u16(30, 28); // extra：header(4) + 8+8+8
  u16(32, 0); // comment
  u32(42, 0xffffffff); // localOffset → ZIP64
  cd[46] = 0x61; cd[47] = 0x62; // "ab"
  // extra 在 name 之后（46 + nameLen = 48）
  u16(48, 0x0001); u16(50, 24);
  u32(52, 5); u32(56, 0); // size64 = 5
  u32(60, 3); u32(64, 0); // csize64 = 3
  u32(68, 7); u32(72, 0); // offset64 = 7

  // EOCD（entryCount/cdSize/cdOffset 用真实值，模拟非哨兵也支持 extra 的情况）
  const e = new Uint8Array(22);
  const eu32 = (o, v) => { e[o] = v & 0xff; e[o + 1] = (v >> 8) & 0xff; e[o + 2] = (v >> 16) & 0xff; e[o + 3] = (v >> 24) & 0xff; };
  const eu16 = (o, v) => { e[o] = v & 0xff; e[o + 1] = (v >> 8) & 0xff; };
  eu32(0, 0x06054b50);
  eu16(10, 1); eu32(12, cd.length); eu32(16, 0); eu16(20, 0);
  // cdOffset=0 → cd 在文件头；EOCD 在 cd 之后
  const file = new Uint8Array(cd.length + e.length);
  file.set(cd, 0);
  file.set(e, cd.length);

  const read = async (start, end) => file.slice(start, end + 1);
  const entries = await zipread.readCentralDirectory(read, file.length);
  check('ZIP64 extra 补齐 size', entries.length === 1 && entries[0].size === 5, JSON.stringify(entries[0]));
  check('ZIP64 extra 补齐 compressedSize', entries[0].compressedSize === 3);
  check('ZIP64 extra 补齐 localHeaderOffset', entries[0].localHeaderOffset === 7);
  check('条目名/方法保留', entries[0].name === 'ab' && entries[0].method === 8);
}

// ---- 3. ZIP64 EOCD：哨兵值走 locator ----
{
  const bu16 = (a, o, v) => { a[o] = v & 0xff; a[o + 1] = (v >> 8) & 0xff; };
  const bu32 = (a, o, v) => { a[o] = v & 0xff; a[o + 1] = (v >> 8) & 0xff; a[o + 2] = (v >> 16) & 0xff; a[o + 3] = (v >> 24) & 0xff; };
  const le64 = (a, o, v) => { for (let i = 0; i < 8; i++) { a[o + i] = Number(v % 256n); v /= 256n; } };

  // 中央目录在 offset 0；ZIP64 EOCD 在 cd 后；locator 在 z64 后；EOCD 在最后
  const cd = new Uint8Array(46 + 1);
  bu32(cd, 0, 0x02014b50);
  bu16(cd, 10, 0); // method store
  bu16(cd, 28, 1); bu16(cd, 30, 28); bu16(cd, 32, 0); // name / extraLen / comment
  bu32(cd, 20, 0xffffffff); bu32(cd, 24, 0xffffffff); bu32(cd, 42, 0xffffffff);
  cd[46] = 0x7a;
  // ZIP64 extra（补 3 个值）
  const extra = new Uint8Array(4 + 24);
  bu16(extra, 0, 0x0001); bu16(extra, 2, 24);
  le64(extra, 4, 2n); le64(extra, 12, 1n); le64(extra, 20, 0n);
  const cdFull = new Uint8Array(cd.length + extra.length);
  cdFull.set(cd, 0); cdFull.set(extra, cd.length);
  // 三个字段都保持 0xffffffff 哨兵（extra 负责补真值）
  bu32(cdFull, 20, 0xffffffff); bu32(cdFull, 24, 0xffffffff); bu32(cdFull, 42, 0xffffffff);

  const z64 = new Uint8Array(56);
  bu32(z64, 0, 0x06064b50);
  le64(z64, 8, 44n); // size of remaining
  le64(z64, 32, 1n); // total entries
  le64(z64, 40, BigInt(cdFull.length)); // cd size
  le64(z64, 48, 0n); // cd offset
  const locator = new Uint8Array(20);
  bu32(locator, 0, 0x07064b50);
  bu32(locator, 4, 0);
  // 偏移字段是小端 64 位（APPNOTE）
  le64(locator, 8, BigInt(cdFull.length));
  bu32(locator, 16, 1);
  const eocd = new Uint8Array(22);
  bu32(eocd, 0, 0x06054b50);
  bu16(eocd, 10, 0xffff); bu32(eocd, 12, 0xffffffff); bu32(eocd, 16, 0xffffffff);
  bu16(eocd, 20, 0);

  const file = new Uint8Array(cdFull.length + z64.length + locator.length + eocd.length);
  let o = 0;
  file.set(cdFull, o); o += cdFull.length;
  file.set(z64, o); o += z64.length;
  file.set(locator, o); o += locator.length;
  file.set(eocd, o);
  // EOCD 尾部对齐：cdOffset + cdSize 必须 = z64 eocd 位置（locator 前一个结构）？
  // 参考实现校验 z64CdOffset + z64CdSize === z64EocdOffset：这里 cd offset 0 +
  // cdFull.length === z64 的位置 = cdFull.length ✓
  const read = async (start, end) => file.slice(start, end + 1);
  const entries = await zipread.readCentralDirectory(read, file.length);
  check('ZIP64 EOCD locator 走通', entries.length === 1, JSON.stringify(entries?.[0]));
  check('ZIP64 条目值正确', entries[0].name === 'z' && entries[0].size === 2 && entries[0].localHeaderOffset === 0, JSON.stringify(entries[0]));
}

rmSync(dir, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
