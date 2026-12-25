#!/usr/bin/env node
/**
 * 确保仓库根目录下有官方前端构建产物（frontend/），供 wrangler.toml 的
 * [assets] 使用。前端源码不入库，按以下顺序获取：
 *
 *   1. frontend/index.html 已存在 → 直接用（上次构建/部署留下的产物）。
 *   2. 本仓库 GitHub Release 里的预构建包（每次构建新建一个 release，
 *      tag 形如 frontend-20261129-57）→ 下载解压，秒级完成。
 *      私有仓库或没发过 Release 会 404，自动走 3。
 *   3. 拉取上游 cloudreve/frontend 源码（固定 COMMIT，与上游 .gitmodules
 *      一致），在本机/构建机上 yarn install + vite build。
 *
 * `npm run build` 和 `npm run deploy` 都会先跑本脚本，所以 Cloudflare
 * 面板的两格命令不需要变。任何一步失败都会带出真实报错并以非零码退出。
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * 前端产物有三个版本（build-frontend.yml 在 Actions 里各构建一份发 Release）：
 *   cloudflare  带全部补丁 + _headers(CF immutable 缓存) + 白屏自愈脚本。默认。
 *   universal   带前端源码补丁，但不带 CF 专有的 _headers / 自愈脚本。
 *               EdgeOne 在 edgeone.json 里自己声明了 /assets/* 缓存，ESA 也是
 *               自己的静态配置；CF 那套自愈是治 SPA fallback 回 200 HTML 的坑，
 *               别的平台没这毛病，带过去只会多一次无意义的 6s 定时检查。
 *   vanilla     纯上游 092c1f54，一个补丁都不叠（对照/回滚用）。
 *
 * 本地开发默认 cloudflare；CI 的 build-frontend 工作流显式传三个值。
 */
/**
 * OPEN_VIP：构建时选前端版本。
 *
 *   OPEN_VIP=1  → 我们的补丁版（cloudflare / universal），解锁完整功能。
 *   OPEN_VIP=0 或其他值 / 不设 → 官方原版（vanilla），只有开源版功能。
 *
 * 主名字是 OPEN_VIP（下划线）—— Cloudflare Workers / EdgeOne / ESA 的变量名
 * 只认下划线，连字符在 CF 里识别不了。`OPEN-VIP` 只作为老配置的兼容别名保留，
 * 两个都设时以 OPEN_VIP 为准。
 *
 * FRONTEND_VARIANT 是平台侧的底层选择（cloudflare / universal / vanilla）。
 * 没设 OPEN_VIP 时尊重它 —— CI 的 build-frontend 三个变体就是靠它并行出包的。
 */
const OPEN_VIP = (process.env.OPEN_VIP ?? process.env['OPEN-VIP'] ?? '').trim();
const VIP_ON = OPEN_VIP === '1';
const platformVariant = process.env.FRONTEND_VARIANT;
// OPEN_VIP 明确设了值时它才是用户意图，覆盖平台默认：
//   OPEN_VIP=0（或任何非 1 的值）→ vanilla，哪怕平台想用 cloudflare/universal；
//   OPEN_VIP=1 → 补丁版，平台是 EO（universal）就用 universal，否则 cloudflare。
const explicitVip = OPEN_VIP !== '';
const VARIANT = explicitVip
  ? VIP_ON
    ? platformVariant === 'universal'
      ? 'universal'
      : 'cloudflare'
    : 'vanilla'
  : ['cloudflare', 'universal', 'vanilla'].includes(platformVariant)
    ? platformVariant
    : 'vanilla';
const TARGET = path.join(ROOT, 'frontend');
const TARBALL_PATH = path.join(ROOT, '_frontend.tar.gz');
const SRC_DIR = path.join(ROOT, '_frontend-src');

/** 上游 .gitmodules 固定的前端提交，更新前端版本就改这里。 */
const COMMIT = 'cfa94b3f6156f81af1df69e8ec580a69e4276007';
const UPSTREAM_TARBALL = `https://codeload.github.com/cloudreve/frontend/tar.gz/${COMMIT}`;

/**
 * 预构建包挂在「每次构建新建的那个 release」上（tag 形如
 * `frontend-20261129-57`），所以优先用 `releases/latest/download` —— GitHub
 * 会把它解析到最新的一个非预发布 release，不需要知道具体 tag。
 *
 * 找不到时再查一次 API 往更早的 release 里翻：分支构建也会发 release，
 * 如果最新那个是别的补丁指纹构建的，main 需要的包就在更前面的某个 release 里。
 * `FRONTEND_RELEASE_TAG` 可以强制指定（回滚到某个旧包时用）。
 */
function releaseDownloadUrl(slug, asset, tag) {
  const pinned = (tag ?? process.env.FRONTEND_RELEASE_TAG ?? '').trim();
  return pinned
    ? `https://github.com/${slug}/releases/download/${pinned}/${asset}`
    : `https://github.com/${slug}/releases/latest/download/${asset}`;
}

