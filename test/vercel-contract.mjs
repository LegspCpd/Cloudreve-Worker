// Contract tests for the Vercel platform adapter and its CI/CD wiring.
// Pure static checks: no network, no build, no deployment.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyVercelConfig } from '../scripts/verify-vercel.mjs';
import { NAVIGATION_ACCEPT_RE, VERCEL_ROUTES } from '../scripts/lib/vercel-routes.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
let pass = 0;
let fail = 0;

async function check(name, fn) {
  try {
    await fn();
    pass += 1;
    console.log(`PASS ${name}`);
  } catch (e) {
    fail += 1;
    console.error(`FAIL ${name} - ${e.message}`);
  }
}

const ci = read('.github/workflows/ci.yml');
const entry = read('api/vercel.ts');
const makers = read('api/makers.ts');
const build = read('scripts/build-vercel.mjs');
const verify = read('scripts/verify-vercel.mjs');
const deploy = read('scripts/deploy-vercel.mjs');
const pkg = JSON.parse(read('package.json'));

function jobBlock(yaml, name) {
  const start = yaml.indexOf(`\n  ${name}:`);
  assert.ok(start >= 0, `missing job ${name}`);
  const rest = yaml.slice(start + 1);
  const next = rest.search(/\n  [a-z][a-z0-9-]*:/);
  return next < 0 ? rest : rest.slice(0, next);
}

await check('V1 Vercel entry reuses the EdgeOne handler without forcing DB_PROVIDER', () => {
  assert.ok(entry.includes("import { onRequest } from './makers'"));
  assert.ok(!entry.includes("DB_PROVIDER: 'neon'"), 'must not force Neon for standard postgresql:// URLs');
  assert.ok(entry.includes('IncomingMessage') && entry.includes('ServerResponse'));
  assert.ok(entry.includes('Readable.fromWeb'));
  assert.ok(entry.includes("headers.delete('CF-Connecting-IP')"));
  assert.ok(entry.includes('x-forwarded-uri'));
  assert.ok(makers.includes('const overrides = (context.env ?? {}) as Record<string, unknown>;'));
  assert.ok(makers.includes('...overrides'));
});

await check('V2 build output uses Build Output API v3 with safe route precedence', () => {
  assert.ok(build.includes("from './lib/vercel-routes.mjs'"));
  assert.ok(build.includes('JSON.stringify(VERCEL_ROUTES'));
  assert.ok(build.includes("runtime: 'nodejs22.x'"));
  assert.ok(build.includes("handler: 'index.mjs'"));
  assert.ok(build.includes("launcherType: 'Nodejs'"));
  assert.ok(build.includes("'cloudflare:sockets': path.join(ROOT, 'src', 'edgeone', 'socket-shim.ts')"));
  assert.ok(build.includes("target: 'node22'"));
  assert.ok(build.includes("writeFileSync(path.join(ROOT, 'vercel-publish.sha256'), buildManifest(OUT))"));
  assert.ok(build.includes('!p.endsWith(\'.artifact\')') && build.includes('!p.endsWith(\'_headers\')'));
  // CJS deps (@vercel/functions) need a real require in the ESM bundle.
  assert.ok(build.includes("createRequire(import.meta.url)") && build.includes('banner:'));

  // The real route table must pass both our verifier and Vercel's rules.
  assert.equal(VERCEL_ROUTES.version, 3);
  assert.deepEqual(VERCEL_ROUTES.routes[0], { handle: 'filesystem' });
  assert.ok(!VERCEL_ROUTES.routes.some((r) => r.handle === 'miss'), 'no handle: miss phase (needs check/continue flags)');
  assert.deepEqual(verifyVercelConfig(VERCEL_ROUTES), []);
  const dests = VERCEL_ROUTES.routes.map((r) => r.dest);
  const backendAt = dests.indexOf('/backend');
  const assetsAt = VERCEL_ROUTES.routes.findIndex((r) => r.status === 404 && r.src.startsWith('^/assets/'));
  const spaAt = dests.indexOf('/index.html');
  assert.ok(backendAt > 0 && assetsAt > backendAt && spaAt > assetsAt, 'backend -> assets 404 -> SPA fallback order');
  assert.ok(NAVIGATION_ACCEPT_RE.includes('text/html'));
  assert.ok(VERCEL_ROUTES.routes.at(-1).status === 404, 'catch-all 404 must be last');

  // Tampered tables must be caught before deployment.
  const routes = VERCEL_ROUTES;
  const withRoutes = (list) => verifyVercelConfig({ ...routes, routes: list });
  assert.ok(verifyVercelConfig({ ...routes, version: 2 }).length > 0);
  assert.ok(withRoutes(routes.routes.filter((r) => r.handle !== 'filesystem')).length > 0);
  assert.ok(withRoutes([routes.routes[0], routes.routes[3], routes.routes[1], routes.routes[2], ...routes.routes.slice(4)]).length > 0);
  assert.ok(withRoutes(routes.routes.map((r) => (r.dest === '/index.html' ? { src: '^/(.*)$', dest: '/index.html' } : r))).length > 0);
  // Routes after handle: miss must define check: true (dest) / continue: true (no dest).
  assert.ok(withRoutes([routes.routes[0], { handle: 'miss' }, ...routes.routes.slice(1)])
    .some((e) => e.includes('check: true after handle: miss')));
  assert.ok(withRoutes([routes.routes[0], { handle: 'miss' }, { src: '^/x$', status: 404 }])
    .some((e) => e.includes('continue: true after handle: miss')));
  assert.ok(withRoutes([...routes.routes, { handle: 'filesystem' }]).some((e) => e.includes('duplicates handle')));
  assert.ok(withRoutes(routes.routes.map((r, i) => (i === 1 ? { ...r, src: '/api' } : r)))
    .some((e) => e.includes('anchored regex')));
});

