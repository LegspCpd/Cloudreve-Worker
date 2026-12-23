#!/usr/bin/env node
/**
 * Node version check.
 *
 * The three build platforms may run different Node versions:
 *   - GitHub Actions: pinned by setup-node to 24.24.0
 *   - Cloudflare Workers Builds: usually 24.x, or a different major if the
 *     dashboard NODE_VERSION variable overrides it
 *   - EdgeOne: platform-selected version, currently up to 24.18.0
 *
 * Anything >= the package.json engines minimum is supported (24.x baseline).
 * Running an older version does not abort the build by default - the build
 * usually still completes and red builds are harder to diagnose - but the
 * warning explains what to upgrade when odd syntax/type errors appear.
 * Pass --strict or set STRICT_NODE=1 to fail instead.
 *
 * NODE_VERSION can carry the platform's expected version when set.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STRICT = process.argv.includes('--strict') || process.env.STRICT_NODE === '1';

function parse(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(v ?? '').trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function cmp(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

let minVersion = '24.18.0';
try {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const raw = String(pkg?.engines?.node ?? '');
  const m = /(\d+\.\d+\.\d+)/.exec(raw);
  if (m) minVersion = m[1];
} catch {
  /* fall back to the default minimum */
}

const expected = process.env.NODE_VERSION?.trim() || null;
const actual = process.version.replace(/^v/, '');
const mins = parse(minVersion);
const acts = parse(actual);

console.log(`  Node ${actual} (min required ${minVersion}${expected ? `, platform pins ${expected}` : ''})`);

if (!acts) {
  console.log('  WARN: cannot parse current Node version - skipping check.');
  process.exit(0);
}

if (mins && cmp(acts, mins) < 0) {
  const message =
    `  WARN: current Node ${actual} is below ${minVersion}. The build will usually still complete,\n` +
    `    but if you hit odd type/syntax errors upgrade Node first - this code targets 24.x.`;
  if (STRICT) {
    console.error(message.replace('WARN:', 'ERROR:'));
    process.exit(1);
  }
  console.log(message);
}

if (expected && expected !== actual) {
  const exps = parse(expected);
  if (exps && cmp(exps, acts) !== 0) {
    // A mismatch between the platform pin (dashboard variable / edgeone.json)
    // and the local binary is a common cause of "works locally, fails live".
    console.log(`  WARN: platform pins ${expected}, actually running ${actual}; different majors may behave differently.`);
  }
}
