/**
 * 登录态 GET 接口的边缘缓存（CF Cache API，跨 isolate 共享）。
 *
 * ## 动机
 * 首屏登录后每个请求都要走 `appContext`：`loadSettings` 的 KV 读 →
 * `resolveUser` → 业务查询。`GET /api/v4/file`（列目录）是首屏必调热点，一次
 * 要打 ~5 次数据库往返；`/api/v4/user/me` 也每次必调。这些响应用户相关但
 * 「读多写少」，用边缘缓存后：命中即短路返回、跳过整个 `appContext`
 * （省 KV + DB），同数据中心内 isolate 轮换也共享同一份。
 *
 * ## 与 `cachePublicAnon`（匿名 ping / site/config）的关系
 *  - `cachePublicAnon` 只管**公开、与用户无关**的数据（ping + site/config），
 *    且不接受带 `Authorization` 的请求。本模块管**用户相关**的只读端点。
 *  - 键里带「登录态指纹」=`Authorization` 头的 SHA-256：只有拿到同一份
 *    token 的人才能算出同一把键；攻击者没有别人的 token 就算不出别人的键，
 *    **不会越权读到别人的缓存**。伪造 token（改 `sub`）算出的哈希不同 →
 *    必然 miss → 落到 `appContext` 被验签拒掉，不会命中别人的缓存。
 *
 * ## 正确性：写即失效
 *  每次成功的非 GET 登录态请求都会 bump 该用户的 `epoch`（存在 KV，跨
 *  isolate 可见）。缓存键带 epoch，所以一次写之后，旧缓存下一读就 miss、
 *  重新回源，做到同数据中心近实时失效。最坏情况（KV 跨区传播延迟）由 TTL
 *  兜底。epoch 设了 1h TTL，避免失效 token 的键无限堆积。
 *
 * ## 安全：客户端缓存
 *  响应回给浏览器时改写为 `private` + `stale-while-revalidate`，禁止共享
 *  代理缓存用户数据；`private` 只让浏览器在本人机器上做 SWR 加速。
 */
import type { Context } from 'hono';
import type { Env } from '../env';
import { edgeCacheMatch, edgeCachePut } from './edgeCache';
import {
  authEpochKey,
  readAuthState,
  SHARE_EPOCH_AUTH_KEY,
  strictRevocation,
  writeAuthState,
} from './sessionState';

/** 缓存命名空间版本：响应结构破坏性变更时手动 +1，使所有旧键失效。 */
const EDGE_AUTH_CACHE_VER = 'v1';

/** 登录态指纹：Authorization 头的 SHA-256（永不存储原始 token）。 */
export async function authHash(header: string): Promise<string> {
  const data = new TextEncoder().encode(header);
  const digest = await crypto.subtle.digest('SHA-256', data);
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, '0');
  return hex;
}

const EPOCH_MEMO = new Map<string, { v: string; t: number }>();
const EPOCH_MEMO_TTL_MS = 2000;
/** memo 条数上限：否则长驻 isolate 见过多少用户就留多少条（只进不出）。 */
const EPOCH_MEMO_MAX = 500;

function memoSet(key: string, v: string, now: number): void {
  if (EPOCH_MEMO.size >= EPOCH_MEMO_MAX && !EPOCH_MEMO.has(key)) {
    for (const [k, e] of EPOCH_MEMO) {
      if (now - e.t >= EPOCH_MEMO_TTL_MS) EPOCH_MEMO.delete(k);
    }
    // 还满就整体清空：memo 只是 2s 的加速层，清空只多一次 colo/KV 读。
    if (EPOCH_MEMO.size >= EPOCH_MEMO_MAX) EPOCH_MEMO.clear();
  }
  EPOCH_MEMO.set(key, { v, t: now });
}
function deployKey(env: Env): string {
  // 用 JWT 密钥前缀区分不同部署，避免跨部署串缓存。
  return (env.JWT_SECRET ?? '').slice(0, 8) || 'dev';
}

/**
 * epoch 的键用 user id，不用 token hash。
 *
 * 读缓存的键仍按 token hash 隔离（不同 token 不串），但「失效版本号」必须按
 * 用户：S3/OSS/COS 等直传的完成回调是 GET、且没有用户 Authorization，拿不到
 * token hash；只有 user id 能在上传收尾里确定地 bump。一个用户换 token 后，
 * 按 user id 的 epoch 也能让旧 token 的缓存一起失效。
 *
 * 权威读写走 lib/sessionState（Postgres + 2s coloCache），把 CF KV 的 60s
 * 跨 colo 最终一致窗口压到 2s；STRICT_REVOCATION=1 时连 L1 memo 一起跳过。
 */
export async function getAuthEpoch(env: Env, uid: string): Promise<string> {
  const memoKey = `${deployKey(env)}:u:${uid}`;
  const now = Date.now();
  const strict = strictRevocation(env);
  if (!strict) {
    const cached = EPOCH_MEMO.get(memoKey);
    if (cached && now - cached.t < EPOCH_MEMO_TTL_MS) return cached.v;
  }

  const key = authEpochKey(uid);
  let v = '0';
  try {
    const state = await readAuthState(env, [key]);
    v = state[key] ?? '0';
  } catch {
    // epoch 只是缓存键的一部分：权威与 KV 同时不可用时退化为 '0'，
    // 由响应 TTL 兜底，不能让所有缓存读请求 500（与历史语义一致）。
    // 会话吊销走 resolveUser，那条路径保持 fail-closed。
  }
  if (!strict) memoSet(memoKey, v, now);
  return v;
}

