#!/usr/bin/env node
// Build artifact verifier for the EdgeOne publish directory.
//
// Runs inside the build pipeline and again in every deploy job (against the
// downloaded artifact) so a broken or tampered bundle never reaches a live
// site. It checks, with zero network access:
//   - required platform files and edgeone.json keys
//   - the cloud function bundle parses and stays inside the size budget
//   - every local /assets/ reference in index.html exists on disk
//   - no private keys, dotenv files or committed credentials ship in the bundle
//   - SHA-256 manifest generation and verification between jobs
//
// Usage:
//   node scripts/verify-build.mjs --manifest edgeone-publish.sha256
//   node scripts/verify-build.mjs --verify-manifest edgeone-publish.sha256
//   node scripts/verify-build.mjs --dir edgeone-publish
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanText } from './ci/lib/secret-rules.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const LIMITS = {
  totalBytes: 600 * 1024 * 1024,
  fileBytes: 40 * 1024 * 1024,
  bundleBytes: 20 * 1024 * 1024,
  scanBytes: 2 * 1024 * 1024,
};

export const BINARY_RE = /\.(?:png|jpe?g|gif|webp|ico|woff2?|ttf|otf|eot|zip|gz|tar|pdf|mp4|webm|wasm|bin)$/i;
export const FORBIDDEN_RE =
  /(?:^|\/)(?:\.env(?:\.[^/]*)?|\.dev\.vars(?:\.[^/]*)?|\.git(?:\/|$)|\.npmrc|id_rsa|id_ed25519|[^/]+\.(?:pem|key|p12|pfx))$/i;
const DYNAMIC_PATHS = [/^manifest\.json$/, /^api\//, /^f\//, /^s\//, /^d\//, /^dav(?:\/|$)/];

export function listFiles(dir, prefix = '') {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...listFiles(path.join(dir, entry.name), rel));
    else if (entry.isFile()) out.push(rel);
  }
  return out.sort();
}

