#!/usr/bin/env node
/**
 * Build the self-contained Vercel deployment directory (vercel-publish/).
 *
 * Uses the official Build Output API v3 so Vercel does not need to run any
 * build step of its own: CI assembles static files + one Node.js Function and
 * deploys the directory with `vercel deploy --prebuilt`.
 *
 * Layout:
 *   vercel-publish/.vercel/output/config.json                  routes
 *   vercel-publish/.vercel/output/static/index.html, assets/   frontend
 *   vercel-publish/.vercel/output/functions/backend.func/      Node.js Function
 *     .vc-config.json  {"runtime":"nodejs22.x","handler":"index.mjs",
 *                       "launcherType":"Nodejs","shouldAddHelpers":true}
 *     index.mjs        bundled api/vercel.ts (all deps inlined)
 *   vercel-publish/package.json                                ESM marker
 *
 * Routing mirrors EdgeOne: static files first, then backend prefixes into the
 * single function, missing /assets/* stays 404 (never HTML), and SPA navigation
 * falls back to index.html. The Node.js runtime has full net/tls support, so
 * standard postgresql:// URLs work with postgres.js via the node:net socket
 * shim, while Neon URLs use the Neon HTTP transport - chosen by DATABASE_URL,
 * not by a hardcoded DB_PROVIDER.
 *
 * Usage: node scripts/build-vercel.mjs
 */
import esbuild from 'esbuild';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildManifest } from './verify-build.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FRONTEND = path.join(ROOT, 'frontend');
const OUT = path.join(ROOT, 'vercel-publish');
const OUTPUT = path.join(OUT, '.vercel', 'output');
const FUNC = path.join(OUTPUT, 'functions', 'backend.func');
const BUNDLE_BUDGET = 20 * 1024 * 1024; // same budget as the EdgeOne bundle

const VERCEL_ROUTES = {
  version: 3,
  routes: [
    { handle: 'filesystem' },
    { handle: 'miss' },
    { src: '^/(api|dav|s|f|d)(/|$)', dest: '/backend' },
    { src: '^/manifest\\.json$', dest: '/backend' },
    { src: '^/assets/', status: 404 },
    {
      src: '^/(.*)$',
      has: [{ type: 'header', key: 'accept', value: { inc: ['text/html'] } }],
      dest: '/index.html',
    },
    { src: '^/(.*)$', status: 404 },
  ],
};

if (!existsSync(path.join(FRONTEND, 'index.html'))) {
  console.error('frontend/index.html missing - run node scripts/fetch-frontend.mjs first');
  process.exit(1);
}

console.log('> [1/4] assembling .vercel/output/static ...');
rmSync(OUT, { recursive: true, force: true });
mkdirSync(path.join(OUTPUT, 'static'), { recursive: true });
mkdirSync(FUNC, { recursive: true });
cpSync(FRONTEND, path.join(OUTPUT, 'static'), {
  recursive: true,
  filter: (p) => !p.endsWith('.artifact') && !p.endsWith('_headers'),
});

console.log('> [2/4] bundling api/vercel.ts for the Node.js runtime ...');
const bundlePath = path.join(FUNC, 'index.mjs');
await esbuild.build({
  entryPoints: [path.join(ROOT, 'api', 'vercel.ts')],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  minify: true,
  outfile: bundlePath,
  loader: { '.html': 'text', '.sql': 'text' },
  alias: {
    // Same node:net implementation used by EdgeOne; enables standard
    // postgresql:// connections on Vercel.
    'cloudflare:sockets': path.join(ROOT, 'src', 'edgeone', 'socket-shim.ts'),
  },
  plugins: [
    {
      // Always inline the current frontend shell, independent of dist/.
      name: 'spa-shell',
      setup(build) {
        build.onResolve({ filter: /dist\/index\.html$/ }, () => ({
          path: path.join(FRONTEND, 'index.html'),
        }));
      },
    },
  ],
  logLevel: 'silent',
});

const bundle = readFileSync(bundlePath);
console.log(`  bundled ${(bundle.byteLength / 1024).toFixed(0)} KiB raw`);
if (bundle.byteLength > BUNDLE_BUDGET) {
  console.error(
    `::error::Vercel Node Function is ${(bundle.byteLength / 1048576).toFixed(1)} MiB, ` +
      `over the ${BUNDLE_BUDGET / 1048576} MiB budget.`,
  );
  process.exit(1);
}

console.log('> [3/4] writing Build Output API descriptors ...');
writeFileSync(
  path.join(FUNC, '.vc-config.json'),
  JSON.stringify(
    {
      runtime: 'nodejs22.x',
      handler: 'index.mjs',
      maxDuration: 60,
      launcherType: 'Nodejs',
      shouldAddHelpers: true,
    },
    null,
    2,
  ) + '\n',
);
writeFileSync(path.join(OUTPUT, 'config.json'), JSON.stringify(VERCEL_ROUTES, null, 2) + '\n');
writeFileSync(
  path.join(OUT, 'package.json'),
  JSON.stringify({ name: 'cloudreve-vercel', private: true, type: 'module' }, null, 2) + '\n',
);

console.log('> [4/4] writing SHA-256 manifest ...');
writeFileSync(path.join(ROOT, 'vercel-publish.sha256'), buildManifest(OUT));
console.log('vercel-publish/ ready');
