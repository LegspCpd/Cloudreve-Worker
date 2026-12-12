// 归档区诊断数字与 list 子请求预算的契约。
//
// 两处问题：
//
// 1. **archiveCount 的截断未标注**。KV 的 list 一页最多 1000 键，原来直接
//    返回 keys.length。有 5 万条归档时管理员看到 `archive_entries: 1000`，
//    会以为归档停在了 1000 条 —— 诊断数字比不显示更糟。
//
// 2. **archiveList 的 limit 无上限**。每条都要一次 ns.get，Workers 免费档
//    每次请求 50 个子请求预算。调用方传 10000 会直接打爆预算。
//
// 跑法：npm run test:archive-count
import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(ROOT, '.tmpbuild', 'archcnt');
mkdirSync(dir, { recursive: true });
const out = path.join(dir, 'archive.mjs');
await build({
  entryPoints: [path.join(ROOT, 'src/services/archive.ts')],
  bundle: true, format: 'esm', platform: 'node', target: 'node20',
  outfile: out, logLevel: 'silent',
});
const M = await import(pathToFileURL(out).href);

let passed = 0; let failed = 0;
const check = (label, ok, detail) => {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
};

// 假 KV：可控制 list 返回的键数与 list_complete
function fakeKv({ keyCount, listComplete }) {
  const keys = Array.from({ length: keyCount }, (_, i) => ({ name: 'archive:x:' + i }));
  const gets = { n: 0 };
  return {
    gets,
    kv: {
      list: async ({ limit }) => {
        const sliced = keys.slice(0, Math.min(limit, keys.length));
        return { keys: sliced, list_complete: listComplete ?? (keys.length < (limit ?? 1000)) };
      },
      get: async () => { gets.n += 1; return { kind: 'x', id: 1, at: 'now', value: 1 }; },
      put: async () => {},
    },
  };
}

// --- 1. 未绑定 ARCHIVE_KV 时降级 ---
{
  const env = {};
  const c = await M.archiveCount(env);
  check('未绑定时 count=0', c.count === 0);
  check('未绑定时 capped=false', c.capped === false);
  const list = await M.archiveList(env, 'x');
  check('未绑定时 list 返回空数组', Array.isArray(list) && list.length === 0);
}

// --- 2. 少量归档：不标记截断 ---
{
  const { kv } = fakeKv({ keyCount: 42, listComplete: true });
  const env = { ARCHIVE_KV: kv };
  const c = await M.archiveCount(env);
  check('42 条：count=42', c.count === 42, String(c.count));
  check('42 条：capped=false', c.capped === false);
}

// --- 3. 装满一页（1000）：必须标记 capped ---
{
  const { kv } = fakeKv({ keyCount: 1000, listComplete: false });
  const env = { ARCHIVE_KV: kv };
  const c = await M.archiveCount(env);
  check('1000 条：count=1000', c.count === 1000, String(c.count));
  check('1000 条：capped=true（可能还有更多）', c.capped === true);
}

// --- 3b. list_complete=true 但装满一页：仍要标记 capped ---
// 有些实现不返回 list_complete，只看条数是唯一线索。
{
  const { kv } = fakeKv({ keyCount: 1000, listComplete: true });
  const c2 = await M.archiveCount({ ARCHIVE_KV: kv });
  check('1000 条且 list_complete=true：仍标记 capped（装满了就可能还有）',
    c2.capped === true, 'capped=' + c2.capped);
}

// --- 3c. 999 条：不标记 ---
{
  const { kv } = fakeKv({ keyCount: 999, listComplete: true });
  const c3 = await M.archiveCount({ ARCHIVE_KV: kv });
  check('999 条：capped=false', c3.capped === false, 'capped=' + c3.capped);
  check('999 条：count=999', c3.count === 999);
}

// --- 4. 有 kind 过滤时前缀正确 ---
{
  let seenPrefix = null;
  const kv = {
    list: async ({ prefix, limit }) => { seenPrefix = prefix; return { keys: [], list_complete: true }; },
  };
  await M.archiveCount({ ARCHIVE_KV: kv }, 'settings');
  check('kind 过滤时前缀带 kind', seenPrefix === 'archive:settings:', String(seenPrefix));
}

// --- 5. archiveList 的 limit 必须被钳住 ---
{
  const { kv, gets } = fakeKv({ keyCount: 500, listComplete: false });
  const env = { ARCHIVE_KV: kv };
  const r = await M.archiveList(env, 'x', 1, 10000);
  check('limit=10000 被钳到 20', r.length === 20, 'got ' + r.length);
  check('只发了 20 次 get（子请求预算）', gets.n === 20, 'gets=' + gets.n);
}
{
  const { kv, gets } = fakeKv({ keyCount: 5, listComplete: true });
  const r = await M.archiveList({ ARCHIVE_KV: kv }, 'x', 1, 3);
  check('limit=3 原样生效', r.length === 3, 'got ' + r.length);
}
{
  const { kv, gets } = fakeKv({ keyCount: 5, listComplete: true });
  await M.archiveList({ ARCHIVE_KV: kv }, 'x', 1, 0);
  check('limit=0 兜到默认，不返回空', gets.n > 0, 'gets=' + gets.n);
}
{
  const { kv, gets } = fakeKv({ keyCount: 5, listComplete: true });
  await M.archiveList({ ARCHIVE_KV: kv }, 'x', 1, -5);
  check('limit 为负数时不崩', gets.n >= 0, 'gets=' + gets.n);
}

// --- 6. 源码结构 ---
{
  const src = await import('node:fs').then((m) => m.readFileSync(path.join(ROOT, 'src/services/archive.ts'), 'utf8'));
  const code = src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  check('定义了 MAX_LIST_ENTRIES', /const MAX_LIST_ENTRIES = 20;/.test(code));
  check('archiveCount 返回带 capped 的对象', /export interface ArchiveCount/.test(src));
  check('检查 list_complete', /list_complete === false/.test(code));
}

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
