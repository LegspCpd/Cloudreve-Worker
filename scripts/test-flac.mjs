/**
 * FLAC 元数据解析的单测（`src/services/media/flac.ts`）。
 *
 * 手写最小 FLAC 字节流：`fLaC` magic + STREAMINFO + VORBIS_COMMENT + PICTURE。
 * 不依赖真实音频文件 —— 解析器只看结构，构造的字节能覆盖「正常 / 缺块 /
 * 截断 / 非 FLAC」四种形态，真文件反而不好塞进仓库。
 *
 * 跑法：`npm run test:flac`
 */
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = mkdtempSync(path.join(os.tmpdir(), 'flac-'));

let passed = 0;
let failed = 0;

function check(label, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${label}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${label}\n        实际 ${JSON.stringify(actual)}\n        期望 ${JSON.stringify(expected)}`);
  }
}

// --- 构造字节流 ----------------------------------------------------------

const enc = new TextEncoder();

function blockHeader(type, len, isLast) {
  return new Uint8Array([
    (isLast ? 0x80 : 0) | type,
    (len >> 16) & 0xff,
    (len >> 8) & 0xff,
    len & 0xff,
  ]);
}

/** STREAMINFO：44100 Hz / 2ch / 16bit / 10 秒（441000 样本）。 */
function streamInfo() {
  const b = new Uint8Array(34);
  b[0] = 0x10; b[1] = 0x00; // min block 4096
  b[2] = 0x10; b[3] = 0x00; // max block 4096
  b[10] = 0x0a; // sampleRate >> 12
  b[11] = 0xc4; // (sampleRate >> 4) & 0xff
  b[12] = 0x42; // 高 4 位是 sampleRate 低 4 位，接着 channels-1，最后 bps 最高位
  b[13] = 0xf0; // bps 低 4 位 + totalSamples 高位
  b[14] = 0x00;
  b[15] = 0x06; // 441000 >> 16
  b[16] = 0xba;
  b[17] = 0xa8;
  return b;
}

function vorbisComment(pairs) {
  const vendor = enc.encode('unit-test');
  const parts = [];
  parts.push(u32le(vendor.length), vendor, u32le(pairs.length));
  for (const p of pairs) {
    const bytes = enc.encode(p);
    parts.push(u32le(bytes.length), bytes);
  }
  return concatBytes(parts);
}

function u32le(n) {
  return new Uint8Array([n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >> 24) & 0xff]);
}

function u32be(n) {
  return new Uint8Array([(n >> 24) & 0xff, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]);
}

function picture() {
  const mime = enc.encode('image/png');
  const desc = new Uint8Array(0);
  const data = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
  return concatBytes([
    u32be(3), // front cover
    u32be(mime.length), mime,
    u32be(desc.length), desc,
    u32be(1), u32be(1), u32be(24), u32be(0), // w/h/depth/colors
    u32be(data.length), data,
  ]);
}

function concatBytes(parts) {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let p = 0;
  for (const part of parts) {
    out.set(part, p);
    p += part.length;
  }
  return out;
}

function buildFlac({ withComment = true, withPicture = true, truncateAt = null } = {}) {
  const blocks = [];
  blocks.push(blockHeader(0, 34, !withComment && !withPicture), streamInfo());
  if (withComment) {
    const body = vorbisComment(['TITLE=Test Song', 'ARTIST=Unit Artist', 'ALBUM=Demo', 'DATE=2024']);
    blocks.push(blockHeader(4, body.length, !withPicture), body);
  }
  if (withPicture) {
    const body = picture();
    blocks.push(blockHeader(6, body.length, true), body);
  }
  const all = concatBytes([enc.encode('fLaC'), ...blocks]);
  return truncateAt === null ? all : all.slice(0, truncateAt);
}

// --- 测试 ----------------------------------------------------------------

try {
  const bundlePath = path.join(outDir, 'flac.mjs');
  await build({
    entryPoints: [path.join(ROOT, 'src/services/media/flac.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    outfile: bundlePath,
    logLevel: 'silent',
  });
  const { parseFlac } = await import(`file://${bundlePath}`);

  console.log('\n[1] 完整文件');
  const full = parseFlac(buildFlac());
  check('识别为 FLAC', full !== null, true);
  check('采样率', full?.tags['music:sample_rate'], '44100');
  check('声道', full?.tags['music:channels'], '2');
  check('位深', full?.tags['music:bit_depth'], '16');
  check('时长（441000/44100）', full?.tags['music:duration'], '10.00');
  check('标题', full?.tags['music:title'], 'Test Song');
  check('艺术家', full?.tags['music:artist'], 'Unit Artist');
  check('专辑', full?.tags['music:album'], 'Demo');
  check('年份', full?.tags['music:year'], '2024');
  check('封面存在', full?.cover?.bytes.length, 4);
  check('封面扩展名', full?.cover?.ext, 'png');

  console.log('\n[2] 只有 STREAMINFO');
  const bare = parseFlac(buildFlac({ withComment: false, withPicture: false }));
  check('仍能解析采样信息', bare?.tags['music:sample_rate'], '44100');
  check('没有封面', bare?.cover, undefined);

  console.log('\n[3] 边界');
  check('非 FLAC 返回 null', parseFlac(enc.encode('not a flac file at all')), null);
  check('空输入返回 null', parseFlac(new Uint8Array(0)), null);
  // 截断在 VORBIS_COMMENT 中间：不该抛错，已读到的块仍然有效
  const truncated = parseFlac(buildFlac({ truncateAt: 50 }));
  check('截断不抛错', truncated !== null, true);
  check('截断仍有采样率', truncated?.tags['music:sample_rate'], '44100');
  check('截断时没有标题', truncated?.tags['music:title'], undefined);

  console.log(
    `\n${failed === 0 ? '全部通过' : `${failed} 项不通过`}（${passed} 项通过，${failed} 项失败）`,
  );
  process.exitCode = failed === 0 ? 0 : 1;
} finally {
  rmSync(outDir, { recursive: true, force: true });
}