/** 在最近若干个 release 里找带这个包的 tag。失败（离线 / 限流）就返回 null。 */
async function findAssetReleaseTag(slug, asset, limit = 10) {
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '';
  try {
    const res = await fetch(`https://api.github.com/repos/${slug}/releases?per_page=${limit}`, {
      headers: {
        Accept: 'application/vnd.github+json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
    if (!res.ok) return null;
    const rels = await res.json();
    for (const r of rels) {
      if (Array.isArray(r.assets) && r.assets.some((a) => a.name === asset)) return r.tag_name;
    }
  } catch {
    /* 交给源码构建兜底 */
  }
  return null;
}

/**
 * 预构建包名 = commit + 补丁内容哈希。
 *
 * 只带 commit 是不够的：`frontend-patches/` 改了（比如这次的 PWA 预缓存裁剪），
 * 包的**内容**就变了，但名字没变，CI 与 Cloudflare 会继续命中旧包 —— 改了等于
 * 没改。把补丁内容的指纹并进名字，改补丁自动生成新包。
 */
/**
 * 产物配方版本。只在改动「写进预构建包的内容」时 bump：
 * patchIndexHtml / writeHeaders / 自愈脚本 / 占位符填充规则。
 * 纯获取逻辑（下载重试、OPEN_VIP 开关、日志）不影响产物，别动它。
 */
const BUILD_RECIPE = 4;

function patchFingerprint(variant = VARIANT) {
  const dir = path.join(ROOT, 'frontend-patches');
  if (!existsSync(dir)) return 'none';
  const files = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : 1,
    )) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else files.push(p);
    }
  };
  walk(dir);
  const h = createHash('sha256');
  for (const f of files) {
    h.update(path.relative(dir, f).replaceAll('\\', '/'));
    // 统一换行再哈希：Windows 工作区是 CRLF、CI 检出是 LF，不统一的话同一份
    // 补丁在两个平台算出不同包名，本机会永远下载不到 CI 发的包。
    h.update(readFileSync(f, 'utf8').replaceAll('\r\n', '\n'));
  }
  // ⚠️ 不要把本脚本全文算进指纹：改个日志/开关/下载重试就会让包名全变，
  // CI 里 fetch 找新包、build-frontend 还没产出 → 404 → 退回慢速源码构建。
  // 真正影响预构建包内容的是 frontend-patches/** 和下面的配方版本。
  // 改了 patchIndexHtml / writeHeaders / 自愈脚本等「产物生成逻辑」时，
  // 手动 bump BUILD_RECIPE，让包重建；日常改获取逻辑不动它。
  h.update(`recipe:${BUILD_RECIPE}`);
  // 三个版本共用一套补丁目录，指纹必须把版本算进去，否则 vanilla 和
  // cloudflare 会算出同一个包名，Release 上互相覆盖。
  h.update(`variant:${variant}`);
  return h.digest('hex').slice(0, 8);
}

/**
 * 包名：`<平台>-frontend-<commit7>-<补丁指纹>.tar.gz`。
 *
 * 平台放最前面，一是 Release 资产列表里按名字排序就能把同一平台的包聚在
 * 一起，二是下载/排查时一眼能看出这个包是给哪个平台用的（以前平台夹在
 * 中间，`frontend-c7b6fa5-cloudflare-xxxx` 那种名字扫一眼分不出来）。
 */
const RELEASE_ASSET = `${VARIANT}-frontend-${COMMIT.slice(0, 7)}-${patchFingerprint()}.tar.gz`;

/**
 * 本地产物版本戳。
 *
 * 「frontend/index.html 存在就直接复用」是快路径，但它分不清「同一份包」和
 * 「上一代的包」。本地拿旧包生成产物，CI 用新包重算一次就是 diff，于是每次
 * push 都会追加一条 `[skip ci]` 产物提交 —— Cloudflare 构建面板上那条被跳过
 * 的重复记录，以及仓库产物在两个前端变体之间来回跳，都是这个引起的。
 *
 * 戳里记「这份产物对应的包名」。匹配就复用（上游和补丁都没动，不该白下 16MB），
 * 不匹配才重新获取。
 */
const STAMP = path.join(TARGET, '.artifact');

function writeStamp(value) {
  try {
    writeFileSync(STAMP, `${value}\n`);
  } catch {
    /* 戳写不进去不影响产物本身 */
  }
}

// `node scripts/fetch-frontend.mjs --asset-name [variant]`：只打印包名，给 CI 用，
// 避免 CI 里再复刻一遍命名规则（复刻必然漂移）。
// 传 variant 时临时覆盖环境变量，让工作流能一次拿到三个版本的包名。
if (process.argv.includes('--asset-name')) {
  const idx = process.argv.indexOf('--asset-name');
  const want = process.argv[idx + 1];
  if (want && ['cloudflare', 'universal', 'vanilla'].includes(want)) {
    console.log(`${want}-frontend-${COMMIT.slice(0, 7)}-${patchFingerprint(want)}.tar.gz`);
  } else {
    console.log(RELEASE_ASSET);
  }
  process.exit(0);
}

// Low-key build log: variant only, no mention of patch/VIP semantics.
// (--asset-name exits above, so its output stays clean.)
console.log(`  frontend variant: ${VARIANT}`);

/** npx 在 Windows 上需要 shell；CI 是 Linux。 */
const NPX = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const npxArgs = (args) => (process.platform === 'win32' ? args : ['--yes', ...args]);

function run(cmd, args, { cwd, env } = {}) {
  const r = spawnSync(cmd, args, {
    cwd: cwd || ROOT,
    encoding: 'utf8',
    env: { ...process.env, ...env },
    shell: process.platform === 'win32',
  });
  return { code: r.status ?? 1, all: `${r.stdout || ''}${r.stderr || ''}`, stdout: r.stdout || '', stderr: r.stderr || '' };
}

function runOrDie(cmd, args, label, opts) {
  console.log(`  $ ${cmd} ${args.join(' ')}`);
  const r = run(cmd, args, opts);
  if (r.code !== 0) {
    console.error(`\n✘ ${label} failed (exit ${r.code}):\n${r.all}`);
    process.exit(r.code);
  }
  return r;
}

function cleanup() {
  rmSync(TARBALL_PATH, { force: true });
  rmSync(SRC_DIR, { recursive: true, force: true });
}

/**
 * Validate tar entries before extraction. Release assets and upstream
 * archives are external downloads; tar would happily write `../` or absolute
 * paths outside the workspace. Refuse traversal entries, absolute or drive
 * paths, multi-root archives and symlink/hardlink entries.
 */
function assertSafeTar(tarball, { cwd }) {
  const listed = run('tar', ['-tzf', tarball], { cwd });
  if (listed.code !== 0) {
    console.error(`\n✘ cannot read archive ${tarball}:\n${listed.all}`);
    process.exit(listed.code || 1);
  }
  const entries = listed.stdout.split('\n').map((l) => l.replace(/\r$/, '')).filter((l) => l.trim().length > 0);
  if (entries.length === 0) {
    console.error(`\n✘ archive ${tarball} is empty`);
    process.exit(1);
  }
  const roots = new Set();
  for (const name of entries) {
    if (name.startsWith('/') || /^[A-Za-z]:/.test(name) || name.includes('\\')) {
      console.error(`\n✘ archive ${tarball} contains an absolute or non-POSIX path: ${name}`);
      process.exit(1);
    }
    if (name.split('/').includes('..')) {
      console.error(`\n✘ archive ${tarball} contains a path traversal entry: ${name}`);
      process.exit(1);
    }
    roots.add(name.split('/')[0]);
  }
  if (roots.size !== 1) {
    console.error(`\n✘ archive ${tarball} must contain exactly one top-level directory, found: ${[...roots].join(', ')}`);
    process.exit(1);
  }
  const verbose = run('tar', ['-tvzf', tarball], { cwd });
  if (verbose.code === 0) {
    for (const line of verbose.stdout.split('\n')) {
      const trimmed = line.trim();
      if (/^[lh][rwxStTs-]{9}/.test(trimmed)) {
        console.error(`\n✘ archive ${tarball} contains a link entry (rejected): ${trimmed.slice(0, 120)}`);
        process.exit(1);
      }
    }
  }
}

