#!/usr/bin/env node
/**
 * Deploy the prebuilt vercel-publish/ directory to Vercel.
 *
 * Uses the pinned Vercel CLI with `--prebuilt --prod` (Build Output API v3)
 * so Vercel never runs a second build, plus the REST API to resolve the
 * project, sync explicitly provided runtime environment variables, and find
 * the previous production deployment for automatic rollback.
 *
 * Required GitHub Secret:
 *   VERCEL_TOKEN            Vercel access token (project or account scope)
 * Optional Secrets / Variables:
 *   VERCEL_PROJECT_ID       project ID (or infer from VERCEL_PROJECT_NAME)
 *   VERCEL_PROJECT_NAME     project name, default "cloudreve-worker"
 *   VERCEL_TEAM_ID          team/scope ID when the project belongs to a team
 *   VERCEL_HEALTHCHECK_URL  post-deploy read-only probe URL
 *   VERCEL_HEALTHCHECK_HEADERS  optional extra probe headers
 *   VERCEL_SKIP_ENV_SYNC=1  do not sync env vars from GitHub Secrets
 *
 * Business env vars are optional here: configure them directly in the Vercel
 * dashboard (same standard names as Cloudflare: DATABASE_URL, JWT_SECRET,
 * SITE_URL, ...) and nothing is overwritten; or set VERCEL_*-prefixed GitHub
 * Secrets for easy filtering, which are mapped to those exact standard names
 * inside the Vercel project (never with a VERCEL_ prefix at runtime). The
 * prefix only separates platforms in GitHub Actions; it is not a runtime name.
 * All output is English; secrets are never printed.
 *
 * Usage: node scripts/deploy-vercel.mjs [--no-health-check]
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkLiveSite, normalizeBaseUrl, parseHeaderConfig } from './lib/health-check.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLISH_DIR = path.join(ROOT, 'vercel-publish');
const API = 'https://api.vercel.com';
const VERCEL_CLI_VERSION = '69.11.1'; // pinned; no floating npx@latest
// Vercel project names are lowercase-only; normalize so "Cloudreve-Worker"
// (the GitHub repo name) still resolves to the Vercel project.
const PROJECT_NAME = (process.env.VERCEL_PROJECT_NAME || 'cloudreve-worker').trim().toLowerCase();
const TEAM_ID = (process.env.VERCEL_TEAM_ID || '').trim();
const TOKEN = (process.env.VERCEL_TOKEN || '').trim();
const SKIP_HEALTH = process.argv.includes('--no-health-check');
const SUMMARY = process.env.GITHUB_STEP_SUMMARY || '';
// GitHub-side name -> Vercel project env name. The VERCEL_ prefix keeps the
// Vercel database independent from Cloudflare / EdgeOne (no shared DATABASE_URL).
const SYNC_MAP = [
  ['VERCEL_DATABASE_URL', 'DATABASE_URL'],
  ['VERCEL_DATABASE_URL_2', 'DATABASE_URL_2'],
  ['VERCEL_DATABASE_URL_3', 'DATABASE_URL_3'],
  ['VERCEL_DATABASE_URL_4', 'DATABASE_URL_4'],
  ['VERCEL_DATABASE_URL_5', 'DATABASE_URL_5'],
  ['VERCEL_DB_FAILOVER', 'DB_FAILOVER'],
  ['VERCEL_DB_PROVIDER', 'DB_PROVIDER'],
  ['VERCEL_AUDIT_DB', 'AUDIT_DB'],
  ['VERCEL_METADATA_DB', 'METADATA_DB'],
  ['VERCEL_DB_SYNC_SKIP', 'DB_SYNC_SKIP'],
  ['VERCEL_JWT_SECRET', 'JWT_SECRET'],
  ['VERCEL_SITE_URL', 'SITE_URL'],
  ['VERCEL_RESEND_API_KEY', 'RESEND_API_KEY'],
  ['VERCEL_RESEND_FROM', 'RESEND_FROM'],
  ['VERCEL_OPEN_VIP', 'OPEN_VIP'],
];

function summary(...lines) {
  console.log(lines.join('\n'));
  if (SUMMARY) {
    try {
      appendFileSync(SUMMARY, `${lines.join('\n')}\n`);
    } catch {
      // summary is best-effort
    }
  }
}

function withTeam(url) {
  if (!TEAM_ID) return url;
  const u = new URL(url);
  u.searchParams.set('teamId', TEAM_ID);
  return u.toString();
}

async function api(method, route, body) {
  const res = await fetch(withTeam(`${API}${route}`), {
    method,
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      Accept: 'application/json',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // handled below
  }
  if (!res.ok) {
    const reason = data?.error?.message || text.slice(0, 300) || `HTTP ${res.status}`;
    throw new Error(`Vercel API ${method} ${route} failed: ${reason}`);
  }
  return data;
}

function cli(args, { allowFailure = false } = {}) {
  const r = spawnSync('npx', ['--yes', `vercel@${VERCEL_CLI_VERSION}`, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env: {
      ...process.env,
      VERCEL_TOKEN: TOKEN,
      CI: '1',
    },
  });
  if (r.status !== 0 && !allowFailure) {
    const err = (r.stderr || r.stdout || '').trim().split('\n').slice(-12).join('\n');
    throw new Error(`vercel ${args[0]} failed (exit ${r.status ?? 1}): ${err}`);
  }
  return { status: r.status ?? 1, stdout: r.stdout || '', stderr: r.stderr || '' };
}

async function resolveProject() {
  const id = (process.env.VERCEL_PROJECT_ID || '').trim();
  if (id) return id;
  let data;
  try {
    data = await api('GET', `/v9/projects/${encodeURIComponent(PROJECT_NAME)}`);
  } catch (err) {
    if (/not found/i.test(err.message)) {
      throw new Error(
        `${err.message} No Vercel project named "${PROJECT_NAME}" is visible to this token. ` +
          'Create it in the Vercel dashboard (lowercase name, no Git integration), or set ' +
          'VERCEL_PROJECT_NAME to the real name, VERCEL_PROJECT_ID (prj_...) to skip name lookup, ' +
          'or VERCEL_TEAM_ID when the project belongs to a team.',
      );
    }
    throw err;
  }
  if (!data?.id) throw new Error(`Vercel project "${PROJECT_NAME}" not found`);
  return data.id;
}

async function syncEnv(projectId) {
  if ((process.env.VERCEL_SKIP_ENV_SYNC || '').trim() === '1') {
    console.log('> env sync skipped (VERCEL_SKIP_ENV_SYNC=1)');
    return;
  }
  const values = {};
  for (const [source, target] of SYNC_MAP) {
    const value = (process.env[source] || process.env[target] || '').trim();
    if (value) values[target] = value;
  }
  const keys = Object.keys(values);
  if (keys.length === 0) {
    console.log('> no business env vars provided - using the Vercel project configuration as-is');
    return;
  }
  const existing = await api('GET', `/v9/projects/${encodeURIComponent(projectId)}/env`);
  const byKey = new Map();
  for (const item of existing?.envs ?? []) {
    if (item?.key && Array.isArray(item.target) && item.target.includes('production')) {
      byKey.set(item.key, item);
    }
  }
  for (const key of keys) {
    const current = byKey.get(key);
    if (current) {
      await api('PATCH', `/v9/projects/${encodeURIComponent(projectId)}/env/${encodeURIComponent(current.id)}`, {
        value: values[key],
      });
      console.log(`  updated ${key} in Vercel production env`);
    } else {
      await api('POST', `/v10/projects/${encodeURIComponent(projectId)}/env`, {
        key,
        value: values[key],
        type: 'encrypted',
        target: ['production'],
      });
      console.log(`  created ${key} in Vercel production env`);
    }
  }
}

async function previousProduction(projectId, currentId) {
  const data = await api(
    'GET',
    `/v6/deployments?projectId=${encodeURIComponent(projectId)}&target=production&limit=10`,
  );
  for (const d of data?.deployments ?? []) {
    if (d?.uid && d.uid !== currentId && d.readyState === 'READY') return d.uid;
  }
  return '';
}

function parseDeployResult(stdout) {
  const text = stdout.trim();
  if (!text) throw new Error('vercel deploy produced no output');
  try {
    const json = JSON.parse(text);
    const obj = Array.isArray(json) ? json[0] : json;
    return {
      url: obj?.url || obj?.deployment?.url || '',
      id: obj?.id || obj?.deployment?.id || '',
    };
  } catch {
    // Plain URL output (older CLI formats)
    const url = text.split('\n').map((s) => s.trim()).find((s) => /^https?:\/\//.test(s)) || '';
    return { url, id: '' };
  }
}

async function main() {
  if (!TOKEN) {
    console.log('::warning::VERCEL_TOKEN not configured - skipping deploy; production stays on the previous deployment');
    summary(
      '## Vercel not deployed',
      '',
      'No VERCEL_TOKEN. This run only validated the build; the live Vercel project was NOT updated.',
    );
    return;
  }
  if (!existsSync(path.join(PUBLISH_DIR, '.vercel', 'output', 'config.json'))) {
    throw new Error(`vercel-publish/ is incomplete - run node scripts/build-vercel.mjs first`);
  }

  console.log('> [1/5] resolving Vercel project...');
  const projectId = await resolveProject();
  console.log(`  project: ${projectId}`);

  console.log('> [2/5] syncing production environment variables...');
  await syncEnv(projectId);

  console.log('> [3/5] deploying prebuilt output...');
  const deployArgs = [
    'deploy',
    '--prebuilt',
    '--prod',
    '--yes',
    '--non-interactive',
    '--archive=tgz',
    '--cwd',
    PUBLISH_DIR,
    '--json',
  ];
  if (TEAM_ID) deployArgs.push('--scope', TEAM_ID);
  deployArgs.push('--project', projectId);
  const out = cli(deployArgs);
  const deployed = parseDeployResult(out.stdout);
  // The exclusion inside previousProduction works for an empty current id too
  // (older CLI output formats carry no id), so resolve the rollback target
  // unconditionally instead of giving up whenever the parser missed the id.
  const prevId = await previousProduction(projectId, deployed.id);
  console.log(`  deployed: ${deployed.url || deployed.id || '(unknown)'}`);
  if (prevId) console.log(`  previous production deployment: ${prevId}`);

  const healthUrl = (process.env.VERCEL_HEALTHCHECK_URL || '').trim();
  if (SKIP_HEALTH || !healthUrl) {
    console.log(
      '::warning::VERCEL_HEALTHCHECK_URL not configured - post-deploy probe and automatic rollback are disabled',
    );
    summary(
      '## Vercel health check skipped',
      '',
      'No health-check URL was configured. The artifact was deployed but not probed,',
      'so a broken release would not be rolled back automatically.',
      'Set VERCEL_HEALTHCHECK_URL (Secret or Variable) to enable the probe.',
    );
    return;
  }

  console.log(`> [4/5] verifying live deployment at ${normalizeBaseUrl(healthUrl)}...`);
  let health;
  try {
    const headers = parseHeaderConfig(
      process.env.VERCEL_HEALTHCHECK_HEADERS || process.env.DEPLOY_HEALTHCHECK_HEADERS || '',
    );
    health = await checkLiveSite(healthUrl, { attempts: 6, delayMs: 5000, headers });
  } catch (e) {
    health = { ok: false, attempts: 0, errors: [e?.message || String(e)] };
  }
  if (health.ok) {
    console.log(`  health check passed on attempt ${health.attempts}/6`);
    summary(`## Vercel deploy OK\n\nHealth check passed on attempt ${health.attempts}/6.`);
    return;
  }

  console.error(`health check failed after ${health.attempts} attempts: ${(health.errors || []).join('; ')}`);
  console.log('> [5/5] rolling back production...');
  if (prevId) {
    const rollbackArgs = ['rollback', prevId, '--yes'];
    if (TEAM_ID) rollbackArgs.push('--scope', TEAM_ID);
    cli(rollbackArgs, { allowFailure: true });
    console.error(`rollback requested for ${prevId}`);
  } else {
    console.error('no previous ready production deployment recorded - manual intervention required');
  }
  summary(
    '## Vercel deploy rolled back',
    '',
    'Post-deploy health check failed; production was rolled back to the previous deployment.',
    ...(health.errors || []).slice(0, 5).map((e) => `- ${e}`),
  );
  process.exit(1);
}

await main().catch((e) => {
  console.error(`FAILED: ${e?.message || e}`);
  process.exit(1);
});
