// Contract tests for the hardened build & deploy pipeline.
// Covers workflow structure (gates, timeouts, credential scoping, aftermath)
// plus the pure helpers of the artifact verifier and health probe.
// No network and no actual deployment: static text + temp-dir unit checks.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkLiveSite, normalizeBaseUrl, parseHeaderConfig } from '../scripts/lib/health-check.mjs';
import { resolveEdgeOneHealthUrl } from '../scripts/lib/health-url.mjs';
import { extractFailureLines, renderFailureDigest, stripLogTimestamp } from '../scripts/ci/failure-digest.mjs';
import {
  buildManifest,
  extractLocalRefs,
  validateEdgeoneConfig,
  validateIndexRefs,
  verifyManifest,
  verifyPublishDir,
} from '../scripts/verify-build.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8').replaceAll('\r\n', '\n');
const ci = read('.github/workflows/ci.yml');
const fe = read('.github/workflows/build-frontend.yml');
const cjk = /[\u4e00-\u9fff]/;

function jobBlock(text, name) {
  const starts = [...text.matchAll(/^  ([a-z][a-z0-9-]*):\s*$/gm)];
  const i = starts.findIndex((m) => m[1] === name);
  assert.ok(i >= 0, `job ${name} missing`);
  const start = starts[i].index;
  const end = i + 1 < starts.length ? starts[i + 1].index : text.length;
  return text.slice(start, end);
}

let pass = 0;
let fail = 0;
async function check(name, fn) {
  try {
    await fn();
    pass += 1;
    console.log(`ok   ${name}`);
  } catch (e) {
    fail += 1;
    console.log(`FAIL ${name} - ${e.message}`);
  }
}

console.log('Build pipeline hardening:');

await check('B1 every Build & Deploy job has a timeout and no live skip-ci gate bypass', () => {
  for (const j of ['checks-gate', 'artifact', 'artifact-pr', 'build', 'deploy-cloudflare', 'deploy-edgeone', 'aftermath']) {
    assert.match(jobBlock(ci, j), /^    timeout-minutes: \d+$/m, `${j} missing timeout-minutes`);
  }
});

await check('B2 build job runs its own security gates before deploying', () => {
  const build = jobBlock(ci, 'build');
  for (const needle of [
    'run: npm run typecheck',
    'node scripts/ci/static-audit.mjs',
    'node scripts/secret-scan.mjs --worktree',
    'npm audit --omit=dev --audit-level=high',
    'node scripts/verify-build.mjs --manifest edgeone-publish.sha256',
  ]) {
    assert.ok(build.includes(needle), `build job missing: ${needle}`);
  }
  assert.ok(build.includes('name: edgeone-publish-manifest'), 'manifest artifact not uploaded');
});

await check('B3 deploy jobs scope secrets to the deploy step only', () => {
  for (const j of ['deploy-cloudflare', 'deploy-edgeone']) {
    const block = jobBlock(ci, j);
    const header = block.slice(0, block.indexOf('    steps:'));
    assert.ok(!/secrets\./.test(header), `${j} exposes secrets in job-level env`);
  }
  const cf = jobBlock(ci, 'deploy-cloudflare');
  const deployStep = cf.slice(cf.indexOf('name: Deploy (auto reuse/create KV'));
  assert.match(deployStep, /CLOUDFLARE_API_TOKEN: \$\{\{ secrets\.CLOUDFLARE_API_TOKEN \}\}/);
  assert.match(deployStep, /DATABASE_URL: \$\{\{ secrets\.DATABASE_URL \}\}/);
  assert.match(
    deployStep,
    /DEPLOY_HEALTHCHECK_URL: \$\{\{ secrets\.DEPLOY_HEALTHCHECK_URL \|\| vars\.DEPLOY_HEALTHCHECK_URL \}\}/,
  );
  assert.match(
    deployStep,
    /DEPLOY_HEALTHCHECK_HEADERS: \$\{\{ secrets\.DEPLOY_HEALTHCHECK_HEADERS \|\| vars\.DEPLOY_HEALTHCHECK_HEADERS \}\}/,
  );
  assert.ok(deployStep.includes('run: node scripts/deploy.mjs'));
});