/**
 * 解析 owner/repo，用来拼 Release 预构建包的下载地址。
 *
 * 坑：CI 检出时 `git remote get-url origin` 常常**没有 `.git` 后缀**
 * （GitHub Actions 的 actions/checkout 就是这样），也可能带
 * `x-access-token:` 前缀或 `git@github.com:` 形式。老写法
 * `([^/.]+)\.git` 强制要求 `.git` 结尾，匹配失败就让整个 Release 快路径
 * 被静默跳过，每次都退回源码现构建 —— 白白多花 1~3 分钟。
 *
 * 这里优先用 GitHub Actions 直接给的 GITHUB_REPOSITORY，再退回一个
 * 容忍多种形式的正则（.git 可选、token 前缀无所谓、结尾斜杠无所谓）。
 */
function detectRepoSlug() {
  const gh = (process.env.GITHUB_REPOSITORY || '').trim();
  if (/^[^/\s]+\/[^/\s]+$/.test(gh)) return gh;
  const raw = run('git', ['remote', 'get-url', 'origin']).all.trim();
  const m = raw.match(/github\.com[/:]([^/\s]+)\/([^/\s]+)/);
  if (!m) return null;
  return `${m[1]}/${m[2].replace(/\.git$/, '')}`;
}

/**
 * 带重试地下载预构建包。CI 出网偶发抖动很常见（DNS、TLS、以及 GitHub
 * Release 会 302 到 objects.githubusercontent.com，半路断流），一次 fetch
 * 拿到非 200 就被判成「没有预构建包」会直接退回源码现构建，白白多花好几分钟。
 * 这里只对 5xx / 网络错误重试（404 / 403 是「真没有 / 没权限」，重试无意义）。
 */
/**
 * 下载预构建包。404 也要重试几次 —— GitHub 刚上传完资产时，下载地址会有
 * 几秒到几十秒的传播延迟（这时文件其实已经存在了，只是边缘还回 404）。
 *
 * 传 token：仓库改私有、或者匿名下载被 GitHub 限流时，带上 `GH_TOKEN` /
 * `GITHUB_TOKEN` 就能继续走快路径（公开仓库匿名也能下，不带也一样）。
 *
 * ⚠️ 要认清一个正常现象：**改动 frontend-patches 的那一次提交，这个包必然不存在**
 * —— 包名里带补丁哈希，而这个包正是由「这次构建」产出的。所以第一次构建走源码
 * 构建是设计如此，不是配置错了；下一次同指纹的构建才会命中。
 */
async function fetchWithRetry(url, attempts = 4) {
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '';
  const headers = token ? { Authorization: `Bearer ${token}` } : undefined;
  let status = 0;
  for (let i = 1; i <= attempts; i += 1) {
    try {
      const res = await fetch(url, { redirect: 'follow', headers });
      if (res.ok) return res;
      status = res.status;
      // 401/403/404 都是确定性失败：重试救不回来。404 在这里的含义是
      // 「这个指纹的包还没发」，后面有 findAssetReleaseTag 翻历史 release、
      // 再往后有源码构建兜底；在这里空等 6/12/18s 纯属浪费构建时间。
      if (res.status !== 404) return res;
      if (res.status === 404) break;
    } catch {
      status = 0;
    }
    if (i < attempts) await new Promise((r) => setTimeout(r, 3000 * i));
  }
  console.log(`  (prebuilt bundle download failed, last error: ${status ? `HTTP ${status}` : 'network error'})`);
  return { ok: false, status };
}

/**
 * 公开反代前缀。直连 GitHub Release 在国内网络下经常 TLS 断流 / 超时 / 被
 * 限流，而这几个站点把同一份资产原样转出来。按顺序试，谁先成功用谁。
 *
 * 只在**非 404** 的失败上启用：404 的含义是「这个指纹的包还没发」，换镜像
 * 一样是 404，纯浪费几十秒构建时间。
 *
 * 顺序按可用性排：gh-proxy.com 对 `releases/latest/download` 的 302 支持最好，
 * ghfast.top 次之，ghproxy.net / gh-proxy.net 作最后兜底。
 */
const MIRROR_PREFIXES = [
  'https://gh-proxy.com/',
  'https://ghfast.top/',
  'https://ghproxy.net/',
  'https://gh-proxy.net/',
];

/**
 * 下载预构建包：先直连，连不上再走镜像。
 *
 * 返回值与 `fetchWithRetry` 一致（ok / status），好让调用方沿用原来那套
 * 「404 → 翻更早的 release → 源码构建」的分支。
 */
async function fetchRelease(url, attempts = 3) {
  const direct = await fetchWithRetry(url, attempts);
  if (direct.ok || direct.status === 404) return direct;

  const why = direct.status ? `HTTP ${direct.status}` : 'network error';
  for (const prefix of MIRROR_PREFIXES) {
    const mirror = `${prefix}${url}`;
    let hostName = prefix;
    try {
      hostName = new URL(mirror).host;
    } catch {
      /* 打日志用原前缀 */
    }
    console.log(`  direct download failed (${why}), trying mirror ${hostName}…`);
    const r = await fetchWithRetry(mirror, 2);
    if (r.ok) {
      console.log(`  ✅ downloaded via mirror ${hostName}.`);
      return r;
    }
    if (r.status === 404) {
      // 镜像也说没有 → 包确实还没发布，别再逐个试别的镜像。
      console.log(`  mirror ${hostName} also returned 404 - bundle not published yet.`);
      return r;
    }
  }
  console.log('  all mirrors failed.');
  return direct;
}

