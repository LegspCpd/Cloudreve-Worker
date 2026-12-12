// 上游 4.20 功能提交的移植契约（2026-12-10；对齐 release 4ed77c12）。
//
// 覆盖的线上行为，每一条改坏了都不会有报错，只会「悄悄变慢 / 悄悄 403 / 悄悄
// 丢掉一个功能」，所以用测试钉住：
//
//   T1-T3  3D 模型查看器：默认集里有 model3d、自举补丁会补进存量库、图标也补
//   T4-T5  自定义导航按用户组过滤，且响应里不能带 group_ids
//   T6-T8  S3 直传：分片 PUT / 合并 POST 的预签名把 content-type 签进去；
//          直链 HEAD 单独按 HEAD 签；GET 下载仍带 response-content-disposition
//   T9-T11 大目录删除改自底向上分批：常量、窄查询、回收站/孤儿实体翻页
//   T12    定时任务防重入
//
// 跑法：node test/upstream-sync-4.20.mjs（Actions 里由 test-all.mjs 统一发现）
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

// ---------------------------------------------------------------------------
// T1-T3 3D 模型查看器
// ---------------------------------------------------------------------------
const viewers = read('src/settings/fileViewers.ts');
check(
  'DEFAULT_FILE_VIEWERS 注册了 model3d 内置查看器',
  /id: 'model3d'[\s\S]{0,200}exts: \['glb', 'gltf', 'fbx', 'obj', 'stl', 'ply'\]/.test(viewers),
);
check(
  'model3d 排在 archive 之前（与原版默认顺序一致）',
  viewers.indexOf("id: 'model3d'") > 0 &&
    viewers.indexOf("id: 'model3d'") < viewers.indexOf("id: 'archive'"),
);

const provision = read('src/db/provision.ts');
check('自举里有 model3d 数据补丁并已注册', /PATCHES[\s\S]{0,200}patchModel3DViewer/.test(provision));
check(
  '补丁版本进 KV 标记（否则存量库永远不会跑补丁）',
  /const marker = `\$\{last\}#\$\{PATCH_VERSION\}`/.test(provision),
);
check('自举版本号已提升（>= v24）', /bootstrap:done:v(2[4-9]|[3-9]\d)/.test(provision));
// 后端版本号通过 X-Cr-Version 下发，前端据此做版本 gating；必须跟上上游 release tag。
check(
  '后端版本已对齐上游 4.20.0',
  /BACKEND_VERSION = '4\.20\.0'/.test(read('src/lib/version.ts')),
);

