/**
 * Vercel Runtime Cache 适配层（核心代码不直接依赖 @vercel/functions）。
 *
 * 背景：Workers 上 coloCache 走 `caches.default`（Cache API），它是同一
 * colo 内跨 isolate 共享的 L1.5 缓存；Vercel 的 Node.js Function 没有这个
 * 全局对象，所以那一层在 Vercel 上原本是空操作 —— settings / 默认策略 /
 * 用户行 / 认证纪元这些热点缓存每次都要落回 KV，而 Vercel 没有 KV 绑定，
 * KV 又落到 Postgres 的 key_values 表（一次 DB 往返）。
 *
 * Vercel 自带的 Runtime Cache（`getCache()`，来自 @vercel/functions）提供
 * 了同样的语义：同一函数区域内跨实例共享、TTL、tag 失效，内置在平台里、
 * 不需要额外接外部服务（Hobby 每月含 1M 读 / 200K 写，超了是暂停而不是扣费）。
 *
 * 结构：
 *   - api/vercel.ts 启动时把真正的 `getCache()` 通过 registerRuntimeCache 注入；
 *   - coloCache 在拿不到 `caches.default` 时调用本模块；
 *   - 接口刻意做窄，CF / EdgeOne / 单测的打包结果不会引入 @vercel/functions。
 *
 * 纪律：全部「尽力而为」。后端缺失、抛错、配额暂停都静默失败，调用方回落
 * 到 KV / 数据库。Runtime Cache 是加速层，不是正确性依赖（它是临时缓存，
 * 会 LRU 淘汰，单条上限 2MB，不能存会话/上传状态这类不能丢的数据）。
 */

/** getCache() 返回对象的窄接口（与 @vercel/functions 的 RuntimeCache 结构兼容）。 */
export interface RuntimeCacheBackend {
  get(key: string): Promise<unknown | null>;
  set(key: string, value: unknown, options?: { ttl?: number; tags?: string[] }): Promise<void>;
  delete(key: string): Promise<void>;
  expireTag?: (tag: string | string[]) => Promise<void>;
}

/** 延迟到首次使用再调 getCache()：它按请求上下文解析平台缓存，过早拿到的可能是降级实现。 */
export type RuntimeCacheFactory = () => RuntimeCacheBackend | null;

/** 键前缀：Runtime Cache 在 Hobby 团队内跨项目共享，必须带自己的命名空间。 */
const KEY_PREFIX = 'cloudreve:colo:';

let factory: RuntimeCacheFactory | null = null;
let backend: RuntimeCacheBackend | null | undefined;

/** 注册后端工厂（入口调用）。传 null 取消注册（测试用）。 */
export function registerRuntimeCache(f: RuntimeCacheFactory | null): void {
  factory = f;
  backend = undefined;
}

function getBackend(): RuntimeCacheBackend | null {
  if (backend !== undefined) return backend;
  try {
    backend = factory ? factory() : null;
  } catch {
    backend = null;
  }
  return backend;
}

/**
 * 每个键的固定长度 tag（key 本身可能很长，tag 上限 256 字节，所以摘要）。
 * FNV-1a 两轮拼 16 位十六进制：不需要密码学强度，只需确定、够短、碰撞可忽略。
 */
function tagFor(key: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < key.length; i++) {
    const c = key.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
  }
  return `colo-${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

/**
 * 读 JSON。存的是 `{ at, v }` 包装：`at` 用来按调用方给的 maxAgeS 判新鲜度
 * （同一个键在不同调用路径可以有不同容忍度），与 CF Cache API 分支语义一致。
 */
export async function runtimeCacheGetJson<T>(key: string, maxAgeS: number): Promise<T | null> {
  const cache = getBackend();
  if (!cache) return null;
  try {
    const hit = (await cache.get(KEY_PREFIX + key)) as { at?: unknown; v?: unknown } | null;
    if (!hit || typeof hit !== 'object') return null;
    const at = Number(hit.at ?? 0);
    if (!at || Date.now() - at > maxAgeS * 1000) return null;
    return (hit.v ?? null) as T | null;
  } catch {
    return null;
  }
}

/** 写 JSON。`ttlS` 是平台侧物理 TTL；被打上 key 专属 tag，便于失效时全局传播。 */
export async function runtimeCachePutJson(key: string, value: unknown, ttlS: number): Promise<boolean> {
  const cache = getBackend();
  if (!cache) return false;
  try {
    await cache.set(
      KEY_PREFIX + key,
      { at: Date.now(), v: value },
      { ttl: ttlS, tags: [tagFor(key)] },
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * 删键。先 delete（当前区域立即生效），再 expireTag（平台承诺跨区域 300ms
 * 内传播）—— 对应 CF 分支「只删本 colo、其它 colo 靠 TTL」的语义，这里更准。
 */
export async function runtimeCacheDelete(key: string): Promise<void> {
  const cache = getBackend();
  if (!cache) return;
  try {
    await cache.delete(KEY_PREFIX + key);
  } catch {
    /* 尽力而为 */
  }
  try {
    if (typeof cache.expireTag === 'function') await cache.expireTag(tagFor(key));
  } catch {
    /* 尽力而为 */
  }
}
