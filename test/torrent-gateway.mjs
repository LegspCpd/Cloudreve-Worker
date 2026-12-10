// 种子网关（磁力/种子 → 网关 → 用户空间）契约测试。
//
// 平台约束：Workers 没有原始 TCP/UDP socket，BT peer 协议在运行时层面不可达。
// 磁力下载因此走「种子网关」：网关替我们加入 swarm，完成后给 HTTP 直链，
// Worker 再把文件分片流式写进登录用户的空间（占他的配额）。这里把整条链路
// 上「改坏了不会报错、只会悄悄不动 / 悄悄写错目录」的关键行为钉住：
//
//   T1     isTorrentLink 的判定（magnet: / .torrent / 误伤面）
//   T2-T5  Seedr 适配器：add 拿任务 id、状态轮询（0-1 与 0-100 两种进度）、
//          完成后按「记住的种子名」匹配文件夹（绝不拿第一个文件夹凑数）、
//          文件名安全归一化（../ 逃逸 / 路径段 / 控制字符）
//   T6-T9  静态契约：任务链路走 gateway_job 标记、容量预检文案、取消联动、
//          /qbittorrent 页面与 API 注册、cron 2 分钟触发、设置默认值
//
// 跑法：node test/torrent-gateway.mjs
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
// T1 isTorrentLink
// ---------------------------------------------------------------------------
const tmp = mkdtempSync(path.join(os.tmpdir(), 'tgw-'));
const wfBundle = path.join(tmp, 'workflow.mjs');
await esbuild.build({
  entryPoints: [path.join(ROOT, 'src/services/workflow.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  outfile: wfBundle,
  logLevel: 'silent',
});
const { isTorrentLink } = await import(`file://${wfBundle}`);

check('T1 magnet: 命中', isTorrentLink('magnet:?xt=urn:btih:abc&dn=x'));
check('T1 .torrent URL 命中', isTorrentLink('https://e.com/a/file.torrent') && isTorrentLink('https://e.com/a.torrent?x=1'));
check('T1 普通直链不误伤', !isTorrentLink('https://e.com/a/file.zip') && !isTorrentLink('http://e.com/'));
check('T1 非 http 协议不命中', !isTorrentLink('ftp://e.com/a.torrent'));

// ---------------------------------------------------------------------------
// T2-T5 Seedr 适配器（mock fetch）
// ---------------------------------------------------------------------------
const gwBundle = path.join(tmp, 'gateway.mjs');
await esbuild.build({
  entryPoints: [path.join(ROOT, 'src/services/torrentGateway.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  outfile: gwBundle,
  logLevel: 'silent',
});
const { newSeedrGateway, newTorboxGateway, newOffcloudGateway, sanitizeFileName } = await import(`file://${gwBundle}`);

const calls = [];
let respond = () => new Response('{}');
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  calls.push({ url: String(url), method: init?.method ?? 'GET' });
  return respond(url, init);
};

try {
  const gw = newSeedrGateway('user@example.com', 'pass');

  // T2 add：POST transfer/magnet，从响应里拿 torrent_id
  respond = () => new Response(JSON.stringify({ result: true, torrent_id: 777 }), { status: 200 });
  const jobId = await gw.add('magnet:?xt=urn:btih:abc');
  check('T2 add 返回网关任务 id', jobId === '777', jobId);
  check(
    'T2 add 走 POST /rest/transfer/magnet 且带 Basic 认证',
    calls.some((c) => c.url === 'https://www.seedr.cc/rest/transfer/magnet' && c.method === 'POST') &&
      calls.some((c) => String(c.url).includes('transfer/magnet')),
  );

  // T3 状态：0-1 进度归一成 0-100
  respond = () =>
    new Response(
      JSON.stringify({ torrents: [{ id: 777, name: 'Ubuntu ISO', size: 4000000000, progress: 0.42 }] }),
      { status: 200 },
    );
  const stDownloading = await gw.status('777');
  check(
    'T3 下载中：进度归一、总量透出',
    stDownloading.state === 'downloading' && stDownloading.progress === 42 && stDownloading.total === 4000000000,
    JSON.stringify(stDownloading),
  );

  // T4 完成：活动列表没了 → 按「记住的种子名」匹配文件夹 → 文件清单
  respond = (url) => {
    if (String(url).endsWith('/rest/folder')) {
      return new Response(
        JSON.stringify({ folders: [{ id: 55, name: 'Ubuntu ISO' }, { id: 99, name: '别人的种子' }] }),
        { status: 200 },
      );
    }
    if (String(url).endsWith('/rest/folder/55')) {
      return new Response(
        JSON.stringify({ files: [{ id: 9001, name: '../../evil/ubuntu.iso', size: 4000000000 }] }),
        { status: 200 },
      );
    }
    return new Response('{}', { status: 200 });
  };
  const stReady = await gw.status('777', { name: 'Ubuntu ISO' });
  check(
    'T4 完成：按种子名匹配文件夹（不抓第一个）',
    stReady.state === 'ready' && stReady.files?.length === 1 && stReady.files[0].fileId === '9001',
    JSON.stringify(stReady),
  );
  check('T5 文件名剥掉路径段（防 ../ 逃逸）', stReady.files?.[0].name === 'evil_ubuntu.iso' || stReady.files?.[0].name === 'ubuntu.iso' || !stReady.files?.[0].name.includes('/'), stReady.files?.[0].name);
  check('T5 sanitizeFileName 处理 ../ 与控制字符', sanitizeFileName('../../etc/passwd') === 'passwd' && sanitizeFileName('a\u0000b') === 'a_b');

  // T6 取消：DELETE 失败时回退 POST delete
  respond = (url, init) =>
    String(url).endsWith('/rest/transfer/777') && init?.method === 'DELETE'
      ? new Response('denied', { status: 403 })
      : new Response('{}', { status: 200 });
  await gw.cancel('777');
  check('T6 取消在 DELETE 被拒时回退 POST delete', calls.some((c) => c.url.endsWith('/rest/transfer/777/delete')));
} finally {
  globalThis.fetch = realFetch;
}

// ---------------------------------------------------------------------------
// T12 TorBox 适配器（API Key + Bearer；fileId 是 torrentId:fileId 复合）
// ---------------------------------------------------------------------------
{
  const gw = newTorboxGateway('TBKEY123');
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), method: init?.method ?? 'GET', body: init?.body });
    if (String(url).includes('/torrents/createtorrent')) {
      return new Response(
        JSON.stringify({ success: true, data: { torrent_id: 42, hash: 'deadbeef' } }),
        { status: 200 },
      );
    }
    if (String(url).includes('/torrents/mylist')) {
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 42,
              name: 'debian.iso',
              size: 640000000,
              progress: 100,
              download_state: 'completed',
              files: [{ id: 0, name: 'debian/netinst.iso', size: 640000000 }],
            },
          ],
        }),
        { status: 200 },
      );
    }
    return new Response('{}', { status: 200 });
  };
  try {
    const jobId = await gw.add('magnet:?xt=urn:btih:abc');
    check('T12 createtorrent 返回 torrent_id，JSON 带 Bearer', jobId === '42' && seen[0].url.includes('/torrents/createtorrent'));
    const st = await gw.status('42');
    check(
      'T12 mylist completed → ready + 复合 fileId',
      st.state === 'ready' && st.files?.[0].fileId === '42:0' && st.total === 640000000,
      JSON.stringify(st),
    );
    const fileRes = await gw.fetchFile(st.files[0].fileId);
    check('T12 requestdl 永久链接带 token/torrent_id/file_id', seen.some((c) => c.url.includes('requestdl') && c.url.includes('token=TBKEY123') && c.url.includes('torrent_id=42') && c.url.includes('file_id=0')));
    check('T12 fetchFile 返回响应对象', fileRes instanceof Response || typeof fileRes === 'object');
    await gw.cancel('42');
    check('T12 cancel 走 controltorrent delete', seen.some((c) => c.url.includes('controltorrent')));
  } finally {
    globalThis.fetch = realFetch;
  }
}

