#!/usr/bin/env node
/**
 * 部署到 EdgeOne Makers（Pages）。
 *
 * 为什么不用 `npx edgeone makers deploy`：官方 CLI 只认控制台
 * 「API Token」页签签发的 Token，填腾讯云 CAM 的 SecretId / SecretKey 会被
 * 直接拒（Invalid EDGEONE_PAGES_API_TOKEN）。官方 SDK（@edgeone/makers-sdk）
 * 两种凭据都认，所以这里走 SDK。
 *
 * 环境变量（两种凭据二选一，都有时优先 Token）：
 *   EDGEONE_API_TOKEN             Makers 控制台的 API Token
 *   或
 *   EO_ID / EO_KEY                中国大陆站（edgeone.cloud.tencent.com）
 *   EO_GOL_ID / EO_GOL_KEY        国际站（pages.edgeone.ai）
 *                                 ID = 腾讯云 SecretId，KEY = SecretKey。
 *                                 一次进程只认一组，两站都部署就各跑一次。
 *                                 旧的 TENCENTCLOUD_SECRET_ID/KEY 仍兼容。
 *   EO_ZONE_ID                    Makers 工作空间 ZoneId（缺省时用
 *                                 DescribeZones 按 zone-type=pages 自动查；
 *                                 旧名 EDGEONE_MAKERS_ZONE_ID 仍兼容）
 *
 * 其它：
 *   EDGEONE_PROJECT        项目名，默认 cloudreve-worker-edgeone
 *   EDGEONE_ENV            部署环境 slug，默认 Production
 *   EDGEONE_REGION         china | global，默认 global。
 *                          同时决定用哪一组凭据、调哪个 API 端点
 *                          （国际站是 teo.intl.tencentcloudapi.com）
 *   EDGEONE_PUBLISH_DIR    待部署目录，默认 edgeone-publish
 *
 * 用法：node scripts/deploy-edgeone.mjs [--dry-run]
 */
import { createHash, createHmac } from 'node:crypto';
import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DRY = process.argv.includes('--dry-run');

const SECRET_ID = (process.env.EO_ID ?? process.env.TENCENTCLOUD_SECRET_ID ?? '').trim();
const SECRET_KEY = (process.env.EO_KEY ?? process.env.TENCENTCLOUD_SECRET_KEY ?? '').trim();
const API_TOKEN = (process.env.EDGEONE_API_TOKEN ?? '').trim();
let ZONE_ID = (process.env.EO_ZONE_ID ?? process.env.EDGEONE_MAKERS_ZONE_ID ?? '').trim();
// `||` on purpose, not `??`: GitHub Actions turns an unset repo Variable into
// an empty string, and `'' ?? default` keeps the empty string — which then
// fails Projects.create with "name can only contain lowercase letters,
// digits and dashes".
const PROJECT_NAME = (process.env.EDGEONE_PROJECT || 'cloudreve-worker-edgeone').trim();
// Same empty-string pitfall as PROJECT_NAME above: an unset repo Variable
// arrives as '' and `??` keeps it.
const ENV_SLUG = (process.env.EDGEONE_ENV || 'Production').trim();
const REGION = (process.env.EDGEONE_REGION || 'global').trim();
const PUBLISH_DIR = path.resolve(ROOT, process.env.EDGEONE_PUBLISH_DIR || 'edgeone-publish');

function die(msg) {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// 腾讯云 API 3.0 签名（TC3-HMAC-SHA256）
//
// 只为了查 ZoneId：Makers 工作空间 ID 没有别的地方能拿到，开通 Pages 时
// 自动建一个 zone，DescribeZones 按 zone-type=pages 过滤即可。
// ---------------------------------------------------------------------------

// 国际站（pages.edgeone.ai）的 API 端点是 .intl 子域，国内站没有。
// 用错域名查 ZoneId 会返回鉴权失败，看起来像密钥问题，其实只是走错了站。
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
    die(`${action} 返回的不是 JSON（HTTP ${res.status}）：${text.slice(0, 300)}`);
  }
  const err = json?.Response?.Error;
  if (err) die(`${action} 失败：${err.Code} ${err.Message}`);
  if (!res.ok) die(`${action} 失败：HTTP ${res.status} ${text.slice(0, 300)}`);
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
      'DescribeZones 没查到 pages 类型的 Makers 工作空间。\n' +
        '  账号需要先开通 EdgeOne Pages，或者手动把工作空间 ID 填进 EDGEONE_MAKERS_ZONE_ID。',
    );
  }
  if (zones.length > 1) {
    console.log(
      `  发现 ${zones.length} 个 Makers 工作空间：` +
        zones.map((z) => `${z.ZoneName ?? '(无名)'}=${z.ZoneId}`).join(', '),
    );
    console.log(`  using the first one: ${zones[0].ZoneId} (set EDGEONE_MAKERS_ZONE_ID to override)`);
  }
  return zones[0].ZoneId;
}

// ---------------------------------------------------------------------------

