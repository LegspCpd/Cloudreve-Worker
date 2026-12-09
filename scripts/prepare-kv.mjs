#!/usr/bin/env node
/**
 * 构建期把 wrangler.toml 里的 KV 占位符换成真实 ID。
 *
 * ## 为什么需要它
 *
 * `scripts/deploy.mjs` 已经能做这件事（创建/复用 KV → 回填 ID → 部署），但
 * **Cloudflare 面板的 Workers Builds 默认部署命令是 `npx wrangler versions
 * upload`，不经过 deploy.mjs**。于是占位符被原封不动上传，API 直接拒绝：
 *
 *   KV namespace 'REPLACE_WITH_YOUR_KV_NAMESPACE_ID_1' is not valid. [code: 10042]
 *
 * 面板里 `npm run build` 和部署命令在同一个容器、同一份工作区里先后执行，
 * 所以在 build 阶段把 ID 回填好，后面那条 `versions upload` 读到的是真实 ID。
 * 这样不需要用户去面板改部署命令。
 *
 * ## 非强制
 *
 * 拿不到凭据、列不出 namespace、创建失败 —— 一律只警告不中断构建。
 * 让构建继续跑完（产物能出、日志里能看出哪里没配上），比整条流水线红掉更
 * 容易排查。真的没法部署时，错误会由部署那一步带出来，提示也更直接。
 *
 * ## 取值优先级
 *
 *   1. 环境变量 `KV_<n>_ID` / `KV_ID`（给想显式钉死的人）
 *   2. `wrangler kv namespace list` 按标题匹配：
 *      `<worker>-<binding>` / `<binding>` / `<worker>-KV-<n>`
 *   3. 前两种都没有 → 尝试创建同名 namespace
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOML_PATH = path.join(ROOT, 'wrangler.toml');
const WORKER_NAME = 'cloudreve-worker';

function run(args, { input } = {}) {
  const r = spawnSync('npx', args, {
    cwd: ROOT,
    encoding: 'utf8',
    input,
    shell: process.platform === 'win32',
  });
  return { code: r.status ?? 1, out: `${r.stdout || ''}${r.stderr || ''}` };
}

/** wrangler 的 stdout 混着横幅，逐行找第一个可解析成数组的 `[` 起点。 */
function extractJsonArray(text) {
  for (const m of text.matchAll(/^\[/gm)) {
    const start = m.index;
    const end = text.lastIndexOf(']');
    if (end <= start) continue;
    try {
      const parsed = JSON.parse(text.slice(start, end + 1));
      if (Array.isArray(parsed)) return parsed;
    } catch {
      /* 换下一个 */
    }
  }
  return null;
}

// 1) 先装配绑定（KV_COUNT 展开、>5 拒绝构建）。失败就别往下走了 —— 那是配置错误。
{
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'setup-kv.mjs')], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  process.stdout.write(`${r.stdout || ''}${r.stderr || ''}`);
  if (r.status !== 0) process.exit(r.status ?? 1);
}

let toml = readFileSync(TOML_PATH, 'utf8');

