// 媒体解析器的 fuzz 契约：任何输入都不能抛出未捕获异常。
//
// parseMp4 / parseId3 / parseFlac 都直接吃外部文件字节，而且调用方
// （extractMediaMeta、cover.ts）**没有 try/catch**。任何一处 RangeError /
// TypeError 冒出来，就是「读元数据」变成「读元数据失败」，整段元数据丢失。
//
// 这里用确定性伪随机（固定种子，可复现）生成大量畸形输入，要求三件事：
//   1. 不抛异常
//   2. 返回 null 或结构完整的对象
//   3. 解析器不能死循环（用超时兜底：单次调用 > 1s 记为失败）
//
// ⚠️ 关于这类测试的作用边界（实测确认，别高估）：
// 把 mp4.ts 的边界检查还原成修复前（p+20 / p+12）后，这个 fuzz **仍然全绿** ——
// 随机变异极少恰好命中「mvhd 的 size 合法但 payload 偏短」这种精确形态。
//
// 所以 fuzz 的价值是「兜底扫描未预料的崩溃」，**不能**替代针对性用例。
// 真正的回归护栏是 test/mp4-robust-contract.mjs 里手写的那几个畸形盒子
// （已用反向验证确认会变红）。两者互补：fuzz 覆盖广度，定点用例保证深度。
//
// 跑法：npm run test:media-fuzz
import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(ROOT, '.tmpbuild', 'medfuzz');
mkdirSync(dir, { recursive: true });

const bundles = {};
for (const [name, entry] of [
  ['mp4', 'src/services/media/mp4.ts'],
  ['id3', 'src/services/media/id3.ts'],
  ['flac', 'src/services/media/flac.ts'],
  ['exif', 'src/services/media/exif.ts'],
]) {
  const out = path.join(dir, name + '.mjs');
  await build({ entryPoints: [path.join(ROOT, entry)], bundle: true, format: 'esm', platform: 'node', target: 'node20', outfile: out, logLevel: 'silent' });
  bundles[name] = await import(pathToFileURL(out).href);
}

let passed = 0; let failed = 0;
const check = (label, ok, detail) => {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
};

// 确定性 PRNG（xorshift32），保证失败可复现
let seed = 0x12345678;
const rnd = () => {
  seed ^= seed << 13; seed >>>= 0;
  seed ^= seed >>> 17;
  seed ^= seed << 5;  seed >>>= 0;
  return seed;
};
const randBytes = (n) => {
  const a = new Uint8Array(n);
  for (let i = 0; i < n; i += 1) a[i] = rnd() & 0xff;
  return a;
};

// 每个解析器都套一层：超时 + 捕获
function run(name, fn) {
  const t0 = Date.now();
  let threw = null, value = undefined;
  try { value = fn(); } catch (e) { threw = e.constructor.name + ': ' + String(e.message).slice(0, 60); }
  const ms = Date.now() - t0;
  return { name, threw, value, ms };
}

// --- 1. 纯随机字节：大量样本 ---
{
  let bad = [];
  for (let i = 0; i < 400; i += 1) {
    const n = 1 + (rnd() % 200);
    const b = randBytes(n);
    for (const [name, M] of Object.entries(bundles)) {
      const fn = name === 'mp4' ? () => M.parseMp4(b, n)
        : name === 'id3' ? () => M.parseId3(b, b)
        : name === 'flac' ? () => M.parseFlac(b)
        : () => M.parseExif(b);
      const r = run(name, fn);
      if (r.threw) bad.push(name + ' len=' + n + ' -> ' + r.threw);
      if (r.ms > 1000) bad.push(name + ' len=' + n + ' -> slow ' + r.ms + 'ms');
    }
  }
  check('400 组随机字节：四个解析器均不抛异常且不卡死', bad.length === 0, bad.slice(0, 5).join(' | '));
}

