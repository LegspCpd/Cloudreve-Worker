#!/usr/bin/env node
/**
 * Deploy to EdgeOne Makers (Pages).
 *
 * The official `npx edgeone makers deploy` CLI only accepts API Tokens issued
 * from the console; CAM SecretId/SecretKey pairs are rejected. The official
 * SDK (@edgeone/makers-sdk) accepts both credential types, so this script
 * talks to the SDK directly.
 *
 * Environment variables (pick one credential type; Token wins when both set):
 *   EDGEONE_API_TOKEN             API Token from the Makers console
 *   or
 *   EO_ID / EO_KEY                China site (edgeone.cloud.tencent.com)
 *   EO_GOL_ID / EO_GOL_KEY        International site (pages.edgeone.ai)
 *                                 ID = Tencent Cloud SecretId, KEY = SecretKey.
 *                                 One process reads one pair; run once per site.
 *                                 Legacy TENCENTCLOUD_SECRET_ID/KEY still work.
 *   EO_ZONE_ID                    Makers workspace ZoneId (auto-discovered via
 *                                 DescribeZones when omitted; legacy
 *                                 EDGEONE_MAKERS_ZONE_ID still works)
 *
 * Other variables:
 *   EDGEONE_PROJECT        project name, default cloudreve-worker-edgeone
 *   EDGEONE_ENV            environment slug, default Production
 *   EDGEONE_REGION         china | global, default global; also selects the
 *                          credential source and API endpoint
 *   EDGEONE_PUBLISH_DIR    directory to upload, default edgeone-publish
 *   DEPLOY_HEALTHCHECK_URL read-only post-deploy probe URL (optional)
 *
 * Safety: before uploading, the current production deployment is recorded. If
 * the upload fails the previous deployment stays live; if the new deployment
 * succeeds but the health probe fails, the script reverts to the recorded
 * production deployment and exits non-zero.
 *
 * Usage: node scripts/deploy-edgeone.mjs [--dry-run]
 */
import { createHash, createHmac } from 'node:crypto';
import { appendFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkLiveSite, parseHeaderConfig } from './lib/health-check.mjs';
import { describeHealthUrlChoice, resolveEdgeOneHealthUrl } from './lib/health-url.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DRY = process.argv.includes('--dry-run');

const SECRET_ID = (process.env.EO_ID ?? process.env.TENCENTCLOUD_SECRET_ID ?? '').trim();
const SECRET_KEY = (process.env.EO_KEY ?? process.env.TENCENTCLOUD_SECRET_KEY ?? '').trim();
const API_TOKEN = (process.env.EDGEONE_API_TOKEN ?? '').trim();
let ZONE_ID = (process.env.EO_ZONE_ID ?? process.env.EDGEONE_MAKERS_ZONE_ID ?? '').trim();
// `||` on purpose, not `??`: GitHub Actions turns an unset repo Variable into
// an empty string, and `'' ?? default` keeps the empty string, which then
// fails Projects.create with "name can only contain lowercase letters,
// digits and dashes".
const PROJECT_NAME = (process.env.EDGEONE_PROJECT || 'cloudreve-worker-edgeone').trim();
// Same empty-string pitfall as PROJECT_NAME above.
const ENV_SLUG = (process.env.EDGEONE_ENV || 'Production').trim();
const REGION = (process.env.EDGEONE_REGION || 'global').trim();
const PUBLISH_DIR = path.resolve(ROOT, process.env.EDGEONE_PUBLISH_DIR || 'edgeone-publish');
// Resolved per region from EO_CN_/EO_GOL_/EO_HEALTHCHECK_URL; any single one
// configured is enough (see scripts/lib/health-url.mjs).
const HEALTH = resolveEdgeOneHealthUrl(REGION, process.env);
const HEALTH_HEADERS_RAW = process.env.EO_HEALTHCHECK_HEADERS || process.env.DEPLOY_HEALTHCHECK_HEADERS || '';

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

