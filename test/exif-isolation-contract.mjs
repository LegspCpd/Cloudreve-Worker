// EXIF 解析的**故障隔离**契约。
//
// 一张照片的 EXIF 里有多段互不相干的子结构：IFD0（机身/型号）、ExifIFD
// （光圈/快门/ISO/时间）、GPS IFD、以及 JPEG 的 SOF（宽高兜底）。
// 这些指针全部来自文件本身 —— 文件损坏、被截断、或被人为伪造时，某个指针
// 越界是完全可能的。
//
// 修复前：GPS / ExifIFD 解析抛出的 RangeError 会冒到 parseExif 外层唯一的
// try/catch，**连带跳过后面的 SOF 分辨率兜底**。结果是一张 GPS 字段坏掉的
// 手机照片，连宽高都读不出来（宽高直接影响前端缩略图布局）。
//
// 修复后：两个子结构各自就地隔离，坏一个只丢自己的字段。
//
// 跑法：npm run test:exif-isolation
import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(ROOT, '.tmpbuild', 'exifiso');
mkdirSync(dir, { recursive: true });
const out = path.join(dir, 'exif.mjs');
await build({
  entryPoints: [path.join(ROOT, 'src/services/media/exif.ts')],
  bundle: true, format: 'esm', platform: 'node', target: 'node20',
  outfile: out, logLevel: 'silent',
});
const { parseExif } = await import(pathToFileURL(out).href);

let passed = 0; let failed = 0;
const check = (label, ok, detail) => {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
};

// 造一张 JPEG：IFD0(Make/Model) + 可选 ExifIFD 指针 + 可选 GPS 指针 + SOF0(宽高)
function buildJpeg({ exifPtrOff, gpsPtrOff, withSof = true } = {}) {
  const bytes = [0x49,0x49,42,0, 8,0,0,0];
  const entries = [
    [0x010f,2,4,[0x41,0x58,0,0]],   // Make "AX"
    [0x0110,2,4,[0x4d,0x31,0,0]],   // Model "M1"
  ];
  if (exifPtrOff !== undefined) entries.push([0x8769,4,1,[exifPtrOff&0xff,(exifPtrOff>>8)&0xff,0,0]]);
  if (gpsPtrOff !== undefined) entries.push([0x8825,4,1,[gpsPtrOff&0xff,(gpsPtrOff>>8)&0xff,0,0]]);
  bytes.push(entries.length & 0xff, 0);
  for (const [tag,type,count,val] of entries) {
    bytes.push(tag&0xff,(tag>>8)&0xff, type,0, count,0,0,0, ...val);
  }
  bytes.push(0,0,0,0);

  const payload = [0x45,0x78,0x69,0x66,0,0, ...bytes];
  const len = payload.length + 2;
  const app1 = [0xff,0xe1,(len>>8)&0xff,len&0xff, ...payload];

  const parts = [0xff,0xd8, ...app1];
  if (withSof) {
    // SOF0: FF C0 00 11 08 height(2) width(2) ...
    const sof = [0xff,0xc0, 0x00,0x11, 0x08, 0x02,0x58, 0x03,0x20, 0x03, 1,0x22,0,2,0x11,1,3,0x11,1];
    parts.push(...sof);
  }
  parts.push(0xff,0xd9);
  return new Uint8Array(parts);
}

// --- 1. 基准：健康文件能读出没被破坏的字段 ---
{
  const r = parseExif(buildJpeg());
  check('健康文件：读到 Make', r?.tags['exif:camera_make'] === 'AX', JSON.stringify(r));
  check('健康文件：读到 Model', r?.tags['exif:camera_model'] === 'M1');
  check('健康文件：SOF 宽高兜底生效', r?.tags['exif:x'] === '800' && r?.tags['exif:y'] === '600',
    r ? (r.tags['exif:x'] + 'x' + r.tags['exif:y']) : 'null');
}

// --- 2. GPS 指针越界：GPS 字段丢了，但宽高必须还在 ---
for (const bad of [9999, 65535]) {
  const r = parseExif(buildJpeg({ gpsPtrOff: bad }));
  check('GPS 指针越界(' + bad + ')：主字段仍在', r?.tags['exif:camera_make'] === 'AX');
  check('GPS 指针越界(' + bad + ')：**宽高不再丢失**', r?.tags['exif:x'] === '800' && r?.tags['exif:y'] === '600',
    r ? (r.tags['exif:x'] + 'x' + r.tags['exif:y']) : 'null');
  check('GPS 指针越界(' + bad + ')：不含坐标', r?.tags['exif:latitude'] === undefined);
}

