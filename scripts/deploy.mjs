#!/usr/bin/env node
/**
 * One-command Cloudflare Workers deploy (CI friendly).
 *
 * Steps:
 *   1. Assemble KV bindings from KV_COUNT (scripts/setup-kv.mjs; > 5 aborts).
 *      Create missing namespaces and write their real IDs back to wrangler.toml.
 *   2. Ensure the R2 bucket exists; if it cannot be created, deploy without the
 *      R2 binding (R2 is optional).
 *   3. Prepare the official frontend (fetch or source-build when missing).
 *   4. Snapshot the currently deployed Worker version, then `wrangler deploy`.
 *      SITE_URL / FRONTEND_URL from the environment override the empty defaults
 *      through --var.
 *   5. Write DATABASE_URL (and backups DATABASE_URL_2..5) as Worker secrets.
 *   6. Purge KV caches after the new version is live.
 *   7. Run a read-only health check (DEPLOY_HEALTHCHECK_URL). If it fails and a
 *      previous version was recorded, roll the Worker back automatically.
 *
 * Auth: Cloudflare Workers Builds injects an API token; locally run
 * `npx wrangler login` first. Every failing step prints the real error and
 * exits non-zero.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { decideR2Binding, stripR2Binding, addR2Binding, R2_BUCKET as BIND_BUCKET } from './lib/r2-binding.mjs';
import { checkLiveSite, parseHeaderConfig } from './lib/health-check.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOML_PATH = path.join(ROOT, 'wrangler.toml');
const WORKER_NAME = 'cloudreve-worker';
const R2_BUCKET = 'cloudreve-worker';
const WRANGLER_ENTRY = path.join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const SKIP_HEALTH = process.argv.includes('--no-health-check');

/** Best-effort GitHub step summary writer. */
function writeSummary(...lines) {
  const target = process.env.GITHUB_STEP_SUMMARY;
  if (!target) return;
  try {
    appendFileSync(target, `${lines.join('\n')}\n`);
  } catch {
    /* summary is informational only */
  }
}

/** Prefix used by setup-kv.mjs for placeholder IDs still awaiting provisioning. */
const KV_PLACEHOLDER_MARK = 'REPLACE_WITH_YOUR_KV';

function run(cmd, args, { input, cwd, shell = false } = {}) {
  const r = spawnSync(cmd, args, {
    cwd: cwd || ROOT,
    encoding: 'utf8',
    input,
    shell,
  });
  return {
    code: r.status ?? 1,
    stdout: r.stdout || '',
    stderr: r.stderr || '',
    all: `${r.stdout || ''}${r.stderr || ''}`,
  };
}

function runOrDie(cmd, args, label, opts) {
  const r = run(cmd, args, opts);
  if (r.code !== 0) {
    console.error(`\nFAILED: ${label} (exit ${r.code}):\n${r.all}`);
    process.exit(r.code);
  }
  return r;
}

/** Prefer the pinned local wrangler from the lockfile over a floating npx fetch. */
function wrangler(args, opts = {}) {
  if (existsSync(WRANGLER_ENTRY)) {
    return run(process.execPath, [WRANGLER_ENTRY, ...args], opts);
  }
  const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  return run(npx, ['--yes', 'wrangler', ...args], { ...opts, shell: process.platform === 'win32' });
}

function wranglerOrDie(args, label, opts) {
  const r = wrangler(args, opts);
  if (r.code !== 0) {
    console.error(`\nFAILED: ${label} (exit ${r.code}):\n${r.all}`);
    process.exit(r.code);
  }
  return r;
}

/**
 * Extract the first JSON payload from wrangler stdout. Wrangler may print
 * `[wrangler warn]` banners before the payload, so try every line-start `[`
 * and `{`.
 */
