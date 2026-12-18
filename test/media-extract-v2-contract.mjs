/**
 * 媒体元数据扩展行为契约（审计 v5 #9）：PNG / WebP / HEIF 尺寸、
 * Ogg(vorbis) 流参数+标签+时长、MKV(WebM) 时长/分辨率/编码。
 * 直接对 src/services/media/extract.ts 的 extractMediaMeta 喂最小合成字节。
 */
import { createRequire } from 'node:module';
import * as esbuild from 'esbuild';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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

const dir = mkdtempSync(join(tmpdir(), 'cr-media-'));
const outfile = join(dir, 'extract.cjs');
writeFileSync(join(dir, 'pp.json'), JSON.stringify({ loader: { '.ts': 'ts' } }));
esbuild.buildSync({
  entryPoints: [join(import.meta.dirname, '..', 'src', 'services', 'media', 'extract.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile,
  logLevel: 'silent',
});
const { extractMediaMeta } = require(outfile);

// ---- 合成最小容器 ----
function u32be(n) {
  return [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
}
function box(type, payload) {
  const t = [...type].map((c) => c.charCodeAt(0));
  return [...u32be(payload.length + 8), ...t, ...payload];
}
function ascii(s) {
  return [...s].map((c) => c.charCodeAt(0));
}

// PNG：signature + IHDR(13B) + IEND
function png(w, h) {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const ihdr = [...u32be(13), ...ascii('IHDR'), ...u32be(w), ...u32be(h), 8, 2, 0, 0, 0, 0, 0, 0, 0];
  const iend = [...u32be(0), ...ascii('IEND')];
  return new Uint8Array([...sig, ...ihdr, ...iend]);
}

// WebP：RIFF + WEBP + VP8X(canvas w/h)
function webp(w, h) {
  const vp8xPayload = [0x10, 0, 0, 0, ...[(w - 1) & 0xff, (w - 1) >> 8 & 0xff, (w - 1) >> 16 & 0xff], ...[(h - 1) & 0xff, (h - 1) >> 8 & 0xff, (h - 1) >> 16 & 0xff]];
  const vp8x = [...ascii('VP8X'), ...u32be(vp8xPayload.length), ...vp8xPayload];
  const body = [...ascii('WEBP'), ...vp8x];
  const riff = [...ascii('RIFF'), ...u32be(body.length), ...body];
  return new Uint8Array(riff);
}

// HEIF：ftyp heic + meta(ispe)
function heif(w, h) {
  const ftyp = box('ftyp', [...ascii('heic'), ...u32be(0), ...ascii('mif1'), ...ascii('heic')]);
  const ispe = box('ispe', [...u32be(0), ...u32be(w), ...u32be(h)]);
  const ipco = box('ipco', ispe);
  const iprp = box('iprp', ipco);
  const meta = [0, 0, 0, 0, ...iprp]; // full box header
  const metaBox = box('meta', meta);
  return new Uint8Array([...ftyp, ...metaBox]);
}

// EBML：vint id + size
function eb(idBytes, payload) {
  return [...idBytes, ...ebSize(payload.length), ...payload];
}
function ebSize(n) {
  if (n < 127) return [0x80 | n];
  if (n < 16383) return [0x40 | ((n >> 8) & 0x7f), n & 0xff];
  return [0x20 | ((n >> 16) & 0x1f), (n >> 8) & 0xff, n & 0xff];
}
function float32(f) {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setFloat32(0, f);
  return [...b];
}
function mkv(durationSec, w, h) {
  const ebmlHeader = eb([0x1a, 0x45, 0xdf, 0xa3], eb([0x42, 0x82], ascii('matroska')));
  // 不写 TimecodeScale（解析器默认 1ms）；Duration 单位 = timecodeScale = ms
  const duration = eb([0x44, 0x89], float32(durationSec * 1000));
  const info = eb([0x15, 0x49, 0xa9, 0x66], duration);
  // EBML 无符号整数 payload = 大端最小字节
  const video = eb([0xe0], [...eb([0xb0], [(w >> 8) & 0xff, w & 0xff]), ...eb([0xba], [(h >> 8) & 0xff, h & 0xff])]);
  const track = eb([0xae], [...eb([0x83], [1]), ...eb([0x86], ascii('V_VP9')), ...video]);
  const tracks = eb([0x16, 0x54, 0xae, 0x6b], track);
  const segment = eb([0x18, 0x53, 0x80, 0x67], [...info, ...tracks]);
  return new Uint8Array([...ebmlHeader, ...segment]);
}

// Ogg vorbis：页1 ID header + 页2 注释头；尾页 granule
function oggPage(granuleLo, segments) {
  const segTable = segments.map((s) => s.length);
  const body = segments.flat();
  const head = [
    0x4f, 0x67, 0x67, 0x53, 0, 0, // 'OggS', version, header_type
    granuleLo & 0xff, (granuleLo >> 8) & 0xff, (granuleLo >> 16) & 0xff, (granuleLo >> 24) & 0xff, 0, 0, 0, 0,
    1, 0, 0, 0, // serial
    0, 0, 0, 0, // seq
    0, 0, 0, 0, // CRC（解析器不校验）
    segments.length,
    ...segTable,
  ];
  return [...head, ...body];
}
function le32(n) {
  return [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >> 24) & 0xff];
}
function le32str(s) {
  return [...le32(s.length), ...ascii(s)];
}
function ogg(rate, title) {
  const id = [0x01, ...ascii('vorbis'), ...le32(0), 2, ...le32(rate), ...le32(128000), 0x2c, 1];
  const comments = [0x03, ...ascii('vorbis'), ...le32(1), ...le32str(`TITLE=${title}`), 1];
  const page1 = oggPage(0, [id]);
  const page2 = oggPage(0, [comments]);
  // 尾页：granule = rate * seconds（5 秒）
  const tailPage = oggPage(rate * 5, [[0x00]]);
  return {
    head: new Uint8Array([...page1, ...page2]),
    tail: new Uint8Array(tailPage),
  };
}

// ---- 行为断言 ----
const enabled = { exif: true, music: true, ffprobe: true };

{
  const r = extractMediaMeta({ name: 'a.png', head: png(640, 480), tail: null, totalSize: 1000, enabled });
  check('PNG 尺寸 exif:x/y', r?.metadata['exif:x'] === '640' && r?.metadata['exif:y'] === '480', JSON.stringify(r?.metadata));
  check('PNG format 标注', r?.metadata['stream:formatLong'] === 'Portable Network Graphics');
}
{
  const r = extractMediaMeta({ name: 'a.webp', head: webp(1200, 800), tail: null, totalSize: 1000, enabled });
  check('WebP 尺寸', r?.metadata['exif:x'] === '1200' && r?.metadata['exif:y'] === '800', JSON.stringify(r?.metadata));
}
{
  const r = extractMediaMeta({ name: 'a.heic', head: heif(1920, 1080), tail: null, totalSize: 1000, enabled });
  check('HEIF 尺寸', r?.metadata['exif:x'] === '1920' && r?.metadata['exif:y'] === '1080', JSON.stringify(r?.metadata));
}
{
  const r = extractMediaMeta({ name: 'a.mkv', head: mkv(90, 1280, 720), tail: null, totalSize: 90_000_000, enabled });
  check('MKV 时长 ~90s', Math.abs(parseFloat(r?.metadata['stream:duration'] ?? '0') - 90) < 0.2, JSON.stringify(r?.metadata));
  check('MKV 分辨率', r?.metadata['stream:stream_0_video_width'] === '1280' && r?.metadata['stream:stream_0_video_height'] === '720');
  check('MKV 编码 vp9', r?.metadata['stream:stream_0_video_codec'] === 'vp9');
}
{
  const o = ogg(44100, 'Song');
  const r = extractMediaMeta({ name: 'a.ogg', head: o.head, tail: o.tail, totalSize: 10_000_000, enabled });
  check('Ogg 采样率', r?.metadata['stream:stream_0_audio_samplerate'] === '44100', JSON.stringify(r?.metadata));
  check('Ogg 标题', r?.metadata['stream:tag_title'] === 'Song');
  check('Ogg 时长 ~5s', Math.abs(parseFloat(r?.metadata['stream:duration'] ?? '0') - 5) < 0.2, JSON.stringify(r?.metadata));
}
{
  // 开关关掉时 PNG 不抽
  const r = extractMediaMeta({ name: 'a.png', head: png(640, 480), tail: null, totalSize: 1000, enabled: { exif: false, music: false, ffprobe: false } });
  check('全关时返回 null', r === null);
}

rmSync(dir, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
