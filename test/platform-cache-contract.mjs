// 三平台缓存一致性契约：CF / EdgeOne / Vercel 各自的缓存层行为与失效约束。
// 静态断言钉住本次修复的回归点 + 一个运行时断言验证 edgeCacheAvailable()。
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

let pass = 0;
let fail = 0;
function check(name, fn) {
  try {
    fn();
    pass += 1;
    console.log(`ok  ${name}`);
  } catch (e) {
    fail += 1;
    console.log(`FAIL ${name} :: ${e.message}`);
  }
}

const edgeCache = read('src/lib/edgeCache.ts');
const cacheAuthed = read('src/middleware/cacheAuthed.ts');
const cachePublic = read('src/middleware/cachePublic.ts');
const policyCacheSrc = read('src/services/policyCache.ts');
const repo = read('src/db/repo.ts');
const context = read('src/services/context.ts');
const cron = read('src/services/cron.ts');
const kvStore = read('src/db/kvStore.ts');
const authEpoch = read('src/lib/edgeCacheAuth.ts');

check('edgeCache 暴露 edgeCacheAvailable()', () => {
  assert.ok(edgeCache.includes('export function edgeCacheAvailable(): boolean'));
});

check('cacheAuthed 无 Cache API 时直接放行（EO / Vercel 不再白付 epoch KV 读）', () => {
  assert.ok(cacheAuthed.includes('if (!edgeCacheAvailable()) {'));
  assert.ok(cacheAuthed.includes('return next();'));
  assert.ok(cacheAuthed.includes("from '../lib/edgeCache'"));
});

check('cachePublic 前置不可用不读分享版本号；后置仍给配置/页脚浏览器缓存头', () => {
  assert.ok(cachePublic.includes('export function cachePublicAnon()') &&
    /cachePublicAnon[\s\S]{0,300}if \(!edgeCacheAvailable\(\)\) return next\(\);/.test(cachePublic));
  assert.ok(cachePublic.includes('if (!edgeCacheAvailable()) {') &&
    cachePublic.includes('if (browserCacheable) c.res = new Response(res.body, { status: res.status, headers })'));
});

check('策略 L1 10s（与注释一致的跨 isolate 生效上限）', () => {
  assert.ok(policyCacheSrc.includes('const L1_TTL_MS = 10_000;'));
  assert.ok(!policyCacheSrc.includes('L1_TTL_MS = 300_000'));
});

check('defaultPolicy 有进程内 memo，策略写路径会清', () => {
  assert.ok(repo.includes('DEFAULT_POLICY_MEMO_TTL_MS'));
  assert.ok(repo.includes('defaultPolicyMemo = { at: Date.now(), row: out }') ||
    repo.includes('defaultPolicyMemo = { at: Date.now(), row };'));
  const touchStart = repo.indexOf('private async touchPolicyCache');
  const touch = repo.slice(touchStart, repo.indexOf('async update(id: number, patchFields', touchStart));
  assert.ok(touch.includes('defaultPolicyMemo = null'));
  // 新建策略可能成为默认策略，必须清 memo/colo
  const createStart = repo.lastIndexOf('async create(args: {', touchStart);
  const createBody = repo.slice(createStart, touchStart);
  assert.ok(createBody.includes('await this.touchPolicyCache(row.id)'));
});

check('grouppol 缓存接入 DB 栅栏（防跨实例在途回填复活旧视图）', () => {
  assert.ok(context.includes("beginRefill(this.sql, 'group-policy')"));
  assert.ok(context.includes('await fence.validDb(this.sql)'));
  assert.ok(repo.includes("const GROUP_POLICY_FENCE = 'group-policy'"));
  assert.ok(repo.includes('await bumpDbGeneration(this.sql, GROUP_POLICY_FENCE)'));
  // 至少三处失效点（改组缓存 / 改绑定 / 改策略）都要抬代际
  assert.ok((repo.match(/bumpDbGeneration\(this\.sql, GROUP_POLICY_FENCE\)/g) || []).length >= 3);
});

check('touchPolicyCache 同时失效默认策略、组视图与缩略图能力集合', () => {
  const touchStart = repo.indexOf('private async touchPolicyCache');
  const touch = repo.slice(touchStart, repo.indexOf('async update(id: number, patchFields', touchStart));
  assert.ok(touch.includes("coloCacheDelete('policy:default')"));
  assert.ok(touch.includes("coloCacheDelete('site:thumb_exts')"));
  assert.ok(touch.includes('defaultPolicyMemo = null'));
});

