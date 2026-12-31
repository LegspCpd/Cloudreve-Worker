#!/usr/bin/env node
// Repo structure self-check: no business tests, no dependency install — it only
// verifies that "referenced things actually exist".
//
// These errors all fail late in CI: a typo'd script name only blows up when
// that step executes; a workflow referencing a nonexistent action produces an
// unreadable error. This scan catches them in seconds.
//
// Covered:
//   1. every `node <file>` referenced by a package.json script exists
//   2. scripts/test-*.mjs are all wired to an npm script (unwired = never runs)
//   3. all .mjs / .cjs files parse (node --check)
//   4. `npm run x` / `node <path>` inside workflows exist
//   5. workflow `uses:` are pinned (third-party actions must pin a full SHA)
//   6. every workflow has name / on / jobs / permissions / concurrency
//   7. commands written in the docs exist
import { execFile } from 'node:child_process';
import { appendFileSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const problems = [];
const warnings = [];
const fail = (scope, msg) => problems.push(`[${scope}] ${msg}`);
const warn = (scope, msg) => warnings.push(`[${scope}] ${msg}`);

const rel = (p) => path.relative(ROOT, p).replace(/\\/g, '/');
const exists = (p) => {
  try {
    return statSync(path.join(ROOT, p)).isFile();
  } catch {
    return false;
  }
};

const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const scripts = pkg.scripts ?? {};

// ---------------------------------------------------------------------------
// 1. node <file> referenced by scripts must exist
// ---------------------------------------------------------------------------
const NODE_FILE_RE = /(?:^|\s)node\s+(\.?\/?(?:scripts|test|lib)\/[^\s'"]+)/g;
for (const [name, cmd] of Object.entries(scripts)) {
  for (const m of cmd.matchAll(NODE_FILE_RE)) {
    const file = m[1].replace(/^\.?\//, '');
    if (!exists(file)) fail('package.json', `scripts["${name}"] references a missing file: ${file}`);
  }
}

// ---------------------------------------------------------------------------
// 2. scripts/test-*.mjs must be wired to an npm script
// ---------------------------------------------------------------------------
// Aggregators are not meant to be referenced by a single script — allowlist them.
const TEST_SCRIPT_EXEMPT = new Set(['test-all.mjs']);
const scriptBlob = JSON.stringify(scripts);
const testScripts = readdirSync(path.join(ROOT, 'scripts'))
  .filter((f) => /^test-[\w-]+\.mjs$/.test(f))
  .filter((f) => !TEST_SCRIPT_EXEMPT.has(f));
const unregistered = testScripts.filter((f) => !scriptBlob.includes(f));
if (unregistered.length) {
  fail('scripts/', `test scripts not wired to an npm script, CI never runs them: ${unregistered.join(', ')}`);
}

// ---------------------------------------------------------------------------
// 3. Syntax parsing (8 concurrent; serial would take ~15s for 90 files)
// ---------------------------------------------------------------------------
function collect(dir, out = []) {
  for (const entry of readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const p = `${dir}/${entry.name}`;
    if (entry.isDirectory()) collect(p, out);
    else if (/\.(mjs|cjs)$/.test(entry.name)) out.push(p);
  }
  return out;
}

const jsFiles = [...collect('scripts'), ...collect('test')];
const checkSyntax = (file) =>
  new Promise((resolve) => {
    execFile(process.execPath, ['--check', path.join(ROOT, file)], (err, _stdout, stderr) => {
      resolve(err ? { file, err: String(stderr || err.message).trim().split('\n').slice(0, 4).join(' ') } : null);
    });
  });

const queue = [...jsFiles];
const syntaxErrors = [];
await Promise.all(
  Array.from({ length: 8 }, async () => {
    while (queue.length) {
      const file = queue.shift();
      const bad = await checkSyntax(file);
      if (bad) syntaxErrors.push(bad);
    }
  }),
);
for (const e of syntaxErrors) fail('syntax', `${e.file}: ${e.err}`);

// ---------------------------------------------------------------------------
// 4–6. workflows
// ---------------------------------------------------------------------------
const WF_DIR = path.join(ROOT, '.github/workflows');
const wfFiles = readdirSync(WF_DIR).filter((f) => /\.ya?ml$/i.test(f));
const GITHUB_OWNERS = new Set(['actions', 'github']);

for (const wf of wfFiles) {
  const file = rel(path.join(WF_DIR, wf));
  const text = readFileSync(path.join(WF_DIR, wf), 'utf8');
  const lines = text.split('\n');

  // Commands appearing in comments are not real references.
  const live = lines.filter((l) => !l.trim().startsWith('#')).join('\n');

  for (const m of live.matchAll(/npm run ([a-zA-Z0-9:_-]+)/g)) {
    const name = m[1];
    if (!(name in scripts)) fail(file, `references a nonexistent npm script: \`${name}\``);
  }

  for (const m of live.matchAll(/(?:^|[\s'"=])node\s+((?:\.\/)?(?:scripts|test|lib)\/[^\s'"]+)/g)) {
    const p = m[1].replace(/^\.\//, '');
    if (!exists(p)) fail(file, `references a missing file: \`${p}\``);
  }

  for (const m of live.matchAll(/uses:\s*([^@\s]+)@(\S+)/g)) {
    const [target, ref] = [m[1], m[2].replace(/["']$/, '')];
    if (target.startsWith('docker://') || target.startsWith('./')) continue;
    const owner = target.split('/')[0].toLowerCase();
    const pinned = /^[0-9a-f]{40}$/i.test(ref);
    if (!pinned && !GITHUB_OWNERS.has(owner)) {
      fail(file, `third-party action is not pinned to a SHA: \`${target}@${ref}\` (use the 40-char commit SHA)`);
    }
    if (!pinned && GITHUB_OWNERS.has(owner) && !/^v\d+(\.\d+)*$/.test(ref)) {
      warn(file, `floating ref: \`${target}@${ref}\` (official actions should at least pin to a vN tag)`);
    }
  }

  // GitHub only recognizes these top-level keys; missing one renders the whole
  // file dead.
  if (!/^name:\s*\S/m.test(text)) fail(file, 'missing top-level `name`');
  if (!/^on:/m.test(text)) fail(file, 'missing top-level `on`');
  if (!/^jobs:/m.test(text)) fail(file, 'missing top-level `jobs`');
  if (!/^permissions:/m.test(text)) fail(file, 'missing top-level `permissions` (omitting it grants repo-default permissions)');
  if (!/^concurrency:/m.test(text)) warn(file, 'missing `concurrency` (runs on the same ref will run in parallel and burn minutes)');
}

// ---------------------------------------------------------------------------
// 7. Commands written in the docs
// ---------------------------------------------------------------------------
for (const doc of ['README.md', 'DEPLOY.md']) {
  if (!exists(doc)) continue;
  const text = readFileSync(path.join(ROOT, doc), 'utf8');
  for (const m of text.matchAll(/npm run ([a-zA-Z0-9:_-]+)/g)) {
    if (!(m[1] in scripts)) warn(doc, `docs reference a nonexistent command: \`npm run ${m[1]}\``);
  }
}

// ---------------------------------------------------------------------------
// 8. Source-level anti-patterns
//
// Every rule below maps to a bug that actually shipped here once (or to a
// platform behaviour that makes the code silently do nothing). They are cheap
// regex checks over src/, deliberately narrow: a rule that mostly cries wolf
// gets muted, and a muted rule protects nothing.
// ---------------------------------------------------------------------------
const srcFiles = collectSrc('src');
function collectSrc(dir, out = []) {
  for (const entry of readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const p = `${dir}/${entry.name}`;
    if (entry.isDirectory()) collectSrc(p, out);
    else if (/\.tsx?$/.test(entry.name)) out.push(p);
  }
  return out;
}
const readSrc = (f) => readFileSync(f, 'utf8');
const lineOf = (text, index) => text.slice(0, index).split('\n').length;

/** Fail rules: unambiguously wrong in this codebase. */
const FAIL_RULES = [
  {
    name: 'process.env in src/',
    re: /\bprocess\.env\b/g,
    why: 'Workers have no process.env - read c.env / ctx.env instead. process.env.* is always undefined here, so the branch silently never fires',
  },
  {
    name: 'eval / new Function in src/',
    re: /\beval\s*\(|new\s+Function\s*\(/g,
    why: 'evaluates attacker-reachable strings as code; nothing in this repo needs it',
  },
  {
    name: 'wildcard CORS on a response',
    re: /Access-Control-Allow-Origin['"]\s*,\s*['"]\*['"]/g,
    why: 'a bare * lets any page read a leaked signed URL in the browser; reflect the deployment origin instead (see contentCorsOrigin in routes/file.ts)',
  },
];
for (const rule of FAIL_RULES) {
  for (const file of srcFiles) {
    const text = readSrc(file);
    for (const m of text.matchAll(rule.re)) {
      fail(`${rel(file)}:${lineOf(text, m.index)}`, `${rule.name} - ${rule.why}`);
    }
  }
}

/** Warn rules: legitimate in some places, worth a look everywhere else. */
const WARN_RULES = [
  {
    name: 'Math.random()',
    re: /Math\.random\s*\(/g,
    why: 'not a CSPRNG - fine for jitter/round-robin/SVG noise, never for tokens, ids or salts (use crypto.getRandomValues)',
  },
  {
    name: 'console.log/debug',
    re: /console\.(?:log|debug)\s*\(/g,
    why: 'debug leftover; on the server it can print request data into platform logs',
  },
];
for (const rule of WARN_RULES) {
  const hits = [];
  for (const file of srcFiles) {
    const text = readSrc(file);
    const n = [...text.matchAll(rule.re)].length;
    if (n) hits.push(`${rel(file)} x${n}`);
  }
  if (hits.length) {
    warn('src/', `${rule.name} in ${hits.length} file(s): ${hits.slice(0, 6).join(', ')}${hits.length > 6 ? ', …' : ''} - ${rule.why}`);
  }
}

// ---------------------------------------------------------------------------
// 9. Workflow triggers GitHub refuses to start
//
// Both of these shipped and produced silent total failure: the run appears in
// the UI as `startup_failure` with zero jobs, so the YAML looks fine and the
// workflow looks absent.
// ---------------------------------------------------------------------------
for (const wf of wfFiles) {
  const file = rel(path.join(WF_DIR, wf));
  const text = readFileSync(path.join(WF_DIR, wf), 'utf8');
  const live = text
    .split('\n')
    .filter((l) => !l.trim().startsWith('#'))
    .join('\n');

  if (/^\s{2}pull_request_target:/m.test(live)) {
    fail(
      file,
      'uses `pull_request_target`, which GitHub blocks by default on public repos since 2026-12-02 (run ends as startup_failure with zero jobs). Split it into pull_request + workflow_run instead',
    );
  }

  // `workflow_run: workflows: [...]` must not name this workflow: GitHub
  // rejects the file with "Workflow 'X' cannot listen to itself".
  const selfName = (live.match(/^name:\s*['"]?([^'"\n]+)['"]?\s*$/m) || [])[1]?.trim();
  const wrLines = live.split('\n');
  const wrAt = wrLines.findIndex((l) => /^\s{2}workflow_run:\s*$/.test(l));
  if (wrAt >= 0 && selfName) {
    const indent = wrLines[wrAt].search(/\S/);
    const body = [];
    for (let i = wrAt + 1; i < wrLines.length; i += 1) {
      const l = wrLines[i];
      if (!l.trim()) continue;
      if (l.search(/\S/) <= indent) break;
      body.push(l);
    }
    const block = body.join('\n');
    const names = [
      ...[...block.matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]),
      // Flow style: `workflows: [Checks, Build & Deploy]`
      ...[...block.matchAll(/\[([^\]]+)\]/g)].flatMap((m) => m[1].split(',')),
      // Block style: `- Checks`
      ...[...block.matchAll(/^\s*-\s*([A-Za-z][\w .-]*)\s*$/gm)].map((m) => m[1]),
    ].map((s) => s.trim().replace(/^['"]|['"]$/g, ''))
      .filter(Boolean);
    if (names.includes(selfName)) {
      fail(file, `workflow_run listens to itself (\`${selfName}\`) - GitHub fails the whole file to parse with "Workflow '${selfName}' cannot listen to itself"`);
    }
  }
}

// ---------------------------------------------------------------------------
// 10. Test scripts no workflow ever calls
//
// A green run proves nothing about a test the pipeline never starts. This is
// the "31 tests, none of them running" failure mode.
// ---------------------------------------------------------------------------
const wfBlob = wfFiles.map((f) => readFileSync(path.join(WF_DIR, f), 'utf8')).join('\n');

// Resolve what the workflows actually reach, transitively: a called script may
// just chain to others (`test:node` -> three files), and `for f in test/*.mjs`
// runs a whole directory without naming a script at all.
const calledScripts = new Set([...wfBlob.matchAll(/npm run ([\w:-]+)/g)].map((m) => m[1]));
const reachedFiles = new Set([...wfBlob.matchAll(/(?:scripts|test)\/[\w.-]+\.mjs/g)].map((m) => m[0]));

// Walking to a fixed point is cheap here (a few dozen scripts).
for (let i = 0; i < 5; i += 1) {
  for (const name of [...calledScripts]) {
    const cmd = scripts[name];
    if (!cmd) continue;
    for (const m of cmd.matchAll(/(?:scripts|test)\/[\w.-]+\.mjs/g)) reachedFiles.add(m[0]);
    for (const m of cmd.matchAll(/npm run ([\w:-]+)/g)) calledScripts.add(m[1]);
  }
}
// The matrix runner (scripts/ci/run-test-group.mjs -> test-groups.mjs) runs
// every test file: explicit domain suites plus every remaining test/*.mjs and
// scripts/test-*.mjs auto-placed by hash. Treat it like the directory loop.
const groupRunner = /scripts\/ci\/run-test-group\.mjs/.test(wfBlob);
const testLoop = groupRunner || /for\s+\w+\s+in\s+test\/\*\.mjs/.test(wfBlob);

const neverRun = Object.entries(scripts)
  .filter(([name]) => /^test:/.test(name))
  .filter(([name, cmd]) => {
    if (calledScripts.has(name)) return false;
    const file = (cmd.match(/(?:scripts|test)\/[\w.-]+\.mjs/) || [])[0];
    if (!file) return true;
    if (reachedFiles.has(file)) return false;
    // `test/*.mjs` covers everything under test/ regardless of file name.
    if (testLoop && file.startsWith('test/')) return false;
    // The group runner covers every scripts/test-*.mjs file automatically.
    return !(groupRunner && /^scripts\/test-.+\.mjs$/.test(file));
  })
  .map(([name]) => name);
if (neverRun.length) {
  warn('package.json', `test scripts no workflow runs (they will never guard anything): ${neverRun.join(', ')}`);
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------
for (const p of problems) console.error('FAIL ' + p);
for (const w of warnings) console.log('warn ' + w);

const summary = [
  '### Repo structure self-check',
  '',
  `Scanned: ${jsFiles.length} JS files · ${wfFiles.length} workflows · ${Object.keys(scripts).length} npm scripts`,
  '',
];
if (problems.length) {
  summary.push(`#### ❌ ${problems.length} problem(s)`, '', ...problems.map((p) => `- ${p}`), '');
}
if (warnings.length) {
  summary.push(`#### ⚠️ ${warnings.length} warning(s)`, '', ...warnings.map((w) => `- ${w}`), '');
}
if (!problems.length && !warnings.length) summary.push('✅ No issues found');
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary.join('\n') + '\n');
}

if (problems.length) {
  console.error(`\n${problems.length} problem(s), ${warnings.length} warning(s)`);
  process.exit(1);
}
console.log(`\nrepo checks ok (${warnings.length} warning(s))`);
