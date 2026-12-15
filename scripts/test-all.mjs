#!/usr/bin/env node
/**
 * 跑全部离线测试（scripts/test-*.mjs），给 CI 的 Node 矩阵和本机共用。
 *
 * 为什么要有个「总入口」：测试文件是散着加的，CI 里一条条 `run: npm run test:xxx`
 * 容易漏（加了新测试没人记得往 yml 里加一行），本机也得记一长串命令。这里
 * 直接扫目录，谁新增一个 `test-*.mjs` 就自动进集合。
 *
 * ⚠️ 别用 spawnSync 跑子进程：它同时读 stdout/stderr 时，子进程输出量一大就
 * 死锁（`test-archive` 就是第一个撞上的，卡在那里不动也不报错）。这里用异步
 * spawn，并且给每个测试单独设超时，卡住能杀掉继续跑下一个。
 *
 * ## 需要真实 PostgreSQL 的测试默认跳过
 *
 * `test-archive-write-once` 会连本地 PostgreSQL（默认端口 5432）。CI runner 上没有这个
 * 实例，本机也常常没起。想强制跑：`INCLUDE_PG=1 REQUIRE_PG=1 node scripts/test-all.mjs`。
 *
 * 用法：
 *   node scripts/test-all.mjs            # 串行跑全部
 *   node scripts/test-all.mjs --bail     # 第一个失败就停
 *   TEST_TIMEOUT_MS=60000 node scripts/test-all.mjs
 *   INCLUDE_PG=1 node scripts/test-all.mjs
 */
import { readdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPTS = path.join(ROOT, 'scripts');

/** 需要本机/CI 上有真实 PostgreSQL 才能跑的测试。 */
const NEEDS_PG = new Set(['archive-write-once']);

/**
 * 排除自己：本文件名也匹配 `test-*.mjs`，不排除的话子进程会再跑一遍 test-all，
 * 无限递归（表现是卡住直到超时，日志里还只看到最前面几个测试）。
 */
const SELF = 'test-all.mjs';

/**
 * 测试目录。`scripts/test-*.mjs` 是历史遗留（一起扫，避免一次性大搬家引入
 * 回归），`test/*.mjs` 是新的归口目录 —— 新写的测试放这里，文件名不用加
 * `test-` 前缀，进目录即入集合。
 */
const TEST_DIRS = [
  { dir: path.join(ROOT, 'scripts'), re: /^test-(.+)\.mjs$/ },
  { dir: path.join(ROOT, 'test'), re: /^(.+)\.mjs$/ },
];

const includePg = process.env.INCLUDE_PG === '1';
const bail = process.argv.includes('--bail');
const timeoutMs = Number(process.env.TEST_TIMEOUT_MS) || 180_000;

const entries = [];
for (const { dir, re } of TEST_DIRS) {
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    continue; // 目录不存在就跳过
  }
  for (const f of names) {
    if (f === SELF) continue; // 排除自己，否则无限递归
    const m = f.match(re);
    if (!m) continue;
    entries.push({ name: m[1], file: path.join(dir, f) });
  }
}
entries.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));

const picked = entries.filter(({ name }) => !(NEEDS_PG.has(name) && !includePg));
const skipped = entries.length - picked.length;

console.log(
  `Node ${process.version} · 共 ${entries.length} 个测试，跑 ${picked.length} 个` +
    `${skipped ? `，跳过 ${skipped} 个（需要 PG）` : ''}\n`,
);

function runOne(file) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [file], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let timedOut = false;
    child.stdout.on('data', (d) => {
      out += d;
    });
    child.stderr.on('data', (d) => {
      out += d;
    });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: timedOut ? 124 : (code ?? 1), out, timedOut });
    });
  });
}

const failures = [];
const started = Date.now();

for (const { name, file } of picked) {
  // 先报「正在跑」，卡住时能看出是哪一个（异步 spawn 不会有输出死锁）。
  process.stdout.write(`  · ${name}…\r`);
  const t0 = Date.now();
  const r = await runOne(file);
  const ms = Date.now() - t0;
  if (r.code === 0) {
    console.log(`  ✓ ${name} (${ms}ms)          `);
  } else {
    failures.push({ name, out: r.out, code: r.code, timedOut: r.timedOut });
    console.log(`  ✘ ${name} (${ms}ms, ${r.timedOut ? 'timeout' : `exit ${r.code}`})`);
    if (bail) break;
  }
}

const total = ((Date.now() - started) / 1000).toFixed(1);

if (failures.length === 0) {
  console.log(`\nall passed: ${picked.length} tests in ${total}s`);
  process.exit(0);
}

console.log(`\n${failures.length} failed (of ${picked.length}, ${total}s)\n`);
for (const f of failures) {
  const tail = f.out.trimEnd().split('\n').slice(-25).join('\n');
  console.log(`──────── ${f.name} (${f.timedOut ? 'timeout' : `exit ${f.code}`}) ────────`);
  console.log(tail);
  console.log('');
}
process.exit(1);