check('key_values 过期键由 cron 统一清理（EO / Vercel 无 KV 自动过期）', () => {
  assert.ok(cron.includes("DELETE FROM key_values WHERE expire_at IS NOT NULL AND expire_at <= now()"));
  assert.ok(!cron.includes("key LIKE 'dav_lock:%'"));
});

check('kvStore.list 前缀匹配不用 LIKE 通配（_ / % 会串键）', () => {
  assert.ok(kvStore.includes('starts_with(key, ${prefix})'));
  assert.ok(!kvStore.includes("key LIKE ${prefix + '%'}"));
});

check('auth epoch 的进程内 memo 有上限（长驻 isolate 不无限增长）', () => {
  assert.ok(authEpoch.includes('const EPOCH_MEMO_MAX = 500;'));
  assert.ok(authEpoch.includes('function memoSet('));
  assert.ok(!/EPOCH_MEMO\.set\(memoKey/.test(authEpoch));
});

check('cacheAuthed 写失效覆盖 WebDAV 的 201/204/207（只认 200 等于 DAV 写不失效）', () => {
  // WebDAV 写应答非 200：PUT/MKCOL/MOVE=201、DELETE=204、PROPPATCH=207。
  // 失效条件必须是 2xx 区间，且方法集合显式包含这些 DAV 动词。
  assert.ok(/WRITE_METHODS\.has\(c\.req\.method\)/.test(cacheAuthed));
  assert.ok(/res\.status >= 200 &&\s*res\.status < 300/.test(cacheAuthed));
  for (const m of ['POST', 'PUT', 'PATCH', 'DELETE', 'MKCOL', 'COPY', 'MOVE', 'PROPPATCH']) {
    assert.ok(cacheAuthed.includes(`'${m}'`), `missing method ${m}`);
  }
  // 读与锁簿记不得触发失效：PROPFIND / LOCK / UNLOCK 不在方法集合里。
  for (const m of ['PROPFIND', 'LOCK', 'UNLOCK']) {
    assert.ok(!new RegExp(`'${m}'`).test(cacheAuthed), `${m} must not bump the epoch`);
  }
  // 信封检查只对 HTTP 200 生效（201/204/207 没有信封，2xx 即写成功）。
  assert.ok(/if \(res\.status === 200\) \{\s*const code = await envelopeCode\(c\);\s*if \(code !== 0\) return;/.test(cacheAuthed));
});

// --- 运行时：edgeCacheAvailable() 随 caches 全局切换 ---
{
  const dir = path.join(ROOT, '.tmpbuild', 'platformcache');
  mkdirSync(dir, { recursive: true });
  const out = path.join(dir, 'edgecache.mjs');
  await build({
    entryPoints: [path.join(ROOT, 'src/lib/edgeCache.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    outfile: out,
    logLevel: 'silent',
  });
  const saved = globalThis.caches;
  delete globalThis.caches;
  const M = await import(pathToFileURL(out).href + `?t=${Date.now()}`);
  check('无 caches 全局时 edgeCacheAvailable() = false', () => {
    assert.equal(M.edgeCacheAvailable(), false);
  });
  check('有 caches.default 时 edgeCacheAvailable() = true', () => {
    globalThis.caches = {
      default: { match: async () => undefined, put: async () => undefined, delete: async () => false },
    };
    try {
      assert.equal(M.edgeCacheAvailable(), true);
    } finally {
      globalThis.caches = saved;
    }
  });
}

// B: 跨 colo 失效权威（Postgres + 2s coloCache，STRICT_REVOCATION=1 真 0s）
check('失效权威的逻辑 colo TTL 固定在 2s（消除 CF KV 60s 窗口）', () => {
  const s = readFileSync(path.join(ROOT, 'src/lib/sessionState.ts'), 'utf8');
  assert.match(s, /export const AUTH_STATE_COLO_TTL_S = 2;/);
  assert.match(s, /SELECT key, value FROM key_values/);
  assert.match(s, /INSERT INTO key_values/);
  assert.match(s, /STRICT_REVOCATION/);
});
check('env 暴露 STRICT_REVOCATION=1 的 0 秒模式开关', () => {
  const e = readFileSync(path.join(ROOT, 'src/env.ts'), 'utf8');
  assert.match(e, /STRICT_REVOCATION\?: string;/);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
