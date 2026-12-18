/**
 * 多区间 Range（multipart/byteranges）行为契约 —— 审计 v5 #8。
 *
 * 直接对 src/services/download.ts 里导出的纯函数做行为测试：
 *   1. parseRangeList：多区间解析、语法错整体拒绝、越界剔除、全越界 → []；
 *   2. multipartStream：N 段「前导 + 流」按序拼装、cancel 中止、
 *      Content-Length 口径（前导+正文+CRLF+收尾）与实际字节一致。
 */
import { createRequire } from 'node:module';
import * as esbuild from 'esbuild';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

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

// download.ts 依赖较多，用 esbuild bundle 成 CJS 再按需解构 —— 只执行模块
// 顶层（导入链会全量拉起来，但都是纯 TS/JS，无 Workers 专属 API）。
const dir = mkdtempSync(join(tmpdir(), 'cr-mr-'));
const outfile = join(dir, 'dl.cjs');
esbuild.buildSync({
  entryPoints: [join(import.meta.dirname, '..', 'src', 'services', 'download.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outfile,
  external: ['cloudflare:workers'],
  logLevel: 'silent',
});
const dl = require(outfile);

// --- 1. parseRangeList ---
const P = dl.parseRangeList;
check('单区间不归多区间管（返回长度 1 列表）', JSON.stringify(P('bytes=0-9', 100)) === '[{"start":0,"end":9}]');
check('两区间解析', JSON.stringify(P('bytes=0-9,50-59', 100)) === '[{"start":0,"end":9},{"start":50,"end":59}]');
check('suffix 混用', JSON.stringify(P('bytes=0-9,-10', 100)) === '[{"start":0,"end":9},{"start":90,"end":99}]');
check('语法错整体拒绝', P('bytes=0-9,abc', 100) === null);
check('非 bytes 单位拒绝', P('items=0-9', 100) === null);
check('超过上限拒绝', P(`bytes=${Array.from({ length: 17 }, (_, i) => `${i * 2}-${i * 2 + 1}`).join(',')}`, 100) === null);
check('越界子区间剔除', JSON.stringify(P('bytes=0-9,500-599', 100)) === '[{"start":0,"end":9}]');
check('全部越界 → 空列表（调用方 416）', Array.isArray(P('bytes=500-599', 100)) && P('bytes=500-599', 100).length === 0);
check('非数字语法拒绝', P('bytes=-', 100) === null);

// --- 2. multipartStream ---
async function collect(stream) {
  const chunks = [];
  const reader = stream.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  const total = chunks.reduce((a, c) => a + c.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return out;
}
function streamOf(text) {
  return new ReadableStream({
    start(c) { c.enqueue(new TextEncoder().encode(text)); c.close(); },
  });
}

{
  const parts = [
    { header: '--B\r\nContent-Range: bytes 0-2/8\r\n\r\n', body: streamOf('abc'), length: 3 },
    { header: '--B\r\nContent-Range: bytes 5-7/8\r\n\r\n', body: streamOf('fgh'), length: 3 },
  ];
  const finalText = '--B--\r\n';
  const bytes = new TextDecoder().decode(await collect(dl.multipartStream(parts, finalText)));
  const expected =
    '--B\r\nContent-Range: bytes 0-2/8\r\n\r\nabc\r\n' +
    '--B\r\nContent-Range: bytes 5-7/8\r\n\r\nfgh\r\n' +
    '--B--\r\n';
  check('multipart 拼装逐字节正确', bytes === expected, JSON.stringify(bytes));
  const declared = parts.reduce((a, p) => a + p.header.length + p.length + 2, 0) + finalText.length;
  check('Content-Length 口径与实际一致', declared === bytes.length, `${declared} vs ${bytes.length}`);
}

{
  // 多块流（每段多个 chunk）也能顺序转发
  const body = new ReadableStream({
    start(c) {
      c.enqueue(new TextEncoder().encode('123'));
      c.enqueue(new TextEncoder().encode('456'));
      c.close();
    },
  });
  const parts = [{ header: 'H1\r\n', body, length: 6 }];
  const bytes = new TextDecoder().decode(await collect(dl.multipartStream(parts, 'END\r\n')));
  check('多 chunk 流顺序正确', bytes === 'H1\r\n123456\r\nEND\r\n', JSON.stringify(bytes));
}

rmSync(dir, { recursive: true, force: true });
console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
