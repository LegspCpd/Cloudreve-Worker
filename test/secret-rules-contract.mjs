// Contract tests for the shared secret-detection rules.
//
// Fixtures are assembled at runtime (prefix + repeated body) instead of being
// written as complete tokens: this test file is itself scanned by
// scripts/secret-scan.mjs, and a literal 40-char fake key would trip it.
import assert from 'node:assert/strict';
import { HEURISTIC_RULES, STRICT_RULES, scanText } from '../scripts/ci/lib/secret-rules.mjs';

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

const hits = (text, kind = 'strict') => scanText(text).filter((h) => h.kind === kind);
const rep = (ch, n) => ch.repeat(n);
const CYCLE = 'Ab9Cd8Ef7Gh6Ij5Kl4Mn3Op2Qr1St0';
const mixed = (n) => Array.from({ length: n }, (_, i) => CYCLE[i % CYCLE.length]).join('');

console.log('secret rules:');

check('rule set is expanded and has no duplicate names', () => {
  assert.ok(STRICT_RULES.length >= 30, `expected >=30 strict rules, got ${STRICT_RULES.length}`);
  assert.ok(HEURISTIC_RULES.length >= 3);
  const names = STRICT_RULES.map((r) => r.name);
  assert.equal(new Set(names).size, names.length);
});

const strictCases = [
  ['OpenAI admin key', 'sk-admin-' + mixed(24)],
  ['Google OAuth client secret', 'GOCSPX-' + mixed(28)],
  ['GitHub token', 'gho_' + mixed(36)],
  ['npm token', 'npm_' + mixed(36)],
  ['PyPI token', 'pypi-' + mixed(52)],
  ['Fly.io token', 'FlyV1 ' + mixed(44)],
  ['Linear API key', 'lin_api_' + mixed(40)],
  ['Notion integration token', 'secret_' + mixed(43)],
  ['Azure storage account key', 'AccountKey=' + mixed(44) + '=='],
  ['DigitalOcean token', 'dop_v1_' + 'a'.repeat(64)],
  ['SendGrid key', 'SG.' + mixed(22) + '.' + mixed(43)],
  ['Cloudflare global key', 'v1.0-' + mixed(44)],
  ['AWS access key', 'AKIA' + 'A1B2C3D4E5F6G7H8'],
];

for (const [rule, sample] of strictCases) {
  check(`${rule} detects a full-length token`, () => {
    const found = hits(sample);
    assert.ok(found.some((h) => h.rule === rule), `expected ${rule}, got ${JSON.stringify(found.map((h) => h.rule))}`);
  });
  check(`${rule} ignores a truncated token`, () => {
    assert.equal(hits(sample.slice(0, Math.floor(sample.length / 2))).length, 0);
  });
}

check('benign placeholders are ignored', () => {
  assert.equal(hits('const key = "sk-' + rep('x', 30) + '";').length, 0);
  assert.equal(hits('token = "' + rep('X', 40) + '"').length, 0);
});

check('inline allow marker suppresses a single line only', () => {
  const text = [
    `const a = 'npm_${mixed(36)}'; // secret-scan:allow`,
    `const b = 'npm_${mixed(36)}';`,
  ].join('\n');
  const found = hits(text);
  assert.equal(found.length, 1);
  assert.match(found[0].line, /const b =/);
});

check('heuristic catches credential env assignment', () => {
  const found = hits('API_KEY = "' + mixed(28) + '"', 'heuristic');
  assert.ok(found.some((h) => h.rule === 'possible credential env assignment'));
});

check('heuristic ignores process.env references', () => {
  assert.equal(hits('const key = process.env.API_KEY;', 'heuristic').length, 0);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
