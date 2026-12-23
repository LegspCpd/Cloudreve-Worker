/**
 * Assemble the self-contained EdgeOne deploy directory (edgeone-publish/).
 *
 * Used by CI after the build job to upload a retained artifact, and by manual
 * `npx edgeone makers deploy ./edgeone-publish -n <project> -t <token>` runs.
 *
 * Layout (matches the official CLI "manual build" contract: static files,
 * Functions, and config together):
 *   edgeone-publish/index.html, assets/, static/...   <- dist/ static output
 *   edgeone-publish/cloud-functions/[[default]].js    <- Node cloud function bundle
 *   edgeone-publish/edgeone.json                      <- platform config (build fields removed)
 *   edgeone-publish/package.json                      <- minimal manifest (bundle has no external deps)
 *
 * buildCommand / installCommand / nodeVersion are removed: this is a prebuilt
 * artifact, and leaving them makes the CLI run a second build inside the
 * publish directory (where scripts/ and dependencies do not exist). Platform
 * fields rewrites / headers / cloudFunctions / schedules are kept.
 * _headers is the Cloudflare assets convention; EdgeOne uses edgeone.json
 * headers, so it is not copied to avoid publishing it as a static file.
 */
import { cpSync, mkdirSync, existsSync, readFileSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const FUNCTIONS = path.join(ROOT, 'cloud-functions');
const OUT = path.join(ROOT, 'edgeone-publish');

const required = [
  [path.join(DIST, 'index.html'), 'frontend index.html'],
  [path.join(FUNCTIONS, '[[default]].js'), 'cloud function bundle'],
  [path.join(ROOT, 'edgeone.json'), 'edgeone.json'],
];
for (const [p, label] of required) {
  if (!existsSync(p)) {
    console.error(`missing ${label}: ${p}\n  run node scripts/build-edgeone.mjs first`);
    process.exit(1);
  }
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

// 1. Static output (excluding Cloudflare-only _headers).
for (const entry of readdirSync(DIST)) {
  if (entry === '_headers') continue;
  cpSync(path.join(DIST, entry), path.join(OUT, entry), { recursive: true });
}

// 2. Cloud function bundle.
cpSync(FUNCTIONS, path.join(OUT, 'cloud-functions'), { recursive: true });

// 3. Platform config (build-time fields removed).
const cfg = JSON.parse(readFileSync(path.join(ROOT, 'edgeone.json'), 'utf8'));
delete cfg.buildCommand;
delete cfg.installCommand;
delete cfg.nodeVersion;
delete cfg.outputDirectory; // static files sit at the root of a manual build directory
writeFileSync(path.join(OUT, 'edgeone.json'), JSON.stringify(cfg, null, 2) + '\n');

// 4. Minimal package.json (the bundle inlines all dependencies).
writeFileSync(
  path.join(OUT, 'package.json'),
  JSON.stringify({ name: 'cloudreve-edge', private: true, type: 'module' }, null, 2) + '\n',
);

const bundleBytes = readFileSync(path.join(OUT, 'cloud-functions', '[[default]].js')).length;
console.log(`edgeone-publish/ ready (cloud function ${(bundleBytes / 1024).toFixed(0)} KiB)`);
console.log('  static:', readdirSync(OUT).join(', '));
