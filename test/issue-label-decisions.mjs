// Contract tests for AI-driven issue label decisions on every edit:
// the latest body determines the target set, and adding/removing labels is a
// diff against the current labels. CI runs every file in test/*.mjs.
import assert from 'node:assert/strict';
import {
  TRIAGE_LABEL_NAMES,
  analyzeIssue,
  buildLabelReview,
  fallbackTargetLabels,
  labelDiff,
  normalizeTargetLabels,
} from '../scripts/ci/lib/issue-labels.mjs';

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

const TEMPLATE = [
  '### Deployment platform',
  '',
  'Cloudflare Workers',
  '',
  '### Project version',
  '',
  '4.20.0',
  '',
  '### Steps to reproduce',
  '',
  '1. Open a file',
  '',
  '### Expected behavior',
  '',
  'It opens',
  '',
  '### Describe the bug',
  '',
  'It throws 40020 on refresh',
].join('\n');

console.log('Issue label decision contract:');

await check('edited issue using the template drops needs-template', () => {
  const current = ['kind/bug', 'needs-template', 'needs-info', 'confirmed'];
  const signal = analyzeIssue({ title: '[Bug] refresh fails', body: TEMPLATE, currentLabels: current });
  assert.equal(signal.usedTemplate, true);
  assert.equal(signal.missing.length, 0);
  const aiTarget = normalizeTargetLabels(
    { labels: ['kind/bug', 'triage/ready', 'confirmed'] }, signal, current,
  );
  // confirmed is not a managed label, so it is neither re-added nor removed here.
  const diff = labelDiff(aiTarget, current);
  assert.deepEqual(diff.toRemove, ['needs-template', 'needs-info']);
  assert.deepEqual(diff.toAdd, ['triage/ready']);
});

await check('fallback rules also clear needs-template after an edit', () => {
  const current = ['kind/bug', 'needs-template', 'needs-info'];
  const signal = analyzeIssue({ title: '[Bug] refresh fails', body: TEMPLATE, currentLabels: current });
  const target = fallbackTargetLabels(signal, current);
  const diff = labelDiff(target, current);
  assert.deepEqual(diff.toRemove, ['needs-template', 'needs-info']);
  assert.deepEqual(diff.toAdd, ['triage/ready']);
});

await check('thin untemplated bodies keep needs-template and gain needs-info', () => {
  const current = ['kind/untriaged', 'triage/ready'];
  const signal = analyzeIssue({ title: 'broken', body: 'help me', currentLabels: current });
  assert.equal(signal.usedTemplate, false);
  assert.equal(signal.tooThin, true);
  const diff = labelDiff(fallbackTargetLabels(signal, current), current);
  assert.deepEqual(diff.toAdd.sort(), ['needs-info', 'needs-template']);
  assert.deepEqual(diff.toRemove, ['triage/ready']);
});

await check('AI can add and remove any managed label, leaving external labels alone', () => {
  const current = ['kind/bug', 'possible-duplicate', 'needs-info', 'enhancement', 'priority/high'];
  const signal = analyzeIssue({ title: 'Question about config', body: TEMPLATE, currentLabels: current });
  const target = normalizeTargetLabels({ labels: ['kind/question', 'triage/ready'] }, signal, current);
  const diff = labelDiff(target, current);
  assert.deepEqual(diff.toAdd, ['kind/question', 'triage/ready']);
  assert.deepEqual(diff.toRemove.sort(), ['kind/bug', 'needs-info', 'possible-duplicate']);
  assert.ok(!diff.toRemove.includes('enhancement'));
  assert.ok(!diff.toRemove.includes('priority/high'));
});

await check('only whitelisted labels are accepted from the model', () => {
  const signal = analyzeIssue({ title: 'x', body: TEMPLATE, currentLabels: ['kind/bug'] });
  const target = normalizeTargetLabels(
    { labels: ['kind/bug', 'triage/ready', 'wontfix', 'P0', 'needs-template'] }, signal, ['kind/bug'],
  );
  assert.ok(target.every((l) => TRIAGE_LABEL_NAMES.has(l)));
  assert.ok(!target.includes('wontfix'));
  assert.ok(!target.includes('P0'));
  assert.ok(!target.includes('needs-template'));
});

await check('structural invariants: one kind/* and no needs-info with triage/ready', () => {
  const signal = analyzeIssue({ title: 'x', body: TEMPLATE, currentLabels: [] });
  const multiple = normalizeTargetLabels(
    { labels: ['kind/bug', 'kind/feature', 'needs-info', 'triage/ready'] }, signal, [],
  );
  assert.equal(multiple.filter((l) => l.startsWith('kind/')).length, 1);
  assert.ok(!(multiple.includes('needs-info') && multiple.includes('triage/ready')));

  const noKind = normalizeTargetLabels({ labels: ['triage/ready'] }, signal, []);
  assert.ok(noKind.some((l) => l.startsWith('kind/')));
});

await check('unusable model output falls back to rules', () => {
  assert.equal(normalizeTargetLabels(null, analyzeIssue({ body: TEMPLATE }), []), null);
  assert.equal(normalizeTargetLabels({ labels: ['wontfix'] }, analyzeIssue({ body: TEMPLATE }), []), null);
  assert.equal(normalizeTargetLabels(['kind/bug'], analyzeIssue({ body: TEMPLATE }), []), null);
});

await check('review prompt carries current labels and the latest body within budget', () => {
  const body = TEMPLATE + '\n' + 'x'.repeat(9000);
  const signal = analyzeIssue({ title: '[Bug] refresh fails', body, currentLabels: ['kind/bug', 'needs-template'] });
  const { system, user } = buildLabelReview(signal, {
    number: 28, title: '[Bug] refresh fails', body, currentLabels: ['kind/bug', 'needs-template'],
  });
  assert.match(system, /LATEST body/);
  assert.match(system, /needs-template/);
  assert.match(user, /Issue #28/);
  assert.match(user, /Current labels: kind\/bug, needs-template/);
  assert.match(user, /template=yes/);
  assert.ok(user.length < 6000, `prompt too long: ${user.length}`);
  assert.ok(user.includes('x'.repeat(4000)));
  assert.ok(!user.includes('x'.repeat(6000)));
});

console.log(`\n${passed}/8 issue label decision checks passed`);
