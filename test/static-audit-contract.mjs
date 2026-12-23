// Contract tests for scripts/ci/static-audit.mjs.
// Every rule must fire on a realistic bad pattern and stay silent on the
// safe equivalent already used in this codebase, and the shipped tree must
// remain free of blocking findings.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT, auditSource, collectFiles } from '../scripts/ci/static-audit.mjs';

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

const finds = (code, rule, file = 'src/lib/sample.ts') =>
  auditSource(code, file).some((f) => f.rule === rule);

console.log('static audit:');

const cases = [
  {
    rule: 'dynamic-code-exec',
    bad: 'eval(userInput);',
    good: 'JSON.parse(userInput);',
  },
  {
    rule: 'dynamic-code-exec',
    bad: 'setTimeout("doSomething()", 100);',
    good: 'setTimeout(() => doSomething(), 100);',
  },
  {
    rule: 'worker-node-api',
    bad: "import fs from 'node:fs';",
    good: "import { AsyncLocalStorage } from 'node:async_hooks';",
  },
  {
    rule: 'worker-node-api',
    bad: 'const k = process.env.SECRET_KEY;',
    good: 'const k = env.SECRET_KEY;',
  },
  {
    rule: 'sql-string-interpolation',
    bad: 'const q = `SELECT * FROM users WHERE id = ${id}`;',
    good: 'const q = sql`SELECT * FROM users WHERE id = ${id}`;',
  },
  {
    rule: 'unsafe-innerhtml',
    bad: 'el.innerHTML = html;',
    good: 'el.textContent = html;',
  },
  {
    rule: 'plaintext-remote-url',
    bad: "const u = 'http://cdn.attacker.test/a';",
    good: "const u = 'https://cdn.example.com/a';",
  },
  {
    rule: 'weak-secret-random',
    bad: 'const token = Math.random().toString(36);',
    good: 'const jitter = Math.floor(Math.random() * 200);',
  },
  {
    rule: 'dynamic-regexp',
    bad: 'const re = new RegExp(pattern);',
    good: "const re = new RegExp('^' + escaped + '$');",
  },
  {
    rule: 'weak-hash',
    bad: "createHash('md5').update(x).digest();",
    good: "createHash('sha256').update(x).digest();",
  },
];

for (const c of cases) {
  check(`${c.rule} catches the dangerous pattern`, () => assert.ok(finds(c.bad, c.rule)));
  check(`${c.rule} accepts the safe pattern`, () => assert.ok(!finds(c.good, c.rule)));
}

check('comment lines and inline allow markers are ignored', () => {
  assert.equal(auditSource('// eval(userInput)\n// http://cdn.attacker.test/a').length, 0);
  assert.equal(auditSource('eval(userInput); // static-audit:allow').length, 0);
});

check('worker-node-api is scoped to shipped runtime directories', () => {
  assert.ok(finds("import fs from 'node:fs';", 'worker-node-api', 'src/db/index.ts'));
  assert.ok(!finds("import fs from 'node:fs';", 'worker-node-api', 'scripts/ci/scan.mjs'));
});

check('blocking findings are every rule except the advisory ones', () => {
  const blocking = auditSource('eval(x);\nnew RegExp(p);\ncreateHash("md5");');
  assert.equal(blocking.length, 3);
  assert.equal(blocking.filter((f) => f.severity === 'blocking').length, 1);
  assert.equal(blocking.filter((f) => f.severity === 'advisory').length, 2);
});

check('shipped source tree has zero blocking findings', () => {
  const files = collectFiles();
  assert.ok(files.length >= 100, `expected >=100 shipped source files, got ${files.length}`);
  const bad = [];
  for (const f of files) {
    const findings = auditSource(readFileSync(path.join(ROOT, f), 'utf8'), f)
      .filter((x) => x.severity === 'blocking');
    bad.push(...findings);
  }
  assert.deepEqual(bad.map((x) => `${x.file}:${x.line} ${x.rule}`), []);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
