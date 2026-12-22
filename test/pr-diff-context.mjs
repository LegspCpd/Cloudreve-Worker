// Contract tests for PR-only AI review context: only changed lines from the
// PR diff may reach the model, within a small token budget. No full-repo scan.
// CI runs every file in test/ via the `for f in test/*.mjs` loop.
import assert from 'node:assert/strict';
import { AI_TEXT_CAP, buildPrDiffContext, compactPatch } from '../scripts/ci/lib/diff-context.mjs';

let passed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (e) {
    console.error(`  FAIL  ${name}: ${e.message}`);
    process.exitCode = 1;
  }
}

const patch = (lines) => [
  'diff --git a/src/x.ts b/src/x.ts',
  'index 1234567..89abcde 100644',
  '--- a/src/x.ts',
  '+++ b/src/x.ts',
  ...lines,
].join('\n');

console.log('PR diff context contract:');

await check('only hunk headers and +/- lines survive', () => {
  const out = compactPatch(patch([
    '@@ -10,6 +10,7 @@ export function f() {',
    ' unchanged context line',
    '-const old = 1;',
    '+const next = 2;',
    ' another context line',
    '+return next;',
  ]));
  assert.ok(out.includes('@@ -10,6 +10,7 @@'));
  assert.ok(out.includes('-const old = 1;'));
  assert.ok(out.includes('+const next = 2;'));
  assert.ok(out.includes('+return next;'));
  assert.ok(!out.includes('unchanged context line'));
  assert.ok(!out.includes('index 1234567'));
  assert.ok(!out.includes('+++ b/src/x.ts'));
});

await check('generated bundles, lockfiles and removed files are skipped', () => {
  const files = [
    { filename: 'package-lock.json', status: 'modified', patch: patch(['@@ -1 +1 @@', '+lock']) },
    { filename: 'frontend/assets/index-ABC.js', status: 'modified', patch: patch(['@@ -1 +1 @@', '+bundle']) },
    { filename: 'cloud-functions/[[default]].js', status: 'modified', patch: patch(['@@ -1 +1 @@', '+artifact']) },
    { filename: 'src/app.min.js', status: 'modified', patch: patch(['@@ -1 +1 @@', '+min']) },
    { filename: 'src/deleted.ts', status: 'removed', patch: patch(['@@ -1 +1 @@', '-gone']) },
  ];
  const ctx = buildPrDiffContext(files);
  assert.equal(ctx.text, '');
  assert.equal(ctx.stats.files, 0);
});

await check('source changes take priority over docs within the budget', () => {
  const files = [
    { filename: 'README.md', status: 'modified', additions: 50, deletions: 0, patch: patch(['@@ -1 +1 @@', '+docs line']) },
    { filename: 'src/services/payment.ts', status: 'modified', additions: 2, deletions: 1, patch: patch(['@@ -5,2 +5,3 @@', '-old', '+new']) },
  ];
  const ctx = buildPrDiffContext(files, { cap: 120 });
  assert.equal(ctx.stats.files, 1);
  assert.ok(ctx.text.includes('src/services/payment.ts'));
  assert.ok(ctx.text.includes('+new'));
  assert.ok(!ctx.text.includes('README.md'));
});

await check('total input stays within the character cap and file limit', () => {
  const files = Array.from({ length: 12 }, (_, i) => ({
    filename: `src/mod${i}.ts`,
    status: 'modified',
    additions: 40,
    deletions: 0,
    patch: patch(['@@ -1,1 +1,40 @@', ...Array.from({ length: 40 }, (_, j) => `+line ${i}:${j} ${'x'.repeat(40)}`)]),
  }));
  const ctx = buildPrDiffContext(files);
  assert.ok(ctx.stats.files <= 6);
  assert.ok(ctx.stats.chars <= AI_TEXT_CAP);
  assert.equal((ctx.text.match(/^--- /gm) || []).length, ctx.stats.files);
});

await check('long lines are clipped so one line cannot eat the budget', () => {
  const out = compactPatch(patch(['@@ -1 +1 @@', `+${'a'.repeat(1000)}`]), 300);
  assert.ok(out.length <= 320);
  assert.ok(out.includes('…'));
});

await check('only PR-changed files appear in the context', () => {
  const ctx = buildPrDiffContext([
    { filename: 'src/routes/share.ts', status: 'modified', additions: 1, deletions: 0, patch: patch(['@@ -9 +9 @@', '+const changed = true;']) },
  ]);
  assert.ok(ctx.text.includes('src/routes/share.ts'));
  assert.ok(ctx.text.includes('+const changed = true;'));
  assert.ok(!ctx.text.includes('src/services/user.ts'));
});

console.log(`\n${passed}/6 PR diff context checks passed`);