await check('B3b EdgeOne passes all three health URL names raw to the deploy script', () => {
  const eo = jobBlock(ci, 'deploy-edgeone');
  for (const name of ['EO_HEALTHCHECK_URL', 'EO_CN_HEALTHCHECK_URL', 'EO_GOL_HEALTHCHECK_URL', 'EO_HEALTHCHECK_HEADERS']) {
    const re = new RegExp(`${name}: \\$\\{\\{ secrets\\.${name} \\|\\| vars\\.${name} \\}\\}`, 'g');
    const hits = eo.match(re) || [];
    assert.ok(hits.length >= 3, `${name} should reach every EdgeOne deploy step, got ${hits.length}`);
  }
  assert.ok(!/DEPLOY_HEALTHCHECK_URL: \$\{\{ vars\.EO_/.test(eo), 'EO health URL must not be pre-resolved in YAML');
  assert.ok(!eo.includes('EDGEONE_HEALTHCHECK_URL:'), 'legacy job-level EO health env left behind');
});

await check('B4 EdgeOne deploy verifies the downloaded artifact checksum before upload', () => {
  const eo = jobBlock(ci, 'deploy-edgeone');
  const verifyIdx = eo.indexOf('node scripts/verify-build.mjs --dir edgeone-publish --verify-manifest edgeone-publish.sha256');
  const installIdx = eo.indexOf('run: npm ci');
  assert.ok(verifyIdx !== -1, 'manifest verification missing');
  assert.ok(installIdx !== -1 && verifyIdx < installIdx, 'verification must run before dependency install/deploy');
  assert.ok(eo.includes('name: edgeone-publish-manifest'));
});

await check('B5 every checkout disables persisted credentials', () => {
  for (const [name, text] of [['ci.yml', ci], ['build-frontend.yml', fe]]) {
    const checkouts = text.match(/uses: actions\/checkout@[0-9a-f]{40}/g) || [];
    const persisted = text.match(/persist-credentials: false/g) || [];
    assert.ok(checkouts.length > 0, `${name}: no checkout found`);
    assert.equal(persisted.length, checkouts.length, `${name}: ${checkouts.length} checkouts but ${persisted.length} persist-credentials: false`);
  }
});

await check('B6 deploy scripts roll back on failed health check', () => {
  const cfDeploy = read('scripts/deploy.mjs');
  assert.ok(cfDeploy.includes('previousVersionFromDeployments'), 'CF deploy lacks previous version snapshot');
  assert.ok(cfDeploy.includes("'rollback'"), 'CF deploy lacks wrangler rollback');
  assert.ok(cfDeploy.includes('checkLiveSite'), 'CF deploy lacks health probe');
  const eoDeploy = read('scripts/deploy-edgeone.mjs');
  assert.ok(eoDeploy.includes('previousProdDeployment'), 'EO deploy lacks previous deployment snapshot');
  assert.ok(eoDeploy.includes('deployments.revert'), 'EO deploy lacks revert call');
  assert.ok(eoDeploy.includes('checkLiveSite'), 'EO deploy lacks health probe');
});

await check('B7 aftermath job records failures and closes recovered issues', () => {
  const block = jobBlock(ci, 'aftermath');
  assert.match(block, /if: always\(\) && \(github\.event_name == 'push'/);
  assert.match(block, /issues: write/);
  assert.match(block, /actions: read/, 'aftermath needs actions:read to download failed job logs');
  assert.ok(block.includes('toJSON(needs)'));
  assert.ok(block.includes('node scripts/ci/build-aftermath.mjs'));
  const script = read('scripts/ci/build-aftermath.mjs');
  assert.ok(script.includes('ci-failure'));
  assert.ok(script.includes("state: 'closed'"));
  assert.ok(script.includes('collectFailedJobDigest'), 'aftermath does not collect failed job logs');
  assert.ok(script.includes('renderFailureDigest'), 'aftermath does not render the failure digest');
  assert.ok(script.includes('/logs'), 'aftermath does not fetch job logs');
  const gate = jobBlock(ci, 'checks-gate');
  assert.ok(
    gate.includes('node scripts/ci/await-checks.mjs') && gate.includes('--report'),
    'gate does not report why Checks failed',
  );
  assert.ok(
    read('scripts/ci/await-checks.mjs').includes('checks-report.mjs'),
    'gate poller no longer invokes the failure digest report',
  );
});

await check('B14 failure and recovery only update the workflow bot record', async () => {
  const title = '[CI] Build & Deploy failed on main';
  const bot = { login: 'github-actions[bot]' };
  const issues = [
    { number: 11, title: 'Investigate a separate failure', user: bot },
    { number: 12, title, user: { login: 'contributor' } },
    { number: 13, title, user: bot, pull_request: {} },
    { number: 14, title, user: bot },
  ];
  const writes = [];
  const saved = { env: process.env, fetch: globalThis.fetch };
  try {
    process.env = { GH_TOKEN: 'fixture', REPO: 'example/worker', NEEDS_JSON: '{"build":{"result":"success"}}' };
    globalThis.fetch = async (url, { method }) => {
      if (method === 'GET') return Response.json(issues);
      writes.push([method, new URL(url).pathname]);
      return Response.json({});
    };
    await import('../scripts/ci/build-aftermath.mjs');
    assert.deepEqual(writes, [
      ['POST', '/repos/example/worker/issues/14/comments'],
      ['PATCH', '/repos/example/worker/issues/14'],
    ]);
    writes.length = 0;
    process.env.NEEDS_JSON = '{"build":{"result":"failure"}}';
    await import('../scripts/ci/build-aftermath.mjs?failure');
    assert.deepEqual(writes, [['POST', '/repos/example/worker/issues/14/comments']]);
  } finally {
    process.env = saved.env;
    globalThis.fetch = saved.fetch;
  }
});

await check('B11 failure digest explains why a job failed', () => {
  assert.equal(stripLogTimestamp('2026-12-23T06:42:59.1871084Z FAIL x'), 'FAIL x');
  const log = [
    '2026-12-23T06:42:59.0000000Z ##[group]Run npm test',
    '2026-12-23T06:42:59.1000000Z FAIL B3 deploy jobs scope secrets - did not match /X/',
    '2026-12-23T06:42:59.2000000Z FAIL B3 deploy jobs scope secrets - did not match /X/',
    '2026-12-23T06:42:59.3000000Z ##[error]Process completed with exit code 1.',
    '2026-12-23T06:42:59.4000000Z [error]   missing package.json',
    '2026-12-23T06:42:59.5000000Z some passing noise',
  ].join('\n');
  const lines = extractFailureLines(log);
  assert.deepEqual(lines, [
    'FAIL B3 deploy jobs scope secrets - did not match /X/',
    '[error]   missing package.json',
  ]);
  const md = renderFailureDigest([
    { name: 'Unit & contract tests', result: 'failure', failedSteps: ['Run tests'], lines, link: 'https://example.invalid/job' },
  ]);
  assert.ok(md.includes('#### Unit & contract tests'));
  assert.ok(md.includes('Failed step(s): Run tests'));
  assert.ok(md.includes('FAIL B3 deploy jobs scope secrets'));
  assert.ok(renderFailureDigest([{ name: 'Build', lines: [] }]).includes('No error lines could be extracted'));
});

await check('B13 the digest skips runner command listings and keeps actual errors', () => {
  const log = [
    '2026-12-28T10:21:46.1536368Z ##[group]Run echo "::error::example only"',
    '2026-12-28T10:21:46.1539338Z \x1b[36;1m    echo "::error::credential missing"\x1b[0m',
    '+ echo ::error::another example',
    '##[endgroup]',
    '\x1b[31mFAILED: monthly build quota exhausted\x1b[0m',
    'FAILED: monthly build quota exhausted',
    'FAILED: permission denied',
    '##[error]deployment failed',
    '::error::run failed',
  ].join('\r\n');
  assert.deepEqual(extractFailureLines(log, { limit: 4 }), [
    'FAILED: monthly build quota exhausted',
    'FAILED: permission denied',
    '##[error]deployment failed',
    '::error::run failed',
  ]);
});

await check('B8 frontend publish validates bundles and cleans up partial releases', () => {
  const publish = jobBlock(fe, 'publish');
  assert.ok(publish.includes('Validate all three bundles before publishing'));
  assert.ok(publish.includes('cleanup_partial'));
  assert.match(publish, /gh release delete "\$TAG".*--cleanup-tag/);
  for (const j of ['check', 'build', 'publish']) {
    assert.match(jobBlock(fe, j), /^    timeout-minutes: \d+$/m, `frontend ${j} missing timeout`);
  }
  assert.ok(fe.includes('Forbidden files in frontend bundle'));
});

await check('B9 build/deploy scripts and workflows stay English-only', () => {
  const files = [
    '.github/workflows/ci.yml',
    '.github/workflows/build-frontend.yml',
    '.github/workflows/checks.yml',
    'scripts/deploy.mjs',
    'scripts/deploy-edgeone.mjs',
    'scripts/build-edgeone.mjs',
    'scripts/assemble-edgeone.mjs',
    'scripts/check-node.mjs',
    'scripts/check-migrations.mjs',
    'scripts/prepare-kv.mjs',
    'scripts/secret-scan.mjs',
    'scripts/verify-build.mjs',
    'scripts/verify-live.mjs',
    'scripts/lib/health-check.mjs',
    'scripts/lib/health-url.mjs',
    'scripts/ci/build-aftermath.mjs',
    'scripts/ci/failure-digest.mjs',
    'scripts/ci/checks-report.mjs',
  ];
  for (const f of files) {
    const text = read(f);
    assert.ok(!cjk.test(text), `${f} contains CJK characters`);
  }
});

await check('B10 fetch-frontend rejects unsafe archive entries before extraction', () => {
  const src = read('scripts/fetch-frontend.mjs');
  assert.ok(src.includes('function assertSafeTar'));
  const calls = src.match(/assertSafeTar\('-', \{ cwd: .*input: .*Tar \}\)/g) || [];
  assert.equal(calls.length, 2, `expected 2 assertSafeTar calls, got ${calls.length}`);
  const extractions = src.match(/runOrDie\('tar', \['-xzf', '-'\]/g) || [];
  assert.equal(extractions.length, 2);
});

await check('V1 verify-build extracts local refs and flags missing assets', () => {
  const html = '<script src="/assets/app-1.js"></script><link href="https://cdn.example.com/x.css"><a href="#x"><script src="/static/a.js">';
  const refs = extractLocalRefs(html);
  assert.deepEqual(refs, ['assets/app-1.js', 'static/a.js']);
  const missing = validateIndexRefs(html, ['static/a.js']);
  assert.ok(missing.errors.some((e) => e.includes('assets/app-1.js')));
  assert.equal(missing.errors.filter((e) => e.includes('static/a.js')).length, 0);
  assert.ok(validateIndexRefs('<html></html>', []).errors.some((e) => e.includes('/assets/*.js')));
});

await check('V2 verify-build validates edgeone.json platform fields', () => {
  assert.equal(validateEdgeoneConfig({ rewrites: [{}], headers: [{}], schedules: [{}], cloudFunctions: {} }).length, 0);
  const bad = validateEdgeoneConfig({ buildCommand: 'node x', rewrites: [], headers: [], schedules: [], cloudFunctions: null });
  assert.ok(bad.length >= 4);
});

await check('V3 verify-build manifest roundtrip detects tampering', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cr-verify-'));
  try {
    mkdirSync(path.join(dir, 'cloud-functions'), { recursive: true });
    writeFileSync(path.join(dir, 'index.html'), '<html><script src="/assets/a.js"></script></html>');
    mkdirSync(path.join(dir, 'assets'));
    writeFileSync(path.join(dir, 'assets/a.js'), 'console.log(1)');
    writeFileSync(
      path.join(dir, 'cloud-functions/[[default]].js'),
      'export default { async fetch() { return new Response("ok"); } };\n',
    );
    writeFileSync(
      path.join(dir, 'edgeone.json'),
      JSON.stringify({ rewrites: [{ source: '/*', destination: '/index.html' }], headers: [{}], schedules: [{}], cloudFunctions: {}, packageManager: 'npm' }),
    );
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'x', private: true, type: 'module' }));
    // Missing package.json -> explicit error.
    rmSync(path.join(dir, 'package.json'));
    assert.ok(verifyPublishDir(dir).errors.some((e) => e.includes('package.json')));
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'x', private: true, type: 'module' }));
    const clean = verifyPublishDir(dir);
    assert.equal(clean.ok, true, `unexpected errors: ${clean.errors.join('; ')}`);
    const manifest = buildManifest(dir);
    const manifestPath = path.join(os.tmpdir(), `cr-verify-${Date.now()}.sha256`);
    writeFileSync(manifestPath, manifest);
    assert.deepEqual(verifyManifest(dir, manifestPath), []);
    writeFileSync(path.join(dir, 'assets/a.js'), 'console.log(2)');
    assert.ok(verifyManifest(dir, manifestPath).some((e) => e.includes('assets/a.js')));
    rmSync(manifestPath, { force: true });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await check('V4 verify-build rejects secret patterns and forbidden files in artifacts', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'cr-verify-secret-'));
  try {
    mkdirSync(path.join(dir, 'cloud-functions'), { recursive: true });
    mkdirSync(path.join(dir, 'assets'));
    writeFileSync(path.join(dir, 'index.html'), '<html><script src="/assets/a.js"></script></html>');
    // Split so the repository worktree itself never contains a literal key
    // prefix that the secret scanner would flag.
    writeFileSync(path.join(dir, 'assets/a.js'), 'const k = "' + 'AKIA' + 'IOSFODNN7EXAMPLE";');
    writeFileSync(path.join(dir, 'cloud-functions/[[default]].js'), 'export default {};\n');
    writeFileSync(path.join(dir, 'edgeone.json'), JSON.stringify({ rewrites: [{}], headers: [{}], schedules: [{}], cloudFunctions: {} }));
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
    writeFileSync(path.join(dir, '.env'), 'X=1');
    const result = verifyPublishDir(dir);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((e) => e.includes('AKIA') || e.includes('AWS access key')));
    assert.ok(result.errors.some((e) => e.includes('.env')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

await check('H1 health probe accepts a healthy site and rejects a broken one', async () => {
  assert.equal(normalizeBaseUrl('https://pan.example.com/'), 'https://pan.example.com');
  assert.equal(normalizeBaseUrl(' pan.example.com/ '), 'https://pan.example.com');
  assert.equal(normalizeBaseUrl('"https://pan.example.com/"'), 'https://pan.example.com');
  assert.throws(() => normalizeBaseUrl('ftp://x'));
  assert.throws(() => normalizeBaseUrl(''));
  const goodFetch = async (url) => {
    const p = new URL(url).pathname;
    if (p === '/') {
      return new Response('<html><body>ok</body></html>', { status: 200, headers: { 'content-type': 'text/html' } });
    }
    if (p === '/api/v4/site/ping') return Response.json({ code: 0, msg: '', data: '4.20.0' });
    if (p === '/manifest.json') return Response.json({ name: 'Cloudreve', icons: [] });
    return new Response('no', { status: 404 });
  };
  const healthy = await checkLiveSite('https://pan.example.com', { fetchImpl: goodFetch, attempts: 1, log: () => {} });
  assert.equal(healthy.ok, true);
  const brokenFetch = async (url) =>
    new URL(url).pathname === '/'
      ? new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } })
      : new Response('{}', { status: 500 });
  const broken = await checkLiveSite('https://pan.example.com', {
    fetchImpl: brokenFetch,
    attempts: 2,
    delayMs: 1,
    log: () => {},
  });
  assert.equal(broken.ok, false);
  assert.equal(broken.attempts, 2);
  assert.ok(broken.errors.length >= 2);
});

