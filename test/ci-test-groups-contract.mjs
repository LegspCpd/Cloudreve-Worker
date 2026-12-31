// Contract tests for the CI test-matrix grouping and the Checks-gate poller.
//
// - test-groups.mjs must schedule every test file (test/*.mjs and
//   scripts/test-*.mjs) in exactly one group, deterministically, and reject
//   unsupported package.json script shapes instead of mis-parsing them.
// - run-test-group.mjs must refuse unknown groups with exit code 2.
// - await-checks.mjs: the decision function is covered by
//   ci-deploy-gate-contract.mjs; here the CLI contract (config errors vs
//   --soft exit behaviour) is pinned.
//
// 跑法：node test/ci-test-groups-contract.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeGroups, expandScript, GROUP_NAMES, ROOT } from '../scripts/ci/test-groups.mjs';

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`ok   ${name}`);
  } catch (e) {
    failed += 1;
    console.log(`FAIL ${name} — ${e.message}`);
  }
}

check('group names are exactly the workflow matrix groups', () => {
  const checks = readFileSync(path.join(ROOT, '.github/workflows/checks.yml'), 'utf8').replace(/\r\n/g, '\n');
  assert.deepEqual(GROUP_NAMES, ['core', 'security', 'storage', 'contracts']);
  assert.match(checks, new RegExp(`group: \\[${GROUP_NAMES.join(', ')}\\]`));
  assert.ok(checks.includes('run: node scripts/ci/run-test-group.mjs ${{ matrix.group }}'));
  assert.match(checks, /if: matrix\.group == 'core'/);
});

check('every test file is scheduled in exactly one group', () => {
  const { groups, files } = computeGroups(ROOT);
  const scheduled = GROUP_NAMES.flatMap((g) => groups[g]);
  assert.equal(new Set(scheduled).size, scheduled.length, 'duplicate file across groups');
  const missing = files.filter((f) => !scheduled.includes(f));
  assert.deepEqual(missing, [], `missing from every group: ${missing.join(', ')}`);
  for (const f of scheduled) {
    assert.ok(existsSync(path.join(ROOT, f)), `scheduled file does not exist: ${f}`);
    assert.ok(/^(test|scripts)\/.+\.mjs$/.test(f), `unexpected target shape: ${f}`);
  }
});

check('group assignment is deterministic and domain suites stay put', () => {
  const a = computeGroups(ROOT).groups;
  const b = computeGroups(ROOT).groups;
  assert.deepEqual(a, b, 'computeGroups must be deterministic');
  assert.ok(a.core.includes('scripts/test-kv-router.mjs'));
  assert.ok(a.security.includes('scripts/test-ssrf.mjs'));
  assert.ok(a.storage.includes('scripts/test-storage-matrix.mjs'));
  // The compound legacy scripts (test:security / test:multidb) must not cause
  // their member files to be scheduled twice.
  const scheduled = GROUP_NAMES.flatMap((g) => a[g]);
  for (const dup of ['scripts/test-ssrf.mjs', 'scripts/test-kv-router.mjs']) {
    assert.equal(scheduled.filter((f) => f === dup).length, 1, `${dup} scheduled more than once`);
  }
});

check('expandScript rejects shell syntax and non-node commands', () => {
  const scripts = { 'test:a': 'node scripts/test-a.mjs', 'test:chain': 'node test/a.mjs && node test/b.mjs' };
  assert.deepEqual(expandScript('test:a', scripts), ['scripts/test-a.mjs']);
  assert.deepEqual(expandScript('test:chain', scripts), ['test/a.mjs', 'test/b.mjs']);
  assert.throws(() => expandScript('test:x', { 'test:x': 'node a.mjs; rm -rf /' }), /unsupported command/);
  assert.throws(() => expandScript('test:x', { 'test:x': 'echo hi' }), /unsupported command/);
  assert.throws(() => expandScript('test:missing', {}), /unknown npm script/);
});

check('run-test-group expects an argument and rejects unknown groups', () => {
  const runner = path.join(ROOT, 'scripts/ci/run-test-group.mjs');
  const missing = spawnSync(process.execPath, [runner], { encoding: 'utf8' });
  assert.equal(missing.status, 2);
  const unknown = spawnSync(process.execPath, [runner, 'nope'], { encoding: 'utf8' });
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /usage/);
});

check('await-checks CLI fails closed on missing configuration, soft mode exits 0', () => {
  const script = path.join(ROOT, 'scripts/ci/await-checks.mjs');
  const env = { ...process.env };
  delete env.GH_TOKEN;
  delete env.REPO;
  delete env.HEAD_SHA;
  const hard = spawnSync(process.execPath, [script], { encoding: 'utf8', env });
  assert.notEqual(hard.status, 0, 'missing env must be non-zero in hard mode');
  const soft = spawnSync(process.execPath, [script, '--soft'], { encoding: 'utf8', env });
  assert.equal(soft.status, 0, 'soft mode must always exit 0');
});

check('checks.yml still runs preflight once on the core leg', () => {
  const checks = readFileSync(path.join(ROOT, '.github/workflows/checks.yml'), 'utf8').replace(/\r\n/g, '\n');
  assert.match(checks, /- name: Typecheck\n\s+if: matrix\.group == 'core'\n\s+run: npm run typecheck/);
  assert.match(checks, /if: matrix\.group == 'core'\n\s+run: npm run kv:setup/);
  assert.match(checks, /check-migrations\.mjs --base/);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
