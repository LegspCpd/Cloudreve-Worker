// 存储策略设置的行为契约（对照上游 inventory/types PolicySetting 全字段审计）。
//
// 背景：管理员在后台能设置的字段比边缘版实际生效的多。这里钉住「上游有明确
// 语义、边缘版也必须生效」的行为，防止类型里声明了、行为却悄悄缺位：
//
//   T1  S3 系导入列表跳过 0 字节 "/" 占位对象（上游 50017060：
//       S3 控制台 / rclone 建的"目录"对象会变成 0 字节假目录行）
//   T2  下载限速：source() 按 policy 类型注入厂商限速参数
//       （oss → x-oss-traffic-limit / cos → x-cos-traffic-limit /
//        qiniu → X-Qiniu-Traffic-Limit；字节→bit，钳制 [819200, 838860800]，
//        对齐上游 21cdafb2 / 3b8110b6）
//   T3  internal_proxy=true → S3 系也走 Worker 中转（proxyRequired，
//       对齐上游 entitysource 的 InternalProxy 分支）
//   T4  人机验证：cap / turnstile / recaptcha 的设置键与上游逐字对齐
//       （cap 是上游新增类型；设置键见 pkg/setting/provider.go:826-838）
//
// 跑法：node test/policy-settings.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');

let pass = 0;
let fail = 0;
function check(name, cond, detail) {
  if (cond) {
    pass += 1;
    console.log('ok   ' + name);
  } else {
    fail += 1;
    console.log('FAIL ' + name + (detail ? ` — ${detail}` : ''));
  }
}