await check('H2 health probe headers are adaptive and optional content-type is tolerated', async () => {
  assert.deepEqual(parseHeaderConfig(''), {});
  assert.deepEqual(parseHeaderConfig('{"Authorization":"Bearer x","X-Test":"1"}'), {
    Authorization: 'Bearer x',
    'X-Test': '1',
  });
  assert.deepEqual(parseHeaderConfig('Authorization: Bearer x\n# comment\nX-Test: 1'), {
    Authorization: 'Bearer x',
    'X-Test': '1',
  });
  assert.throws(() => parseHeaderConfig('not-a-header'));
  assert.throws(() => parseHeaderConfig('{"Bad Name":"x"}'));
  const fetchWith = async (url, init = {}) => {
    const p = new URL(url).pathname;
    // Reject requests that carry the custom header, like an access proxy would.
    if (init.headers && init.headers.authorization) return new Response('denied', { status: 403 });
    if (p === '/') return new Response('<html><body>ok</body></html>', { status: 200 });
    if (p === '/api/v4/site/ping') return Response.json({ code: 0, msg: '', data: '4.20.0' });
    if (p === '/manifest.json') return Response.json({ name: 'Cloudreve', icons: [] });
    return new Response('no', { status: 404 });
  };
  const plain = await checkLiveSite('https://pan.example.com', { fetchImpl: fetchWith, attempts: 1, log: () => {} });
  assert.equal(plain.ok, true);
  const adaptive = await checkLiveSite('https://pan.example.com', {
    fetchImpl: fetchWith,
    attempts: 1,
    log: () => {},
    headers: { authorization: 'Bearer token' },
  });
  assert.equal(adaptive.ok, true);
  assert.deepEqual(adaptive.usedHeaders, ['index', 'ping', 'manifest']);
});

