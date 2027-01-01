#!/usr/bin/env node
/**
 * Runs one group of the CI test matrix (see scripts/ci/test-groups.mjs).
 *
 * Usage: node scripts/ci/run-test-group.mjs <core|security|storage|contracts>
 *
 * Each suite runs as its own `node <file>` child process, sequentially within
 * the group (the four groups run in parallel as a workflow matrix). A failing
 * suite does not stop the rest of the group — every failure is reported with
 * its output tail and the process exits non-zero so the matrix entry is red.
 *
 * Timeout per suite: TEST_TIMEOUT_MS (default 300000).
 */
import { spawn } from 'node:child_process';
import { ROOT, GROUP_NAMES, computeGroups } from './test-groups.mjs';

const group = process.argv[2];
if (!group || !GROUP_NAMES.includes(group)) {
  console.error(`usage: run-test-group.mjs <${GROUP_NAMES.join('|')}>`);
  process.exit(2);
}

const timeoutMs = Number(process.env.TEST_TIMEOUT_MS) || 300_000;
const { groups } = computeGroups();
const files = groups[group];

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

console.log(`test group "${group}": ${files.length} suite(s)`);
const failures = [];
const started = Date.now();

for (const file of files) {
  const t0 = Date.now();
  process.stdout.write(`▶ ${file} … `);
  const r = await runOne(file);
  const ms = Date.now() - t0;
  if (r.code === 0) {
    console.log(`ok (${ms}ms)`);
  } else {
    console.log(`FAILED (${ms}ms, ${r.timedOut ? 'timeout' : `exit ${r.code}`})`);
    failures.push({ file, out: r.out, code: r.code, timedOut: r.timedOut });
  }
}

const total = ((Date.now() - started) / 1000).toFixed(1);
if (failures.length === 0) {
  console.log(`group "${group}" passed: ${files.length} suite(s) in ${total}s`);
  process.exit(0);
}

console.log(`group "${group}": ${failures.length} of ${files.length} suite(s) failed (${total}s)\n`);
for (const f of failures) {
  console.log(`──────── ${f.file} (${f.timedOut ? 'timeout' : `exit ${f.code}`}) ────────`);
  console.log(f.out.trimEnd().split('\n').slice(-30).join('\n'));
  console.log('');
}
process.exit(1);
