#!/usr/bin/env node
/**
 * 一条命令完成部署（CI 友好，专为 Cloudflare Workers Builds 这类
 * 「构建命令 + 部署命令」两格配置的场景设计）：
 *
 *   1. 按 `KV_COUNT` 装配 KV 绑定（scripts/setup-kv.mjs）。>5 直接拒绝构建。
 *      然后逐个 namespace「不存在就创建」，把真实 ID 回填进 wrangler.toml。
 *   2. R2 bucket 不存在就自动创建；创建失败改用无 R2 绑定部署（R2 可选）。
 *   3. 准备官方前端（缺了自动拉源码构建）。
 *   4. `wrangler deploy` 发布；若 CI 环境变量里给了 SITE_URL / FRONTEND_URL，
 *      用 --var 覆盖 wrangler.toml 里的空值，无需改文件。
 *   5. 若 CI 环境变量里给了 DATABASE_URL，部署成功后自动 `wrangler secret put`
 *      写进 Worker 运行时，面板里连 Secret 都不用手动加。
 *      多库容灾的备库连接串（DATABASE_URL_2..5）同样在这里写入。
 *
 * 认证：Cloudflare Workers Builds 会自动注入 API token，本机手工跑则需要
 * 先 `npx wrangler login`。任何一步失败都会带出真实报错并以非零码退出，
 * 让构建日志直接看到原因。
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { decideR2Binding, stripR2Binding, addR2Binding, R2_BUCKET as BIND_BUCKET } from './lib/r2-binding.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOML_PATH = path.join(ROOT, 'wrangler.toml');
const WORKER_NAME = 'cloudreve-worker';
const R2_BUCKET = 'cloudreve-worker';

/** 占位符前缀：setup-kv.mjs 写进 wrangler.toml 的待填 ID 都含这段。 */
const KV_PLACEHOLDER_MARK = 'REPLACE_WITH_YOUR_KV';

