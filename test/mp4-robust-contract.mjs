// MP4 解析的健壮性契约（真实执行，构造二进制盒子）。
//
// parseMp4 是整个媒体解析的入口，而它**没有外层 try/catch** —— 任何内部
// 越界读取都会抛到调用方，把「读元数据」变成「读元数据失败」。两个真实缺陷：
//
//   1. movieDuration 的 version=1 分支读 p+16..p+27，边界却只检查到 p+20。
//      size 合法但 payload 偏短的 mvhd → u32(p+24) 抛 RangeError。
//   2. sampleEntry 用 `fullPayload(stsd!)` 先解引用、判空写在之后。实测这个
//      写法**不致命**（JS 里 undefined + 4 = NaN，不抛错，随后 !stsd 短路返回），
//      但顺序是反的、依赖 NaN 传播，改成先判空是为了可读性与健壮性。
//      这一条不是 bug 修复，测试只保证行为不变。
//
// 跑法：npm run test:mp4-robust
import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(ROOT, '.tmpbuild', 'mp4r');
mkdirSync(dir, { recursive: true });
const out = path.join(dir, 'mp4.mjs');
await build({
  entryPoints: [path.join(ROOT, 'src/services/media/mp4.ts')],
  bundle: true, format: 'esm', platform: 'node', target: 'node20',
  outfile: out, logLevel: 'silent',
});
const { parseMp4, mp4Metadata } = await import(pathToFileURL(out).href);

let passed = 0; let failed = 0;
const check = (label, ok, detail) => {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
};

const box = (type, payload) => {
  const size = 8 + payload.length;
  return [(size>>>24)&0xff,(size>>>16)&0xff,(size>>>8)&0xff,size&0xff,
    ...Array.from(type).map(c => c.charCodeAt(0)), ...payload];
};
const FTYP = box('ftyp', [0x69,0x73,0x6f,0x6d, 0,0,2,0, 0x69,0x73,0x6f,0x6d, 0,0,0,0]);

// --- 1. 健康的 mp4：时长、编码、宽高都要读出来 ---
{
  // mvhd v0: vf(4)+ctime(4)+mtime(4)+timescale(4)+duration(4)+rest
  const mvhd = box('mvhd', [0,0,0,0, 0,0,0,0, 0,0,0,0, 0,0,0x03,0xe8, 0,0,0x27,0x10, 0,0,0,0]);
  // tkhd v0: vf(4)+ctime(4)+mtime(4)+trackId(4)+reserved(4)+duration(4)+reserved(8)+layer/alt/vol/res(4)+matrix(36)+width(4)+height(4)
  const tkhdPayload = [0,0,0,0, 0,0,0,0, 0,0,0,0, 0,0,0,1, 0,0,0,0, 0,0,0x27,0x10,
    ...new Array(8).fill(0), 0,0,0,0, ...new Array(36).fill(0), 0,0,0x02,0x80, 0,0,0x01,0x68];
  const tkhd = box('tkhd', tkhdPayload);
  const hdlr = box('hdlr', [0,0,0,0, 0,0,0,0, 0x76,0x69,0x64,0x65, 0,0,0,0,0,0,0,0, 0]);
  // stsd: vf+count(4)+entry: size(4)+format(4)+...  width@+32 height@+34
  const entryPayload = [...new Array(28).fill(0), 0x02,0x80, 0x01,0x68, ...new Array(8).fill(0)];
  const entry = box('avc1', entryPayload);
  const stsd = box('stsd', [0,0,0,0, 0,0,0,1, ...entry]);
  const stbl = box('stbl', stsd);
  const minf = box('minf', stbl);
  const mdia = box('mdia', [...hdlr, ...minf]);
  const trak = box('trak', [...tkhd, ...mdia]);
  const moov = box('moov', [...mvhd, ...trak]);
  const file = new Uint8Array([...FTYP, ...moov]);

  let r = null;
  try { r = parseMp4(file); } catch (e) { r = null; }
  check('健康文件能解析', r !== null);
  check('读到时长 10s', r?.duration === 10, 'got ' + r?.duration);
  check('读到视频编码 avc1', r?.tracks?.[0]?.codec === 'avc1', JSON.stringify(r?.tracks?.[0]));
  const meta = r ? mp4Metadata(r, 1024) : {};
  check('mp4Metadata 产出 music/video 前缀字段', Object.keys(meta).length > 0, JSON.stringify(meta).slice(0,120));
}