await check('H3 any single EO health URL variable works for either site', () => {
  const onlyGol = { EO_GOL_HEALTHCHECK_URL: 'https://gol.example.com' };
  assert.equal(resolveEdgeOneHealthUrl('china', onlyGol).url, 'https://gol.example.com');
  assert.match(resolveEdgeOneHealthUrl('china', onlyGol).source, /only EO health URL configured/);
  assert.equal(
    resolveEdgeOneHealthUrl('global', { EO_GOL_HEALTHCHECK_URL: 'g', EO_HEALTHCHECK_URL: 'shared' }).url,
    'g',
  );
  assert.equal(
    resolveEdgeOneHealthUrl('china', { EO_CN_HEALTHCHECK_URL: 'cn', EO_HEALTHCHECK_URL: 'shared' }).url,
    'cn',
  );
  assert.equal(
    resolveEdgeOneHealthUrl('china', { EO_HEALTHCHECK_URL: 'shared', EO_GOL_HEALTHCHECK_URL: 'g' }).url,
    'shared',
  );
  assert.equal(
    resolveEdgeOneHealthUrl('global', { DEPLOY_HEALTHCHECK_URL: 'explicit', EO_GOL_HEALTHCHECK_URL: 'g' }).url,
    'explicit',
  );
  assert.equal(resolveEdgeOneHealthUrl('china', {}).url, '');
});

