// ZIP EOCD 定位契约：注释里的伪 EOCD 不能劫持中央目录偏移。
// 跑法：node test/zip-eocd-contract.mjs
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dir = mkdtempSync(path.join(tmpdir(), 'zip-eocd-'));
const out = path.join(dir, 'zipread.mjs');
await build({
  entryPoints: [path.join(ROOT, 'src/lib/zipread.ts')],
  bundle: true, format: 'esm', platform: 'node', target: 'node20',
  outfile: out, logLevel: 'silent',
});
const { readCentralDirectory } = await import(pathToFileURL(out).href);

// 一个最小的 store 模式 zip：本地头(30+5) + 数据(5) + 中央目录(46+5) + EOCD(22)
const name = new TextEncoder().encode('a.txt');
const data = new TextEncoder().encode('HELLO');
function u16(n) { return [n & 0xff, (n >> 8) & 0xff]; }
function u32(n) { return [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, (n >>> 24) & 0xff]; }
const crc = 0x3610a686; // CRC32("HELLO")
const local = [0x50,0x4b,0x03,0x04, ...u16(20), ...u16(0), ...u16(0), ...u16(0), ...u16(0),
  ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(name.length), ...u16(0), ...name, ...data];
const cdOffset = local.length;
const cd = [0x50,0x4b,0x01,0x02, ...u16(20), ...u16(20), ...u16(0), ...u16(0), ...u16(0), ...u16(0),
  ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(name.length),
  ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(0), ...name];
const eocdOffset = cdOffset + cd.length;
const eocd = [0x50,0x4b,0x05,0x06, ...u16(0), ...u16(0), ...u16(1), ...u16(1),
  ...u32(cd.length), ...u32(cdOffset), ...u16(0)];
const good = new Uint8Array([...local, ...cd, ...eocd]);
const reader = (start, end) => Promise.resolve(good.slice(start, end + 1));
const entries = await readCentralDirectory(reader, good.length);
assert.equal(entries.length, 1);
assert.equal(entries[0].name, 'a.txt');
assert.equal(entries[0].size, 5);
console.log('ok  合法 ZIP 仍能定位真实 EOCD');

// 在注释里塞入一个伪 EOCD（声明偏移 0、大小 0、1 个条目），真实的 EOCD
// 注释长度必须更新，否则伪 EOCD 出现在尾部之后。这里把伪 EOCD 放进注释并
// 把真实 EOCD 的 commentLen 设为伪 EOCD 长度 + 22。
const forged = [0x50,0x4b,0x05,0x06, ...u16(0), ...u16(0), ...u16(1), ...u16(1),
  ...u32(0), ...u32(0), ...u16(0)];
// 注释长度要覆盖「伪 EOCD 本身 + 它后面 22 字节的假 EOCD 结构」，
// 这样从尾部倒扫时伪 EOCD 才是第一个候选。
const realWithComment = [...eocd.slice(0, 20), ...u16(forged.length + 22), ...forged];
const bad = new Uint8Array([...local, ...cd, ...realWithComment]);
const badReader = (start, end) => Promise.resolve(bad.slice(start, end + 1));
await assert.rejects(() => readCentralDirectory(badReader, bad.length), /not a zip|Corrupt/);
console.log('ok  注释里的伪 EOCD 被忽略（回退到真实 EOCD 后目录校验失败）');
rmSync(dir, { recursive: true, force: true });
console.log('zip EOCD contract: 2 passed');
