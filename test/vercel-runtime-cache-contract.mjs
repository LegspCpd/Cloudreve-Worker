// Vercel Runtime Cache 回退的行为验证：没有 Workers `caches` 全局时，
// coloCache 必须走 Runtime Cache 后端；后端缺失/抛错时静默降级。
//
// 与 list-cache-behavior-contract.mjs 互补：那边驱动的是 CF Cache API 分支，
// 这个 bundle 不带 `caches`，跑的是 Vercel Node 运行时分支。
import { build } from 'esbuild';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(ROOT, '.tmpbuild', 'vercelcache');
mkdirSync(dir, { recursive: true });

const entry = path.join(dir, 'entry.ts');
writeFileSync(
  entry,
  [
    "export * from '../../src/lib/runtimeCache';",
    "export * from '../../src/lib/coloCache';",
  ].join('\n'),
);
const out = path.join(dir, 'bundle.mjs');
await build({
  entryPoints: [entry],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  outfile: out,
  logLevel: 'silent',
});

// 确认走的是无 Cache API 的分支
delete globalThis.caches;
const M = await import(pathToFileURL(out).href);

let passed = 0;
let failed = 0;
const check = (label, ok, detail) => {
  if (ok) {
    passed += 1;
    console.log('ok  ' + label);
  } else {
    failed += 1;
    console.log('FAIL ' + label + (detail ? ' :: ' + detail : ''));
  }
};

function fakeBackend() {
  const store = new Map();
  const calls = { set: [], delete: [], expireTag: [] };
  return {
    store,
    calls,
    async get(key) {
      const e = store.get(key);
      return e ? structuredClone(e.value) : null;
    },
    async set(key, value, opts) {
      calls.set.push({ key, opts });
      store.set(key, { value: structuredClone(value), ttl: opts?.ttl, tags: opts?.tags ?? [] });
    },
    async delete(key) {
      calls.delete.push(key);
      store.delete(key);
    },
    async expireTag(tag) {
      calls.expireTag.push(tag);
      for (const [k, e] of store) if (e.tags.includes(tag)) store.delete(k);
    },
  };
}

// --- 未注册后端：空操作降级 ---
{
  check('未注册时 put 返回 false', (await M.coloCachePutJson('k', { v: 1 }, 30)) === false);
  check('未注册时 get 返回 null', (await M.coloCacheGetJson('k', 8)) === null);
  await M.coloCacheDelete('k');
  check('未注册时 delete 不抛错', true);
}

// --- 注册后端：读写、命名空间、TTL、tag ---
{
  const backend = fakeBackend();
  M.registerRuntimeCache(() => backend);
  const key = 'settings:all:v1';
  const putOk = await M.coloCachePutJson(key, { theme: 'dark', n: 1 }, 3600);
  check('注册后 put 返回 true', putOk === true);
  const stored = [...backend.store.keys()];
  check('键带 cloudreve:colo: 命名空间', stored.length === 1 && stored[0].startsWith('cloudreve:colo:'), JSON.stringify(stored));
  const entry = backend.store.get(stored[0]);
  check('TTL 透传给后端', entry.ttl === 3600, String(entry.ttl));
  check('写入带 1 个 tag 且长度不超过 256', entry.tags.length === 1 && entry.tags[0].length <= 256, JSON.stringify(entry.tags));

  const back = await M.coloCacheGetJson(key, 30);
  check('读出与写入一致', back?.theme === 'dark' && back?.n === 1, JSON.stringify(back));
  check('超过逻辑 maxAge 视为过期', (await M.coloCacheGetJson(key, -1)) === null);

  // 键隔离
  await M.coloCachePutJson('user:v2:1', { id: 1 }, 300);
  await M.coloCachePutJson('user:v2:2', { id: 2 }, 300);
  const u1 = await M.coloCacheGetJson('user:v2:1', 30);
  const u2 = await M.coloCacheGetJson('user:v2:2', 30);
  check('不同键不串味', u1?.id === 1 && u2?.id === 2, JSON.stringify([u1, u2]));
  const tags = [...backend.store.values()].map((e) => e.tags[0]);
  check('每个键 tag 各不相同', new Set(tags).size === tags.length, JSON.stringify(tags));

  // 删除：本地 delete + tag 全局失效
  await M.coloCacheDelete('user:v2:1');
  check('删除后该键 miss', (await M.coloCacheGetJson('user:v2:1', 30)) === null);
  check('删除不影响其它键', (await M.coloCacheGetJson('user:v2:2', 30))?.id === 2);
  check('删除同时触发 expireTag', backend.calls.expireTag.length === 1 && backend.store.size === 2, JSON.stringify(backend.calls.expireTag));

  // 后端工厂抛错：仍然降级，不把异常带给调用方
  M.registerRuntimeCache(() => {
    throw new Error('boom');
  });
  check('工厂抛错时 get 为 null', (await M.coloCacheGetJson('x', 8)) === null);
  check('工厂抛错时 put 为 false', (await M.coloCachePutJson('x', 1, 8)) === false);
  await M.coloCacheDelete('x');
  check('工厂抛错时 delete 不抛错', true);

  // 后端方法全部 reject：同样静默
  M.registerRuntimeCache(() => ({
    get: async () => {
      throw new Error('quota paused');
    },
    set: async () => {
      throw new Error('quota paused');
    },
    delete: async () => {
      throw new Error('quota paused');
    },
    expireTag: async () => {
      throw new Error('quota paused');
    },
  }));
  check('后端 reject 时 get 为 null', (await M.coloCacheGetJson('x', 8)) === null);
  check('后端 reject 时 put 为 false', (await M.coloCachePutJson('x', 1, 8)) === false);
  await M.coloCacheDelete('x');
  check('后端 reject 时 delete 不抛错', true);

  M.registerRuntimeCache(null);
  check('取消注册后恢复空操作', (await M.coloCachePutJson('x', 1, 8)) === false);
}

// --- 静态接线 ---
{
  const apiEntry = readFileSync(path.join(ROOT, 'api/vercel.ts'), 'utf8');
  const runtime = readFileSync(path.join(ROOT, 'src/lib/runtimeCache.ts'), 'utf8');
  const colo = readFileSync(path.join(ROOT, 'src/lib/coloCache.ts'), 'utf8');
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  check('api/vercel.ts 从 @vercel/functions 引入 getCache', apiEntry.includes("import { getCache, getEnv } from '@vercel/functions'"));
  check('api/vercel.ts 注册 Runtime Cache 工厂', apiEntry.includes('registerRuntimeCache(') && apiEntry.includes('getEnv().VERCEL'));
  check('api/vercel.ts 不直接读 process.env（静态审计 worker-node-api 规则）', !apiEntry.includes('process.env'));
  check('runtimeCache 自身不 import @vercel/functions', !runtime.includes("from '@vercel/functions'"));
  check('coloCache 在无 caches 时委托 runtimeCache', colo.includes("from './runtimeCache'") && colo.includes('if (!cache) return runtimeCacheGetJson'));
  check('package.json 声明 @vercel/functions 依赖', Boolean(pkg.dependencies?.['@vercel/functions']));
}

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