// --- 2. 带正确魔数的随机内容（进入解析主路径）---
{
  let bad = [];
  for (let i = 0; i < 200; i += 1) {
    const n = 16 + (rnd() % 300);
    const body = randBytes(n);
    // mp4: ftyp 开头
    const mp4 = new Uint8Array(n); mp4.set(body); mp4.set([0,0,0,0x18,0x66,0x74,0x79,0x70], 0);
    // id3: "ID3" + 版本 + 同步安全 size
    const id3 = new Uint8Array(n); id3.set(body); id3.set([0x49,0x44,0x33,4,0,0,0,0,0,0x10], 0);
    // flac: "fLaC"
    const flac = new Uint8Array(n); flac.set(body); flac.set([0x66,0x4c,0x61,0x43], 0);
    // jpeg/exif: SOI + APP1 "Exif"
    const exif = new Uint8Array(n); exif.set(body); exif.set([0xff,0xd8,0xff,0xe1,0x00,0x20,0x45,0x78,0x69,0x66,0,0], 0);

    for (const [name, buf] of [['mp4', mp4], ['id3', id3], ['flac', flac], ['exif', exif]]) {
      const M = bundles[name];
      const fn = name === 'mp4' ? () => M.parseMp4(buf, n)
        : name === 'id3' ? () => M.parseId3(buf, buf)
        : name === 'flac' ? () => M.parseFlac(buf)
        : () => M.parseExif(buf);
      const r = run(name, fn);
      if (r.threw) bad.push(name + ' -> ' + r.threw);
      if (r.ms > 1000) bad.push(name + ' slow ' + r.ms + 'ms');
    }
  }
  check('200 组带正确魔数的畸形内容：均不抛异常', bad.length === 0, bad.slice(0, 5).join(' | '));
}

// --- 3. 结构化变异：合法 mp4 的 box size 被随机篡改 ---
{
  const box = (type, payload) => {
    const size = 8 + payload.length;
    return [(size>>>24)&0xff,(size>>>16)&0xff,(size>>>8)&0xff,size&0xff,
      ...Array.from(type).map(c => c.charCodeAt(0)), ...payload];
  };
  const FTYP = box('ftyp', [0x69,0x73,0x6f,0x6d, 0,0,2,0, 0x69,0x73,0x6f,0x6d, 0,0,0,0]);
  const mvhd = box('mvhd', [0,0,0,0, 0,0,0,0, 0,0,0,0, 0,0,0x03,0xe8, 0,0,0x27,0x10, 0,0,0,0]);
  const moov = box('moov', mvhd);
  const base = [...FTYP, ...moov];

  let bad = [];
  for (let i = 0; i < 300; i += 1) {
    const b = new Uint8Array(base);
    // 随机改 1-3 个字节（主要命中 size 字段）
    const k = 1 + (rnd() % 3);
    for (let j = 0; j < k; j += 1) b[rnd() % b.length] = rnd() & 0xff;
    const r = run('mp4', () => bundles.mp4.parseMp4(b, b.length));
    if (r.threw) bad.push('byteflip -> ' + r.threw);
  }
  check('300 次字节级变异：parseMp4 不抛异常', bad.length === 0, bad.slice(0, 5).join(' | '));
}

// --- 4. 返回结构完整性 ---
{
  const b = randBytes(64);
  b.set([0x49,0x44,0x33,4,0,0,0,0,0,0x10], 0);
  const r = bundles.id3.parseId3(b, b);
  check('id3 返回值要么 null 要么带 tags', r === null || (r && typeof r.tags === 'object'));

  const f = randBytes(64);
  f.set([0x66,0x4c,0x61,0x43], 0);
  const rf = bundles.flac.parseFlac(f);
  check('flac 返回值要么 null 要么带 tags', rf === null || (rf && typeof rf.tags === 'object'));

  const m = randBytes(64);
  m.set([0,0,0,0x18,0x66,0x74,0x79,0x70], 0);
  const rm = bundles.mp4.parseMp4(m, 64);
  check('mp4 返回值要么 null 要么带 tracks 数组', rm === null || Array.isArray(rm.tracks));
}

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