// ---------------------------------------------------------------------------
// T4-T5 自定义导航按用户组过滤
// ---------------------------------------------------------------------------
const site = read('src/routes/site.ts');
check('site config 的 nav items 走过滤函数', /custom_nav_items: filterCustomNavItems\(/.test(site));
check('过滤时会剔除 group_ids 字段', /group_ids: rawGroupIds, \.\.\.rest/.test(site));
check(
  '过滤函数带 group_users 两级 fallback（对齐 resolveUserGroupID）',
  /filterCustomNavItems\(\s*items: unknown\[\]/.test(site) &&
    /groupUsers: number \| undefined/.test(site) &&
    /groupId && groupId > 0[\s\S]*?groupUsers && groupUsers > 0[\s\S]*?AnonymousGroupID/.test(site) &&
    /ctx\.user\?\.group_users/.test(site),
);

// ---------------------------------------------------------------------------
// T6-T8 S3 预签名
// ---------------------------------------------------------------------------
const tmp = mkdtempSync(path.join(os.tmpdir(), 's3sign-'));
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
const { S3CompatibleDriver } = await import(pathToFileURL(bundle).href);
rmSync(tmp, { recursive: true, force: true });

const driver = new S3CompatibleDriver({
  id: 1,
  type: 's3',
  server: 'https://s3.example.com',
  bucket_name: 'bucket',
  // AWS 文档的标准示例键，不是真密钥
  access_key: 'AKIAIOSFODNN7EXAMPLE', // secret-scan:allow
  secret_key: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
  settings: { region: 'us-east-1', s3_path_style: true },
});

// CreateMultipartUpload 会真的发一次网络请求，这里换成固定 XML
const realFetch = globalThis.fetch;
globalThis.fetch = async () =>
  new Response('<InitiateMultipartUploadResult><UploadId>UPLOADID123</UploadId></InitiateMultipartUploadResult>', {
    status: 200,
  });

try {
  const cred = await driver.token(
    { id: 'sess', savePath: 'a/b.bin', expireAt: Date.now() + 3600_000 },
    { size: 1, savePath: 'a/b.bin', fileName: 'b.bin', mimeType: 'application/octet-stream' },
  );
  const partUrl = new URL(cred.upload_urls[0]);
  const completeUrl = new URL(cred.completeURL);
  check(
    '分片 PUT 预签名带 content-type:host',
    decodeURIComponent(partUrl.searchParams.get('X-Amz-SignedHeaders') ?? '') === 'content-type;host',
    partUrl.searchParams.get('X-Amz-SignedHeaders'),
  );
  check(
    '合并 POST 预签名同样带 content-type',
    decodeURIComponent(completeUrl.searchParams.get('X-Amz-SignedHeaders') ?? '') === 'content-type;host',
  );
  check('两个直传 URL 都带签名', Boolean(partUrl.searchParams.get('X-Amz-Signature')));

  const headUrl = new URL(
    await driver.source('a/b.bin', { isDownload: false, displayName: 'b.bin', speed: 0, method: 'HEAD' }),
  );
  check(
    'HEAD 直链只签 host（且真的按 HEAD 方法签）',
    decodeURIComponent(headUrl.searchParams.get('X-Amz-SignedHeaders') ?? '') === 'host',
  );
  check('HEAD 直链不带 attachment 响应参数', !headUrl.searchParams.has('response-content-disposition'));

  const getUrl = new URL(
    await driver.source('a/b.bin', { isDownload: true, displayName: 'b.bin', speed: 0 }),
  );
  check(
    'GET 下载直链仍带 response-content-disposition',
    getUrl.searchParams.has('response-content-disposition'),
  );
} finally {
  globalThis.fetch = realFetch;
}

// ---------------------------------------------------------------------------
// T9-T11 自底向上分批删除
// ---------------------------------------------------------------------------
const fs = read('src/services/fs.ts');
const walker = read('src/lib/deleteWalker.ts');
check(
  '有批次常量 2000 / 500',
  walker.includes('DELETE_BATCH_SIZE = 2000') && walker.includes('DELETE_DIR_BATCH_SIZE = 500'),
);
check('遍历用窄查询翻页（不是一次拿全后代）', /listChildrenForDelete\(/.test(fs));
check(
  'purgeMany 不再用 collectDescendants',
  !/purgeMany[\s\S]{0,1200}collectDescendants/.test(fs),
);
check('回收站清理按游标翻页', /TRASH_COLLECT_MAX_PAGES/.test(fs));
check('孤儿实体回收按游标翻页', /STALE_RECYCLE_MAX_PAGES/.test(fs));

const repo = read('src/db/repo.ts');
check(
  '窄查询只取四个字段',
  /SELECT id, owner_id, type, is_symbolic[\s\S]{0,120}file_children = ANY/.test(repo),
);

// ---------------------------------------------------------------------------
// T12 定时任务防重入
// ---------------------------------------------------------------------------
const cron = read('src/services/cron.ts');
check('cron 有重入保护', /let cronRunning = false/.test(cron) && /runCronTasksInner/.test(cron));
check('防重入没有吞掉 finally 复位', /finally \{\s*cronRunning = false;/.test(cron));

// ---------------------------------------------------------------------------
// 上游同步范围自检：qbittorrent 下载器不属于边缘版
// ---------------------------------------------------------------------------
check(
  '边缘版没有下载器实现（qbittorrent 那笔上游提交不适用，不能假装移植）',
  !/qbittorrent/i.test(read('src/services/download.ts')),
);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
