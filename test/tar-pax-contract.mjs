// pax 扩展头契约：记录长度是字节数，多字节文件名不能被 UTF-16 下标截断。
// 跑法：node test/tar-pax-contract.mjs
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
mkdirSync(path.join(ROOT, '.tmpbuild'), { recursive: true });
const dir = mkdtempSync(path.join(ROOT, '.tmpbuild', 'tar-pax-'));
const out = path.join(dir, 'tar-pax.mjs');
await build({
  entryPoints: [path.join(ROOT, 'src/lib/tar.ts')],
  bundle: true, format: 'esm', platform: 'node', target: 'node20',
  outfile: out, logLevel: 'silent',
});
const { parseTar } = await import(pathToFileURL(out).href);

const enc = new TextEncoder();
const BLOCK = 512;
function header(name, size, type) {
  const b = new Uint8Array(BLOCK);
  b.set(enc.encode(name).subarray(0, 100), 0);
  b.set(enc.encode(size.toString(8).padStart(11, '0') + '\0'), 124);
  b[156] = type.charCodeAt(0);
  b.set(enc.encode('ustar\0'), 257);
  b.set(enc.encode('0000000\0'), 148);
  let sum = 0;
  for (let i = 0; i < BLOCK; i += 1) sum += i >= 148 && i < 156 ? 32 : b[i];
  b.set(enc.encode(sum.toString(8).padStart(6, '0') + '\0 '), 148);
  return b;
}
function paxRecord(kv) {
  let body = kv + '\n';
  let len = enc.encode(body).length + 2;
  for (;;) {
    const s = String(len) + ' ' + body;
    const n = enc.encode(s).length;
    if (n === len) return enc.encode(s);
    len = n;
  }
}
function buildTar(name) {
  const meta = paxRecord('path=' + name);
  const payload = enc.encode('HELLO');
  const pad = (n) => Math.ceil(n / BLOCK) * BLOCK;
  const parts = [
    header('PaxHeaders/0', meta.length, 'x'),
    meta, new Uint8Array(pad(meta.length) - meta.length),
    header('placeholder.txt', payload.length, '0'),
    payload, new Uint8Array(pad(payload.length) - payload.length),
    new Uint8Array(BLOCK * 2),
  ];
  const bytes = new Uint8Array(parts.reduce((a, b) => a + b.length, 0));
  let o = 0;
  for (const p of parts) { bytes.set(p, o); o += p.length; }
  return bytes;
}
async function parse(bytes) {
  let pos = 0;
  const src = {
    readExact: async (n) => {
      if (pos + n > bytes.length) throw new Error('EOF');
      const r = bytes.slice(pos, pos + n); pos += n; return r;
    },
    skip: async (n) => { pos += n; },
  };
  return parseTar(src);
}

for (const name of [
  '报告/中文文件名.txt',
  'emoji-💩-名字.txt',
  'a.txt',
  '目录/子目录/文件 with space.txt',
]) {
  const entries = await parse(buildTar(name));
  assert.equal(entries.length, 1, '条目数');
  assert.equal(entries[0].name, name, 'pax path 必须与原始多字节名一致');
  console.log('ok  pax path:', name);
}

// 多记录 pax：mtime + path，两个记录都要按字节边界解析
function multiRecordPax(name) {
  const a = paxRecord('mtime=1700000000.5');
  const b = paxRecord('path=' + name);
  const both = new Uint8Array(a.length + b.length);
  both.set(a); both.set(b, a.length);
  return both;
}
{
  const name = '中文-多记录.tar';
  const meta = multiRecordPax(name);
  const payload = enc.encode('X');
  const pad = (n) => Math.ceil(n / BLOCK) * BLOCK;
  const parts = [
    header('PaxHeaders/0', meta.length, 'x'),
    meta, new Uint8Array(pad(meta.length) - meta.length),
    header('placeholder', payload.length, '0'),
    payload, new Uint8Array(pad(payload.length) - payload.length),
    new Uint8Array(BLOCK * 2),
  ];
  const bytes = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0; for (const p of parts) { bytes.set(p, o); o += p.length; }
  const entries = await parse(bytes);
  assert.equal(entries[0].name, name, '多记录 pax 的最后一条 path 不能被截断');
  console.log('ok  多记录 pax 中文 path');
}

rmSync(dir, { recursive: true, force: true });
console.log('tar pax contract: 5 passed');