/**
 * 官方前端的 index.html 是个模板：{siteName} / {pwa_small_icon} /
 * var(--defaultThemeColor) 这些占位符在原版里由 Go 后端运行时填充
 * （middleware/frontend.go），静态部署拿不到这一步，浏览器会直接看到
 * "{siteName}" 字面量、favicon 指向不存在的地址。这里按原版
 * inventory/setting.go 的默认值填充（幂等：已填充过的文件不再变动）。
 * 管理后台改站点名后，PWA 名称与站内标题跟随设置 —— manifest.json 由
 * Worker 动态生成，页面标题由前端应用加载配置后自行更新。
 */
function patchIndexHtml({ platformExtras = true } = {}) {
  const file = path.join(TARGET, 'index.html');
  if (!existsSync(file)) return;
  const html = readFileSync(file, 'utf8');
  const patched = html
    .replaceAll('{siteName}', 'Cloudreve')
    .replaceAll('{siteDes}', 'Cloudreve')
    .replaceAll('{siteScript}', '')
    .replaceAll('{pwa_small_icon}', '/static/img/favicon.ico')
    .replaceAll('{pwa_medium_icon}', '/static/img/logo192.png')
    .replaceAll('var(--defaultThemeColor)', '#1976d2')
    // 上游模板里 theme-color 是空的 —— 手机浏览器的地址栏/状态栏取不到颜色，
    // 显示成默认灰白。填上同一个主题色，和 PWA manifest 保持一致。
    .replace('<meta name="theme-color" content="" />', '<meta name="theme-color" content="#1976d2" />');

  // 预加载入口脚本：Vite 只 modulepreload 了 common/react 两个分片，
  // 1.5MB 的主包没有预加载，Lighthouse 会报「Preload key requests」。
  // 显式加一条 preload 并给入口标 fetchpriority=high，让主包尽早并行下载。
  // preload 与 module 脚本是同源 URL，浏览器不会重复下载。
  const entryMatch = patched.match(/<script[^>]*\ssrc="(\/assets\/index-[^"]+\.js)"[^>]*>/);
  let finalHtml = patched;
  if (entryMatch) {
    const entrySrc = entryMatch[1];
    const newEntry = entryMatch[0].includes('fetchpriority')
      ? entryMatch[0]
      : entryMatch[0].replace('<script', '<script fetchpriority="high"');
    const preload = `<link rel="preload" as="script" crossorigin href="${entrySrc}">`;
    if (!finalHtml.includes(preload)) {
      finalHtml = finalHtml.replace(entryMatch[0], `${preload}\n  ${newEntry}`);
    }
  }

  // 预加载正文字体：vite.config.ts 把样式表改成 `media="print" onload` 异步加载
  // （不阻塞首屏），代价是字体文件要等 CSS 下载并应用后才被发现 —— 手机上
  // 正文先渲染成系统字体再跳变，既慢又晃。这里按产物里真实存在的文件名硬预加载
  // Roboto 的 400/500 两个 latin 子集（首屏只有这两档字重）。
  for (const font of findRobotoLatinFonts()) {
    const tag = `<link rel="preload" as="font" type="font/woff2" crossorigin href="/assets/${font}">`;
    if (finalHtml.includes(tag)) continue;
    finalHtml = finalHtml.replace('</head>', `  ${tag}\n  </head>`);
  }

  // 首屏遮罩的 logo 不做 preload。原来这里注入了一条 `as="image"` 的预加载，
  // 想让它比 CSS 背景图早一点开始下载，但 Chrome 判定「preload 后在 load 事件
  // 几秒内没有被使用」—— CSS background-image 不算使用 —— 于是每次打开页面
  // 控制台都有一条 preload 警告。收益只有几十毫秒，噪音是确定的，去掉。
  // 顺带清掉旧产物里可能烘焙过的同一条（改 HTML 的规则换了，老包不一定重生成）。
  finalHtml = finalHtml.replace(
    /\s*<link rel="preload" as="image" href="\/static\/img\/logo192\.png">/,
    '',
  );

  // 站点图标运行时同步：服务端 applySiteIcons 只覆盖走 Worker 的路由（CF 的 /、
  // EO 的函数路由）。CF 的 /home 等前端路由、EO 的 / 都由静态层直接吐 index.html，
  // 替换代码没跑，标签页/加载页一直是默认图标。这段脚本读 /manifest.json（两个
  // 平台都走 Worker、返回后台设置里的 pwa_small_icon / pwa_medium_icon）自己替换，
  // 全是官方原版那两个变量，不引入新东西。sessionStorage 缓存上次结果先同步替换，
  // 避免每次导航都先闪一下默认图标。三个 variant 都注入，CF/EO 行为完全一致。
  const iconsTag = `<script>${SITE_ICONS_SYNC_SCRIPT}</script>`;
  if (/<script>\s*\/\* __edge_site_icons \*\/[\s\S]*?<\/script>/.test(finalHtml)) {
    finalHtml = finalHtml.replace(
      /<script>\s*\/\* __edge_site_icons \*\/[\s\S]*?<\/script>/,
      iconsTag,
    );
  } else {
    finalHtml = finalHtml.replace('</head>', `  ${iconsTag}\n  </head>`);
  }

  // 语言包预取：i18next 初始化在入口 JS 执行之后，application.json（中文 45KB）
  // 的请求要再付一个往返 —— 这是首屏串行链上最后一环。这里在读 HTML 时就按
  // 「上次用的语言」prefetch，让请求与 1.5MB 入口包并行；i18next 真正请求时
  // 直接命中 HTTP 缓存（locales 带 ETag，同 URL 共享）。
  //
  // 只预取首屏两个 namespace。dashboard 已经被 i18n 补丁挪到空闲时加载，
  // 这里多预取一份就是白下 108KB。
  const prefetchTag = `<script>${LOCALE_PREFETCH_SCRIPT}</script>`;
  if (/<script>\s*\/\* __edge_locale_prefetch \*\/[\s\S]*?<\/script>/.test(finalHtml)) {
    finalHtml = finalHtml.replace(
      /<script>\s*\/\* __edge_locale_prefetch \*\/[\s\S]*?<\/script>/,
      prefetchTag,
    );
  } else {
    finalHtml = finalHtml.replace('</head>', `  ${prefetchTag}\n  </head>`);
  }

  // 自定义页脚代码运行时注入（设置键 siteScript）。见 SITE_SCRIPT_SYNC_SCRIPT。
  // 有标记就整段替换：预构建包里可能烘焙过旧版逻辑，跳过的话更新永远上不去。
  const footerTag = `<script>${SITE_SCRIPT_SYNC_SCRIPT}</script>`;
  if (/<script>\s*\/\* __edge_site_script \*\/[\s\S]*?<\/script>/.test(finalHtml)) {
    finalHtml = finalHtml.replace(
      /<script>\s*\/\* __edge_site_script \*\/[\s\S]*?<\/script>/,
      footerTag,
    );
  } else {
    finalHtml = finalHtml.replace('</body>', `  ${footerTag}\n</body>`);
  }

  // 白屏自愈只在 cloudflare 版本注入：这是治 CF Assets 的
  // `not_found_handling = "single-page-application"` 把缺失 chunk 回成 200 HTML
  // 的坑，EdgeOne/ESA 没有这个行为，注进去只会多一次无意义的 6s 定时检查。
  if (platformExtras) {
  // 白屏自愈：一旦某一版前端 JS 崩了（2026-10-26 拆 chunk 拆出循环依赖就崩过一次），
  // Service Worker 会把坏版本连同 index.html 一起预缓存下来；而它的新版本要靠页面里
  // 的「有新版本，刷新？」提示来激活 —— 页面都白屏了，提示永远弹不出来，用户就**永久
  // 卡死**，除非手动 Ctrl+F5。
  //
  // 这段内联脚本跑在入口 module 之前（module 是 defer 的），所以即使应用整体崩掉它也在：
  // 6 秒后 #root 还是空的，就把已经在等待的新 SW 直接推上去并重载一次。
  // 有 sessionStorage 兜底，只重载一次，不会循环。
  const selfHealTag = `<script>${SELF_HEAL_SCRIPT}</script>`;
  if (/<script>\s*\/\* __edge_self_heal \*\/[\s\S]*?<\/script>/.test(finalHtml)) {
    // 预构建包的 index.html 里已经烘焙过旧版自愈脚本。不能因为「有标记」就跳过，
    // 否则脚本逻辑更新后，下载旧包部署的站点永远拿不到新逻辑 —— 整段替换。
    finalHtml = finalHtml.replace(
      /<script>\s*\/\* __edge_self_heal \*\/[\s\S]*?<\/script>/,
      selfHealTag,
    );
  } else {
    finalHtml = finalHtml.replace('</body>', `  ${selfHealTag}\n</body>`);
  }
  } else {
    // universal/vanilla：上游包或别的版本的包里可能烘焙过自愈脚本，清掉
    finalHtml = finalHtml.replace(/<script>\s*\/\* __edge_self_heal \*\/[\s\S]*?<\/script>\s*/g, '');
  }

  if (finalHtml !== html) writeFileSync(file, finalHtml);
}