await check('V3 verifier checks config, bundle, assets, secrets and manifest', () => {
  assert.ok(verify.includes('export function verifyVercelConfig'));
  assert.ok(verify.includes('export function verifyVercelDir'));
  assert.ok(verify.includes('verifyManifest(dir, path.resolve(ROOT, manifestIn))'));
  assert.ok(verify.includes('const { errors: refErrors } = validateIndexRefs(html, staticFiles)'));
  assert.ok(verify.includes('scanText(buf.toString(\'utf8\'))'));
  assert.ok(verify.includes('spawnSync(process.execPath, [\'--check\''));
  assert.ok(verify.includes("desc.launcherType !== 'Nodejs'"));
  assert.ok(verify.includes("desc.handler !== 'index.mjs'"));
});

await check('V4 deploy script pins the CLI, syncs standard env names and rolls back on probe failure', () => {
  assert.ok(deploy.includes("const VERCEL_CLI_VERSION = '69.11.1'"));
  assert.ok(deploy.includes("'--prebuilt'") && deploy.includes("'--prod'") && deploy.includes("'--archive=tgz'"));
  assert.ok(deploy.includes('/v9/projects/${encodeURIComponent(projectId)}/env'));
  assert.ok(deploy.includes("['VERCEL_DATABASE_URL', 'DATABASE_URL']"));
  assert.ok(deploy.includes("['VERCEL_RESEND_API_KEY', 'RESEND_API_KEY']"));
  assert.ok(!deploy.includes("['DATABASE_URL', 'DATABASE_URL']"));
  assert.ok(deploy.includes('previousProduction(projectId, deployed.id)'));
  assert.ok(deploy.includes("cli(rollbackArgs, { allowFailure: true })"));
  assert.ok(deploy.includes('checkLiveSite(healthUrl'));
  assert.ok(deploy.includes('parseHeaderConfig('));
  assert.ok(deploy.includes('VERCEL_TOKEN not configured - skipping deploy'));
  assert.ok(deploy.includes("VERCEL_TOKEN: TOKEN"));
});

await check('V5 ci.yml builds, verifies, uploads and gates the Vercel deploy', () => {
  const buildJob = jobBlock(ci, 'build');
  assert.ok(buildJob.includes('run: node scripts/build-vercel.mjs'));
  assert.ok(buildJob.includes('run: node scripts/verify-vercel.mjs --manifest vercel-publish.sha256'));
  assert.ok(buildJob.includes('name: vercel-publish'));
  assert.ok(buildJob.includes('include-hidden-files: true'), 'Build Output API lives under .vercel/output');
  assert.ok(buildJob.includes('name: vercel-publish-manifest'));

  const job = jobBlock(ci, 'deploy-vercel');
  const header = job.slice(0, job.indexOf('    steps:'));
  assert.match(header, /needs: \[artifact, build, checks-gate\]/);
  assert.ok(!/secrets\./.test(header), 'deploy-vercel exposes secrets in job-level env');
  assert.ok(job.includes('VERCEL_TOKEN: ${{ secrets.VERCEL_TOKEN }}'));
  assert.ok(job.includes('run: node scripts/verify-vercel.mjs --dir vercel-publish --verify-manifest vercel-publish.sha256'));
  assert.ok(job.includes('run: node scripts/deploy-vercel.mjs'));
  assert.ok(job.includes("VERCEL_DATABASE_URL: ${{ secrets.VERCEL_DATABASE_URL }}"));
  assert.ok(job.includes('VERCEL_RESEND_API_KEY: ${{ secrets.VERCEL_RESEND_API_KEY }}'));
  assert.ok(job.includes('VERCEL_HEALTHCHECK_URL: ${{ secrets.VERCEL_HEALTHCHECK_URL || vars.VERCEL_HEALTHCHECK_URL }}'));

  const aftermath = jobBlock(ci, 'aftermath');
  assert.match(aftermath, /needs: \[.*deploy-vercel\]/);
});

await check('V6 package scripts are wired for CI', () => {
  assert.equal(pkg.scripts['deploy:vercel'], 'node scripts/deploy-vercel.mjs');
  assert.equal(pkg.scripts['build:vercel'], 'node scripts/build-vercel.mjs');
  assert.equal(pkg.scripts['verify:vercel'], 'node scripts/verify-vercel.mjs');
  for (const rel of [
    'api/vercel.ts',
    'scripts/build-vercel.mjs',
    'scripts/verify-vercel.mjs',
    'scripts/deploy-vercel.mjs',
  ]) {
    assert.ok(existsSync(path.join(ROOT, rel)), `missing ${rel}`);
  }
  assert.ok(read('DEPLOY.md').includes('VERCEL_TOKEN'));
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
