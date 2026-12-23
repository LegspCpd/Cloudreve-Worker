// Contract tests for the CI scanning matrix and test inventory.
// Guards against a scanner being silently dropped, SARIF categories colliding,
// or a new test file being added under test/ without running in CI.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STRICT_RULES } from '../scripts/ci/lib/secret-rules.mjs';
import { LINE_RULES } from '../scripts/ci/static-audit.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const checks = readFileSync(path.join(ROOT, '.github/workflows/checks.yml'), 'utf8').replaceAll('\r\n', '\n');
const live = checks.split('\n').filter((l) => !l.trimStart().startsWith('#')).join('\n');

let passed = 0;
let failed = 0;
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (e) {
    failed += 1;
    console.error(`  FAIL  ${name}: ${e.message}`);
  }
}

const jobNames = () => [...checks.matchAll(/^  ([a-z0-9-]+):\n    name:/gm)].map((m) => m[1]);

console.log('CI scan matrix:');

check('all scanning jobs are wired into checks.yml', () => {
  const jobs = new Set(jobNames());
  for (const j of [
    'tests', 'structure', 'workflow-audit', 'semgrep', 'devskim',
    'codeql', 'codeql-actions', 'osv-scan', 'scorecard',
    'secret-scan', 'static-audit', 'privacy', 'dependency-review', 'deps-audit',
  ]) {
    assert.ok(jobs.has(j), `missing job ${j}`);
  }
});

check('Semgrep enables the expanded rule packs and disables telemetry', () => {
  for (const flag of [
    '--config p/security-audit',
    '--config p/owasp-top-ten',
    '--config p/typescript',
    '--config p/ci',
    '--metrics=off',
  ]) {
    assert.ok(checks.includes(flag), `Semgrep missing ${flag}`);
  }
  assert.ok(!live.includes('--config auto'), 'auto config is incompatible with metrics=off');
});

check('Semgrep excludes generated bundles and test fixtures', () => {
  for (const ex of ["'frontend/**'", "'cloud-functions/**'", "'test/**'"]) {
    assert.ok(checks.includes(ex), `Semgrep missing exclude ${ex}`);
  }
});

check('static-audit publishes SARIF under least privilege', () => {
  const start = checks.indexOf('  static-audit:');
  assert.ok(start !== -1);
  const end = checks.indexOf('\n  # ---', start);
  const block = checks.slice(start, end === -1 ? undefined : end);
  assert.match(block, /contents: read/);
  assert.match(block, /security-events: write/);
  assert.match(block, /category: static-audit/);
  assert.match(block, /set -euo pipefail/);
});

check('every SARIF upload uses a distinct category', () => {
  const cats = [...checks.matchAll(/^\s+category:\s*(\S+)$/gm)].map((m) => m[1]);
  assert.ok(cats.length >= 8, `expected >=8 SARIF categories, got ${cats.length}`);
  assert.equal(new Set(cats).size, cats.length, `duplicate categories: ${cats.join(', ')}`);
});

check('secret scanning rules and static rules meet the expanded baseline', () => {
  assert.ok(STRICT_RULES.length >= 30, `strict rules: ${STRICT_RULES.length}`);
  assert.ok(LINE_RULES.filter((r) => r.severity === 'blocking').length >= 6);
  assert.ok(LINE_RULES.filter((r) => r.severity === 'advisory').length >= 2);
});

check('full dependency audit reports severity counts to the step summary', () => {
  assert.ok(checks.includes('npm audit --json'));
  assert.ok(checks.includes('$GITHUB_STEP_SUMMARY'));
});

check('every test file is executed by CI', () => {
  assert.ok(checks.includes('for f in test/*.mjs; do'));
  assert.ok(checks.includes('- name: Script suites'));
  const focused = readdirSync(path.join(ROOT, 'test')).filter((f) => f.endsWith('.mjs'));
  const scripts = readdirSync(path.join(ROOT, 'scripts')).filter((f) => /^test-.+\.mjs$/.test(f));
  assert.ok(focused.length + scripts.length >= 149, `expected >=149 test files, got ${focused.length + scripts.length}`);
});

check('script suites are still wired explicitly', () => {
  const block = checks.slice(checks.indexOf('- name: Script suites'), checks.indexOf('\n  # ---', checks.indexOf('- name: Script suites')));
  for (const s of ['test:migrations', 'test:node-tasks', 'test:node-pool', 'test:share-og', 'test:dav', 'test:ssrf', 'test:rate-limit', 'test:sse']) {
    assert.ok(block.includes(`npm run ${s}`), `missing npm run ${s}`);
  }
});

check('no live step uses the skip-ci literal', () => {
  assert.ok(!live.includes('[skip ci]'));
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