/**
 * 见 patchIndexHtml 里的说明。刻意保持 ES5（要跑在很老的 WebView 里）与零依赖。
 * 触发条件很窄：6 秒后应用没挂载 + 存在 waiting 的 SW，二者同时成立才动。
 */
const SELF_HEAL_SCRIPT = `/* __edge_self_heal */
(function () {
  var KEY = 'edge:selfheal';

  // 分片加载失败：部署换了前端后，老页面里的入口仍指向已被删除的 chunk；
  // 加上 Assets 的 SPA 回落会把 index.html 当成 JS 返回，动态 import 直接报
  // "Failed to fetch dynamically imported module"。这里注销 Service Worker、
  // 清空 Cache Storage，再整页重载一次，拿到新的 index.html 和当前构建的分片。
  // sessionStorage 兜底，只自愈一次，避免死循环。
  function heal() {
    if (sessionStorage.getItem(KEY) === '1') return;
    sessionStorage.setItem(KEY, '1');
    var reload = function () { location.reload(); };
    var clearCaches = function () {
      if (!('caches' in window)) { reload(); return; }
      caches.keys().then(function (keys) {
        return Promise.all(keys.map(function (k) { return caches.delete(k); }));
      }).then(reload, reload);
    };
    if (!('serviceWorker' in navigator) || !navigator.serviceWorker.getRegistrations) {
      clearCaches();
      return;
    }
    navigator.serviceWorker.getRegistrations().then(function (regs) {
      return Promise.all(regs.map(function (r) { return r.unregister(); }));
    }).then(clearCaches, clearCaches);
  }

  window.addEventListener('vite:preloadError', function (e) {
    if (e && e.preventDefault) e.preventDefault();
    heal();
  });

  if (!('serviceWorker' in navigator) || !navigator.serviceWorker.getRegistration) return;
  setTimeout(function () {
    var root = document.getElementById('root');
    if (root && root.childElementCount > 0) return; // app booted normally
    navigator.serviceWorker.getRegistration().then(function (reg) {
      if (!reg || !reg.waiting) return; // no waiting version - leave the page alone
      sessionStorage.setItem(KEY, '1');
      reg.waiting.postMessage({ type: 'SKIP_WAITING' });
      // 不用等 controllerchange：sw.js 没开 clientsClaim，现有页面不会立刻换
      // controller，但 reload 之后发起的导航一定走已激活的新版本。
      setTimeout(function () { location.reload(); }, 800);
    }).catch(function () {});
  }, 6000);
})();`;

/**
 * 自定义页脚代码的运行时注入（后台「站点信息 → 自定义页脚」，设置键 siteScript）。
 *
 * 原版 Go 在 middleware/frontend.go 每次返回 index.html 时把模板里的
 * `{siteScript}` 换成这段内容。边缘版是静态前端，构建期只能填空串，服务端
 * 替换又只覆盖走 Worker 的 HTML 路由 —— 静态层直出的页面（CF 的 /home 等
 * 前端路由、EO 的全部页面）拿不到，后台填了页脚代码却毫无变化。
 *
 * 这里运行时拉 /api/v4/site/footer 自己插到 body 末尾，三个平台、所有路由一致。
 * innerHTML 插进来的 <script> 是惰性的不会执行，所以脚本节点要逐个重建。
 * ES5、零依赖。
 */
