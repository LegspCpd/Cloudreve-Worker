#!/usr/bin/env node
/**
 * Node 版本提示。
 *
 * 为什么要有这个：三个平台跑的 Node 版本不一定一样 ——
 *   - GitHub Actions：由 setup-node 钉在 24.24.0
 *   - Cloudflare Workers Builds：默认可能是 24.x，也可能被面板的 NODE_VERSION
 *     改成 26.x
 *   - EdgeOne：平台可选版本，目前只能到 24.18.0
 *
 * 只要都 >=24.18.0 就没问题（这是 package.json 的 engines 下限，也是 EO 能选的
 * 最高 24.x）。低于这个值不中断构建 —— 构建大概率也能跑完，红掉反而更难查 ——
 * 但要在日志里说清楚，免得以后有人对着一堆奇怪的语法错误排查半天。
 *
 * `NODE_VERSION` 环境变量可以作为显式期望值（平台构建时用），没配就读 engines。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parse(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(v ?? '').trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function cmp(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

let minVersion = '24.18.0';
try {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const raw = String(pkg?.engines?.node ?? '');
  const m = /(\d+\.\d+\.\d+)/.exec(raw);
  if (m) minVersion = m[1];
} catch {
  /* 读不到就用默认值 */
}

const expected = process.env.NODE_VERSION?.trim() || null;
const actual = process.version.replace(/^v/, '');
const mins = parse(minVersion);
const acts = parse(actual);

console.log(`  Node ${actual} (min required ${minVersion}${expected ? `, platform pins ${expected}` : ''})`);

if (!acts) {
  console.log('  ⚠ cannot parse current Node version - skipping check.');
  process.exit(0);
}

if (mins && cmp(acts, mins) < 0) {
  console.log(
    `  ⚠ 当前 Node ${actual} 低于 ${minVersion}。构建大概率仍能完成，但遇到\n` +
      `    奇怪的类型/语法错误时先升级 Node —— 这份代码的基线是 24.x。`,
  );
}

if (expected && expected !== actual) {
  const exps = parse(expected);
  if (exps && cmp(exps, acts) !== 0) {
    // 平台把版本钉在别处（面板变量 / edgeone.json）与本机不一致时提示一句，
    // 这类差异经常是「本地好的、线上挂的」的起因。
    console.log(`  ⚠ platform pins ${expected}, actually running ${actual}; different majors may behave differently.`);
  }
}
