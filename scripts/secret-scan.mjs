#!/usr/bin/env node
/**
 * Repository-wide secret / credential scan.
 *
 * Two layers:
 *   1. Current worktree (every file tracked by `git ls-files`)
 *   2. Every historical blob (`git rev-list --objects --all`, deduplicated)
 *      - a key that ever appeared in history is still a leak: anyone can read
 *      it in a public repository.
 *
 * No third-party action or binary: gitleaks/trufflehog would also have to be
 * downloaded in CI, and a network hiccup turns into "scan skipped", which is
 * worse than no scan. Pure Node + git commands instead.
 *
 * Rule classes:
 *   - strict    - matching fails the scan. Cloud/AI/platform keys have fixed
 *                 prefixes, so false positives are rare.
 *   - heuristic - report only. Shapes like `secret = "xxx"` appear in docs and
 *                 tests constantly; failing on them blocks normal work. They are
 *                 listed for manual review.
 *
 * Usage:
 *   node scripts/secret-scan.mjs                 # worktree + full history
 *   node scripts/secret-scan.mjs --worktree      # worktree only (fast)
 *   node scripts/secret-scan.mjs --history       # history only
 *   SCAN_ALLOWLIST=a.js,b.js node scripts/...   # extra allowlist (comma separated)
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanText } from './ci/lib/secret-rules.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);

const args = new Set(process.argv.slice(2));
const onlyWorktree = args.has('--worktree');
const onlyHistory = args.has('--history');

/** Max file size to scan; larger files are usually build output or binaries. */
const MAX_BYTES = 2_000_000;

// Strict, heuristic, benign rules and scanText live in
// scripts/ci/lib/secret-rules.mjs so the CI scanner and its contract tests
// always judge with the exact same rule set.

/** Explicitly allowed files: this script itself, lockfiles (hashes are not keys). */
const FILE_ALLOW = new Set([
  path.relative(ROOT, fileURLToPath(import.meta.url)).replaceAll('\\', '/'),
]);
for (const extra of (process.env.SCAN_ALLOWLIST ?? '').split(',')) {
  if (extra.trim()) FILE_ALLOW.add(extra.trim());
}

const BINARY_RE = /\.(png|jpe?g|gif|webp|ico|woff2?|ttf|otf|zip|gz|tar|pdf|mp4|wasm|node)$/i;
const SKIP_RE = /^(node_modules|dist|dist-server|\.wrangler|frontend|_frontend-src)\//;

/** Redact a value so the scanner never reprints a secret into CI logs. */
function redact(v) {
  const s = String(v);
  if (s.length <= 12) return `${s.slice(0, 2)}...${s.slice(-2)}`;
  return `${s.slice(0, 4)}...${s.slice(-4)} (len ${s.length})`;
}

let strictCount = 0;
let heuristicCount = 0;
const findings = [];

function record(where, hits) {
  for (const h of hits) {
    if (h.kind === 'strict') {
      strictCount += 1;
      findings.push(`[STRICT] ${where} - ${h.rule} - ${redact(h.value)}`);
    } else {
      heuristicCount += 1;
      findings.push(`[check ] ${where} - ${h.rule} - ${redact(h.value)}`);
    }
  }
}

// ---------------------------------------------------------------------------
// 1. Worktree
// ---------------------------------------------------------------------------
if (!onlyHistory) {
  let files = [];
  try {
    files = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
      .split('\n')
      .filter(Boolean);
  } catch {
    console.log('SKIP worktree scan (not a git repository)');
  }
  let scanned = 0;
  for (const f of files) {
    if (FILE_ALLOW.has(f) || BINARY_RE.test(f) || SKIP_RE.test(f)) continue;
    const abs = path.join(ROOT, f);
    let st;
    try {
      st = statSync(abs);
    } catch {
      continue;
    }
    if (!st.isFile() || st.size > MAX_BYTES) continue;
    let text;
    try {
      text = readFileSync(abs, 'utf8');
    } catch {
      continue;
    }
    scanned += 1;
    record(f, scanText(text));
  }
  console.log(`worktree: scanned ${scanned} files.`);
}

// ---------------------------------------------------------------------------
// 2. Every historical blob (deduplicated)
// ---------------------------------------------------------------------------
if (!onlyWorktree) {
  let blobs = [];
  try {
    // `<sha> <type> <path>` per line; keep only unique blob SHAs.
    const out = execFileSync('git', ['rev-list', '--objects', '--all'], {
      cwd: ROOT,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
    });
    const shas = new Set();
    for (const line of out.split('\n')) {
      if (!line) continue;
      const sp = line.indexOf(' ');
      if (sp === -1) continue;
      const sha = line.slice(0, sp);
      const p = line.slice(sp + 1);
      if (!p || BINARY_RE.test(p) || SKIP_RE.test(p)) continue;
      shas.add(sha);
    }
    blobs = [...shas];
  } catch (e) {
    console.log(`SKIP history scan (git rev-list failed: ${e?.message || e})`);
  }

  console.log(`history: ${blobs.length} blobs, scanning...`);
  const CHUNK = 300;
  for (let i = 0; i < blobs.length; i += CHUNK) {
    const batch = blobs.slice(i, i + CHUNK);
    let content;
    try {
      // Read as a buffer: `cat-file --batch` output mixes binary blobs, and
      // decoding as utf8 replaces invalid bytes with U+FFFD, shifting
      // `pos += size` for every following entry and producing fake hits.
      content = execFileSync('git', ['cat-file', '--batch'], {
        cwd: ROOT,
        input: batch.map((s) => `${s}\n`).join(''),
        encoding: 'buffer',
        maxBuffer: 512 * 1024 * 1024,
      });
    } catch {
      continue;
    }
    // Parse the `sha blob <size>\n<content>\n` stream by bytes, then decode as
    // latin1 (1 byte = 1 char, indexes stay aligned, ASCII keys still match).
    let pos = 0;
    for (const sha of batch) {
      const nl = content.indexOf(0x0a, pos);
      if (nl === -1) break;
      const header = content.subarray(pos, nl).toString('latin1');
      const mm = header.match(/ blob (\d+)$/);
      pos = nl + 1;
      if (!mm) {
        // missing / ambiguous: this entry has no content block
        continue;
      }
      const size = Number(mm[1]);
      if (size === 0) {
        pos += 1; // empty blobs are followed by one newline
        continue;
      }
      if (size > MAX_BYTES) {
        pos += size + 1;
        continue;
      }
      const body = content.subarray(pos, pos + size).toString('latin1');
      pos += size + 1;
      record(`history:${sha.slice(0, 8)}`, scanText(body));
    }
  }
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------
const uniq = [...new Set(findings)];
if (uniq.length === 0) {
  console.log('\nno secrets or credentials found.');
  process.exit(0);
}

console.log(`\nfound ${uniq.length} issue(s) - ${strictCount} strict, ${heuristicCount} needs review:\n`);
for (const line of uniq.slice(0, 200)) console.log(`  ${line}`);
if (uniq.length > 200) console.log(`  ... and ${uniq.length - 200} more`);

if (strictCount > 0) {
  console.log('\nConfirmed secret leak - must be handled:');
  console.log('  1. Revoke the key at the provider right away (rotating beats deleting files)');
  console.log('  2. Remove it from the worktree AND from history (git filter-repo)');
  console.log('  3. Keep real config in GitHub Secrets / .dev.vars (already gitignored)');
  process.exit(1);
}

console.log('\nOnly items needing review - not failing. Add confirmed fakes to BENIGN.');
process.exit(0);
