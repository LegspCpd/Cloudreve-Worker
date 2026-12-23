#!/usr/bin/env node
// Source-level dangerous-pattern audit. Complements Semgrep / CodeQL / DevSkim
// with rules specific to this Worker codebase, and runs with zero external
// dependencies so a flaky download can never silently skip the scan.
//
// Two severities:
//   blocking  - must never appear in shipped code; fails the job and emits SARIF
//   advisory  - review-only findings written to the step summary (no SARIF noise)
//
// Usage:
//   node scripts/ci/static-audit.mjs
//   node scripts/ci/static-audit.mjs --sarif static-audit.sarif
//
// auditSource is exported so test/static-audit-contract.mjs can verify every
// rule against positive and negative fixtures without running the full scan.

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '../..');

/** Directories whose code ships or is maintained as part of the product. */
export const SCAN_DIRS = ['src', 'api', 'frontend-patches'];
const CODE_EXT = /\.(?:ts|tsx|js|jsx|mjs|cjs)$/;
const SKIP_SEGMENTS = new Set(['node_modules', 'dist', '.tmpbuild', 'frontend']);

const SAFE_HTTP_HOSTS = /(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0|w3\.org|example\.(?:com|org|invalid)|schema\.org|mozilla\.org)/i;

export const LINE_RULES = [
  {
    name: 'dynamic-code-exec',
    severity: 'blocking',
    title: 'Dynamic code execution',
    re: /\beval\s*\(|\bnew\s+Function\s*\(|\b(?:setTimeout|setInterval)\s*\(\s*['"`]/,
  },
  {
    name: 'worker-node-api',
    severity: 'blocking',
    title: 'Node-only API in Worker code',
    re: /\bfrom\s+['"]node:(?:child_process|fs|fs\/promises|vm|cluster|worker_threads|process)['"]|\brequire\s*\(\s*['"](?:node:)?(?:child_process|fs|vm)['"]|\bprocess\.env\b/,
    dirs: ['src', 'api'],
  },
  {
    name: 'sql-string-interpolation',
    severity: 'blocking',
    title: 'SQL statement built by string interpolation instead of a tagged template',
    // Tagged templates (`sql`SELECT ... ${x}``) have an identifier immediately
    // before the backtick, so requiring `=`, `(`, `,` or `:` keeps them clean.
    re: /(?:^|[=,(:]\s*)`[^`]*\b(?:SELECT|INSERT\s+INTO|UPDATE|DELETE\s+FROM)\b[^`]*\$\{[^`]*`|(?:SELECT|INSERT\s+INTO|UPDATE|DELETE\s+FROM)[^'"`]*['"]\s*\+\s*[A-Za-z_$]/i,
  },
  {
    name: 'unsafe-innerhtml',
    severity: 'blocking',
    title: 'Unsanitized DOM HTML injection',
    re: /\.innerHTML\s*=|\bdangerouslySetInnerHTML\b|\bdocument\.write\s*\(/,
  },
  {
    name: 'plaintext-remote-url',
    severity: 'blocking',
    title: 'Hardcoded plaintext HTTP URL to a remote host',
    re: /\bhttp:\/\/[^\s'"`<>)]+/i,
    allow: (line, m) => SAFE_HTTP_HOSTS.test(m[0]) || /\bLIKE\s+/i.test(line),
  },
  {
    name: 'weak-secret-random',
    severity: 'blocking',
    title: 'Math.random used near a security-sensitive value',
    re: /Math\.random\s*\(/,
    allow: (line) => !/(?:token|secret|salt|nonce|api[_-]?key|password|otp|session|state)/i.test(line),
  },
  {
    name: 'dynamic-regexp',
    severity: 'advisory',
    title: 'RegExp built from runtime input (review for ReDoS / length limits)',
    re: /\bnew\s+RegExp\s*\(\s*(?!['"`])/,
  },
  {
    name: 'weak-hash',
    severity: 'advisory',
    title: 'MD5 / SHA-1 digest (confirm it is not a password or signature)',
    re: /\b(?:createHash\s*\(\s*['"](?:md5|sha1)['"]|digest\s*\(\s*['"](?:MD5|SHA-1)['"])/,
  },
];

function isCommentLine(line) {
  return /^\s*(?:\/\/|\*|#)/.test(line);
}

/** Audit one source file's content. Pure: no filesystem or network access. */
export function auditSource(code, file = 'src/example.ts') {
  const rel = file.replaceAll('\\', '/');
  const dir = rel.split('/')[0];
  const findings = [];
  const lines = code.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (isCommentLine(line) || line.includes('static-audit:allow')) continue;
    for (const rule of LINE_RULES) {
      if (rule.dirs && !rule.dirs.includes(dir)) continue;
      rule.re.lastIndex = 0;
      const m = rule.re.exec(line);
      if (!m) continue;
      if (rule.allow?.(line, m)) continue;
      findings.push({
        rule: rule.name,
        severity: rule.severity,
        file: rel,
        line: i + 1,
        text: line.trim().slice(0, 200),
      });
    }
  }
  return findings;
}

export function collectFiles(root = ROOT) {
  const out = [];
  function walk(relDir) {
    let entries;
    try {
      entries = readdirSync(path.join(root, relDir), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const rel = relDir ? `${relDir}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP_SEGMENTS.has(e.name)) walk(rel);
      } else if (e.isFile() && CODE_EXT.test(e.name)) {
        out.push(rel);
      }
    }
  }
  for (const dir of SCAN_DIRS) walk(dir);
  return out.sort();
}

function sarif(findings) {
  const byName = new Map(LINE_RULES.map((r) => [r.name, r]));
  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'cloudreve-static-audit',
            rules: LINE_RULES.map((r) => ({
              id: r.name,
              shortDescription: { text: r.title },
              defaultConfiguration: { level: r.severity === 'blocking' ? 'error' : 'note' },
            })),
          },
        },
        results: findings.map((f) => ({
          ruleId: f.rule,
          level: byName.get(f.rule)?.severity === 'blocking' ? 'error' : 'note',
          message: { text: `${byName.get(f.rule)?.title || f.rule}: ${f.text}` },
          locations: [
            { physicalLocation: { artifactLocation: { uri: f.file }, region: { startLine: f.line } } },
          ],
        })),
      },
    ],
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const sarifIdx = args.indexOf('--sarif');
  const sarifPath = sarifIdx !== -1 ? args[sarifIdx + 1] : null;
  const files = collectFiles();
  let lines = 0;
  const all = [];
  for (const f of files) {
    const code = readFileSync(path.join(ROOT, f), 'utf8');
    lines += code.split('\n').length;
    all.push(...auditSource(code, f));
  }
  const blocking = all.filter((f) => f.severity === 'blocking');
  const advisory = all.filter((f) => f.severity === 'advisory');

  console.log(`static-audit: ${files.length} files, ${lines} lines, ${blocking.length} blocking, ${advisory.length} advisory`);
  for (const f of all) console.log(`  [${f.severity}] ${f.file}:${f.line} ${f.rule}: ${f.text}`);

  if (sarifPath) {
    // Always emit valid SARIF: upload-sarif needs a non-empty file even on a clean run.
    writeFileSync(sarifPath, JSON.stringify(sarif(blocking), null, 2));
  }
  if (blocking.length > 0) {
    console.error(`static-audit: FAILED - ${blocking.length} blocking finding(s):`);
    for (const f of blocking.slice(0, 50)) {
      console.error(`  - ${f.file}:${f.line} [${f.rule}]: ${f.text}`);
    }
    if (blocking.length > 50) console.error(`  ... and ${blocking.length - 50} more`);
    console.error('  Fix the source at the reported file and line; do not suppress or rename around the rule.');
  }
  process.exit(blocking.length > 0 ? 1 : 0);
}