function run(cmd, args, { input } = {}) {
  const r = spawnSync(cmd, args, {
    cwd: ROOT,
    encoding: 'utf8',
    input,
    shell: process.platform === 'win32',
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
    console.error(`\n✘ ${label} failed (exit ${r.code}):\n${r.all}`);
    process.exit(r.code);
  }
  return r;
}

/** npx 在 Windows 上需要 shell；CI 是 Linux。 */
function npxArgs(args) {
  return process.platform === 'win32' ? args : ['--yes', 'wrangler', ...args];
}
const NPX = process.platform === 'win32' ? 'npx.cmd' : 'npx';

/**
 * 从 wrangler 输出里提取 JSON 数组。stdout 可能混着警告横幅
 * （如 `[wrangler warn]`，同样在行首），所以逐个行首 `[` 尝试解析，
 * 第一个能完整解析成数组的生效；都没有返回 null，不抛错。
 */
function extractJsonArray(text) {
  for (const m of text.matchAll(/^\[/gm)) {
    const start = m.index;
    const end = text.lastIndexOf(']');
    if (end <= start) continue;
    try {
      const parsed = JSON.parse(text.slice(start, end + 1));
      if (Array.isArray(parsed)) return parsed;
    } catch {
      /* 换下一个行首 [ 继续 */
    }
  }
  return null;
}

console.log('▶ 1/6 checking KV namespaces…');

// 先按 KV_COUNT 装配绑定（超过 5 直接拒绝构建，见该脚本的说明）。
runOrDie(
  process.execPath,
  [path.join(ROOT, 'scripts', 'setup-kv.mjs')],
  '装配 KV 绑定（setup-kv.mjs）',
);

let toml = readFileSync(TOML_PATH, 'utf8');

/**
 * 找出 toml 里所有待填的 KV 绑定：`binding = "KV"` / `KV_1` / `KV_2` ...
 *
 * 每个绑定要独立创建一个 namespace（不能再像以前那样只处理一个 KV）。
 * 用行首锚定的正则逐块匹配，拿到的顺序就是文件里的顺序。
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
  (b) => b.id.includes('REPLACE_WITH_YOUR_KV') || b.previewId.includes('REPLACE_WITH_YOUR_KV'),
);

if (bindingsNeedingWork.length === 0) {
  console.log(`  wrangler.toml already has real KV IDs - skipping provisioning.`);
} else {
  console.log(`  pending provisioning: ${bindingsNeedingWork.length} (${bindingsNeedingWork.map((b) => b.binding).join(', ')}`);

  // 一次性列出全部 namespace，避免每个绑定都打一次 CLI。
  const list = run(NPX, npxArgs(['kv', 'namespace', 'list']));
  const existing = list.code === 0 ? extractJsonArray(list.stdout) : null;
  const allNs = Array.isArray(existing) ? existing : [];

  /** 按标题找 namespace：优先 `<worker>-<binding>`，兼容裸标题 / 无 worker 前缀。 */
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
      console.log(`  ${WORKER_NAME}-${b.binding} not found - creating…`);
      const created = run(NPX, npxArgs(['kv', 'namespace', 'create', b.binding]));
      if (created.code === 0) {
        const m = created.all.match(/id\s*=\s*"([0-9a-f]{32})"/i);
        if (!m) {
          console.error(`\n✘ cannot parse ID for ${b.binding} from wrangler output: \n${created.all}`);
          process.exit(1);
        }
        nsId = m[1];
      } else if (/already exists|10013/i.test(created.all)) {
        // 撞名：回列表里找一遍再复用
        const relist = run(NPX, npxArgs(['kv', 'namespace', 'list']));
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
          console.error(`\n✘ ${b.binding} exists but is missing from the list: \n${created.all}`);
          process.exit(created.code || 1);
        }
        console.log(`  namespace with same name exists (${hit.id}) - reusing.`);
        nsId = hit.id;
      } else {
        console.error(`\n✘ failed to create KV namespace ${b.binding} (exit ${created.code}): \n${created.all}`);
        process.exit(created.code || 1);
      }
    } else {
      console.log(`  ${b.binding} already exists (${nsId}) - reusing.`);
    }

    // 精确替换**这一个**绑定的 id / preview_id（按 binding 名定位，不用全局替换，
    // 否则多个绑定的占位符会互相覆盖）。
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

