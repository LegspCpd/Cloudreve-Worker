#!/usr/bin/env node
/**
 * Build the self-contained Vercel deployment directory (vercel-publish/).
 *
 * Uses the official Build Output API v3 so Vercel does not need to run any
 * build step of its own: CI assembles static files + one Edge Function and
 * deploys the directory with `vercel deploy --prebuilt`.
 *
 * Layout:
 *   vercel-publish/.vercel/output/config.json                  routes
 *   vercel-publish/.vercel/output/static/index.html, assets/   frontend
 *   vercel-publish/.vercel/output/functions/backend.func/      Edge Function
 *     .vc-config.json  {"runtime":"edge","entrypoint":"index.js"}
 *     index.js         bundled api/vercel.ts (all deps inlined)
 *   vercel-publish/package.json                                ESM marker
 *
 * Routing mirrors EdgeOne: static files first, then backend prefixes into the
 * single function, missing /assets/* stays 404 (never HTML), and SPA navigation
 * falls back to index.html. DB_PROVIDER=neon is forced in api/vercel.ts because
 * the Vercel Edge runtime has no TCP sockets.
 *
 * Usage: node scripts/build-vercel.mjs [--check-gzip]
 */
import esbuild from 'esbuild';
import { gzipSync } from 'node:zlib';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildManifest } from './verify-build.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FRONTEND = path.join(ROOT, 'frontend');
const OUT = path.join(ROOT, 'vercel-publish');
const OUTPUT = path.join(OUT, '.vercel', 'output');
const FUNC = path.join(OUTPUT, 'functions', 'backend.func');

// Vercel Edge Runtime gzip code limit: 1 MiB (Hobby), 2 MiB (Pro), 4 MiB (Enterprise).
const EDGE_GZIP_BUDGET = 1024 * 1024;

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

console.log('> [2/4] bundling api/vercel.ts for the Edge runtime ...');
const bundlePath = path.join(FUNC, 'index.js');
await esbuild.build({
  entryPoints: [path.join(ROOT, 'api', 'vercel.ts')],
  bundle: true,
  platform: 'node',
  target: 'es2022',
  format: 'esm',
  minify: true,
  outfile: bundlePath,
  loader: { '.html': 'text', '.sql': 'text' },
  alias: {
    // Edge runtime has no TCP sockets. Force the same stub used by ESA so
    // postgres.js import resolves while all DB traffic uses Neon HTTP.
    'cloudflare:sockets': path.join(ROOT, 'src', 'esa', 'socket-stub.ts'),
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
const gzipped = gzipSync(bundle).byteLength;
console.log(
  `  bundled ${(bundle.byteLength / 1024).toFixed(0)} KiB raw / ${(gzipped / 1024).toFixed(0)} KiB gzip`,
);
if (gzipped > EDGE_GZIP_BUDGET) {
  console.error(
    `::error::Vercel Edge Function is ${(gzipped / 1048576).toFixed(2)} MiB gzip, over the ` +
      `${(EDGE_GZIP_BUDGET / 1048576).toFixed(0)} MiB Hobby limit. Upgrade the Vercel plan or split the bundle.`,
  );
  process.exit(1);
}

console.log('> [3/4] writing Build Output API descriptors ...');
writeFileSync(
  path.join(FUNC, '.vc-config.json'),
  JSON.stringify({ runtime: 'edge', entrypoint: 'index.js' }, null, 2) + '\n',
);
writeFileSync(path.join(OUTPUT, 'config.json'), JSON.stringify(VERCEL_ROUTES, null, 2) + '\n');
writeFileSync(
  path.join(OUT, 'package.json'),
  JSON.stringify({ name: 'cloudreve-vercel', private: true, type: 'module' }, null, 2) + '\n',
);

console.log('> [4/4] writing SHA-256 manifest ...');
writeFileSync(path.join(ROOT, 'vercel-publish.sha256'), buildManifest(OUT));
console.log('vercel-publish/ ready');