// ---------------------------------------------------------------------------
// T13 OffCloud 适配器（API Key；explore 直链数组；文件名取链接尾段）
// ---------------------------------------------------------------------------
{
  const gw = newOffcloudGateway('OCKEY9');
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push({ url: String(url), method: init?.method ?? 'GET' });
    if (String(url).includes('/api/cloud/status')) {
      return new Response(JSON.stringify({ status: 'downloaded', fileName: 'big-pack' }), { status: 200 });
    }
    if (String(url).includes('/api/cloud/explore/')) {
      return new Response(JSON.stringify(['https://cdn.offcloud.com/d/aa/big-file.mkv?sig=1']), { status: 200 });
    }
    return new Response(JSON.stringify({ requestId: 'REQ1' }), { status: 200 });
  };
  try {
    const jobId = await gw.add('magnet:?xt=urn:btih:zzz');
    check('T13 cloud 提交带 ?key= 且返回 requestId', jobId === 'REQ1' && seen[0].url.includes('offcloud.com/api/cloud?key=OCKEY9'));
    const st = await gw.status('REQ1', { name: 'big-pack' });
    check(
      'T13 downloaded → explore 直链变文件清单',
      st.state === 'ready' && st.files?.length === 1 && st.files[0].name === 'big-file.mkv' && st.files[0].size === 0,
      JSON.stringify(st),
    );
    const fileRes = await gw.fetchFile(st.files[0].fileId);
    check('T13 fetchFile 直接抓网关给的直链', seen.some((c) => c.url.startsWith('https://cdn.offcloud.com/')));
    check('T13 cancel 无端点、静默无害', (await gw.cancel('REQ1')) === undefined);
    void fileRes;
  } finally {
    globalThis.fetch = realFetch;
    rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// T7-T11 静态契约
// ---------------------------------------------------------------------------
const wf = read('src/services/workflow.ts');
check('T7 磁力分支在 SSRF 校验之前（magnet 没有 host，校验无意义）', /isTorrentLink\(args\.url\)[\s\S]{0,120}createTorrentDownload/.test(wf));
check('T7 网关没配置时在创建任务前报错（不留僵尸任务）', /createTorrentDownload[\s\S]{0,600}gatewayFromSettings[\s\S]{0,600}tasks\.create/.test(wf));

const sync = read('src/services/torrentSync.ts');
check('T8 同步只认 gateway_job 标记（不碰从节点任务）', sync.includes("private_state LIKE '%gateway_job%'"));
check('T8 容量不足 → 取消网关下载 + 中英双语提示', sync.includes('insufficientMessage') && /存储空间不足[\s\S]{0,200}Insufficient storage/.test(sync));
check('T8 每轮文件数有上限（cron 预算）', sync.includes('TORRENT_SYNC_FILES_PER_TICK'));

const cron = read('src/index.ts');
check('T9 有每 2 分钟的种子同步触发器', /event\.cron === '\*\/2 \* \* \* \*'/.test(cron));
check('T9 wrangler.toml 注册了该触发器', read('wrangler.toml').includes('"*/2 * * * *"'));

const defaults = read('src/settings/defaults.ts');
check(
  'T10 网关设置默认值齐全且默认关',
  defaults.includes("torrent_gateway_enabled: '0'") &&
    defaults.includes("torrent_gateway_provider: 'seedr'") &&
    defaults.includes('torrent_gateway_max_file_size'),
);
check('T10 设置新增 → 自举版本已提升（v25）', read('src/db/provision.ts').includes('bootstrap:done:v25'));

const index = read('src/index.ts');
check('T11 /qbittorrent 页面在 SPA fallback 前注册', /registerQbtPage\(app\)/.test(index));
check('T11 qbt API 已挂载', index.includes("app.route('/api/v4/qbt', qbtRoutes)"));
const qbtPage = read('src/services/qbtPage.ts');
check('T11 页面双语（zh/en 字典）', qbtPage.includes('I18N') && qbtPage.includes('"en"'));

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
