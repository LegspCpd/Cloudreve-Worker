/**
 * bzip2 解压回归测试。
 *
 * 用真实的 7-Zip 生成 `.bz2` 与 `.tar.bz2`，再与源文件逐字节比对。
 * bzip2 的算法链是 Huffman → MTF/RLE2 → 逆 BWT → RLE1，任何一环算错都会
 * 让字节对不上，所以直接比内容而不是比长度。
 *
 * 跑法：`npm run test:bz2`
 */
import { build } from 'esbuild';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(ROOT, 'node_modules', '.cache', 'bz2test');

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

/**
 * 找到 bzip2 命令。7-Zip 只能「解」bz2 不能「压」bz2（7z 的 -tbzip2 只用于
 * 解压），所以压缩这一步优先用系统自带的 bzip2 命令（git-bash / Linux 自带）。
 */
function findBzip2() {
  for (const bin of ['bzip2']) {
    const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [bin], { encoding: 'utf8' });
    if (r.status === 0 && r.stdout.trim()) return r.stdout.trim().split(/\r?\n/)[0].trim();
  }
  return null;
}

const BZIP2 = findBzip2();
if (!BZIP2) {
  console.log('SKIP: 未找到 bzip2 命令（Windows 用 git-bash 自带的，Linux 装 bzip2）');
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

const work = path.join(tmpdir(), `cr-bz2-${process.pid}`);
const tree = path.join(work, 'tree');
rmSync(work, { recursive: true, force: true });
mkdirSync(path.join(tree, 'sub'), { recursive: true });

const textPayload = Buffer.from('hello bzip2\n第二行中文\n' + 'abc'.repeat(500), 'utf8');
const binPayload = Buffer.from(Array.from({ length: 20000 }, (_, i) => (i * 17) & 0xff));
// 高重复内容：把 RLE1 与 BWT 的长 run 都压出来
const repPayload = Buffer.from('A'.repeat(300) + 'b'.repeat(5) + 'C'.repeat(1) + 'd'.repeat(700));
writeFileSync(path.join(tree, 'a.txt'), textPayload);
writeFileSync(path.join(tree, 'sub', 'b.bin'), binPayload);
writeFileSync(path.join(tree, 'rep.dat'), repPayload);

function bzip2File(src, dest) {
  const res = execFileSync(BZIP2, ['-k', '-f', '-c', src]);
  writeFileSync(dest, res);
}

try {
  mkdirSync(outDir, { recursive: true });
  const bundlePath = path.join(outDir, 'bzip2.mjs');
  await build({
    entryPoints: [path.join(ROOT, 'src/lib/bzip2.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    outfile: bundlePath,
    logLevel: 'silent',
  });
  const { extractBzip2 } = await import(`file://${bundlePath.replace(/\\/g, '/')}`);

  console.log('\n[1] 文本（含中文）');
  const aBz2 = path.join(work, 'a.txt.bz2');
  bzip2File(path.join(tree, 'a.txt'), aBz2);
  let decoded = null;
  let err = null;
  try {
    decoded = extractBzip2(new Uint8Array(readFileSync(aBz2)));
  } catch (e) {
    err = e;
  }
  check('解压不抛错', err === null, err ? String(err.stack ?? err) : '');
  check(
    '内容与源一致',
    decoded !== null && Buffer.compare(Buffer.from(decoded), textPayload) === 0,
    decoded ? `${decoded.length}B vs ${textPayload.length}B` : 'no output',
  );

  console.log('\n[2] 二进制');
  const bBz2 = path.join(work, 'b.bin.bz2');
  bzip2File(path.join(tree, 'sub', 'b.bin'), bBz2);
  const binDecoded = extractBzip2(new Uint8Array(readFileSync(bBz2)));
  check(
    '二进制一致',
    Buffer.compare(Buffer.from(binDecoded), binPayload) === 0,
    `${binDecoded.length}B vs ${binPayload.length}B`,
  );

  console.log('\n[3] 高重复内容（RLE1 + BWT 长 run）');
  const rBz2 = path.join(work, 'rep.dat.bz2');
  bzip2File(path.join(tree, 'rep.dat'), rBz2);
  const repDecoded = extractBzip2(new Uint8Array(readFileSync(rBz2)));
  check(
    '重复内容一致',
    Buffer.compare(Buffer.from(repDecoded), repPayload) === 0,
    `${repDecoded.length}B vs ${repPayload.length}B`,
  );

  console.log('\n[4] .tar.bz2');
  const tarPath = path.join(work, 'tree.tar');
  // 用 7-Zip 打 tar：git-bash 自带的 tar 会把 "C:" 当成远程主机。
  const SEVEN_ZIP = find7z();
  if (!SEVEN_ZIP) {
    console.log('  SKIP  tar.bz2（未找到 7z）');
  } else {
    execFileSync(SEVEN_ZIP, ['a', '-ttar', tarPath, 'tree'], { cwd: work, stdio: 'pipe' });
    const tarBz2 = path.join(work, 'tree.tar.bz2');
    bzip2File(tarPath, tarBz2);
    const tarDecoded = extractBzip2(new Uint8Array(readFileSync(tarBz2)));
    check(
      'tar 内容与未压缩 tar 一致',
      Buffer.compare(Buffer.from(tarDecoded), readFileSync(tarPath)) === 0,
      `${tarDecoded.length}B vs ${statSync(tarPath).size}B`,
    );
  }

  console.log('\n[5] 边界');
  check(
    '非 bz2 明确报错',
    (() => {
      try {
        extractBzip2(new Uint8Array([1, 2, 3, 4]));
        return false;
      } catch (e) {
        return /too small|Not a bzip2/.test(String(e.message ?? e));
      }
    })(),
  );
  check(
    '超上限明确报错',
    (() => {
      try {
        extractBzip2(new Uint8Array(readFileSync(aBz2)), 8);
        return false;
      } catch (e) {
        return /exceed/.test(String(e.message ?? e));
      }
    })(),
  );

  console.log(`\n${failed === 0 ? '全部通过' : `${failed} 项不通过`}（${passed} 项通过，${failed} 项失败）`);
  process.exitCode = failed === 0 ? 0 : 1;
} finally {
  rmSync(outDir, { recursive: true, force: true });
  rmSync(work, { recursive: true, force: true });
}
