#!/usr/bin/env node
// Verifier for the Vercel Build Output API v3 directory (vercel-publish/).
// Runs in the build job (with --manifest) and again in the deploy job against
// the downloaded artifact (with --verify-manifest) so a modified or broken
// bundle never reaches production. Zero network access.
//
// Usage:
//   node scripts/verify-vercel.mjs --manifest vercel-publish.sha256
//   node scripts/verify-vercel.mjs --dir vercel-publish --verify-manifest vercel-publish.sha256
import { spawnSync } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanText } from './ci/lib/secret-rules.mjs';
import {
  BINARY_RE,
  FORBIDDEN_RE,
  LIMITS,
  ROOT,
  buildManifest,
  listFiles,
  validateIndexRefs,
  verifyManifest,
} from './verify-build.mjs';

const CONFIG_REL = '.vercel/output/config.json';
const DESC_REL = '.vercel/output/functions/backend.func/.vc-config.json';
const BUNDLE_REL = '.vercel/output/functions/backend.func/index.js';
const STATIC_PREFIX = '.vercel/output/static/';
const EDGE_GZIP_BUDGET = 1024 * 1024; // Hobby plan Edge Runtime limit
const UNSUPPORTED_NODE = /\b(?:require\(['"]node:(?:fs|net|tls|child_process)|from\s*['"]node:(?:fs|net|tls|child_process))/;

function redact(value) {
  const s = String(value);
  return s.length <= 12 ? `${s.slice(0, 2)}...${s.slice(-2)}` : `${s.slice(0, 4)}...${s.slice(-4)}`;
}

export function verifyVercelConfig(cfg) {
  const errors = [];
  if (cfg?.version !== 3) errors.push(`${CONFIG_REL}: version must be 3`);
  const routes = cfg?.routes;
  if (!Array.isArray(routes) || routes.length === 0) {
    errors.push(`${CONFIG_REL}: routes must be a non-empty array`);
    return errors;
  }
  if (!routes.some((r) => r?.handle === 'filesystem')) {
    errors.push(`${CONFIG_REL}: missing { "handle": "filesystem" } phase`);
  }
  if (!routes.some((r) => r?.handle === 'miss')) {
    errors.push(`${CONFIG_REL}: missing { "handle": "miss" } phase`);
  }
  const backend = routes.findIndex((r) => r?.dest === '/backend');
  const assets404 = routes.findIndex((r) => r?.status === 404 && String(r?.src).startsWith('^/assets/'));
  if (backend < 0) errors.push(`${CONFIG_REL}: no route dispatches to /backend`);
  if (assets404 < 0) errors.push(`${CONFIG_REL}: missing 404 rule for missing /assets/*`);
  if (backend >= 0 && assets404 >= 0 && backend > assets404) {
    errors.push(`${CONFIG_REL}: /backend dispatch must precede the /assets/* 404 rule`);
  }
  const spa = routes.find((r) =>
    r?.dest === '/index.html' &&
    Array.isArray(r?.has) &&
    r.has.some((h) => h?.key === 'accept' && h?.value?.inc?.includes('text/html')),
  );
  if (!spa) errors.push(`${CONFIG_REL}: SPA fallback must be limited to text/html navigation`);
  return errors;
}

export function verifyVercelDir(dir) {
  const errors = [];
  const warnings = [];
  const report = (msg) => errors.push(msg);

  if (!existsSync(dir)) {
    return { ok: false, errors: [`publish directory not found: ${dir}`], warnings, stats: {} };
  }
  const files = listFiles(dir);
  const fileSet = new Set(files);
  const required = [CONFIG_REL, DESC_REL, BUNDLE_REL, `${STATIC_PREFIX}index.html`, 'package.json'];
  for (const rel of required) {
    if (!fileSet.has(rel)) report(`missing required file: ${rel}`);
  }
  if (fileSet.has(CONFIG_REL)) {
    try {
      for (const e of verifyVercelConfig(JSON.parse(readFileSync(path.join(dir, CONFIG_REL), 'utf8')))) {
        report(e);
      }
    } catch (e) {
      report(`${CONFIG_REL} is invalid JSON: ${e.message}`);
    }
  }
  if (fileSet.has(DESC_REL)) {
    try {
      const desc = JSON.parse(readFileSync(path.join(dir, DESC_REL), 'utf8'));
      if (desc.runtime !== 'edge') report(`${DESC_REL}: runtime must be "edge"`);
      if (desc.entrypoint !== 'index.js') report(`${DESC_REL}: entrypoint must be "index.js"`);
    } catch (e) {
      report(`${DESC_REL} is invalid JSON: ${e.message}`);
    }
  }
  if (fileSet.has(BUNDLE_REL)) {
    const bundle = readFileSync(path.join(dir, BUNDLE_REL));
    const gzipped = gzipSync(bundle).byteLength;
    if (gzipped === 0) report(`${BUNDLE_REL} is empty`);
    if (gzipped > EDGE_GZIP_BUDGET) {
      report(`${BUNDLE_REL} is ${(gzipped / 1048576).toFixed(2)} MiB gzip, over the 1 MiB Hobby limit`);
    }
    const checked = spawnSync(process.execPath, ['--check', path.join(dir, BUNDLE_REL)], {
      encoding: 'utf8',
    });
    if (checked.status !== 0) {
      report(`${BUNDLE_REL} failed syntax check: ${(checked.stderr || checked.stdout || '').trim().split('\n')[0]}`);
    }
    const text = bundle.toString('utf8');
    if (UNSUPPORTED_NODE.test(text)) {
      report(`${BUNDLE_REL} references unsupported Node built-ins (fs/net/tls/child_process)`);
    }
  }
  if (fileSet.has(`${STATIC_PREFIX}index.html`)) {
    const html = readFileSync(path.join(dir, STATIC_PREFIX, 'index.html'), 'utf8');
    const staticFiles = files.filter((f) => f.startsWith(STATIC_PREFIX)).map((f) => f.slice(STATIC_PREFIX.length));
    const { errors: refErrors } = validateIndexRefs(html, staticFiles);
    for (const e of refErrors) {
      report(`static/index.html: ${e}`);
    }
  }

  let totalBytes = 0;
  for (const rel of files) {
    const buf = readFileSync(path.join(dir, rel));
    totalBytes += buf.byteLength;
    if (FORBIDDEN_RE.test(rel)) report(`forbidden file in artifact: ${rel}`);
    if (buf.byteLength > LIMITS.fileBytes && rel !== BUNDLE_REL) {
      report(`file exceeds ${LIMITS.fileBytes / 1048576} MiB limit: ${rel}`);
    }
    if (BINARY_RE.test(rel) || buf.byteLength > LIMITS.scanBytes) continue;
    for (const hit of scanText(buf.toString('utf8'))) {
      if (hit.kind === 'strict') report(`credential pattern "${hit.rule}" in ${rel}: ${redact(hit.value)}`);
      else warnings.push(`review "${hit.rule}" in ${rel}: ${redact(hit.value)}`);
    }
  }
  if (totalBytes > LIMITS.totalBytes) {
    report(`artifact is ${(totalBytes / 1048576).toFixed(1)} MiB, over the ${LIMITS.totalBytes / 1048576} MiB budget`);
  }
  return {
    ok: errors.length === 0,
    errors,
    warnings,
    stats: { files: files.length, totalBytes },
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const valueOf = (flag) => {
    const i = args.indexOf(flag);
    return i !== -1 ? args[i + 1] : null;
  };
  const dir = path.resolve(ROOT, valueOf('--dir') || 'vercel-publish');
  const manifestOut = valueOf('--manifest');
  const manifestIn = valueOf('--verify-manifest');

  const result = verifyVercelDir(dir);
  console.log(
    `verify-vercel: ${result.stats.files ?? 0} files, ${((result.stats.totalBytes ?? 0) / 1048576).toFixed(1)} MiB total, ` +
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
    writeFileSync(path.resolve(ROOT, manifestOut), buildManifest(dir));
    console.log(`  wrote manifest: ${manifestOut}`);
  }
  if (!result.ok || manifestErrors.length > 0) {
    console.error(`verify-vercel: FAILED - ${result.errors.length + manifestErrors.length} problem(s) listed above.`);
    console.error('  Why this blocks deploy: the Vercel publish directory must be complete, self-contained and match its manifest.');
    console.error('  Fix the build step or the source it packages; never edit vercel-publish.sha256 by hand.');
    process.exit(1);
  }
  console.log('verify-vercel: OK');
}