/** Collect local (same-origin) asset references from the HTML shell. */
export function extractLocalRefs(html) {
  const refs = new Set();
  const re = /(?:src|href)\s*=\s*["']([^"']+)["']/gi;
  for (const m of html.matchAll(re)) {
    const raw = m[1].trim();
    if (!raw || raw.startsWith('#') || raw.startsWith('//')) continue;
    if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) continue;
    const clean = raw.split(/[?#]/)[0].replace(/\\/g, '/');
    if (!clean || clean.endsWith('/')) continue;
    const rel = clean.replace(/^\.\//, '').replace(/^\//, '');
    if (!rel) continue;
    refs.add(rel);
  }
  return [...refs].sort();
}

export function shouldRequireRef(rel) {
  return !DYNAMIC_PATHS.some((re) => re.test(rel));
}

/** Validate index.html: shell present, refs resolvable, entry JS referenced. */
export function validateIndexRefs(html, files) {
  const errors = [];
  const fileSet = new Set(files);
  const refs = extractLocalRefs(html);
  const jsAssets = refs.filter((r) => r.startsWith('assets/') && r.endsWith('.js'));
  if (jsAssets.length === 0) errors.push('index.html references no /assets/*.js entry bundle');
  for (const ref of refs) {
    if (!shouldRequireRef(ref)) continue;
    if (!fileSet.has(ref)) errors.push(`index.html references missing file: /${ref}`);
  }
  return { refs, errors };
}

export function validateEdgeoneConfig(cfg) {
  const errors = [];
  if (!Array.isArray(cfg?.rewrites) || cfg.rewrites.length === 0) errors.push('edgeone.json: rewrites must be a non-empty array');
  if (!Array.isArray(cfg?.headers) || cfg.headers.length === 0) errors.push('edgeone.json: headers must be a non-empty array');
  if (!Array.isArray(cfg?.schedules) || cfg.schedules.length === 0) errors.push('edgeone.json: schedules must be a non-empty array');
  if (!cfg?.cloudFunctions || typeof cfg.cloudFunctions !== 'object') errors.push('edgeone.json: cloudFunctions config missing');
  if (typeof cfg?.buildCommand === 'string' && cfg.buildCommand.length > 0) errors.push('edgeone.json: prebuilt artifact must not declare buildCommand');
  return errors;
}

function redact(value) {
  const s = String(value);
  return s.length <= 12 ? `${s.slice(0, 2)}...${s.slice(-2)}` : `${s.slice(0, 4)}...${s.slice(-4)}`;
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

/** Recompute the manifest text for a directory (sorted relpaths, LF endings). */
export function buildManifest(dir) {
  const lines = [];
  for (const rel of listFiles(dir)) {
    const data = readFileSync(path.join(dir, rel));
    lines.push(`${sha256(data)}  ${rel}`);
  }
  return `${lines.join('\n')}\n`;
}

/** Verify an artifact directory. Returns { ok, errors, warnings, stats }. */
export function verifyPublishDir(dir) {
  const errors = [];
  const warnings = [];
  const report = (msg) => errors.push(msg);

  if (!existsSync(dir)) {
    return { ok: false, errors: [`publish directory not found: ${dir}`], warnings, stats: {} };
  }

  const required = ['index.html', 'package.json', 'edgeone.json', 'cloud-functions/[[default]].js'];
  for (const rel of required) {
    if (!existsSync(path.join(dir, rel))) report(`missing required file: ${rel}`);
  }
  const files = listFiles(dir);
  const fileSet = new Set(files);

  // Platform config.
  if (fileSet.has('edgeone.json')) {
    try {
      const cfg = JSON.parse(readFileSync(path.join(dir, 'edgeone.json'), 'utf8'));
      for (const e of validateEdgeoneConfig(cfg)) report(e);
    } catch (e) {
      report(`edgeone.json is not valid JSON: ${e?.message || e}`);
    }
  }
  if (fileSet.has('package.json')) {
    try {
      const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
      if (pkg.type !== 'module') report('package.json: type must be "module" for the bundled ESM function');
    } catch (e) {
      report(`package.json is not valid JSON: ${e?.message || e}`);
    }
  }

  // index.html references.
  if (fileSet.has('index.html')) {
    const html = readFileSync(path.join(dir, 'index.html'), 'utf8');
    if (html.trim().length === 0) report('index.html is empty');
    for (const e of validateIndexRefs(html, files).errors) report(e);
  }

  // Bundle syntax and size budget.
  const bundleRel = 'cloud-functions/[[default]].js';
  let bundleBytes = 0;
  if (fileSet.has(bundleRel)) {
    const bundlePath = path.join(dir, bundleRel);
    bundleBytes = statSync(bundlePath).size;
    if (bundleBytes === 0) report(`${bundleRel} is empty`);
    if (bundleBytes > LIMITS.bundleBytes) {
      report(`${bundleRel} is ${(bundleBytes / 1048576).toFixed(1)} MiB, over the ${LIMITS.bundleBytes / 1048576} MiB budget`);
    }
    const checked = spawnSync(process.execPath, ['--check', bundlePath], { encoding: 'utf8' });
    if (checked.status !== 0) {
      report(`${bundleRel} failed syntax check: ${(checked.stderr || checked.stdout || '').trim().split('\n')[0]}`);
    }
  }

  // Per-file hygiene, size budget and secret scan.
  let totalBytes = 0;
  for (const rel of files) {
    const abs = path.join(dir, rel);
    // Read once and measure the buffer: stat-then-read is a TOCTOU window (the file
    // can grow between the two calls), and the size check only exists to skip
    // minified bundles without holding them in memory.
    const buf = readFileSync(abs);
    totalBytes += buf.byteLength;
    if (FORBIDDEN_RE.test(rel)) report(`forbidden file in artifact: ${rel}`);
    if (buf.byteLength > LIMITS.fileBytes && rel !== bundleRel) {
      report(`file exceeds ${LIMITS.fileBytes / 1048576} MiB limit: ${rel} (${(buf.byteLength / 1048576).toFixed(1)} MiB)`);
    }
    if (BINARY_RE.test(rel) || buf.byteLength > LIMITS.scanBytes) continue;
    const text = buf.toString('utf8');
    for (const hit of scanText(text)) {
      if (hit.kind === 'strict') {
        report(`credential pattern "${hit.rule}" in ${rel}: ${redact(hit.value)}`);
      } else {
        warnings.push(`review "${hit.rule}" in ${rel}: ${redact(hit.value)}`);
      }
    }
  }
  if (totalBytes > LIMITS.totalBytes) {
    report(`artifact is ${(totalBytes / 1048576).toFixed(1)} MiB, over the ${LIMITS.totalBytes / 1048576} MiB budget`);
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    stats: { files: files.length, totalBytes, bundleBytes },
  };
}

/** Compare the directory against a sha256 manifest written earlier. */
export function verifyManifest(dir, manifestPath) {
  if (!existsSync(manifestPath)) return [`manifest not found: ${manifestPath}`];
  const expected = readFileSync(manifestPath, 'utf8').replace(/\r\n/g, '\n').trim();
  const actual = buildManifest(dir).trim();
  if (expected === actual) return [];
  const exp = new Map(expected.split('\n').filter(Boolean).map((l) => [l.slice(66), l.slice(0, 64)]));
  const act = new Map(actual.split('\n').filter(Boolean).map((l) => [l.slice(66), l.slice(0, 64)]));
  const errors = [];
  for (const [rel, hash] of act) {
    if (!exp.has(rel)) errors.push(`manifest: unexpected file ${rel}`);
    else if (exp.get(rel) !== hash) errors.push(`manifest: checksum mismatch for ${rel}`);
  }
  for (const rel of exp.keys()) {
    if (!act.has(rel)) errors.push(`manifest: missing file ${rel}`);
  }
  if (errors.length === 0) errors.push('manifest text differs from artifact (formatting or ordering)');
  return errors;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const valueOf = (flag) => {
    const i = args.indexOf(flag);
    return i !== -1 ? args[i + 1] : null;
  };
  const dirArg = valueOf('--dir');
  const dir = path.resolve(ROOT, dirArg || 'edgeone-publish');
  const manifestOut = valueOf('--manifest');
  const manifestIn = valueOf('--verify-manifest');

  const result = verifyPublishDir(dir);
  const pkg = result.stats;
  console.log(
    `verify-build: ${pkg.files ?? 0} files, ${((pkg.totalBytes ?? 0) / 1048576).toFixed(1)} MiB total, ` +
      `bundle ${((pkg.bundleBytes ?? 0) / 1048576).toFixed(2)} MiB, ` +
      `${result.errors.length} error(s), ${result.warnings.length} warning(s)`,
  );
  for (const w of result.warnings.slice(0, 20)) console.log(`  [warn] ${w}`);
  for (const e of result.errors) console.error(`  [error] ${e}`);

  let manifestErrors = [];
  if (manifestIn) {
    manifestErrors = verifyManifest(dir, path.resolve(ROOT, manifestIn));
    for (const e of manifestErrors) console.error(`  [error] ${e}`);
  }
  if (result.ok && manifestOut) {
    const outPath = path.resolve(ROOT, manifestOut);
    writeFileSync(outPath, buildManifest(dir));
    console.log(`  wrote manifest: ${manifestOut}`);
  }

  if (!result.ok || manifestErrors.length > 0) {
    const total = result.errors.length + manifestErrors.length;
    console.error(`verify-build: FAILED - ${total} problem(s) listed above.`);
    console.error('  Why this blocks deploy: the publish directory must be self-contained and match its checksum manifest.');
    console.error('  Fix the build step or the source it packages, then re-run; never edit edgeone-publish.sha256 by hand.');
    process.exit(1);
  }
  console.log('verify-build: OK');
}
