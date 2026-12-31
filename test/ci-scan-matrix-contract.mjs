// Contract tests for the CI scanning matrix and test inventory.
// Guards against a scanner being silently dropped, SARIF categories colliding,
// or a new test file being added under test/ without running in CI.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STRICT_RULES } from '../scripts/ci/lib/secret-rules.mjs';
import { LINE_RULES } from '../scripts/ci/static-audit.mjs';
import { computeGroups, GROUP_NAMES } from '../scripts/ci/test-groups.mjs';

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

check('PR guard authenticates API requests with the read-only job token', () => {
  const guard = live.split('\n  guard:\n')[1]?.split(/\n  [a-z0-9-]+:/)[0] ?? '';
  assert.match(guard, /permissions:\n      contents: read\n      pull-requests: read/);
  assert.doesNotMatch(guard, /: write\b/);
  assert.match(guard, /ref: main\s+persist-credentials: false/);
  const step = guard.split('      - name: Evaluate rules\n')[1]?.split('\n      - ')[0] ?? '';
  assert.match(step, /run: node scripts\/ci\/pr-guard\.mjs --emit pr-guard-verdict/);
  assert.ok(step.includes('GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}'));
});

check('all scanning jobs are wired into checks.yml', () => {
  const jobs = new Set(jobNames());
  for (const j of [
    'tests', 'structure', 'workflow-audit', 'semgrep', 'devskim',
    'bandit', 'trivy', 'codeql', 'osv-scan', 'scorecard',
    'secret-scan', 'static-audit', 'privacy', 'dependency-review', 'deps-audit',
  ]) {
    assert.ok(jobs.has(j), `missing job ${j}`);
  }
  assert.ok(!jobs.has('codeql-actions'), 'workflow CodeQL belongs in the language matrix');
});

check('CodeQL analyzes every shipped language with per-language configs', () => {
  const start = checks.indexOf('  codeql:');
  const end = checks.indexOf('\n  # ---', start);
  const block = checks.slice(start, end);
  for (const lang of ['javascript-typescript', 'actions', 'python']) {
    assert.ok(block.includes(`language: ${lang}`), `missing matrix language ${lang}`);
    const cfg = readFileSync(path.join(ROOT, `.github/codeql/${lang}.yml`), 'utf8');
    assert.match(cfg, /^queries:/m, `${lang} config has no query suite`);
    assert.match(cfg, /uses: security-(?:and-quality|extended)/, `${lang} config does not widen the suite`);
  }
  assert.ok(!block.includes('languages: javascript-typescript'), 'single-language init should be a matrix');
  assert.ok(block.includes('category: /language:${{ matrix.language }}'));
  assert.match(block, /security-events: write/);
  assert.match(block, /packages: read/);
});

check('Semgrep enables language packs, project taint rules and disables telemetry', () => {
  for (const flag of [
    '--config p/security-audit',
    '--config p/owasp-top-ten',
    '--config p/javascript',
    '--config p/nodejs',
    '--config p/typescript',
    '--config p/react',
    '--config p/python',
    '--config p/secrets',
    '--config p/ci',
    '--config .semgrep/rules.yml',
    '--metrics=off',
  ]) {
    assert.ok(checks.includes(flag), `Semgrep missing ${flag}`);
  }
  assert.ok(!live.includes('--config auto'), 'auto config is incompatible with metrics=off');
  const rules = readFileSync(path.join(ROOT, '.semgrep/rules.yml'), 'utf8');
  for (const id of [
    'cloudreve-ssrf-unguarded-fetch',
    'cloudreve-response-header-echo',
    'cloudreve-open-redirect',
    'cloudreve-dom-html-sink',
    'cloudreve-dynamic-code-execution',
  ]) {
    assert.ok(rules.includes(`id: ${id}`), `missing custom Semgrep rule ${id}`);
  }
  assert.ok((rules.match(/mode: taint/g) || []).length >= 3, 'expected taint-mode rules');
});

check('Bandit and Trivy publish SARIF under least privilege', () => {
  for (const job of ['bandit', 'trivy']) {
    const start = checks.indexOf(`  ${job}:`);
    assert.notEqual(start, -1, `missing job ${job}`);
    const end = checks.indexOf('\n  # ---', start);
    const block = checks.slice(start, end === -1 ? undefined : end);
    assert.match(block, /contents: read/);
    assert.match(block, /security-events: write/);
    assert.match(block, /category: (?:bandit|trivy)/);
  }
  const trivy = checks.slice(checks.indexOf('  trivy:'), checks.indexOf('\n  # ---', checks.indexOf('  trivy:')));
  assert.ok(trivy.includes('scanners: vuln,secret,misconfig'));
  assert.ok(trivy.includes('skip-setup-trivy: true'), 'Trivy binary must come from the signed APT repo');
  assert.ok(/aquasecurity\/trivy-action@[0-9a-f]{40}/.test(trivy), 'Trivy action must be pinned by SHA');
});

check('Semgrep excludes generated bundles and test fixtures', () => {
  const ignore = readFileSync(path.join(ROOT, '.semgrepignore'), 'utf8').replaceAll('\r\n', '\n');
  const lines = new Set(ignore.split('\n').map((l) => l.trim()));
  for (const ex of ['test/', 'scripts/', 'frontend/', 'cloud-functions/', 'dist/', 'node_modules/']) {
    assert.ok(lines.has(ex), `.semgrepignore missing ${ex}`);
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

check('every test file is executed by CI through the group matrix', () => {
  assert.match(checks, /node scripts\/ci\/run-test-group\.mjs \$\{\{ matrix\.group \}\}/);
  assert.match(checks, /group: \[core, security, storage, contracts\]/);
  assert.match(checks, /if: matrix\.group == 'core'/);
  const { groups, files } = computeGroups(ROOT);
  const scheduled = GROUP_NAMES.flatMap((g) => groups[g]);
  assert.equal(new Set(scheduled).size, scheduled.length, 'a test file is scheduled in more than one group');
  const missing = files.filter((f) => !scheduled.includes(f));
  assert.deepEqual(missing, [], `test files not scheduled in CI: ${missing.join(', ')}`);
  assert.ok(files.length >= 149, `expected >=149 test files, got ${files.length}`);
  for (const g of GROUP_NAMES) {
    assert.ok(groups[g].length > 0, `group ${g} is empty`);
  }
});

check('domain suites stay assigned to their groups', () => {
  const { groups } = computeGroups(ROOT);
  const has = (group, file) => groups[group].includes(file);
  for (const file of ['scripts/test-kv-router.mjs', 'scripts/test-sql-adapter.mjs', 'scripts/test-auth-epoch.mjs', 'scripts/test-backup.mjs']) {
    assert.ok(has('core', file), `${file} should stay in core`);
  }
  for (const file of ['scripts/test-ssrf.mjs', 'scripts/test-rate-limit.mjs', 'scripts/test-dav-protocol.mjs', 'scripts/test-dav-locks.mjs', 'scripts/test-share-og.mjs']) {
    assert.ok(has('security', file), `${file} should stay in security`);
  }
  for (const file of ['scripts/test-storage-matrix.mjs', 'scripts/test-file-contract.mjs', 'scripts/test-archive.mjs', 'scripts/test-media.mjs']) {
    assert.ok(has('storage', file), `${file} should stay in storage`);
  }
});

check('no live step uses the skip-ci literal', () => {
  assert.ok(!live.includes('[skip ci]'));
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