/**
 * 写操作后调用：bump 该用户的 epoch，使旧缓存下一读即失效。
 *
 * writeAuthState 先写 Postgres 权威（跨 colo 强一致）、再写 KV 兼容键、
 * 最后 await 删除本 colo 的缓存键 —— 顺序关键：反过来的读会拿旧值回填，
 * 让这次 bump 白做。随机后缀保证同毫秒内的两次 bump 值不同。
 */
export async function bumpAuthEpoch(env: Env, uid: string): Promise<void> {
  await writeAuthState(env, [
    { key: authEpochKey(uid), value: `${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`, ttlSec: 3600 },
  ]);
  EPOCH_MEMO.delete(`${deployKey(env)}:u:${uid}`);
}

function originOf(c: Context): string {
  return new URL(c.req.url).origin.replace(/\/+$/, '');
}

/** 归一化 query：按 key 排序，避免参数顺序不同产生不同键。 */
function normalizedQuery(c: Context): string {
  const url = new URL(c.req.url);
  const keys = [...url.searchParams.keys()].sort();
  if (keys.length === 0) return '';
  return keys.map((k) => `${k}=${url.searchParams.get(k)}`).join('&');
}

/**
 * 计算边缘缓存键路径。合成 URL（以 `/__edge_auth__/` 前缀），不含真实的
 * `?`，避免被 Cache API 当成查询串而错位匹配。
 */
function cacheKeyPath(c: Context, hash: string, epoch: string): string {
  const seg = [
    EDGE_AUTH_CACHE_VER,
    hash,
    epoch,
    encodeURIComponent(c.req.path),
    encodeURIComponent(normalizedQuery(c)),
    // Origin 也要进键：存的时候去掉了 Vary，但响应里的 Access-Control-Allow-Origin
    // 是按来源算的，不区分来源会把 A 的 ACAO 发给 B（桌面客户端/第三方页面跨源）。
    encodeURIComponent(c.req.header('Origin') ?? ''),
  ].join('/');
  return `/__edge_auth__/${seg}`;
}

/** 查登录态边缘缓存（命中返回响应，未命中/不可用返回 null）。 */
export async function edgeAuthCacheMatch(
  c: Context,
  hash: string,
  epoch: string,
): Promise<Response | null> {
  const origin = originOf(c);
  const key = cacheKeyPath(c, hash, epoch);
  return edgeCacheMatch(origin, key);
}

/** 把登录态 GET 的 200 响应写回边缘缓存（尽力而为）。 */
export function edgeAuthCachePut(
  c: Context,
  hash: string,
  epoch: string,
  ttlS: number,
): void {
  const origin = originOf(c);
  const key = cacheKeyPath(c, hash, epoch);
  // 闭包包裹，别传裸的 c.executionCtx.waitUntil（未绑定调用会抛 Illegal invocation，
  // 被 edgeCachePut 的 try/catch 吞掉 → 缓存永远写不进去）
  edgeCachePut((p) => c.executionCtx.waitUntil(p), origin, key, c.res, ttlS);
}

/**
 * 取分享版本号（权威在 Postgres，经 2s coloCache；STRICT 模式直读 DB）。
 *
 * 用途：匿名分享目录列表有 60s 边缘缓存（`cachePublic`），但**分享被撤销后**
 * 缓存里的旧响应还会继续发出去 —— 与 GHSA-vx2m-jpxr-xv7w（撤销的分享仍能
 * 通过缓存签发直链）是同一类问题。把版本号并进缓存键，撤销时 bump 一下，
 * 旧键立刻失效。**不要**给它加 isolate 缓存 —— 加了撤销又会延迟到缓存过期。
 */
export async function getShareEpoch(env: Env): Promise<string> {
  try {
    const state = await readAuthState(env, [SHARE_EPOCH_AUTH_KEY]);
    return state[SHARE_EPOCH_AUTH_KEY] ?? '0';
  } catch {
    // 权威读失败必须 fail-closed（S19）：返回 '0' 会让 cacheKeyOf 退回
    // 「无版本号」的旧键，命中撤销前的缓存。返回每请求唯一的哨兵值，
    // 这次既不命中旧键，写入的条目也不会被后续正常请求命中（TTL 自然过期）。
    return `err-${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}`;
  }
}

/** 分享发生写操作时调用；Postgres 强一致写 + 本 colo 立即失效。 */
export async function bumpShareEpoch(env: Env): Promise<void> {
  // 随机后缀：同毫秒内的两次撤销（如批量删分享）若写入相同的 Date.now()
  // 就等于只 bump 了一次（S19）。
  await writeAuthState(env, [
    { key: SHARE_EPOCH_AUTH_KEY, value: `${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}` },
  ]);
}