console.log('▶ 2/6 checking R2 (optional, unbound by default)…');
{
  // R2 is one of several storage backends and is NOT required. Many accounts
  // (especially new ones without a payment method) have no R2 at all. A binding
  // to a bucket that does not exist makes `wrangler deploy` fail outright with
  // code 10085, so the binding must only be present when the bucket is usable.
  //
  //   R2_BIND=1 → require R2: ensure the bucket exists and keep/add the binding
  //   R2_BIND=0 → never bind R2: strip the binding
  //   unset     → auto: bind only if the bucket exists or can be created
  //
  // The auto default is what makes a fresh account deploy cleanly while an
  // existing deployment that already has R2 keeps its binding (and its files).
  const mode = (process.env.R2_BIND ?? '').trim();
  let toml = readFileSync(TOML_PATH, 'utf8');

  // A successful list is authoritative. Only create when the bucket is missing.
  let bucketExists = false;
  let createSucceeded = false;
  let createOutput = '';
  if (mode !== '0') {
    const list = run(NPX, npxArgs(['r2', 'bucket', 'list']));
    if (list.code === 0) {
      const arr = extractJsonArray(list.stdout);
      bucketExists = Array.isArray(arr) && arr.some((b) => b?.name === R2_BUCKET);
    }
    if (bucketExists) {
      console.log(`  ${R2_BUCKET} already exists.`);
    } else {
      const created = run(NPX, npxArgs(['r2', 'bucket', 'create', R2_BUCKET]));
      createSucceeded = created.code === 0;
      createOutput = created.all;
      if (createSucceeded || /already exists|10041/i.test(created.all)) {
        console.log(`  ${R2_BUCKET} ready.`);
      } else {
        console.error(`  ⚠ R2 bucket unavailable (exit ${created.code}) - deploying without R2.`);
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

console.log('▶ 3/6 preparing frontend (frontend/ - falls back to a source build if missing)…');
runOrDie(process.execPath, [path.join(ROOT, 'scripts', 'fetch-frontend.mjs')], '准备官方前端');

console.log('▶ 4/6 publishing Worker…');
{
  // `--minify`：Workers 冷启动要下载并解析整个脚本，体积是冷启动的主要成本。
  // 实测（wrangler 4.173）：index.js 1.96 MB / gzip 512 KB → 1.04 MB / gzip 333 KB。
  // 顺带把 3 MB（免费档）单脚本上限的余量从 1 MB 拉到 2 MB。EdgeOne / ESA 的
  // 构建脚本本来就开了 minify，这里只是把 Cloudflare 对齐。
  // ⚠️ 不能写成 wrangler.toml 的 `[build] minify`：v4 已删掉这个字段，会报
  // "Unexpected fields found in build field" 并静默忽略。
  const args = ['deploy', '--minify'];
  for (const key of ['SITE_URL', 'FRONTEND_URL']) {
    const v = process.env[key];
    // wrangler --var 会覆盖 toml 里的 [vars]，只在 CI 环境变量真的给了值时传
    if (v && v.trim()) args.push('--var', `${key}:${v.trim()}`);
  }
  const deployed = runOrDie(NPX, npxArgs(args), 'wrangler deploy');
  console.log(deployed.stdout.trimEnd());
}

{
  // 主库 + 备库连接串。备库是可选的，有多少写多少。
  const secrets = [
    'DATABASE_URL',
    'DATABASE_URL_2',
    'DATABASE_URL_3',
    'DATABASE_URL_4',
    'DATABASE_URL_5',
  ].filter((k) => process.env[k]?.trim());

  if (secrets.length === 0) {
    console.log('▶ 5/6 skipping Secret (DATABASE_URL not present in the CI environment).');
    console.log('  Add DATABASE_URL in the Cloudflare dashboard: Worker -> Settings -> Variables and Secrets.');
  } else {
    console.log(`▶ 5/6 writing ${secrets.length} database secrets…`);
    for (const key of secrets) {
      // secret put 非交互时从 stdin 读值；失败不阻断（也许面板里已手动设过）
      const r = run(NPX, npxArgs(['secret', 'put', key]), {
        input: `${process.env[key]}\n`,
      });
      console.log(
        r.code === 0 ? `  ${key} 已写入。` : `  ${key} 写入失败（可忽略，若面板里已设置）：\n${r.all}`,
      );
    }
    if (secrets.length > 1) {
      console.log(`  configured ${secrets.length - 1} backup database(s).`);
    }
  }
}

/**
 * KV 缓存清理：必须在**新 Worker 发布成功之后**执行。
 * 旧版在部署前清缓存，一旦 deploy 失败就是「生产缓存已清空 + 代码还是旧的」
 * ——最糟的中间态。现在发布成功才清，清失败也只是多一轮陈旧缓存。
 * 想彻底避免这个窗口请使用版本化缓存键（当前缓存键带内容 hash，正常升级
 * 不会复用旧值；这里是补救性清理，不是正确性依赖）。
 */
if (process.env.KV_PURGE_AFTER_DEPLOY !== '0') {
  const r = run(process.execPath, [path.join(ROOT, 'scripts', 'kv-purge-refill.mjs')]);
  console.log(r.all.trimEnd());
  if (r.code !== 0) {
    console.log('  (cache purge failed after deploy - at worst one stale round)');
  }
}

console.log('\n✅ deploy finished.');
