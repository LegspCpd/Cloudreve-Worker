#!/usr/bin/env node
/**
 * Build-time backfill of KV placeholder IDs in wrangler.toml.
 *
 * ## Why this exists
 *
 * `scripts/deploy.mjs` already creates/reuses KV namespaces and backfills IDs,
 * but the Cloudflare dashboard Workers Builds default deploy command is
 * `npx wrangler versions upload`, which bypasses deploy.mjs. Placeholders are
 * then uploaded verbatim and the API rejects them:
 *
 *   KV namespace 'REPLACE_WITH_YOUR_KV_NAMESPACE_ID_1' is not valid. [code: 10042]
 *
 * The dashboard runs `npm run build` and the deploy command in the same
 * container and workspace, so backfilling during the build lets the following
 * `versions upload` read real IDs. Users do not have to change the deploy
 * command in the dashboard.
 *
 * ## Non-fatal
 *
 * Missing credentials, an unavailable namespace list or a failed create only
 * warn and never abort the build. Letting the build finish (with a clear log
 * line) is easier to diagnose than a red pipeline. When deployment really
 * cannot proceed, the deploy step reports the error directly.
 *
 * ## ID precedence
 *
 *   1. Environment variables `KV_<n>_ID` / `KV_ID` (explicit pinning)
 *   2. `wrangler kv namespace list` matched by title:
 *      `<worker>-<binding>` / `<binding>` / `<worker>-KV-<n>`
 *   3. Neither found -> try to create a namespace with that name
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOML_PATH = path.join(ROOT, 'wrangler.toml');
const WORKER_NAME = 'cloudreve-worker';
const WRANGLER_ENTRY = path.join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js');

function run(args, { input } = {}) {
  const useLocal = existsSync(WRANGLER_ENTRY);
  const cmd = useLocal ? process.execPath : 'npx';
  const fullArgs = useLocal ? [WRANGLER_ENTRY, ...args] : ['--yes', 'wrangler', ...args];
  const r = spawnSync(cmd, fullArgs, {
    cwd: ROOT,
    encoding: 'utf8',
    input,
    shell: !useLocal && process.platform === 'win32',
  });
  return { code: r.status ?? 1, out: `${r.stdout || ''}${r.stderr || ''}` };
}

/** wrangler stdout mixes banners; try every line-start `[` for a JSON array. */
function extractJsonArray(text) {
  for (const m of text.matchAll(/^\[/gm)) {
    const start = m.index;
    const end = text.lastIndexOf(']');
    if (end <= start) continue;
    try {
      const parsed = JSON.parse(text.slice(start, end + 1));
      if (Array.isArray(parsed)) return parsed;
    } catch {
      /* try the next candidate */
    }
  }
  return null;
}

// 1) Assemble bindings first (KV_COUNT expansion, > 5 aborts the build).
//    A failure here is a configuration error, so stop.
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

console.log(`  KV: ${need.length} binding(s) need backfill (${need.map((b) => b.binding).join(', ')})`);

/** Read an explicitly configured ID from the environment. */
function envId(binding) {
  const suffix = binding.replace(/^KV_?/, '');
  for (const key of [`${binding}_ID`, suffix ? `KV_${suffix}_ID` : '', 'KV_ID']) {
    const v = key && process.env[key]?.trim();
    if (v && /^[0-9a-f]{32}$/i.test(v)) return v;
  }
  return null;
}

/** List namespaces once and reuse the list for every binding. */
let listUnavailable = false;
function listNamespaces() {
  if (listUnavailable) return null;
  const r = run(['kv', 'namespace', 'list']);
  if (r.code !== 0) {
    const tail = r.out.trim().split('\n').filter((l) => l.trim()).slice(-2).join(' | ');
    console.log(`  KV: cannot list namespaces (${tail || `exit ${r.code}`}) - skipping backfill.`);
    // Report once and try once: retrying per binding wastes tens of seconds.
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
      console.log(`  KV: ${b.binding} reusing existing namespace (${id})`);
    } else {
      // No namespace with this title - try to create one. Skip on no permission / quota.
      const created = run(['kv', 'namespace', 'create', b.binding]);
      const m = created.code === 0 ? created.out.match(/id\s*=\s*"([0-9a-f]{32})"/i) : null;
      if (m) {
        id = m[1];
        nsList = null; // cached list is stale
        console.log(`  KV: ${b.binding} created namespace (${id})`);
      } else if (/already exists|10013/i.test(created.out)) {
        const relist = listNamespaces();
        const again = relist?.find((ns) => titleMatches(ns, b.binding));
        if (again?.id) {
          id = again.id;
          console.log(`  KV: ${b.binding} already exists, reusing (${id})`);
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
    `  KV: ${failed} binding(s) did not get an ID. Deploy will fail with 10042 on them -\n` +
      '      set KV_1_ID..KV_5_ID (32 hex chars) in the Cloudflare Workers Builds\n' +
      '      environment variables, or use `npm run deploy` as the deploy command (it creates and backfills automatically).',
  );
}