const SITE_SCRIPT_SYNC_SCRIPT = `/* __edge_site_script */
(function () {
  var ENDPOINT = '/api/v4/site/footer';
  var applied = null;
  var nodes = [];

  function clear() {
    for (var i = 0; i < nodes.length; i++) {
      if (nodes[i].parentNode) nodes[i].parentNode.removeChild(nodes[i]);
    }
    nodes = [];
  }

  function apply(html) {
    if (html === applied) return;
    applied = html;
    clear();
    if (!html) return;
    // 用游离容器解析，再把子节点逐个搬到 body：不额外套 div，CSS 里的
    // body > footer 这类选择器不会失效；也保住原有兄弟顺序。
    var holder = document.createElement('div');
    holder.innerHTML = html;
    var scripts = [];
    var node = holder.firstChild;
    while (node) {
      var next = node.nextSibling;
      if (node.tagName && String(node.tagName).toLowerCase() === 'script') {
        scripts.push(node);
        holder.removeChild(node);
      } else {
        document.body.appendChild(node);
        nodes.push(node);
      }
      node = next;
    }
    // 脚本最后按原顺序重建。动态插入的脚本默认 async，src 的置 false 才保序。
    for (var j = 0; j < scripts.length; j++) {
      var old = scripts[j];
      var el = document.createElement('script');
      for (var k = 0; k < old.attributes.length; k++) {
        el.setAttribute(old.attributes[k].name, old.attributes[k].value);
      }
      if (el.src) el.async = false;
      el.text = old.textContent || old.text || '';
      document.body.appendChild(el);
      nodes.push(el);
    }
  }

  function load() {
    if (!window.fetch) return;
    fetch(ENDPOINT, { headers: { Accept: 'application/json' } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) {
        if (!j || j.code !== 0 || !j.data) return;
        apply(j.data.script || '');
      })
      .catch(function () {});
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', load);
  } else {
    load();
  }
})();`;

/**
 * 站点图标运行时同步。读 /manifest.json 的前两个 icon（官方 pwa_small_icon /
 * pwa_medium_icon），替换标签页 favicon 和首屏遮罩 logo。
 *
 * 为什么需要：原版 Go 在 middleware/frontend.go 每次请求 HTML 时替换模板占位符，
 * 我们是静态前端，服务端只在走 Worker 的路由上替换了；静态层直出的页面
 * （CF /home 等前端路由、EO 的全部页面）拿到的是构建期默认图标。这段脚本让所有
 * 路由、所有平台渲染一致。ES5、零依赖，跑在入口 module 之前。
 */
/**
 * 语言包预取脚本（内联进 index.html）。
 *
 * 与 i18n.ts 里的语言列表保持一致：13 种，映射规则也和 i18next 的
 * browser-languagedetector 对齐（先看 localStorage 的 i18nextLng，再退到
 * navigator.languages / navigator.language）。
 *
 * 只用 `rel=prefetch`（最低优先级）：它不会和入口 JS 抢带宽，抢在 i18next
 * 前完成就赚一个往返，没抢到也不亏 —— 同 URL 的 HTTP 缓存是共享的。
 */
const LOCALE_PREFETCH_SCRIPT = `/* __edge_locale_prefetch */
(function () {
  var BASE = { ar: 'ar-AR', de: 'de-DE', en: 'en-US', es: 'es-ES', fr: 'fr-FR',
               it: 'it-IT', ja: 'ja-JP', ko: 'ko-KR', pl: 'pl-PL', pt: 'pt-BR', ru: 'ru-RU' };
  var lng = '';
  try { lng = localStorage.getItem('i18nextLng') || ''; } catch (e) {}
  if (!lng) lng = (navigator.languages && navigator.languages[0]) || navigator.language || 'en-US';
  lng = String(lng).toLowerCase();
  var pick;
  if (lng.indexOf('zh') === 0) pick = /tw|hk|hant/.test(lng) ? 'zh-TW' : 'zh-CN';
  else pick = BASE[lng.split('-')[0]] || 'en-US';
  var ns = ['common', 'application'];
  for (var i = 0; i < ns.length; i++) {
    var l = document.createElement('link');
    l.rel = 'prefetch';
    l.href = '/locales/' + pick + '/' + ns[i] + '.json';
    document.head.appendChild(l);
  }
})();`;

const SITE_ICONS_SYNC_SCRIPT = `/* __edge_site_icons */
(function () {
  var KEY = 'edge:siteIcons';
  var DEF_SMALL = '/static/img/favicon.ico';
  var DEF_MEDIUM = '/static/img/logo192.png';

  function esc(s) {
    return String(s).replace(/["\\\\]/g, '').replace(/[()]/g, function (c) {
      return c === '(' ? '%28' : '%29';
    });
  }

  // 三个位置：favicon link、logo 的 preload、首屏遮罩的 CSS 背景。
  function apply(small, medium) {
    if (small) {
      var link = document.querySelector('link[rel~="icon"]');
      if (link) link.href = small;
    }
    if (medium) {
      var pre = document.querySelector('link[as="image"]');
      if (pre) pre.href = medium;
      var styles = document.querySelectorAll('style');
      for (var i = 0; i < styles.length; i++) {
        var css = styles[i].textContent || '';
        if (css.indexOf('app-loader') > -1 && css.indexOf(DEF_MEDIUM) > -1) {
          styles[i].textContent = css.split(DEF_MEDIUM).join(medium);
        }
      }
      var loader = document.getElementById('app-loader');
      if (loader) {
        var logo = loader.querySelector('.logo');
        if (logo) logo.style.backgroundImage = 'url("' + esc(medium) + '")';
      }
    }
  }

  // 先用缓存同步刷一次，避免首屏闪默认图标。
  try {
    var c = JSON.parse(sessionStorage.getItem(KEY) || 'null');
    if (c && c.small && c.medium) apply(c.small, c.medium);
  } catch (e) {}

  // 再拉 manifest 校正（后台改了图标、或首次访问）。
  if (!window.fetch) return;
  fetch('/manifest.json', { cache: 'no-store' })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (m) {
      var icons = (m && m.icons) || [];
      var small = icons[0] && icons[0].src;
      var medium = icons[1] && icons[1].src;
      if (!small || !medium) return;
      // 全是默认值就不用动，省一次 DOM 写入
      if (small === DEF_SMALL && medium === DEF_MEDIUM) return;
      apply(small, medium);
      try { sessionStorage.setItem(KEY, JSON.stringify({ small: small, medium: medium })); } catch (e) {}
    })
    .catch(function () {});
})();`;

