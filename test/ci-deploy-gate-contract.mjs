// Issue #28: production deploy must wait for the separate Checks workflow and
// workflow_dispatch must never deploy a non-main ref. Text-level contract so
// the gate cannot be silently dropped without failing CI.
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { decideChecksRuns } from '../scripts/ci/await-checks.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const workflow = name => readFileSync(path.join(ROOT, '.github/workflows', name), 'utf8').replace(/\r\n/g, '\n');
const ci = workflow('ci.yml');
const awaitChecks = readFileSync(path.join(ROOT, 'scripts/ci/await-checks.mjs'), 'utf8');

const starts = [...ci.matchAll(/^  ([a-z][a-z0-9-]*):\s*$/gm)];
function job(name) {
  const i = starts.findIndex((m) => m[1] === name);
  assert.ok(i >= 0, `job ${name} missing`);
  const start = starts[i].index;
  const end = i + 1 < starts.length ? starts[i + 1].index : ci.length;
  return ci.slice(start, end);
}

let pass = 0;
let fail = 0;
function check(name, fn) {
  try {
    fn();
    pass += 1;
    console.log(`ok   ${name}`);
  } catch (e) {
    fail += 1;
    console.log(`FAIL ${name} — ${e.message}`);
  }
}

check('T1 checks-gate exists with read-only token and main-only dispatch', () => {
  const g = job('checks-gate');
  assert.match(g, /permissions:\s*\n\s*actions: read/);
  assert.match(g, /if: github\.event_name == 'push' \|\| \(github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/main'\)/);
});

check('T2 gate queries the Checks workflow for the triggering commit', () => {
  const g = job('checks-gate');
  assert.match(g, /HEAD_SHA: \$\{\{ github\.sha \}\}/);
  assert.match(g, /REPO: \$\{\{ github\.repository \}\}/);
  assert.match(g, /node scripts\/ci\/await-checks\.mjs/);
  assert.match(awaitChecks, /actions\/workflows\/checks\.yml\/runs\?head_sha=\$\{sha\}/);
});

check('T3 gate passes only on completed success and fails closed otherwise', () => {
  const g = job('checks-gate');
  // The verdict is decided by a pure, testable function shared with the
  // simulation gate. All runs for the commit are aggregated.
  assert.match(g, /--timeout 1500/);
  assert.deepEqual(decideChecksRuns([]), { state: 'waiting' });
  assert.deepEqual(decideChecksRuns([{ id: 1, status: 'in_progress' }]), { state: 'waiting' });
  assert.equal(
    decideChecksRuns([
      { id: 1, status: 'completed', conclusion: 'success' },
      { id: 2, status: 'queued' },
    ]).state,
    'waiting',
  );
  const mixed = decideChecksRuns([
    { id: 1, status: 'completed', conclusion: 'success' },
    { id: 2, status: 'completed', conclusion: 'failure' },
  ]);
  assert.equal(mixed.state, 'failed');
  assert.equal(mixed.runId, 2);
  // A failed run blocks immediately even if a sibling is still queued.
  assert.equal(
    decideChecksRuns([
      { id: 1, status: 'completed', conclusion: 'cancelled' },
      { id: 2, status: 'queued' },
    ]).state,
    'failed',
  );
  assert.equal(decideChecksRuns([{ id: 3, status: 'completed', conclusion: 'success' }]).state, 'passed');
  // Fail-closed exit paths and diagnostics stay wired.
  assert.match(awaitChecks, /refusing to deploy/);
  assert.match(awaitChecks, /Timed out waiting for Checks/);
  assert.match(awaitChecks, /--report/);
  assert.match(awaitChecks, /checks-report\.mjs/);
});

for (const name of ['deploy-cloudflare', 'deploy-edgeone']) {
  check(`T4 ${name} depends on checks-gate, artifact and build`, () => {
    const d = job(name);
    assert.match(d, /needs: \[artifact, build, checks-gate\]/);
  });

  check(`T5 ${name} requires main ref and successful gate/build`, () => {
    const d = job(name);
    const cond = /if: >-([\s\S]*?)\n    (?:env:|steps:)/.exec(d);
    assert.ok(cond, `${name} missing folded if condition`);
    const expr = cond[1].replace(/\s+/g, ' ').trim();
    // always() is required so a skipped PR-only artifact job cannot propagate
    // a skip through the needs graph; the result checks below stay fail-closed.
    assert.match(expr, /^always\(\) && \(github\.event_name == 'push' \|\| \(github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/main'\)\)/);
    assert.match(expr, /&& needs\.artifact\.result == 'success'/);
    assert.match(expr, /&& needs\.build\.result == 'success'/);
    assert.match(expr, /&& needs\.checks-gate\.result == 'success'/);
  });
}

check('T6 dispatch on a non-main ref cannot build or write back an artifact', () => {
  const fe = job('frontend');
  const art = job('artifact');
  const mainOnly = /github\.event_name == 'push' \|\| \(github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/main'\)/;
  assert.match(fe, mainOnly);
  assert.match(art, mainOnly);
});

check('T7 PR artifact check is read-only and cannot push to main', () => {
  const artPr = job('artifact-pr');
  assert.match(artPr, /if: github\.event_name == 'pull_request'/);
  assert.match(artPr, /permissions:\s*\n\s*contents: read/);
  assert.match(artPr, /persist-credentials: false/);
  assert.doesNotMatch(artPr, /git push|contents: write/);
  const build = job('build');
  assert.match(build, /needs: \[artifact, artifact-pr\]/);
  assert.match(build, /needs\.artifact\.outputs\.sha \|\| needs\.artifact-pr\.outputs\.sha/);
});

check('T8 gate polling window outlasts a queued Checks run', () => {
  const g = job('checks-gate');
  assert.match(g, /--timeout 1500/);
  assert.match(g, /timeout-minutes: 30/);
  // The simulation gate shares the poller in soft mode: failure/timeout
  // yields ready=no (exit 0) and skips the simulation instead of failing.
  const sim = workflow('simulate.yml');
  assert.match(sim, /await-checks\.mjs --soft --emit-output --interval 15 --timeout 1200/);
  assert.match(sim, /ready: \$\{\{ steps\.checks\.outputs\.ready \}\}/);
  // On pull_request events github.sha is the synthetic merge commit while the
  // Checks run records the PR head sha; the gate must poll the latter.
  assert.match(sim, /HEAD_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \|\| github\.sha \}\}/);
});

check('T9 frontend pin sync never uses [skip ci] (keeps a Checks run for the gate)', () => {
  const checks = workflow('checks.yml');
  const starts = [...checks.matchAll(/^  ([a-z][a-z0-9-]*):\s*$/gm)];
  const i = starts.findIndex((m) => m[1] === 'sync-frontend');
  assert.ok(i >= 0, 'job sync-frontend missing');
  const end = i + 1 < starts.length ? starts[i + 1].index : checks.length;
  const live = checks.slice(starts[i].index, end)
    .split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
  assert.doesNotMatch(live, /\[skip ci\]/);
});

check('T10 checks.yml keeps least-privilege defaults at workflow level', () => {
  const checks = workflow('checks.yml');
  const block = /^permissions:\n((?:  .*\n)+)/m.exec(checks);
  assert.ok(block, 'top-level permissions missing');
  assert.equal(block[1].trim(), 'contents: read');
  assert.match(checks, /^  sync-frontend:[\s\S]*?^    permissions:\n      contents: write/m);
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