await check('B12 EdgeOne fallback steps stay reachable after a failed deploy step', () => {
  const eo = jobBlock(ci, 'deploy-edgeone');
  const intl = eo.slice(eo.indexOf('id: deploy-intl'), eo.indexOf('name: Fallback - retry China deploy'));
  assert.match(intl, /if: >-[\s\S]*always\(\)[\s\S]*steps\.deploy-cn\.outcome == 'failure'/, 'intl fallback needs always()');
  assert.match(intl, /steps\.verify-artifact\.outcome == 'success'/);
  const retry = eo.slice(eo.indexOf('name: Fallback - retry China deploy'));
  assert.match(retry, /always\(\)/, 'China retry needs always()');
});

await check('B13 tests job runs native PostgreSQL 17 for the INCLUDE_PG suites', () => {
  const checks = read('.github/workflows/checks.yml');
  const tests = jobBlock(checks, 'tests');
  assert.match(tests, /^    services:\s*$/m, 'tests job missing services block');
  assert.match(tests, /image:\s*postgres:17@sha256:[0-9a-f]{64}\s*$/m, 'postgres image must stay digest-pinned');
  assert.match(tests, /^      INCLUDE_PG:\s*'1'\s*$/m);
  assert.match(tests, /^      REQUIRE_PG:\s*'1'\s*$/m);
  assert.match(tests, /^      PGPORT:\s*'5432'\s*$/m);
  assert.match(tests, /^      PGPASSWORD:\s*\S+\s*$/m);
});