/** 在构建产物里找出 Roboto latin 的 400/500 字重文件（哈希名，必须运行时找）。 */
function findRobotoLatinFonts() {
  const assetsDir = path.join(TARGET, 'assets');
  if (!existsSync(assetsDir)) return [];
  try {
    return readdirSync(assetsDir)
      .filter((n) => /^roboto-latin-(400|500)-normal.*\.woff2$/.test(n))
      .sort();
  } catch {
    return [];
  }
}

/**
 * 给静态资源目录注入 _headers：内容哈希命名的 /assets/*（JS/CSS/字体/图片）
 * 设 `immutable` 永久缓存，让重复访问直接命中浏览器缓存、跳过 1.5MB 主包的
 * 重新下载/校验（原 Workers Assets 默认是 max-age=0，每次访问都向 CF 边缘发
 * 条件请求）。HTML 与未哈希资源保持默认 max-age=0，部署后即时更新。
 *
 * 写入位置是 assets 目录根（frontend/_headers），Workers Assets 部署时会解析
 * 它并套用到静态响应。frontend/ 不入库、由本脚本生成，所以在这里注入最稳。
 */
function writeHeaders() {
  const file = path.join(TARGET, '_headers');
  const content = [
    '# Cloudreve edge: content-hashed assets are immutable; HTML stays max-age=0 for instant updates',
    '/assets/*',
    '  Cache-Control: public, max-age=31536000, immutable',
    '',
    '# Security headers for static assets (API responses are handled by securityHeaders in src/middleware/app.ts)',
    '/*',
    '  X-Content-Type-Options: nosniff',
    '  Referrer-Policy: strict-origin-when-cross-origin',
    '  X-Frame-Options: SAMEORIGIN',
    '',
    '# Site icons / placeholders: stable filenames, rarely change; one-day cache removes the first-load revalidation',
    '/static/*',
    '  Cache-Control: public, max-age=86400',
    '',
  ].join('\n');
  writeFileSync(file, content);
}

/**
 * CF 专有的产物后处理：index.html 占位符填充/预加载/白屏自愈 + _headers 缓存头。
 * EdgeOne 在 edgeone.json、ESA 在自己的静态配置里已经声明了 /assets/* immutable，
 * 自愈脚本也是治 CF 的 SPA fallback 回 200 HTML 才需要的，别的平台别注入。
 * 但 index.html 的 `{siteName}` 等占位符是所有平台都要填的 —— 上游模板里就是
 * 空占位，不填的话三个平台的标题都是字面量 `{siteName}`。
 */
function postProcess() {
  patchIndexHtml({ platformExtras: VARIANT === 'cloudflare' });
  if (VARIANT === 'cloudflare') writeHeaders();
}

// --- 1. 已有产物 ---
// 只有「戳 == 当前应得的包名」才算命中。旧包或别的变体留下的 frontend/ 直接作废，
// 否则本地和 CI 会各用一份前端，产物永远对不上。
if (existsSync(path.join(TARGET, 'index.html'))) {
  const stamp = existsSync(STAMP) ? readFileSync(STAMP, 'utf8').trim() : '';
  if (stamp === RELEASE_ASSET) {
    console.log(`  frontend/ already present (${VARIANT}), re-applying placeholder fill.`);
    postProcess();
    process.exit(0);
  }
  console.log(`  frontend/ is stale (${stamp || 'no stamp'} != ${RELEASE_ASSET}) - refetching.`);
}
console.log('  frontend/ not found - fetching frontend bundle...');
cleanup();

// --- 2. 同仓库 Release 里的预构建包（公开仓库时走这条，秒级） ---
try {
  const slug = detectRepoSlug();
  if (!slug) {
    console.log('  could not resolve repo slug (GITHUB_REPOSITORY / git remote unavailable) - skipping prebuilt bundle.');
  }
  if (slug && process.env.CLOUDREV_FE_RELEASE !== '0') {
    const url = releaseDownloadUrl(slug, RELEASE_ASSET);
    console.log(`  trying prebuilt bundle from Release: ${url}`);
    let res = await fetchRelease(url);
    // latest 里没有（最新那个 release 是别的补丁指纹构建的）→ 往前翻几个
    if (!res.ok && !(process.env.FRONTEND_RELEASE_TAG || '').trim()) {
      const tag = await findAssetReleaseTag(slug, RELEASE_ASSET);
      if (tag) {
        console.log(`  not in latest release, trying ${tag}.`);
        res = await fetchRelease(releaseDownloadUrl(slug, RELEASE_ASSET, tag), 2);
      }
    }
    if (res.ok) {
      writeFileSync(TARBALL_PATH, Buffer.from(await res.arrayBuffer()));
      // tar 的路径参数一律用**相对名 + cwd**：Windows 自带的 bsdtar 会把
      // `F:\path` 里的冒号当成「远程主机 user@host:path」语法（报
      // "Cannot connect to F:"），绝对路径连 `-C` 也会踩。Linux 无此问题。
      assertSafeTar('_frontend.tar.gz', { cwd: ROOT });
      runOrDie('tar', ['-xzf', '_frontend.tar.gz'], 'extract frontend bundle', { cwd: ROOT });
      const inner = path.join(SRC_DIR, RELEASE_ASSET.replace('.tar.gz', ''));
      rmSync(TARGET, { recursive: true, force: true });
      cpSync(inner, TARGET, { recursive: true });
      cleanup();
      if (existsSync(path.join(TARGET, 'index.html'))) {
        // 占位符填充 / _headers 注入失败**不能**拖累快路径 —— 那只是锦上添花，
        // 抛出去会被外层 catch 捕获、误判成「Release 不可用」而退回源码构建。
        try {
          postProcess();
        } catch (e) {
          console.log(`  (placeholder fill / header injection failed, frontend itself is fine - continuing: ${e?.message || e}）`);
        }
        writeStamp(RELEASE_ASSET);
        console.log('✅ frontend ready (from Release bundle).');
        process.exit(0);
      }
      console.log('  unexpected bundle contents - falling back to source build.');
      cleanup();
    } else if (res.status === 404) {
      // Two common cases, documented so a 404 is not mistaken for an outage:
      //   1. This commit changed frontend-patches/ -> the asset name carries a
      //      new patch fingerprint and is produced by *this* build -> the first
      //      lookup is expected to 404.
      //   2. Another pipeline just published it and the CDN has not caught up
      //      (the retry above already covered that).
      console.log(
        `  prebuilt bundle does not exist yet (${RELEASE_ASSET}). ` +
          'The commit that changed frontend-patches has no bundle until this source build publishes it.',
      );
    } else {
      console.log(
        `  download failed (HTTP ${res.status}). Private repositories need GH_TOKEN on the build runner; public ones are usually a network issue.`,
      );
    }
  }
} catch (e) {
  console.log(`  Release path unavailable (${e?.message || e}) - falling back to source build.`);
}
cleanup();