const tmp = mkdtempSync(path.join(os.tmpdir(), 'polset-'));
const bundle = path.join(tmp, 's3.mjs');
await esbuild.build({
  entryPoints: [path.join(ROOT, 'src/storage/s3.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  outfile: bundle,
  logLevel: 'silent',
});
const { S3CompatibleDriver } = await import(`file://${bundle}`);

function makeDriver(type, settings = {}) {
  return new S3CompatibleDriver({
    id: 1,
    type,
    server: 'https://s3.example.com',
    bucket_name: 'bucket',
    access_key: 'AK',
    secret_key: 'SK',
    settings: { region: 'us-east-1', s3_path_style: true, ...settings },
  });
}

const realFetch = globalThis.fetch;
let respond = () => new Response('{}', { status: 200 });
globalThis.fetch = async (url, init) => {
  // `respond` is a zero-argument stub that every test replaces; passing the
  // arguments through was dead code (CodeQL js/superfluous-trailing-arguments).
  void url;
  void init;
  return respond();
};

try {
  // T1 0 字节占位目录
  const listing = `<?xml version="1.0"?><ListBucketResult>
    <Contents><Key>dir/</Key><Size>0</Size><LastModified>2026-01-01T00:00:00Z</LastModified></Contents>
    <Contents><Key>dir/readme.txt</Key><Size>12</Size><LastModified>2026-01-01T00:00:00Z</LastModified></Contents>
    <Contents><Key>zero.bin</Key><Size>0</Size><LastModified>2026-01-01T00:00:00Z</LastModified></Contents>
  </ListBucketResult>`;
  respond = () => new Response(listing, { status: 200 });
  const d = makeDriver('s3');
  const page = await d.list('');
  check(
    'T1 list 跳过 0 字节 "/" 占位对象（保留 0 字节真文件）',
    page.keys.length === 2 &&
      !page.keys.some((k) => k.key === 'dir/') &&
      page.keys.some((k) => k.key === 'zero.bin'),
    JSON.stringify(page.keys),
  );

  // T2 限速参数
  respond = () => new Response('{}', { status: 200 });
  const ossUrl = new URL(await makeDriver('oss').source('a.bin', { isDownload: false, displayName: 'a.bin', speed: 200000 }));
  check(
    'T2 oss 限速：字节→bit 且带 x-oss-traffic-limit',
    ossUrl.searchParams.get('x-oss-traffic-limit') === String(200000 * 8),
    ossUrl.searchParams.toString(),
  );
  const ossClamped = new URL(await makeDriver('oss').source('a.bin', { isDownload: false, displayName: 'a.bin', speed: 100000 }));
  check('T2 oss 限速低于下限钳到 819200', ossClamped.searchParams.get('x-oss-traffic-limit') === '819200');
  const cosUrl = new URL(await makeDriver('cos').source('a.bin', { isDownload: false, displayName: 'a.bin', speed: 50 }));
  check(
    'T2 cos 限速：低于下限钳到 819200',
    cosUrl.searchParams.get('x-cos-traffic-limit') === '819200',
    cosUrl.searchParams.toString(),
  );
  const qiniuUrl = new URL(await makeDriver('qiniu').source('a.bin', { isDownload: false, displayName: 'a.bin', speed: 200000 }));
  check('T2 qiniu 限速参数 X-Qiniu-Traffic-Limit', qiniuUrl.searchParams.get('X-Qiniu-Traffic-Limit') === String(200000 * 8));
  const s3Url = new URL(await makeDriver('s3').source('a.bin', { isDownload: false, displayName: 'a.bin', speed: 200000 }));
  check('T2 通用 S3 无限速参数（厂商不支持）', ![...s3Url.searchParams.keys()].some((k) => k.toLowerCase().includes('traffic')));

  // T3 internal_proxy → proxyRequired
  check('T3 默认直出', makeDriver('s3').capabilities().proxyRequired === false);
  check(
    'T3 internal_proxy=true → 走 Worker 中转',
    makeDriver('s3', { internal_proxy: true }).capabilities().proxyRequired === true,
  );
} finally {
  globalThis.fetch = realFetch;
  rmSync(tmp, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// T3b OneDrive 分片大小：Graph createUploadSession 硬性要求
// （官方文档：除最后一片外每片必须是 320 KiB 的倍数，单片必须小于 60 MiB；
//   不满足的片段大小「会导致提交某些文件时出错」。64 KiB AEAD 帧对齐由
//   320 KiB 是 64 KiB 的 5 倍自动满足。）
// ---------------------------------------------------------------------------
{
  const tmp2 = mkdtempSync(path.join(os.tmpdir(), 'polset-od-'));
  const odBundle = path.join(tmp2, 'onedrive.mjs');
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'src/storage/onedrive.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    outfile: odBundle,
    logLevel: 'silent',
  });
  const { OneDriveDriver } = await import(`file://${odBundle}`);
  const UNIT = 320 * 1024;
  const makeOd = (chunk) =>
    new OneDriveDriver({}, {
      id: 2,
      type: 'onedrive',
      server: 'https://graph.microsoft.com/v1.0',
      bucket_name: null,
      access_key: null,
      secret_key: null,
      settings: chunk === undefined ? {} : { chunk_size: chunk },
    });
  check('T3b od 默认 50 MiB 且为 320 KiB 倍数', makeOd().chunkSize === 50 * 1024 * 1024);
  check('T3b od chunk_size=1MiB 上取整到 320 KiB 倍数', makeOd(1 << 20).chunkSize === 4 * UNIT);
  check('T3b od chunk_size=100MiB 钳到 50 MiB（< 60 MiB 且为 320 KiB 倍数）', makeOd(100 << 20).chunkSize === 50 * 1024 * 1024);
  check('T3b od 任意配置都保持 64 KiB AEAD 帧对齐', makeOd(6 << 20).chunkSize % (64 * 1024) === 0);
  rmSync(tmp2, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// T3c 策略保存防护：类型变更守卫 + 驱动构造干跑（admin.ts）
// ---------------------------------------------------------------------------
{
  const admin = read('src/routes/admin.ts');
  check('T3c 有文件挂着的策略不允许换类型（否则全部下载 40044）', admin.includes('Policy type cannot be changed while it still has files'));
  check('T3c 创建策略前干跑驱动构造（配置错误在保存时 400 暴露）', admin.includes('getStorageDriver(c.env, policyProbeRow(args))'));
  check('T3c 更新策略前干跑合并后的最终行', admin.includes('getStorageDriver(c.env, mergedRow)'));
  check('T3c max_size 非 finite 归 NULL（NaN 不进 SQL）', admin.includes('function toMaxSizeOrNull('));
}

// ---------------------------------------------------------------------------
// T4 人机验证设置键（与上游 pkg/setting/provider.go 逐字对齐）
// ---------------------------------------------------------------------------
const defaults = read('src/settings/defaults.ts');
const keys = [
  'captcha_type',
  'captcha_ReCaptchaKey',
  'captcha_ReCaptchaSecret',
  'captcha_turnstile_site_key',
  'captcha_turnstile_site_secret',
  'captcha_cap_instance_url',
  'captcha_cap_site_key',
  'captcha_cap_secret_key',
  'captcha_cap_asset_server',
];
check('T4 验证码设置键与上游逐字对齐（含新增的 cap）', keys.every((k) => defaults.includes(`  ${k}:`)));

const site = read('src/routes/site.ts');
check(
  'T4 站点配置下发 cap / turnstile / recaptcha 的前端字段',
  site.includes('captcha_cap_instance_url') &&
    site.includes('captcha_cap_site_key') &&
    site.includes('captcha_cap_asset_server') &&
    site.includes('turnstile_site_id') &&
    site.includes('captcha_ReCaptchaKey'),
);
check('T4 校验分支覆盖 cap 2.0 siteverify', /type === 'cap'[\s\S]{0,700}\/\$\{siteKey\}\/siteverify/.test(site));

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
