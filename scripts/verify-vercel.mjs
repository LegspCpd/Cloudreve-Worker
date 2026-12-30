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
const BUNDLE_REL = '.vercel/output/functions/backend.func/index.mjs';
const STATIC_PREFIX = '.vercel/output/static/';

function redact(value) {
  const s = String(value);
  return s.length <= 12 ? `${s.slice(0, 2)}...${s.slice(-2)}` : `${s.slice(0, 4)}...${s.slice(-4)}`;
}

const HANDLE_VALUES = new Set(['rewrite', 'filesystem', 'resource', 'miss', 'hit', 'error']);

function acceptAllowsHtml(has) {
  if (!Array.isArray(has)) return false;
  return has.some((h) => {
    if (h?.key !== 'accept') return false;
    const v = h?.value;
    const text = typeof v === 'string' ? v : JSON.stringify(v ?? '');
    return text.includes('text/html');
  });
}

export function verifyVercelConfig(cfg) {
  const errors = [];
  if (cfg?.version !== 3) errors.push(`${CONFIG_REL}: version must be 3`);
  const routes = cfg?.routes;
  if (!Array.isArray(routes) || routes.length === 0) {
    errors.push(`${CONFIG_REL}: routes must be a non-empty array`);
    return errors;
  }
  // Mirror @vercel/routing-utils so an invalid route table fails here instead
  // of during deployment ("Builder returned invalid routes: ..."): handle
  // values must be valid and unique, every route needs an anchored src, and
  // routes after hit/miss phases need continue/check flags.
  const handling = [];
  routes.forEach((r, i) => {
    if (r && typeof r === 'object' && r.handle !== undefined) {
      const extra = Object.keys(r).filter((k) => k !== 'handle');
      if (extra.length > 0) {
        errors.push(`${CONFIG_REL}: route ${i} has unknown property "${extra[0]}" next to handle`);
      } else if (!HANDLE_VALUES.has(r.handle)) {
        errors.push(`${CONFIG_REL}: route ${i} has unknown handle value "${r.handle}"`);
      } else if (handling.includes(r.handle)) {
        errors.push(`${CONFIG_REL}: route ${i} duplicates handle "${r.handle}"`);
      } else {
        handling.push(r.handle);
      }
      return;
    }
    if (typeof r?.src !== 'string') {
      errors.push(`${CONFIG_REL}: route ${i} must define src`);
      return;
    }
    if (!r.src.startsWith('^') || !r.src.endsWith('$')) {
      errors.push(`${CONFIG_REL}: route ${i} src must be an anchored regex starting with ^ and ending with $`);
    }
    const phase = handling[handling.length - 1];
    if (phase === 'hit') {
      if (r.dest) errors.push(`${CONFIG_REL}: route ${i} cannot define dest after handle: hit`);
      if (r.status) errors.push(`${CONFIG_REL}: route ${i} cannot define status after handle: hit`);
      if (!r.continue) errors.push(`${CONFIG_REL}: route ${i} must define continue: true after handle: hit`);
    } else if (phase === 'miss') {
      if (r.dest && !r.check) {
        errors.push(`${CONFIG_REL}: route ${i} must define check: true after handle: miss`);
      } else if (!r.dest && !r.continue) {
        errors.push(`${CONFIG_REL}: route ${i} must define continue: true after handle: miss`);
      }
    }
  });
  const filesystem = routes.findIndex((r) => r?.handle === 'filesystem');
  if (filesystem < 0) {
    errors.push(`${CONFIG_REL}: missing { "handle": "filesystem" } phase`);
  }
  const backend = routes.findIndex((r) => r?.dest === '/backend');
  const assets404 = routes.findIndex((r) => r?.status === 404 && String(r?.src).startsWith('^/assets/'));
  if (backend < 0) errors.push(`${CONFIG_REL}: no route dispatches to /backend`);
  if (assets404 < 0) errors.push(`${CONFIG_REL}: missing 404 rule for missing /assets/*`);
  if (filesystem >= 0 && backend >= 0 && backend < filesystem) {
    errors.push(`${CONFIG_REL}: /backend dispatch must follow the filesystem phase`);
  }
  if (backend >= 0 && assets404 >= 0 && backend > assets404) {
    errors.push(`${CONFIG_REL}: /backend dispatch must precede the /assets/* 404 rule`);
  }
  const spa = routes.find((r) => r?.dest === '/index.html' && acceptAllowsHtml(r?.has));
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
      if (!/^nodejs\d+\.x$/.test(desc.runtime || '')) {
        report(`${DESC_REL}: runtime must be a Node.js version (e.g. nodejs22.x)`);
      }
      if (desc.handler !== 'index.mjs') report(`${DESC_REL}: handler must be "index.mjs"`);
      if (desc.launcherType !== 'Nodejs') report(`${DESC_REL}: launcherType must be "Nodejs"`);
    } catch (e) {
      report(`${DESC_REL} is invalid JSON: ${e.message}`);
    }
  }
  if (fileSet.has(BUNDLE_REL)) {
    const bundle = readFileSync(path.join(dir, BUNDLE_REL));
    if (bundle.byteLength === 0) report(`${BUNDLE_REL} is empty`);
    if (bundle.byteLength > LIMITS.bundleBytes) {
      report(`${BUNDLE_REL} is ${(bundle.byteLength / 1048576).toFixed(1)} MiB, over the 20 MiB budget`);
    }
    const checked = spawnSync(process.execPath, ['--check', path.join(dir, BUNDLE_REL)], {
      encoding: 'utf8',
    });
    if (checked.status !== 0) {
      report(`${BUNDLE_REL} failed syntax check: ${(checked.stderr || checked.stdout || '').trim().split('\n')[0]}`);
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