// --- 3. ExifIFD 指针越界：同 ---
for (const bad of [9999, 65535]) {
  const r = parseExif(buildJpeg({ exifPtrOff: bad }));
  check('ExifIFD 指针越界(' + bad + ')：主字段仍在', r?.tags['exif:camera_make'] === 'AX');
  check('ExifIFD 指针越界(' + bad + ')：宽高仍在', r?.tags['exif:x'] === '800' && r?.tags['exif:y'] === '600',
    r ? (r.tags['exif:x'] + 'x' + r.tags['exif:y']) : 'null');
}

// --- 4. 两个都坏：依然不能崩，宽高仍要读到 ---
{
  const r = parseExif(buildJpeg({ exifPtrOff: 65535, gpsPtrOff: 65535 }));
  check('两个子 IFD 都坏：不抛异常且宽高仍在',
    r?.tags['exif:x'] === '800' && r?.tags['exif:y'] === '600',
    r ? (r.tags['exif:x'] + 'x' + r.tags['exif:y']) : 'null');
}

// --- 4b. 真正会抛异常的形态：GPS IFD 结构完整，但 lat 的**数据偏移**越界 ---
//
// 前面几个用例里 GPS 指针本身就指向文件外，r.ifd() 有边界检查，返回空 Map，
// 并不会抛异常。真正触发 RangeError 的是这种：IFD 在文件内、条目齐全，
// 但条目的 valueOff 字段里存的偏移值指向文件外 —— rationalTriplet 会拿它
// 直接做 DataView 读取，越界即抛。
function buildJpegBadGpsData(latDataOff) {
  const bytes = [0x49,0x49,42,0, 8,0,0,0];
  const entries = [[0x010f,2,4,[0x41,0x58,0,0]], [0x8825,4,1,[0,0,0,0]]];
  bytes.push(entries.length & 0xff, 0);
  for (const [t,ty,cn,val] of entries) bytes.push(t&0xff,(t>>8)&0xff,ty,0,cn,0,0,0,...val);
  bytes.push(0,0,0,0);
  const gpsOff = bytes.length;
  const ptrPos = 8 + 2 + 1*12 + 8;
  bytes[ptrPos] = gpsOff & 0xff; bytes[ptrPos+1] = (gpsOff>>8)&0xff;
  bytes.push(2,0);
  bytes.push(0x01,0x00, 2,0, 2,0,0,0, 0x4e,0,0,0);   // latRef "N"
  bytes.push(0x02,0x00, 5,0, 3,0,0,0,                // lat RATIONAL count 3
    latDataOff&0xff,(latDataOff>>8)&0xff,(latDataOff>>16)&0xff,(latDataOff>>24)&0xff);
  bytes.push(0,0,0,0);
  const payload = [0x45,0x78,0x69,0x66,0,0, ...bytes];
  const len = payload.length+2;
  const app1 = [0xff,0xe1,(len>>8)&0xff,len&0xff,...payload];
  const sof = [0xff,0xc0,0x00,0x11,0x08,0x02,0x58,0x03,0x20,0x03,1,0x22,0,2,0x11,1,3,0x11,1];
  return new Uint8Array([0xff,0xd8,...app1,...sof,0xff,0xd9]);
}
for (const bad of [0xffff, 0x7fffffff]) {
  const r = parseExif(buildJpegBadGpsData(bad));
  // 这是最能说明问题的一条：不隔离时整个 parseExif 返回 null（所有字段全丢），
  // 隔离后至少保住相机型号与宽高。
  check(
    'GPS 数据偏移越界(0x' + bad.toString(16) + ')：结果不为 null',
    r !== null,
    '整个解析返回了 null —— 所有字段丢失',
  );
  check(
    'GPS 数据偏移越界(0x' + bad.toString(16) + ')：宽高保住',
    r?.tags['exif:x'] === '800' && r?.tags['exif:y'] === '600',
    r ? (r.tags['exif:x'] + 'x' + r.tags['exif:y']) : 'null',
  );
  check(
    'GPS 数据偏移越界(0x' + bad.toString(16) + ')：相机型号保住',
    r?.tags['exif:camera_make'] === 'AX',
  );
}

// --- 5. 关键回归：源码里两个子结构都要有就地隔离 ---
{
  const src = await import('node:fs').then((m) => m.readFileSync(path.join(ROOT, 'src/services/media/exif.ts'), 'utf8'));
  check('GPS 块有 try/catch', /GPS 单独兜一层/.test(src) && /损坏的 GPS IFD/.test(src));
  check('ExifIFD 块有 try/catch', /损坏的 ExifIFD/.test(src));
}

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
