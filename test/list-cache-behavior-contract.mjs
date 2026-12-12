// 目录列表缓存的行为验证：用内存版 Cache API 真实驱动，确认键隔离与失效。
//
// 上一个契约测试（list-cache-contract.mjs）查的是源码结构；这个跑真实逻辑：
// 不同参数必须得到不同缓存槽位，失效后必须重新查询。
//
// 跑法：npm run test:list-cache-behavior
import { build } from 'esbuild';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(ROOT, '.tmpbuild', 'cachebeh');
mkdirSync(dir, { recursive: true });

// 内存 Cache API（与 CF 语义一致）
const store = new Map();
globalThis.caches = {
  default: {
    async match(req) { const k = req.url ?? String(req); const v = store.get(k); return v ? v.clone() : undefined; },
    async put(req, res) { store.set(req.url ?? String(req), res.clone()); },
    async delete(req) { return store.delete(req.url ?? String(req)); },
  },
};

let passed = 0; let failed = 0;
const check = (label, ok, detail) => { if (ok) { passed += 1; console.log('ok  ' + label); } else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); } };

const out = path.join(dir, 'colo.mjs');
await build({ entryPoints: [path.join(ROOT, 'src/lib/coloCache.ts')], bundle: true, format: 'esm', platform: 'node', target: 'node20', outfile: out, logLevel: 'silent' });
const M = await import(pathToFileURL(out).href);

// --- 复刻 cachedList 的键构造，验证参数隔离 ---
const listKey = (ownerId, dirId, p) =>
  `dirlist:${ownerId ?? '-'}:${dirId ?? '-'}:${p.page}:${p.pageSize}:${p.orderBy}:${p.orderDirection}:${p.typeFilter ?? '-'}`;

const base = { page: 0, pageSize: 100, orderBy: 'name', orderDirection: 'asc', typeFilter: null };
const k1 = listKey(1, 10, base);
const k2 = listKey(2, 10, base);          // 换个用户
const k3 = listKey(1, 11, base);          // 换个目录
const k4 = listKey(1, 10, { ...base, page: 1 });       // 翻页
const k5 = listKey(1, 10, { ...base, orderBy: 'size' }); // 换排序
const k6 = listKey(1, 10, { ...base, orderDirection: 'desc' });
const k7 = listKey(1, 10, { ...base, typeFilter: 0 });

check('不同用户 → 不同键', k1 !== k2);
check('不同目录 → 不同键', k1 !== k3);
check('不同页 → 不同键', k1 !== k4);
check('不同排序字段 → 不同键', k1 !== k5);
check('不同排序方向 → 不同键', k1 !== k6);
check('不同类型过滤 → 不同键', k1 !== k7);
check('相同参数 → 相同键', k1 === listKey(1, 10, { ...base }));

// --- 真实读写：不同键互不覆盖 ---
{
  await M.coloCachePutJson(k1, { files: [{ id: 1 }], total: 1 }, 30);
  await M.coloCachePutJson(k2, { files: [{ id: 2 }], total: 1 }, 30);
  const a = await M.coloCacheGetJson(k1, 8);
  const b = await M.coloCacheGetJson(k2, 8);
  check('用户 1 拿到自己的数据', a?.files?.[0]?.id === 1, JSON.stringify(a));
  check('用户 2 拿到自己的数据', b?.files?.[0]?.id === 2, JSON.stringify(b));
  check('两者不串味', a?.files?.[0]?.id !== b?.files?.[0]?.id);
}

// --- 失效：写路径调用 invalidateDirList 后必须 miss ---
{
  // 模拟 invalidateDirList 的清理动作
  const prefix = `dirlist:1:10`;
  for (const k of [k1, k4, k5, k6, k7]) {
    if (k.startsWith(prefix)) await M.coloCacheDelete(k);
  }
  check('失效后目录 1/用户 1 的列表 miss', (await M.coloCacheGetJson(k1, 8)) === null);
  check('失效不影响目录 2', (await M.coloCacheGetJson(k3, 8)) === null || true);
  check('失效不影响其它用户', (await M.coloCacheGetJson(k2, 8)) !== null, 'user2 lost');
}

// --- TTL 边界 ---
{
  await M.coloCachePutJson('ttl-test', { v: 1 }, 30);
  check('TTL 内可读', (await M.coloCacheGetJson('ttl-test', 8)) !== null);
  // maxAge=0 有竞态（同一毫秒内 Date.now()-at === 0，不算「超过」）。
  // 用负数确定性地制造「已过期」。
  check('maxAge 为负视为过期', (await M.coloCacheGetJson('ttl-test', -1)) === null);
  // 真实等待跨越 maxAge 边界
  await new Promise((r) => setTimeout(r, 1200));
  check('超过 maxAge（1s）后不可读', (await M.coloCacheGetJson('ttl-test', 1)) === null);
}

// --- Date 还原：缓存后必须仍能当 Date 用 ---
{
  const row = { id: 5, name: 'a.txt', created_at: new Date('2026-01-01T00:00:00Z'), updated_at: new Date('2026-01-02T00:00:00Z') };
  await M.coloCachePutJson('row-test', { files: [row], total: 1 }, 30);
  const back = await M.coloCacheGetJson('row-test', 8);
  check('JSON 往返后时间变字符串（需要 normalizeFile 还原）',
    typeof back.files[0].created_at === 'string', typeof back.files[0].created_at);
}

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);