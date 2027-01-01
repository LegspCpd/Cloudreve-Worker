/**
 * Single source of truth for the CI test matrix.
 *
 * checks.yml runs `node scripts/ci/run-test-group.mjs <group>` in a 4-way
 * matrix (core / security / storage / contracts). This module owns which
 * suite runs in which group, so the split is testable (the contract tests
 * import computeGroups) and adding a test file can never silently drop it
 * from CI:
 *
 *   1. EXPLICIT maps the domain suites (package.json `test:*` scripts) to a
 *      group; compound scripts (`a && b`) are expanded into `node <file>`
 *      commands.
 *   2. Every remaining `test/*.mjs` and `scripts/test-*.mjs` file is placed
 *      by a stable hash across all four groups, so a new file is picked up
 *      automatically and the groups stay balanced.
 *
 * Commands are returned as argv arrays (never shell strings): nothing in the
 * matrix is subject to shell interpolation.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const GROUP_NAMES = ['core', 'security', 'storage', 'contracts'];

/**
 * Explicit domain assignments (package.json `test:*` names).
 *
 * Files reached by an explicit script are excluded from the automatic
 * distribution below; compound scripts (test:security, test:multidb) are NOT
 * listed here because their members are listed individually — this is what
 * removes the duplicate runs the old single job had.
 *
 * `test:migrations` is covered by the core preflight step (`check-migrations
 * --base`), so it is not repeated here.
 */
export const EXPLICIT = {
  core: [
    'test:kv-router',
    'test:db-failover',
    'test:user-cache',
    'test:cache-purge',
    'test:sql-adapter',
    'test:neon-adapter',
    'test:sql-recursive',
    'test:sql-semantics',
    'test:enc',
    'test:oidc-verify',
    'test:backup',
    'test:auth-epoch',
    'test:security-parity',
    'test:cache-fence',
    'test:advanced-search',
    'test:share-purchase',
  ],
  security: [
    'test:ssrf',
    'test:rate-limit',
    'test:dav',
    'test:dav-password',
    'test:sse',
    'test:share-og',
    'test:dav-protocol',
    'test:dav-locks',
    'test:edge-pro',
  ],
  storage: [
    'test:lib',
    'test:storage-matrix',
    'test:file-contract',
    'test:video-cover',
    'test:edge-cache',
    'test:policy-cache',
    'test:onedrive-cache',
    'test:load-balance',
    'test:domain-shards',
    'test:archive-wal',
    'test:archive-write-once',
    'test:archive',
    'test:media',
    'test:flac',
    'test:xz',
    'test:bz2',
    'test:7z',
    'test:site-icons',
    'test:site-script',
    'test:upstream-parity',
    'test:node',
  ],
  contracts: [],
};

/** FNV-1a — stable across platforms/runs, used only for balanced placement. */
function fnv1a(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * Expand one package.json `test:*` script into its `node <file>` targets.
 * Every test script in this repo is a `node a && node b` chain; anything else
 * throws so a future script style cannot be silently mis-run.
 */
export function expandScript(name, scripts) {
  const cmd = scripts[name];
  if (typeof cmd !== 'string' || !cmd.trim()) {
    throw new Error(`unknown npm script: ${name}`);
  }
  const files = [];
  for (const part of cmd.split('&&').map((s) => s.trim())) {
    const m = /^node\s+([A-Za-z0-9_./-]+\.mjs)$/.exec(part);
    if (!m) throw new Error(`unsupported command in ${name}: ${part}`);
    if (!/^(test|scripts)\//.test(m[1])) {
      throw new Error(`unexpected target in ${name}: ${m[1]}`);
    }
    files.push(m[1]);
  }
  return files;
}

/**
 * Build the full group → command-file mapping for a checkout.
 *
 * `groups[g]` is an array of repo-relative `.mjs` paths (each executed as
 * `node <path>`). `files` is the sorted list of every test file discovered
 * under `test/` and `scripts/test-*.mjs` — including ones only reached
 * through an explicit script — so callers can assert full coverage.
 */
export function computeGroups(root = ROOT) {
  const scripts = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).scripts ?? {};
  const groups = Object.fromEntries(GROUP_NAMES.map((g) => [g, []]));
  const covered = new Set();

  for (const group of GROUP_NAMES) {
    for (const name of EXPLICIT[group] ?? []) {
      for (const file of expandScript(name, scripts)) {
        if (covered.has(file)) {
          throw new Error(`test file assigned twice in explicit groups: ${file}`);
        }
        covered.add(file);
        groups[group].push(file);
      }
    }
  }

  const testDir = path.join(root, 'test');
  const scriptsDir = path.join(root, 'scripts');
  const all = [
    ...readdirSync(testDir)
      .filter((f) => f.endsWith('.mjs'))
      .map((f) => `test/${f}`),
    ...readdirSync(scriptsDir)
      .filter((f) => /^test-.+\.mjs$/.test(f))
      .map((f) => `scripts/${f}`),
  ].sort();

  for (const file of all) {
    if (covered.has(file)) continue;
    const group = GROUP_NAMES[fnv1a(file) % GROUP_NAMES.length];
    groups[group].push(file);
    covered.add(file);
  }

  return { groups, files: all };
}