const bindingRe =
  /\[\[kv_namespaces\]\]\r?\nbinding = "(KV(?:_\d+)?)"\r?\nid = "([^"]*)"\r?\npreview_id = "([^"]*)"/g;
const all = [...toml.matchAll(bindingRe)].map((m) => ({ binding: m[1], id: m[2] }));
const need = all.filter((b) => b.id.includes('REPLACE_WITH_YOUR_KV'));

if (need.length === 0) {
  console.log('  KV: wrangler.toml already has real IDs, nothing to backfill.');
  process.exit(0);
}

console.log(`  KV: ${need.length} binding(s) need backfill (${need.map((b) => b.binding).join(', ')}）`);

/** 从环境变量取显式指定的 ID。 */
function envId(binding) {
  const suffix = binding.replace(/^KV_?/, '');
  for (const key of [`${binding}_ID`, suffix ? `KV_${suffix}_ID` : '', 'KV_ID']) {
    const v = key && process.env[key]?.trim();
    if (v && /^[0-9a-f]{32}$/i.test(v)) return v;
  }
  return null;
}

/** 列一次 namespace，后面全部复用这份列表。 */
let listUnavailable = false;
function listNamespaces() {
  if (listUnavailable) return null;
  const r = run(['--yes', 'wrangler', 'kv', 'namespace', 'list']);
  if (r.code !== 0) {
    const tail = r.out.trim().split('\n').filter((l) => l.trim()).slice(-2).join(' | ');
    console.log(`  KV: cannot list namespaces (${tail || `exit ${r.code}`}) - skipping backfill.`);
    // 只报一次、只试一次：每个绑定都重试一遍会让面板构建白白多花几十秒。
    listUnavailable = true;
    return null;
  }
  const arr = extractJsonArray(r.out);
  if (!Array.isArray(arr)) listUnavailable = true;
  return Array.isArray(arr) ? arr : null;
}

function titleMatches(ns, binding) {
  if (typeof ns?.title !== 'string') return false;
  const n = binding.replace(/^KV_?/, '');
  return (
    ns.title === `${WORKER_NAME}-${binding}` ||
    ns.title === binding ||
    ns.title === `${WORKER_NAME}-KV-${n}` ||
    ns.title === `${WORKER_NAME}-kv-${n}`
  );
}

let nsList = null;
let filled = 0;
let failed = 0;

for (const b of need) {
  let id = envId(b.binding);
  if (id) {
    console.log(`  KV: ${b.binding} using ID from environment`);
  } else {
    if (!nsList) nsList = listNamespaces();
    if (!nsList) {
      failed += 1;
      continue;
    }
    const hit = nsList.find((ns) => titleMatches(ns, b.binding));
    if (hit?.id) {
      id = hit.id;
      console.log(`  KV: ${b.binding} reusing existing namespace (${id}）`);
    } else {
      // 没有同名 namespace —— 建一个。没有权限/超配额就跳过。
      const created = run(['--yes', 'wrangler', 'kv', 'namespace', 'create', b.binding]);
      const m = created.code === 0 ? created.out.match(/id\s*=\s*"([0-9a-f]{32})"/i) : null;
      if (m) {
        id = m[1];
        nsList = null; // 列表已过时
        console.log(`  KV: ${b.binding} created namespace (${id}）`);
      } else if (/already exists|10013/i.test(created.out)) {
        const relist = listNamespaces();
        const again = relist?.find((ns) => titleMatches(ns, b.binding));
        if (again?.id) {
          id = again.id;
          console.log(`  KV: ${b.binding} already exists, reusing (${id}）`);
        }
      }
      if (!id) {
        failed += 1;
        const tail = created.out.trim().split('\n').filter((l) => l.trim()).slice(-1).join('');
        console.log(`  KV: ${b.binding} could not be created (${tail || 'no permission'}) - skipped.`);
        continue;
      }
    }
  }

  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  toml = toml.replace(
    new RegExp(
      `(\\[\\[kv_namespaces\\]\\]\\r?\\nbinding = "${esc(b.binding)}"\\r?\\nid = ")[^"]*("\\r?\\npreview_id = ")[^"]*(")`,
    ),
    `$1${id}$2${id}$3`,
  );
  filled += 1;
}

if (filled > 0) {
  writeFileSync(TOML_PATH, toml);
  console.log(`  KV: backfilled ${filled} binding(s) into wrangler.toml.`);
}
if (failed > 0) {
  console.log(
    `  KV: ${failed} 个绑定没能拿到 ID。部署会在这些绑定上报 10042 ——\n` +
      `      在 Cloudflare 面板的 Workers Builds 环境变量里配 KV_1_ID..KV_5_ID（32 位）\n` +
      `      或改用 \`npm run deploy\` 当部署命令（它会自动创建并回填）。`,
  );
}