function die(msg) {
  console.error(`FAILED: ${msg}`);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Tencent Cloud API 3.0 signature (TC3-HMAC-SHA256)
//
// Only used to look up the ZoneId: Makers workspace IDs are not exposed
// elsewhere, and DescribeZones returns them filtered by zone-type=pages.
// ---------------------------------------------------------------------------

// The international site uses the .intl API host. Using the wrong host for
// ZoneId lookup looks like an auth failure but is only a wrong-region error.
const TEO_HOST = REGION === 'china' ? 'teo.tencentcloudapi.com' : 'teo.intl.tencentcloudapi.com';
const TEO_SERVICE = 'teo';
const TEO_VERSION = '2022-09-01';
const TEO_CONTENT_TYPE = 'application/json; charset=utf-8';

const sha256hex = (s) => createHash('sha256').update(s, 'utf8').digest('hex');
const hmac = (key, s) => createHmac('sha256', key).update(s, 'utf8').digest();

async function teoCall(action, payload) {
  const body = JSON.stringify(payload);
  const now = Math.floor(Date.now() / 1000);
  const date = new Date(now * 1000).toISOString().slice(0, 10);
  const signedHeaders = 'content-type;host;x-tc-action';
  const canonicalHeaders =
    `content-type:${TEO_CONTENT_TYPE}\n` + `host:${TEO_HOST}\n` + `x-tc-action:${action.toLowerCase()}\n`;
  const canonicalRequest = [
    'POST',
    '/',
    '',
    canonicalHeaders,
    signedHeaders,
    sha256hex(body),
  ].join('\n');
  const scope = `${date}/${TEO_SERVICE}/tc3_request`;
  const stringToSign = ['TC3-HMAC-SHA256', String(now), scope, sha256hex(canonicalRequest)].join('\n');
  const kDate = hmac(`TC3${SECRET_KEY}`, date);
  const kService = hmac(kDate, TEO_SERVICE);
  const kSigning = hmac(kService, 'tc3_request');
  const signature = createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

  const res = await fetch(`https://${TEO_HOST}`, {
    method: 'POST',
    headers: {
      Authorization:
        `TC3-HMAC-SHA256 Credential=${SECRET_ID}/${scope}, ` +
        `SignedHeaders=${signedHeaders}, Signature=${signature}`,
      'Content-Type': TEO_CONTENT_TYPE,
      Host: TEO_HOST,
      'X-TC-Action': action,
      'X-TC-Version': TEO_VERSION,
      'X-TC-Timestamp': String(now),
    },
    body,
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    die(`${action} returned non-JSON (HTTP ${res.status}): ${text.slice(0, 300)}`);
  }
  const err = json?.Response?.Error;
  if (err) die(`${action} failed: ${err.Code} ${err.Message}`);
  if (!res.ok) die(`${action} failed: HTTP ${res.status} ${text.slice(0, 300)}`);
  return json.Response;
}

async function discoverZoneId() {
  const resp = await teoCall('DescribeZones', {
    Offset: 0,
    Limit: 100,
    Filters: [{ Name: 'zone-type', Values: ['pages'] }],
  });
  const zones = resp?.Zones ?? [];
  if (zones.length === 0) {
    die(
      'DescribeZones returned no pages-type Makers workspace.\n' +
        '  Enable EdgeOne Pages for this account first, or set EO_ZONE_ID manually.',
    );
  }
  if (zones.length > 1) {
    console.log(
      `  found ${zones.length} Makers workspaces: ` +
        zones.map((z) => `${z.ZoneName ?? '(unnamed)'}=${z.ZoneId}`).join(', '),
    );
    console.log(`  using the first one: ${zones[0].ZoneId} (set EO_ZONE_ID to override)`);
  }
  return zones[0].ZoneId;
}

// ---------------------------------------------------------------------------

/**
 * Resolve the requested slug/name to a real environment slug in the project.
 * Matching order: exact -> case-insensitive -> environment name. If nothing
 * matches, fail and list the available environments instead of letting the
 * platform silently create an empty one.
 */
async function resolveEnvSlug(makers, projectId, want) {
  const list = await makers.projects.DescribeEnvironments({ projectId }).catch(() => null);
  const envs = (list?.environments ?? []).filter((e) => e.slug);
  if (envs.length === 0) {
    console.log(`  no environments recorded yet (first deploy of a new project) - creating ${want}`);
    return want;
  }
  const exact = envs.find((e) => e.slug === want);
  const loose = exact ?? envs.find((e) => e.slug.toLowerCase() === want.toLowerCase());
  const byName = loose ?? envs.find((e) => (e.name ?? '').toLowerCase() === want.toLowerCase());
  if (byName) {
    if (byName.slug !== want) console.log(`  environment ${want} -> actual slug ${byName.slug}`);
    return byName.slug;
  }
  const detail = envs
    .map((e) => `  - ${e.slug}${e.name ? ` (${e.name})` : ''}${(e.customDomains ?? []).length ? ` domains: ${e.customDomains.join(', ')}` : ''}`)
    .join('\n');
  die(
    `project ${PROJECT_NAME} has no environment "${want}". Available environments:\n${detail}\n` +
      '  Check EDGEONE_ENV (repository Variable) or create the environment in the console first.',
  );
}

/** Record the deployment currently serving production, if any. */
async function previousProdDeployment(makers, projectId) {
  try {
    const page = await makers.deployments.list({
      projectId,
      page: 0,
      pageSize: 20,
      order: { field: 'createdOn', direction: 'desc' },
    });
    const items = page?.items ?? [];
    const prod = items.find(
      (d) =>
        d.usedInProd === true &&
        String(d.status ?? '').toLowerCase() === 'success' &&
        typeof d.deploymentId === 'string',
    );
    return prod?.deploymentId ?? null;
  } catch (e) {
    console.log(`  WARN: could not list previous deployments: ${e?.message || e}`);
    return null;
  }
}

async function main() {
  if (!existsSync(PUBLISH_DIR)) die(`publish directory not found: ${PUBLISH_DIR}`);
  if (!existsSync(path.join(PUBLISH_DIR, 'index.html'))) {
    die(`${PUBLISH_DIR} has no index.html - EdgeOne serves the root directory, so the site entry is missing`);
  }
  const fileCount = countFiles(PUBLISH_DIR);
  console.log(`> deploy directory ${path.relative(ROOT, PUBLISH_DIR)} (${fileCount} files)`);

  const useToken = API_TOKEN.length > 0;
  if (!useToken && (!SECRET_ID || !SECRET_KEY)) {
    die(
      'no deploy credentials. Set one of:\n' +
        '  - EDGEONE_API_TOKEN (Makers console -> Settings -> API Token)\n' +
        '  - EO_ID + EO_KEY (China site, edgeone.cloud.tencent.com)\n' +
        '    EO_GOL_ID + EO_GOL_KEY (International site, pages.edgeone.ai)\n' +
        '    ID is the Tencent Cloud SecretId, KEY is the SecretKey; add EO_ZONE_ID if needed.\n' +
        `    current region=${REGION} selects which pair and API endpoint are used.`,
    );
  }

  if (DRY) {
    console.log(`  credentials: ${useToken ? 'API Token' : 'Tencent Cloud AK/SK'}`);
    console.log(`  project: ${PROJECT_NAME}  env: ${ENV_SLUG}  region: ${REGION}`);
    console.log('  --dry-run, nothing uploaded');
    return;
  }

  const { Makers } = await import('@edgeone/makers-sdk');

  let makers;
  if (useToken) {
    makers = new Makers({ token: API_TOKEN, region: REGION });
  } else {
    if (!ZONE_ID) {
      console.log('> EO_ZONE_ID not set - looking it up via DescribeZones');
      ZONE_ID = await discoverZoneId();
      console.log(`  workspace ZoneId: ${ZONE_ID}`);
    }
    makers = new Makers({
      credentials: { secretId: SECRET_ID, secretKey: SECRET_KEY },
      zoneId: ZONE_ID,
      region: REGION,
    });
  }

  // Reuse an existing project with the same name.
  const page = await makers.projects.list({ name: PROJECT_NAME, page: 0, pageSize: 20 });
  let project = (page.items ?? []).find((p) => p.name === PROJECT_NAME);
  if (project) {
    console.log(`> reusing project ${project.name} (${project.projectId})`);
  } else {
    project = await makers.projects.create({ name: PROJECT_NAME });
    console.log(`> created project ${project.name} (${project.projectId})`);
  }

  // A project bound to a Git integration can trigger a platform-side build on
  // push that overwrites direct uploads. Report it loudly instead of letting
  // "CI green, live site unchanged" happen silently.
  if (project.repoUrl) {
    console.log(`  WARN: project has a Git integration (${project.repoUrl} @ ${project.repoBranch ?? '?'})`);
    console.log('    pushes trigger a platform-side build that may overwrite direct uploads; consider unbinding Git in the console');
  }
  if (project.presetDomain) console.log(`  default domain: https://${project.presetDomain}`);

  const envSlug = await resolveEnvSlug(makers, project.projectId, ENV_SLUG);
  const previousId = await previousProdDeployment(makers, project.projectId);
  if (previousId) console.log(`  previous production deployment: ${previousId}`);

  console.log(`> uploading and deploying to ${envSlug}...`);
  const deployed = await makers.deployments.deploy({
    projectId: project.projectId,
    artifact: { directory: PUBLISH_DIR },
    env: envSlug,
    wait: true,
    timeout: 900,
    pollInterval: 5,
    onUploadProgress: (e) => {
      if (e.totalBytes) {
        console.log(`  uploaded ${e.completedFiles}/${e.totalFiles} files (${e.uploadedBytes}B)`);
      }
    },
    onStatusChange: (e) => console.log(`  status: ${e.deployment.status}`),
  });

  if (deployed.status !== 'Success') {
    const log = await makers.deployments
      .getLog({ projectId: project.projectId, deploymentId: deployed.deploymentId })
      .catch(() => null);
    if (log?.logUrl) console.log(`  build log: ${log.logUrl}`);
    // The builder log is a plain-JSON-line document at a public URL. Surface
    // its tail and stage timings here: statuses like `Timeout` otherwise hide
    // which platform stage stalled (e.g. the storage upload) and for how long.
    await printBuilderLogTail(log?.logUrl);
    const hint =
      String(deployed.status).toLowerCase() === 'timeout'
        ? '  hint: the builder stage stalled with no output; the stages line above shows which one. The previous deployment stays live - retrying the job is safe.'
        : '';
    die(
      `deployment did not succeed: ${deployed.status} (exit ${deployed.code ?? '?'})` +
        (previousId ? `\n  previous production deployment ${previousId} remains live` : '') +
        (hint ? `\n${hint}` : ''),
    );
  }
  console.log(`deployed ${deployed.deploymentId}`);
  if (deployed.previewUrl) {
    // Preview URLs are unauthenticated: printing one in a public CI log gives
    // anyone a copy of the pre-release site. Mask it via add-mask; local
    // debugging can opt in with EDGEONE_SHOW_PREVIEW=1.
    process.stdout.write(`::add-mask::${deployed.previewUrl}\n`);
    if (process.env.EDGEONE_SHOW_PREVIEW === '1') {
      console.log(`  preview: ${deployed.previewUrl}`);
    } else {
      console.log('  preview: created (URL masked; set EDGEONE_SHOW_PREVIEW=1 to print)');
    }
  }
  console.log(`  project page: https://${REGION === 'china' ? 'console.cloud.tencent.com' : 'console.intl.cloud.tencent.com'}/edgeone/pages/project/${project.projectId}`);

  if (HEALTH.url) {
    console.log(`> verifying live deployment (${describeHealthUrlChoice(REGION, process.env)})...`);
    let headers;
    try {
      headers = parseHeaderConfig(HEALTH_HEADERS_RAW);
    } catch (e) {
      die(`invalid health-check header config: ${e?.message || e}`);
    }
    let health;
    try {
      health = await checkLiveSite(HEALTH.url, { attempts: 6, delayMs: 5000, headers });
    } catch (e) {
      health = { ok: false, attempts: 0, errors: [e?.message || String(e)] };
    }
    if (!health.ok) {
      console.error(`health check failed after ${health.attempts} attempts: ${(health.errors || []).join('; ')}`);
      if (previousId && previousId !== deployed.deploymentId) {
        console.error(`reverting production to ${previousId}...`);
        try {
          const result = await makers.deployments.revert({
            projectId: project.projectId,
            deploymentId: previousId,
          });
          console.error(`revert completed (${result?.deploymentId ?? 'ok'}) - production is back on the previous deployment`);
        } catch (e) {
          console.error(`FAILED: automatic revert failed: ${e?.message || e}`);
        }
      } else {
        console.error('no previous production deployment recorded - manual intervention required');
      }
      process.exit(1);
    }
  } else {
    console.log('::warning::health check URL not configured - post-deploy probe and automatic revert are disabled');
    console.log('::warning::set any one of EO_HEALTHCHECK_URL / EO_CN_HEALTHCHECK_URL / EO_GOL_HEALTHCHECK_URL (Secret or Variable) to enable it');
    writeSummary(
      '## EdgeOne health check skipped',
      '',
      'No health check URL is configured. The artifact was deployed but not probed,',
      'so a broken release would not be reverted automatically.',
      'Set any one of `EO_HEALTHCHECK_URL`, `EO_CN_HEALTHCHECK_URL` or `EO_GOL_HEALTHCHECK_URL` to enable the probe.',
    );
  }
}

function countFiles(dir) {
  let n = 0;
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) n += countFiles(full);
    else n++;
  }
  return n;
}

