// Contract tests for the PR guard's automatic workflow privilege review.
// These are the patterns that must be caught without any human label, and the
// clean shapes that must pass so contributors are not blocked by toil.
import assert from 'node:assert/strict';
import { auditWorkflow } from '../scripts/ci/lib/workflow-audit.mjs';

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (e) {
    console.error(`  FAIL  ${name}: ${e.message}`);
    process.exitCode = 1;
  }
}

const ids = (text, file = '.github/workflows/x.yml') => auditWorkflow(text, file).map((f) => f.id);

console.log('workflow audit:');

check('clean workflow passes', () => {
  assert.deepEqual(
    ids(`name: Checks
on: pull_request
permissions:
  contents: read
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7
        with:
          persist-credentials: false
      - run: npm ci
`),
    [],
  );
});

check('test wiring change passes (the real PR case)', () => {
  assert.deepEqual(
    ids(`name: Checks
on: pull_request
permissions:
  contents: read
jobs:
  tests:
    steps:
      - name: Script suites
        run: |
          npm run test:migrations
          npm run test:node-tasks
          npm run test:windows-dav
`),
    [],
  );
});

check('pull_request_target is flagged', () => {
  assert.ok(ids(`name: X\non:\n  pull_request_target:\npermissions: read-all\n`).includes('workflow-trigger'));
});

check('pull_request_target in a comment is ignored', () => {
  assert.deepEqual(ids(`name: X\non: push\n# on: pull_request_target\npermissions: read-all\n`), []);
});

check('workflow_run listening to itself is flagged', () => {
  const t = `name: Checks
on:
  workflow_run:
    workflows: ["Checks"]
    types: [completed]
permissions: read-all
`;
  assert.ok(ids(t).includes('workflow-self-run'));
});

check('workflow_run naming another workflow passes', () => {
  const t = `name: Checks
on:
  workflow_run:
    workflows: ["Build"]
    types: [completed]
permissions: read-all
`;
  assert.deepEqual(ids(t), []);
});

check('unpinned third-party action is flagged', () => {
  assert.ok(ids(`name: X\non: push\npermissions: read-all\njobs:\n  a:\n    steps:\n      - uses: evil-org/action@v1\n`).includes('workflow-unpinned'));
});

check('pinned third-party SHA passes', () => {
  assert.deepEqual(
    ids(`name: X\non: push\npermissions: read-all\njobs:\n  a:\n    steps:\n      - uses: evil-org/action@${'a'.repeat(40)}\n`),
    [],
  );
});

check('official action on a version tag passes', () => {
  assert.deepEqual(ids(`name: X\non: push\npermissions: read-all\njobs:\n  a:\n    steps:\n      - uses: actions/checkout@v4\n`), []);
});

check('write-all is flagged', () => {
  assert.ok(ids(`name: X\non: push\npermissions: write-all\njobs:\n  a:\n    runs-on: ubuntu-latest\n`).includes('workflow-write-all'));
});

check('scoped write permission passes', () => {
  assert.deepEqual(ids(`name: X\non: push\npermissions:\n  contents: write\njobs:\n  a:\n    runs-on: ubuntu-latest\n`), []);
});

console.log(`\n${passed} passed`);
