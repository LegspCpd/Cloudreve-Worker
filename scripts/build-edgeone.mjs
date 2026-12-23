/**
 * EdgeOne Pages (Makers) build script.
 *
 * Produces two artifacts:
 *   1. `dist/` - static frontend directory (edgeone.json outputDirectory),
 *      exact copy of the frontend fetched/built by fetch-frontend.
 *   2. `cloud-functions/[[default]].js` - catch-all Node cloud function that
 *      handles every backend path (/api/*, /dav, /s/:id share pages, /f/:id
 *      direct links, manifest).
 *
 * The function must provide the SPA shell fallback (api/makers.ts isHtmlNav
 * branch): frontend routes such as /home do not exist in the static layer and
 * fall through to the catch-all function; without the shell fallback they
 * would return a 404 JSON. Missing /assets/*.js MUST stay 404 - answering
 * with HTML would make the browser execute the shell as JS and blank the page.
 *
 * Platform notes:
 *   - `cloudflare:sockets` is aliased to src/edgeone/socket-shim.ts (node:net
 *     based), leaving the Cloudflare wrangler build untouched;
 *   - the hourly cron is triggered by edgeone.json schedules via
 *     POST /api/v4/site/cron/tick (the endpoint self-throttles to 10 minutes);
 *   - edgeone.json works for both the international (pages.edgeone.ai) and
 *     China (edgeone.cloud.tencent.com) sites.
 */
import esbuild from 'esbuild';
import { cpSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---- 1. Frontend artifact ---------------------------------------------------
// Reuses fetch-frontend.mjs from the Cloudflare deploy path: prefer the
// prebuilt Release bundle and fall back to a source build. The output
// directory frontend/ is shared with wrangler [assets].
console.log('> [1/3] preparing frontend artifact (frontend/)...');
{
  const { spawnSync } = await import('node:child_process');
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'fetch-frontend.mjs')], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  if (r.status !== 0) {
    console.error('frontend artifact preparation failed');
    process.exit(r.status ?? 1);
  }
}

// ---- 2. dist/ (outputDirectory) ---------------------------------------------
console.log('> [2/3] assembling dist/ (outputDirectory)...');
{
  const src = path.join(ROOT, 'frontend');
  const out = path.join(ROOT, 'dist');
  if (!existsSync(path.join(src, 'index.html'))) {
    console.error(`${src}/index.html missing - frontend artifact incomplete`);
    process.exit(1);
  }
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  // frontend/.artifact is the bundle version stamp written by fetch-frontend;
  // it is build metadata and must not be published to the site root.
  cpSync(src, out, { recursive: true, filter: (p) => !p.endsWith('.artifact') });
  console.log(`  copied ${src} -> ${out}`);
}

// ---- 3. Node cloud function (catch-all bundle) ------------------------------
// The artifact must be committed to the repository: EdgeOne reads function
// routes from the repo before building, and a cloud-functions/ directory that
// only exists at build time may not be registered (observed: /api/* fell
// back to index.html with `themes undefined` on the frontend).
// `--check` mode is for CI: rebuild and compare byte-for-byte against the
// committed artifact so editing src/ without regenerating fails loudly.
const CHECK = process.argv.includes('--check');
const ARTIFACT = path.join(ROOT, 'cloud-functions', '[[default]].js');
const OUTFILE = CHECK
  ? path.join(ROOT, 'node_modules', '.cache', 'edgeone-artifact-check.mjs')
  : ARTIFACT;

console.log(CHECK ? '> [3/3] checking cloud function artifact is up to date...' : '> [3/3] bundling Node cloud function...');
if (CHECK) mkdirSync(path.dirname(OUTFILE), { recursive: true });
await esbuild.build({
  entryPoints: [path.join(ROOT, 'api', 'makers.ts')],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  minify: true,
  outfile: OUTFILE,
  // Inline the SPA shell: dist/index.html is bundled as text (requires the
  // dist/ assembly above to run first).
  loader: { '.html': 'text', '.sql': 'text' },
  // cloudflare:sockets becomes the node:net shim (src/edgeone/socket-shim.ts);
  // Cloudflare's wrangler build uses its native implementation instead.
  alias: {
    'cloudflare:sockets': path.join(ROOT, 'src', 'edgeone', 'socket-shim.ts'),
  },
  logLevel: 'silent',
});

if (CHECK) {
  const { readFileSync, rmSync } = await import('node:fs');
  const expected = readFileSync(OUTFILE);
  rmSync(OUTFILE, { force: true });
  if (!existsSync(ARTIFACT)) {
    console.error('cloud-functions/[[default]].js is not committed');
    process.exit(1);
  }
  const actual = readFileSync(ARTIFACT);
  if (!expected.equals(actual)) {
    console.error(
      'cloud function artifact is stale: after editing api/ or src/ run\n' +
        '    node scripts/build-edgeone.mjs\n' +
        '  and commit cloud-functions/[[default]].js together with the change.',
    );
    process.exit(1);
  }
  console.log('  cloud function artifact matches source');
} else {
  console.log('  wrote cloud-functions/[[default]].js');
}

console.log('EdgeOne build finished');