/**
 * Print the tail of the EdgeOne builder log plus a compact stage summary.
 *
 * The log is one JSON object per line: `{"t":"i","ls":[[ts,"text"],...]}` for
 * output lines, `{"eot":1}` at the end, and a line whose embedded `ciTiming`
 * (or a trailing TIMING_V1 payload) carries the per-stage summary
 * `{Stages:[{Id,Status,DurationMs}]}`. No authentication is needed.
 */
async function printBuilderLogTail(logUrl) {
  if (!logUrl) return;
  try {
    const res = await fetch(logUrl, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) {
      console.log(`  builder log: HTTP ${res.status} at ${logUrl}`);
      return;
    }
    const text = [];
    let stages = null;
    for (const line of (await res.text()).split('\n')) {
      if (!line.trim()) continue;
      let json;
      try {
        json = JSON.parse(line);
      } catch {
        continue;
      }
      for (const item of json.ls ?? []) {
        // Strip the "[CI][dp...] " prefix before filtering: the per-stage
        // TIMING_V1 markers only start with that token after the prefix.
        const t = String(item?.[1] ?? '').replace(/^\[CI\]\[dp[^\]]*\]\s*/, '');
        if (!t || t.startsWith('TIMING_V1')) continue;
        text.push(t);
      }
      if (json.ciTiming?.Stages) stages = json.ciTiming.Stages;
      else {
        // Fallback: a TIMING_V1 line with Kind=summary carries the same payload.
        for (const item of json.ls ?? []) {
          const m = /"Kind":"summary"/.exec(String(item?.[1] ?? ''));
          if (!m) continue;
          try {
            stages = JSON.parse(String(item[1]).slice(m.index)).Stages ?? stages;
          } catch {
            /* keep whatever we have */
          }
        }
      }
    }
    if (stages) {
      const compact = stages
        .map((s) => `${s.Id}:${s.Status}${s.DurationMs ? ` ${(s.DurationMs / 1000).toFixed(1)}s` : ''}`)
        .join(' | ');
      console.log(`  builder stages: ${compact}`);
    }
    const tail = text.slice(-40);
    if (tail.length > 0) {
      console.log('  builder log tail:');
      for (const t of tail) console.log(`    ${t.slice(0, 300)}`);
    }
  } catch (e) {
    console.log(`  builder log fetch failed: ${e?.message || e} (url: ${logUrl})`);
  }
}

main().catch((e) => die(e instanceof Error ? `${e.message}\n${e.stack ?? ''}` : String(e)));