/**
 * 把用户给的 slug/名字解析成平台里真实存在的环境 slug。
 *
 * 匹配顺序：精确 → 忽略大小写 → 环境的 name 字段。都没命中就报错，
 * 列出可用环境（含绑定域名），而不是让平台顺手新建一个空环境。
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
    .map((e) => `  · ${e.slug}${e.name ? `（${e.name}）` : ''}${(e.customDomains ?? []).length ? ` 域名: ${e.customDomains.join(', ')}` : ''}`)
    .join('\n');
  die(
    `项目 ${PROJECT_NAME} 里没有环境「${want}」。可用环境：\n${detail}\n` +
      '  确认 EDGEONE_ENV（仓库 Variables）拼写，或先在控制台建好该环境。',
  );
}

async function main() {
  if (!existsSync(PUBLISH_DIR)) die(`找不到待部署目录：${PUBLISH_DIR}`);
  if (!existsSync(path.join(PUBLISH_DIR, 'index.html'))) {
    die(`${PUBLISH_DIR} 里没有 index.html —— EdgeOne 会把根目录当站点入口，缺了首页 404`);
  }
  const fileCount = countFiles(PUBLISH_DIR);
  console.log(`▶ deploy directory ${path.relative(ROOT, PUBLISH_DIR)} (${fileCount} files)`);

  const useToken = API_TOKEN.length > 0;
  if (!useToken && (!SECRET_ID || !SECRET_KEY)) {
    die(
      '没有部署凭据。二选一：\n' +
        '  · EDGEONE_API_TOKEN（Makers 控制台 → 设置 → API Token）\n' +
        '  · EO_ID + EO_KEY（国内站，edgeone.cloud.tencent.com）\n' +
        '    EO_GOL_ID + EO_GOL_KEY（国际站，pages.edgeone.ai）\n' +
        '    ID 填腾讯云 SecretId，KEY 填 SecretKey；可再加 EO_ZONE_ID 指定工作空间。\n' +
        `    当前 region=${REGION}，用来决定读哪一组和调哪个 API 端点。`,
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
      console.log('▶ EDGEONE_MAKERS_ZONE_ID not set - looking it up via DescribeZones');
      ZONE_ID = await discoverZoneId();
      console.log(`  workspace ZoneId: ${ZONE_ID}`);
    }
    makers = new Makers({
      credentials: { secretId: SECRET_ID, secretKey: SECRET_KEY },
      zoneId: ZONE_ID,
      region: REGION,
    });
  }

  // 项目已存在就复用。同名项目按理只有一个，但列表接口不保证，取第一个。
  const page = await makers.projects.list({ name: PROJECT_NAME, page: 0, pageSize: 20 });
  let project = (page.items ?? []).find((p) => p.name === PROJECT_NAME);
  if (project) {
    console.log(`▶ reusing project ${project.name} (${project.projectId})`);
  } else {
    project = await makers.projects.create({ name: PROJECT_NAME });
    console.log(`▶ created project ${project.name} (${project.projectId})`);
  }

  // 绑了 Git 集成的项目，push 会额外触发一次平台侧构建（用的是平台环境里的
  // 变量和仓库代码），可能覆盖掉这次直接上传的内容 —— 表现就是「CI 全绿、
  // 线上还是旧的」。这里把信息打出来，别让它静默发生。
  if (project.repoUrl) {
    console.log(`  ⚠ project has a Git integration (${project.repoUrl} @ ${project.repoBranch ?? '?'})`);
    console.log('    pushes trigger a platform-side build that may overwrite direct uploads; consider unbinding Git in the console');
  }
  if (project.presetDomain) console.log(`  default domain: https://${project.presetDomain}`);

  // 部署前核对目标环境。以前直接拿 EDGEONE_ENV 去 deploy，slug 大小写或名字写错
  // 时平台会静默新建一个空环境，CI 全绿但线上域名一个字都没变 —— 排查过一轮
  // 「部署成功但内容不更新」就是这么来的。这里列出真实环境、按 slug 不区分
  // 大小写匹配，匹配不到直接失败并打印可用值。
  const envSlug = await resolveEnvSlug(makers, project.projectId, ENV_SLUG);

  console.log(`▶ uploading and deploying to ${envSlug}…`);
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
    die(
      `部署未成功：${deployed.status}（exit ${deployed.code ?? '?'}）` +
        (log?.logUrl ? `\n  构建日志：${log.logUrl}` : ''),
    );
  }
  console.log(`✔ deployed ${deployed.deploymentId}`);
  if (deployed.previewUrl) {
    // 预览地址不带鉴权，进了公开 CI 日志就等于给了任何人一个可访问的
    // 预发布副本。默认不打印；注册 add-mask 兜底（GitHub 会把日志里出现过的
    // 这个串整段打码），本地调试要明文设 EDGEONE_SHOW_PREVIEW=1。
    process.stdout.write(`::add-mask::${deployed.previewUrl}\n`);
    if (process.env.EDGEONE_SHOW_PREVIEW === '1') {
      console.log(`  preview: ${deployed.previewUrl}`);
    } else {
      console.log('  preview: created (URL masked; set EDGEONE_SHOW_PREVIEW=1 to print)');
    }
  }
  console.log(`  project page: https://${REGION === 'china' ? 'console.cloud.tencent.com' : 'console.intl.cloud.tencent.com'}/edgeone/pages/project/${project.projectId}`);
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

main().catch((e) => die(e instanceof Error ? `${e.message}\n${e.stack ?? ''}` : String(e)));