// --- 3. 上游源码，本机/构建机构建 ---
console.log(`  downloading upstream source (cloudreve/frontend @ ${COMMIT.slice(0, 7)})…`);
const res = await fetch(UPSTREAM_TARBALL, { redirect: 'follow' });
if (!res.ok) {
  console.error(`✘ source download failed: HTTP ${res.status}（${UPSTREAM_TARBALL}）`);
  process.exit(1);
}
mkdirSync(SRC_DIR, { recursive: true });
// 包放进 SRC_DIR 里再解压，让 tar 的参数是纯文件名（见上面冒号问题的注释）
writeFileSync(path.join(SRC_DIR, '_frontend.tar.gz'), Buffer.from(await res.arrayBuffer()));
assertSafeTar('_frontend.tar.gz', { cwd: SRC_DIR });
runOrDie('tar', ['-xzf', '_frontend.tar.gz'], 'extract frontend source', { cwd: SRC_DIR });
const src = path.join(SRC_DIR, `frontend-${COMMIT}`);
if (!existsSync(src)) {
  console.error(`✘ source directory not found after extract: ${src}`);
  process.exit(1);
}
applyFrontendPatches(src);
const pinned = applyDependencyPins(src);

console.log('  installing frontend dependencies (~1-3 min on first run)…');
const installStart = Date.now();
// --network-timeout：CF 构建机到 npm registry 偶发抖动时，默认超时会直接
// 失败（曾出现 12 分钟后构建失败）。yarn 1 的时间戳网络错误靠它兜底。
// 有依赖钉死时不能用 --frozen-lockfile：lockfile 与 resolutions 不一致，
// yarn 会直接报「lockfile needs update」并退出。
const installArgs = ['yarn@1.22.22', 'install', '--network-timeout', '600000'];
if (!pinned) installArgs.push('--frozen-lockfile');
runOrDie(NPX, npxArgs(installArgs), 'yarn install', {
  cwd: src,
  env: { HUSKY: '0', NODE_OPTIONS: '--max-old-space-size=6144' },
});
console.log(`  yarn install done in ${Math.round((Date.now() - installStart) / 1000)}s`);

console.log('  building frontend (vite build, ~1-4 min)…');
const buildStart = Date.now();
runOrDie(NPX, npxArgs(['yarn@1.22.22', 'run', 'build']), 'yarn build', {
  cwd: src,
  env: { HUSKY: '0', NODE_OPTIONS: '--max-old-space-size=6144' },
});
console.log(`  vite build done in ${Math.round((Date.now() - buildStart) / 1000)}s`);

const built = path.join(src, 'build');
if (!existsSync(path.join(built, 'index.html'))) {
  console.error(`✘ index.html missing from build output: ${built}`);
  process.exit(1);
}

/**
 * 本地前端补丁叠加层。仓库里的 frontend-patches/ 保存了我们对官方前端源码的
 * 修改（去除 Pro 标记/弹窗、刷新 localStorage 缓存键等）。因为构建时前端源码是
 * 从上游重新拉取的，这里在拉取解压后把补丁文件覆盖到对应路径，让修改能真正上线。
 * 上游提交固定（见 COMMIT），补丁只需覆盖我们改过的文件，其余沿用上游。
 */
function applyFrontendPatches(srcDir) {
  if (VARIANT === 'vanilla') {
    console.log('  vanilla variant: skipping all frontend patches (baseline / rollback).');
    return;
  }
  const patches = path.join(ROOT, 'frontend-patches');
  if (!existsSync(patches)) return;
  console.log('  applying local frontend patches…');
  cpSync(patches, srcDir, { recursive: true, force: true });
  // 补丁目录里的 dep-pins.json 只是给下面的 applyDependencyPins() 读的配置，
  // 不该留进源码树（会被 vite 当成项目文件）。
  rmSync(path.join(srcDir, 'dep-pins.json'), { force: true });
  console.log('✅ frontend patches applied.');
}

/**
 * 依赖版本钉死（安全修复）。
 *
 * `frontend-patches/dep-pins.json` 里列的是「当前上游 lockfile 解析出来的版本
 * 有已知 CVE、而有修复版」的包。写进 package.json 的 `resolutions` 后 yarn 会
 * 强制用钉死的版本，连传递依赖一起换掉 —— 不动上游源码就能把漏洞修掉。
 *
 * 返回 true 表示这次确实改了依赖树：调用方要相应地**放弃** `--frozen-lockfile`
 * （lockfile 与 resolutions 不一致时 yarn 会直接拒绝安装）。
 */
function applyDependencyPins(srcDir) {
  const pinsFile = path.join(ROOT, 'frontend-patches', 'dep-pins.json');
  if (!existsSync(pinsFile)) return false;
  let pins;
  try {
    pins = JSON.parse(readFileSync(pinsFile, 'utf8'));
  } catch (e) {
    console.error(`✘ failed to parse frontend-patches/dep-pins.json: ${e?.message || e}`);
    process.exit(1);
  }
  const entries = Object.entries(pins || {});
  if (entries.length === 0) return false;

  const pkgPath = path.join(srcDir, 'package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  pkg.resolutions = { ...(pkg.resolutions || {}), ...pins };
  writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
  console.log(`  pinned ${entries.length} dependency versions: ${entries.map(([k, v]) => `${k}@${v}`).join(', ')}`);
  return true;
}
rmSync(TARGET, { recursive: true, force: true });
cpSync(built, TARGET, { recursive: true });
cleanup();
postProcess();
// 源码构建的产物与 Release 包不是同一份字节，戳成独立标记：下次不会误判成
// 「Release 包已就位」，但也只在同变体同补丁指纹下复用。
writeStamp(`source:${VARIANT}:${patchFingerprint()}`);

console.log(`✅ frontend ready: ${TARGET}`);