function extractJsonPayload(text) {
  for (const marker of ['[', '{']) {
    const closer = marker === '[' ? ']' : '}';
    const re = marker === '[' ? /^\[/gm : /^\{/gm;
    for (const m of text.matchAll(re)) {
      const start = m.index;
      const end = text.lastIndexOf(closer);
      if (end <= start) continue;
      try {
        const parsed = JSON.parse(text.slice(start, end + 1));
        if (parsed && typeof parsed === 'object') return parsed;
      } catch {
        /* try the next candidate */
      }
    }
  }
  return null;
}

function extractJsonArray(text) {
  const parsed = extractJsonPayload(text);
  if (Array.isArray(parsed)) return parsed;
  if (Array.isArray(parsed?.result)) return parsed.result;
  return null;
}

/** Extract the active version_id from `wrangler deployments list --json`. */
export function previousVersionFromDeployments(text) {
  const data = extractJsonPayload(text);
  const list = Array.isArray(data)
    ? data
    : Array.isArray(data?.deployments)
      ? data.deployments
      : Array.isArray(data?.result)
        ? data.result
        : [];
  for (const dep of list) {
    const versions = Array.isArray(dep?.versions) ? dep.versions : [];
    const active = versions.find((v) => Number(v?.percentage) > 0) ?? versions[0];
    if (active?.version_id) return String(active.version_id);
  }
  return null;
}

function snapshotPreviousVersion() {
  const listed = wrangler(['deployments', 'list', '--name', WORKER_NAME, '--json']);
  if (listed.code !== 0) {
    console.log('  could not list previous deployments - rollback will be unavailable this run');
    return null;
  }
  return previousVersionFromDeployments(listed.stdout || listed.all);
}

console.log('[1/7] checking KV namespaces...');

// Assemble bindings from KV_COUNT first (> 5 aborts inside setup-kv.mjs).
runOrDie(
  process.execPath,
  [path.join(ROOT, 'scripts', 'setup-kv.mjs')],
  'assemble KV bindings (setup-kv.mjs)',
);

let toml = readFileSync(TOML_PATH, 'utf8');

/**
 * Find every KV binding that still carries a placeholder ID:
 * `binding = "KV"` / `KV_1` / `KV_2` ...
 */
function kvBindingsIn(text) {
  const out = [];
  const re = /\[\[kv_namespaces\]\]\r?\nbinding = "(KV(?:_\d+)?)"\r?\nid = "([^"]*)"\r?\npreview_id = "([^"]*)"/g;
  for (const m of text.matchAll(re)) {
    out.push({ binding: m[1], id: m[2], previewId: m[3] });
  }
  return out;
}

const bindingsNeedingWork = kvBindingsIn(toml).filter(
  (b) => b.id.includes(KV_PLACEHOLDER_MARK) || b.previewId.includes(KV_PLACEHOLDER_MARK),
);

if (bindingsNeedingWork.length === 0) {
  console.log('  wrangler.toml already has real KV IDs - skipping provisioning.');
} else {
  console.log(`  pending provisioning: ${bindingsNeedingWork.length} (${bindingsNeedingWork.map((b) => b.binding).join(', ')})`);

  // List all namespaces once instead of one CLI call per binding.
  const list = wrangler(['kv', 'namespace', 'list']);
  const existing = list.code === 0 ? extractJsonArray(list.stdout) : null;
  const allNs = Array.isArray(existing) ? existing : [];

  /** Match by title: prefer `<worker>-<binding>`, also accept legacy titles. */
  const findByTitle = (binding) =>
    allNs.find(
      (n) =>
        typeof n?.title === 'string' &&
        (n.title === `${WORKER_NAME}-${binding}` ||
          n.title === binding ||
          n.title === `${WORKER_NAME}-KV-${binding.replace(/^KV_?/, '')}`),
    );

  for (const b of bindingsNeedingWork) {
    let nsId = findByTitle(b.binding)?.id ?? null;

    if (!nsId) {
      console.log(`  ${WORKER_NAME}-${b.binding} not found - creating...`);
      const created = wrangler(['kv', 'namespace', 'create', b.binding]);
      if (created.code === 0) {
        const m = created.all.match(/id\s*=\s*"([0-9a-f]{32})"/i);
        if (!m) {
          console.error(`\nFAILED: cannot parse ID for ${b.binding} from wrangler output:\n${created.all}`);
          process.exit(1);
        }
        nsId = m[1];
      } else if (/already exists|10013/i.test(created.all)) {
        // Name collision: list again and reuse the existing namespace.
        const relist = wrangler(['kv', 'namespace', 'list']);
        const arr = relist.code === 0 ? extractJsonArray(relist.stdout) : null;
        const hit = Array.isArray(arr)
          ? arr.find(
              (n) =>
                typeof n?.title === 'string' &&
                (n.title === `${WORKER_NAME}-${b.binding}` ||
                  n.title === b.binding ||
                  n.title === `${WORKER_NAME}-KV-${b.binding.replace(/^KV_?/, '')}`),
            )
          : null;
        if (!hit?.id) {
          console.error(`\nFAILED: ${b.binding} exists but is missing from the list:\n${created.all}`);
          process.exit(created.code || 1);
        }
        console.log(`  namespace with the same name exists (${hit.id}) - reusing.`);
        nsId = hit.id;
      } else {
        console.error(`\nFAILED: could not create KV namespace ${b.binding} (exit ${created.code}):\n${created.all}`);
        process.exit(created.code || 1);
      }
    } else {
      console.log(`  ${b.binding} already exists (${nsId}) - reusing.`);
    }

    // Replace only this binding's id / preview_id (matched by binding name).
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    toml = toml.replace(
      new RegExp(
        `(\\[\\[kv_namespaces\\]\\]\\r?\\nbinding = "${esc(b.binding)}"\\r?\\nid = ")[^"]*("\\r?\\npreview_id = ")[^"]*(")`,
      ),
      `$1${nsId}$2${nsId}$3`,
    );
  }

  writeFileSync(TOML_PATH, toml);
  console.log('  backfilled KV IDs into wrangler.toml.');
}

console.log('[2/7] checking R2 (optional, unbound by default)...');
{
  // R2 is one of several storage backends and is NOT required. Accounts
  // without R2 fail `wrangler deploy` with code 10085 if the bucket does not
  // exist, so the binding must only be present when the bucket is usable.
  //
  //   R2_BIND=1 -> require R2: ensure the bucket exists and keep/add binding
  //   R2_BIND=0 -> never bind R2: strip the binding
  //   unset     -> auto: bind only if the bucket exists or can be created
  const mode = (process.env.R2_BIND ?? '').trim();
  let toml = readFileSync(TOML_PATH, 'utf8');

  // A successful list is authoritative. Only create when the bucket is missing.
  let bucketExists = false;
  let createSucceeded = false;
  let createOutput = '';
  if (mode !== '0') {
    const list = wrangler(['r2', 'bucket', 'list']);
    if (list.code === 0) {
      const arr = extractJsonArray(list.stdout);
      bucketExists = Array.isArray(arr) && arr.some((b) => b?.name === R2_BUCKET);
    }
    if (bucketExists) {
      console.log(`  ${R2_BUCKET} already exists.`);
    } else {
      const created = wrangler(['r2', 'bucket', 'create', R2_BUCKET]);
      createSucceeded = created.code === 0;
      createOutput = created.all;
      if (createSucceeded || /already exists|10041/i.test(created.all)) {
        console.log(`  ${R2_BUCKET} ready.`);
      } else {
        console.error(`  WARN: R2 bucket unavailable (exit ${created.code}) - deploying without R2.`);
        console.error(`    details: ${created.all.trim().split('\n').filter((l) => l.trim()).slice(-2).join(' | ')}`);
      }
    }
  }

  const decision = decideR2Binding({ mode, bucketExists, createSucceeded, createOutput });
  if (decision.error) throw new Error(decision.error);

  const next = decision.bind ? addR2Binding(toml, BIND_BUCKET) : stripR2Binding(toml);
  if (next !== toml) {
    writeFileSync(TOML_PATH, next);
    console.log(
      decision.bind
        ? '  wrote R2 binding into wrangler.toml.'
        : '  removed [[r2_buckets]] - this deploy has no usable R2 bucket.',
    );
  }
  if (mode === '0') {
    console.log('  R2 disabled by R2_BIND=0 (use any S3-compatible endpoint instead).');
  } else if (!decision.bind) {
    console.log('  R2 not usable on this account - continuing without the binding.');
  }
}

console.log('[3/7] preparing frontend (frontend/ - falls back to a source build when missing)...');
runOrDie(process.execPath, [path.join(ROOT, 'scripts', 'fetch-frontend.mjs')], 'prepare official frontend');

const previousVersion = snapshotPreviousVersion();
if (previousVersion) console.log(`  previous Worker version: ${previousVersion}`);

console.log('[4/7] publishing Worker...');
{
  // `--minify`: a Worker cold start downloads and parses the whole script, so
  // size is the dominant cost. Measured on wrangler 4.173: index.js went from
  // 1.96 MB / gzip 512 KB to 1.04 MB / gzip 333 KB, which also moves the
  // headroom under the 3 MB free-plan single-script limit from 1 MB to 2 MB.
  // The EdgeOne / ESA build scripts already minify; this just aligns Cloudflare.
  // Do NOT move this into wrangler.toml as `[build] minify`: v4 dropped the
  // field, so it warns "Unexpected fields found in build field" and ignores it.
  const args = ['deploy', '--minify'];
  for (const key of ['SITE_URL', 'FRONTEND_URL']) {
    const v = process.env[key];
    // wrangler --var overrides [vars] in toml; pass only when CI really sets it.
    if (v && v.trim()) args.push('--var', `${key}:${v.trim()}`);
  }
  const deployed = wranglerOrDie(args, 'wrangler deploy');
  console.log(deployed.stdout.trimEnd());
}

{
  // Primary connection string plus optional backups.
  const secrets = [
    'DATABASE_URL',
    'DATABASE_URL_2',
    'DATABASE_URL_3',
    'DATABASE_URL_4',
    'DATABASE_URL_5',
  ].filter((k) => process.env[k]?.trim());

  if (secrets.length === 0) {
    console.log('[5/7] skipping secrets (DATABASE_URL not present in the CI environment).');
    console.log('  Add DATABASE_URL in the Cloudflare dashboard: Worker -> Settings -> Variables and Secrets.');
  } else {
    console.log(`[5/7] writing ${secrets.length} database secret(s)...`);
    for (const key of secrets) {
      // `secret put` reads the value from stdin in non-interactive mode.
      // Failure does not abort: the secret may already exist on the dashboard.
      const r = wrangler(['secret', 'put', key], {
        input: `${process.env[key]}\n`,
      });
      console.log(
        r.code === 0
          ? `  ${key} written.`
          : `  WARN: failed to write ${key} (ignored when already configured on the dashboard):\n${r.all}`,
      );
    }
    if (secrets.length > 1) {
      console.log(`  configured ${secrets.length - 1} backup database(s).`);
    }
  }
}

/**
 * KV cache purge: must run only AFTER the new Worker deployed. Purging before
 * a failed deploy leaves an empty cache with old code. Purging after simply
 * drops at most one round of stale cache entries if it fails.
 */
console.log('[6/7] purging stale KV caches...');
if (process.env.KV_PURGE_AFTER_DEPLOY !== '0') {
  const r = run(process.execPath, [path.join(ROOT, 'scripts', 'kv-purge-refill.mjs')]);
  console.log(r.all.trimEnd());
  if (r.code !== 0) {
    console.log('  (cache purge failed after deploy - at worst one stale round)');
  }
}

console.log('[7/7] verifying live deployment...');
if (SKIP_HEALTH || !process.env.DEPLOY_HEALTHCHECK_URL?.trim()) {
  const why = SKIP_HEALTH ? '--no-health-check' : 'DEPLOY_HEALTHCHECK_URL not set';
  console.log(`  health check skipped (${why})`);
  if (!SKIP_HEALTH) {
    console.log('::warning::DEPLOY_HEALTHCHECK_URL is not configured - post-deploy health check and automatic rollback are disabled');
    console.log('::warning::set the repository Variable DEPLOY_HEALTHCHECK_URL to the public site URL to enable them');
    writeSummary(
      '## Cloudflare health check skipped',
      '',
      '`DEPLOY_HEALTHCHECK_URL` is not configured. The Worker was deployed but not probed,',
      'so a broken release would not be rolled back automatically.',
      'Set the repository Variable `DEPLOY_HEALTHCHECK_URL` to the public site URL to enable the probe.',
    );
  }
} else {
  let headers;
  try {
    headers = parseHeaderConfig(process.env.DEPLOY_HEALTHCHECK_HEADERS || process.env.HEALTHCHECK_HEADERS || '');
  } catch (e) {
    console.error(`FAILED: invalid health-check header config: ${e?.message || e}`);
    process.exit(1);
  }
  let health;
  try {
    health = await checkLiveSite(process.env.DEPLOY_HEALTHCHECK_URL, { attempts: 6, delayMs: 5000, headers });
  } catch (e) {
    health = { ok: false, attempts: 0, errors: [e?.message || String(e)] };
  }
  if (!health.ok) {
    console.error(`health check failed after ${health.attempts} attempts: ${(health.errors || []).join('; ')}`);
    if (previousVersion) {
      console.error(`rolling back Worker to ${previousVersion}...`);
      const rolled = wrangler([
        'rollback',
        previousVersion,
        '--name',
        WORKER_NAME,
        '--yes',
        '--message',
        'automatic rollback: post-deploy health check failed',
      ]);
      if (rolled.code === 0) {
        console.error('rollback completed - production is back on the previous version');
      } else {
        console.error(`FAILED: automatic rollback failed:\n${rolled.all}`);
      }
    } else {
      console.error('no previous version recorded - manual intervention required');
    }
    process.exit(1);
  }
}

console.log('\ndeploy finished.');