// --- 2. mvhd payload 偏短：不能再抛 RangeError ---
//
// 两个分支各有自己的边界：
//   v1：读 p+16(timescale)、p+20/p+24(duration) → 需要 p+28
//   v0：读 p+8(timescale)、p+12(duration)       → 需要 p+16
// 修复前 v1 只检查到 p+20、v0 只检查到 p+12，都会在最后 8 字节越界。
{
  // v1 布局：version=1 开头，之后 ctime(8) mtime(8) timescale(4) duration(8)
  const v1Full = [1,0,0,0, ...new Array(8).fill(0), ...new Array(8).fill(0),
    0,0,0x03,0xe8, 0,0,0,0, 0,0,0x27,0x10];
  // payload 28 是 v1 的最小可用长度（p+28 == end）
  for (const len of [24, 26]) {
    const mvhd = box('mvhd', v1Full.slice(0, len));
    const moov = box('moov', mvhd);
    const file = new Uint8Array([...FTYP, ...moov]);
    let threw = null, r = null;
    try { r = parseMp4(file); } catch (e) { threw = e.name + ': ' + e.message.slice(0,40); }
    check('mvhd v1 payload=' + len + '：不抛异常', threw === null, String(threw));
    check('mvhd v1 payload=' + len + '：不返回凭空的时长', r === null || r.duration === undefined,
      'duration=' + (r ? r.duration : 'null'));
  }
  // 边界另一侧：payload 刚好够（28）时应当读到时长
  {
    const mvhd = box('mvhd', v1Full);
    const moov = box('moov', mvhd);
    const file = new Uint8Array([...FTYP, ...moov]);
    const r = parseMp4(file);
    check('mvhd v1 payload=28：读到时长 10s', r?.duration === 10, 'duration=' + r?.duration);
  }
  // v0 布局：version=0
  const v0Full = [0,0,0,0, 0,0,0,0, 0,0,0,0, 0,0,0x03,0xe8, 0,0,0x27,0x10, 0,0,0,0];
  for (const len of [12, 14]) {
    const mvhd = box('mvhd', v0Full.slice(0, len));
    const moov = box('moov', mvhd);
    const file = new Uint8Array([...FTYP, ...moov]);
    let threw = null, r = null;
    try { r = parseMp4(file); } catch (e) { threw = e.name; }
    check('mvhd v0 payload=' + len + '：不抛异常', threw === null, String(threw));
    check('mvhd v0 payload=' + len + '：不返回凭空的时长', r === null || r.duration === undefined,
      'duration=' + (r ? r.duration : 'null'));
  }
  {
    const mvhd = box('mvhd', v0Full);
    const moov = box('moov', mvhd);
    const file = new Uint8Array([...FTYP, ...moov]);
    const r = parseMp4(file);
    check('mvhd v0 payload=24：读到时长 10s', r?.duration === 10, 'duration=' + r?.duration);
  }
}

// --- 3. 缺少 stsd 的轨道：不能再抛 TypeError ---
{
  const mvhd = box('mvhd', [0,0,0,0, 0,0,0,0, 0,0,0,0, 0,0,0x03,0xe8, 0,0,0x27,0x10, 0,0,0,0]);
  const tkhd = box('tkhd', [0,0,0,0, 0,0,0,0, 0,0,0,0, 0,0,0,1, 0,0,0,0, 0,0,0x27,0x10,
    ...new Array(8).fill(0), 0,0,0,0, ...new Array(36).fill(0), 0,0,0x02,0x80, 0,0,0x01,0x68]);
  const hdlr = box('hdlr', [0,0,0,0, 0,0,0,0, 0x76,0x69,0x64,0x65, 0,0,0,0,0,0,0,0, 0]);
  const mdia = box('mdia', hdlr);       // 只有 hdlr，没有 minf/stbl/stsd
  const trak = box('trak', [...tkhd, ...mdia]);
  const moov = box('moov', [...mvhd, ...trak]);
  const file = new Uint8Array([...FTYP, ...moov]);

  let threw = null, r = null;
  try { r = parseMp4(file); } catch (e) { threw = e.name + ': ' + e.message.slice(0,50); }
  check('无 stsd 的轨道：不抛异常', threw === null, String(threw));
  check('无 stsd 的轨道：仍能解析出轨道', Array.isArray(r?.tracks) && r.tracks.length === 1,
    JSON.stringify(r?.tracks));
  check('无 stsd 的轨道：codec 为空串', r?.tracks?.[0]?.codec === '', JSON.stringify(r?.tracks?.[0]));
  check('无 stsd 的轨道：时长仍然读到', r?.duration === 10, 'duration=' + r?.duration);
}

// --- 4. 极端输入不能崩 ---
{
  for (const n of [0, 1, 15, 16]) {
    let threw = null;
    try { parseMp4(new Uint8Array(n)); } catch (e) { threw = e.name; }
    check('短输入 ' + n + ' 字节：不抛', threw === null, 'threw ' + threw);
  }
}

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
