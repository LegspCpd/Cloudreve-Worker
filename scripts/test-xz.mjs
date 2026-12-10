/**
 * XZ 解压回归测试。
 *
 * 用真实的 7-Zip 现场生成 `.xz` 与 `.tar.xz`，再用 `src/lib/xz.ts` 解出来
 * 逐字节比对。xz 的压缩算法就是 LZMA2，解码器复用 sevenzip.ts 那份 ——
 * 这个测试同时验证「容器解析对不对」和「复用解码器的参数对不对」。
 *
 * 跑法：`npm run test:xz`
 */
import { build } from 'esbuild';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(ROOT, 'node_modules', '.cache', 'xztest');

function find7z() {
  const candidates =
    process.platform === 'win32'
      ? ['C:/Program Files/7-Zip/7z.exe', 'C:/Program Files (x86)/7-Zip/7z.exe']
      : ['/usr/bin/7z', '/usr/bin/7za', '/usr/bin/7zz', '/usr/local/bin/7z', '/opt/homebrew/bin/7z'];
  for (const c of candidates) if (existsSync(c)) return c;
  for (const bin of ['7z', '7za', '7zz']) {
    const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [bin], { encoding: 'utf8' });
    if (r.status === 0 && r.stdout.trim()) return r.stdout.trim().split(/\r?\n/)[0].trim();
  }
  return null;
}

const SEVEN_ZIP = find7z();
if (!SEVEN_ZIP) {
  console.log('SKIP: 未找到 7z（Windows 装 7-Zip，Linux 装 p7zip-full）');
  process.exit(0);
}

let passed = 0;
let failed = 0;
function check(label, ok, detail = '') {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${label}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${label}${detail ? `\n        ${detail}` : ''}`);
  }
}

const work = path.join(tmpdir(), `cr-xz-${process.pid}`);
const tree = path.join(work, 'tree');
rmSync(work, { recursive: true, force: true });
mkdirSync(path.join(tree, 'sub'), { recursive: true });

const textPayload = Buffer.from('hello xz\n第二行中文\n', 'utf8');
const binPayload = Buffer.from(Array.from({ length: 8192 }, (_, i) => (i * 31) & 0xff));
writeFileSync(path.join(tree, 'a.txt'), textPayload);
writeFileSync(path.join(tree, 'sub', 'b.bin'), binPayload);

function sevenZip(args, cwd = work) {
  execFileSync(SEVEN_ZIP, args, { cwd, stdio: 'pipe' });
}

try {
  mkdirSync(outDir, { recursive: true });
  const bundlePath = path.join(outDir, 'xz.mjs');
  await build({
    entryPoints: [path.join(ROOT, 'src/lib/xz.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    outfile: bundlePath,
    logLevel: 'silent',
  });
  const { extractXz } = await import(`file://${bundlePath.replace(/\\/g, '/')}`);

  console.log('\n[1] 单文件 .xz');
  const single = path.join(work, 'a.txt.xz');
  sevenZip(['a', '-txz', single, path.join('tree', 'a.txt')]);
  const singleRaw = new Uint8Array(readFileSync(single));
  let decoded = null;
  let err = null;
  try {
    decoded = extractXz(singleRaw);
  } catch (e) {
    err = e;
  }
  check('解压不抛错', err === null, err ? String(err.message ?? err) : '');
  check(
    '内容与源文件一致',
    decoded !== null && Buffer.compare(Buffer.from(decoded), textPayload) === 0,
    decoded ? `${decoded.length}B vs ${textPayload.length}B` : 'no output',
  );

  console.log('\n[2] 二进制内容 .xz');
  const binXz = path.join(work, 'b.bin.xz');
  sevenZip(['a', '-txz', binXz, path.join('tree', 'sub', 'b.bin')]);
  const binDecoded = extractXz(new Uint8Array(readFileSync(binXz)));
  check(
    '二进制内容一致',
    Buffer.compare(Buffer.from(binDecoded), binPayload) === 0,
    `${binDecoded.length}B vs ${binPayload.length}B`,
  );

  console.log('\n[3] .tar.xz');
  const tar = path.join(work, 'tree.tar');
  sevenZip(['a', '-ttar', tar, 'tree']);
  const tarXz = path.join(work, 'tree.tar.xz');
  sevenZip(['a', '-txz', tarXz, 'tree.tar']);
  const tarDecoded = extractXz(new Uint8Array(readFileSync(tarXz)));
  check(
    'tar 内容与未压缩 tar 一致',
    Buffer.compare(Buffer.from(tarDecoded), readFileSync(tar)) === 0,
    `${tarDecoded.length}B vs ${statSync(tar).size}B`,
  );

  console.log('\n[4] 边界');
  check(
    '非 xz 返回明确错误',
    (() => {
      try {
        extractXz(new Uint8Array([1, 2, 3]));
        return false;
      } catch (e) {
        return /too small|Not an xz/.test(String(e.message ?? e));
      }
    })(),
  );
  check(
    '魔数不对返回明确错误',
    (() => {
      const fake = new Uint8Array(64);
      try {
        extractXz(fake);
        return false;
      } catch (e) {
        return /Not an xz/.test(String(e.message ?? e));
      }
    })(),
  );
  check(
    '超上限明确报错',
    (() => {
      try {
        extractXz(singleRaw, 4);
        return false;
      } catch (e) {
        return /exceed|too large/.test(String(e.message ?? e));
      }
    })(),
  );

  console.log(`\n${failed === 0 ? '全部通过' : `${failed} 项不通过`}（${passed} 项通过，${failed} 项失败）`);
  process.exitCode = failed === 0 ? 0 : 1;
} finally {
  rmSync(outDir, { recursive: true, force: true });
  rmSync(work, { recursive: true, force: true });
}