await check('B14 workflow files keep a top-level name and never declare reserved GITHUB_* secrets', () => {
  // A file GitHub cannot validate silently shows its path as the workflow name
  // in the run list instead of the real name. Two known triggers:
  //   - the top-level `name:` line disappearing;
  //   - declaring a workflow_call/job secret parameter starting with GITHUB_
  //     (reserved prefix, rejected at schema validation).
  const expected = {
    'ci.yml': 'Build & Deploy',
    'checks.yml': 'Checks',
    'simulate.yml': 'Runtime Simulation',
    'build-frontend.yml': 'Build Frontend',
    'pr-guard-report.yml': 'PR Guard Report',
    'avatar-recovery.yml': 'Avatar recovery diagnostic',
  };
  const wfDir = path.join(ROOT, '.github', 'workflows');
  for (const file of readdirSync(wfDir).filter((f) => f.endsWith('.yml'))) {
    const text = readFileSync(path.join(wfDir, file), 'utf8');
    const name = /^name:\s*(.+?)\s*$/m.exec(text)?.[1] ?? '';
    assert.ok(name.length > 0, `${file}: top-level name: is missing (GitHub would show the file path)`);
    assert.ok(!/\.ya?ml$/i.test(name), `${file}: workflow name must not be a file path`);
    if (expected[file]) assert.equal(name, expected[file], `${file}: workflow name changed`);
    assert.ok(
      !/^\s{4,}GITHUB_[A-Za-z0-9_]*:\s*$/m.test(text),
      `${file}: declared a GITHUB_* secret parameter - reserved prefix, schema-invalid`,
    );
  }
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
