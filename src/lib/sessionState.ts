/**
 * 会话失效权威状态（跨 colo 强一致）。
 *
 * ## 为什么需要这个模块
 * Workers KV 的读最终一致（最多 60 秒）：`jwt_revoke_*` / `session_version` /
 * `edge:ep:u:*` / `edge:ep:share` 写进 KV 后，另一个 colo 的 isolate 还能在
 * 长达 60 秒内读到旧值 —— 注销、改密码、撤销分享在那段窗口里对跨区访客无效。
 *
 * 这里把「失效权威」放在每台平台都已连接的 Postgres `key_values` 表上
 * （迁移 0018；EO / Vercel 本来就用它当 KV 兜底，CF 也有同一张表），
 * 并用 colo 级 Cache API 做 2 秒逻辑 TTL 的加速层：
 *   - 本 colo：写时删除 coloCache 键，下一次读立即看到新值（0 窗口）；
 *   - 其它 colo：Cache API 是 colo 局部的，不能主动跨区清除，最多等
 *     `AUTH_STATE_COLO_TTL_S`（2 秒）过期后回源 Postgres 拿到强一致值；
 *   - `STRICT_REVOCATION=1`：跳过 coloCache，每次认证直读 Postgres ——
 *     真正的 0 秒跨 colo 失效，代价是每次请求多一次跨区 DB 往返。
 *
 * KV 仍双写以兼容既有键与 DB 抖动时的降级读；权威读优先 Postgres。
 */
import type { Env } from '../env';
import { getSql } from '../db';
import { coloCacheDelete, coloCacheGetJson, coloCachePutJson } from './coloCache';
import { kvFor } from './kvRouter';

/** coloCache 的逻辑新鲜度（秒）：跨 colo 失效窗口的上限。 */
export const AUTH_STATE_COLO_TTL_S = 2;
/** Cache API 侧的物理 TTL（秒）；逻辑新鲜度由 X-Cola-At 判定。 */
const AUTH_STATE_PHYSICAL_TTL_S = 300;
/** 「权威键不存在」在 coloCache 中的哨兵；null 表示缓存未命中。 */
const ABSENT = '';
const COLO_PREFIX = 'authstate:';

export interface AuthStateEntry {
  key: string;
  value: string;
  /** 权威键的过期秒数；不传表示长期有效。 */
  ttlSec?: number;
}

/** 强一致模式：每次读取直连 Postgres，把跨 colo 窗口压到真正的 0 秒。 */
export function strictRevocation(env: Env): boolean {
  const v = (env.STRICT_REVOCATION ?? '').trim().toLowerCase();
  return v === '1' || v === 'true' || v === 'yes';
}

function coloKey(env: Env, key: string): string {
  // 用 JWT_SECRET 前缀区分部署（与 edgeCacheAuth 原 epochColoKey 同口径），
  // 避免同一 colo 上共享 Cache API 的不同部署互相命中失效状态。
  const dp = (env.JWT_SECRET ?? '').slice(0, 8) || 'dev';
  return `${COLO_PREFIX}${dp}:${key}`;
}

function expireAt(ttlSec?: number): string | null {
  return ttlSec && ttlSec > 0 ? new Date(Date.now() + ttlSec * 1000).toISOString() : null;
}

/**
 * 一次读取多个权威键。
 *
 * 返回 map：值为 null 表示「未命中/未吊销/默认代际」。
 * DB 不可用回退到 session KV；两者都失败时抛错（调用方 fail-closed）。
 */
export async function readAuthState(
  env: Env,
  keys: string[],
): Promise<Record<string, string | null>> {
  const out: Record<string, string | null> = {};
  if (keys.length === 0) return out;
  const unique = [...new Set(keys)];
  const misses: string[] = [];
  const strict = strictRevocation(env);

  for (const key of unique) {
    if (strict) {
      misses.push(key);
      continue;
    }
    const hit = await coloCacheGetJson<string>(coloKey(env, key), AUTH_STATE_COLO_TTL_S);
    if (hit !== null) {
      out[key] = hit === ABSENT ? null : hit;
    } else {
      misses.push(key);
    }
  }
  if (misses.length === 0) return out;

  let dbFailed = false;
  try {
    const sql = getSql(env);
    const rows = (await sql<{ key: string; value: string }>`
      SELECT key, value FROM key_values
      WHERE key = ANY(${misses}::text[]) AND (expire_at IS NULL OR expire_at > now())
    `) as Array<{ key: string; value: string }>;
    const found = new Map(rows.map((r) => [r.key, r.value]));
    for (const key of misses) out[key] = found.get(key) ?? null;
  } catch {
    dbFailed = true;
  }

  if (dbFailed) {
    // DB 抖动：退回 KV 兼容读；KV 也失败则向上抛，让会话校验 fail-closed。
    const kv = kvFor(env, 'session');
    for (const key of misses) out[key] = await kv.get(key);
  }

  if (!strict) {
    await Promise.all(
      misses.map((key) =>
        coloCachePutJson(coloKey(env, key), out[key] ?? ABSENT, AUTH_STATE_PHYSICAL_TTL_S),
      ),
    );
  }
  return out;
}

/**
 * 写入权威键：Postgres 强一致写 + KV 兼容写 + 清本 colo 缓存。
 *
 * Postgres 写失败不阻断业务（降级到 KV 的最终一致语义）；成功时跨 colo
 * 下一次回源立即看到新值。
 */
export async function writeAuthState(env: Env, entries: AuthStateEntry[]): Promise<void> {
  if (entries.length === 0) return;
  const keys = entries.map((e) => e.key);
  const values = entries.map((e) => e.value);
  const expires = entries.map((e) => expireAt(e.ttlSec));

  try {
    const sql = getSql(env);
    await sql`
      INSERT INTO key_values (key, value, expire_at)
      SELECT * FROM unnest(${keys}::text[], ${values}::text[], ${expires}::timestamptz[])
      ON CONFLICT (key) DO UPDATE SET
        value = EXCLUDED.value,
        expire_at = EXCLUDED.expire_at
    `;
  } catch (e) {
    console.warn(
      '[auth-state] Postgres authoritative write failed, falling back to KV:',
      e instanceof Error ? e.message : String(e),
    );
  }

  const kv = kvFor(env, 'session');
  await Promise.all(
    entries.map((e) =>
      kv.put(e.key, e.value, e.ttlSec ? { expirationTtl: e.ttlSec } : undefined).catch(() => undefined),
    ),
  );
  // 本 colo 立即失效；其它 colo 最多等 AUTH_STATE_COLO_TTL_S。
  await Promise.all(entries.map((e) => coloCacheDelete(coloKey(env, e.key))));
}

/** 密码代际权威键（由 UserRepo.updatePassword 发布，readAuthState 读取）。 */
export function sessionVersionKey(uid: number | string): string {
  return `auth:ver:${uid}`;
}

/**
 * 改密后发布强一致代际。repo 层没有 env，借 userCache.rememberEnv 记住的
 * 当前 isolate env 写入；动态 import 避免 userCache → repo → sessionState
 * 形成静态循环依赖。
 */
export async function publishSessionVersion(uid: number | string, version: string): Promise<void> {
  const { getRememberedEnv } = await import('../services/userCache');
  const env = getRememberedEnv();
  if (!env) return;
  await writeAuthState(env, [{ key: sessionVersionKey(uid), value: version }]);
}

/** 登录态缓存 epoch 权威键。 */
export function authEpochKey(uid: number | string): string {
  return `auth:epoch:u:${uid}`;
}

/** 匿名分享缓存版本号权威键。 */
export const SHARE_EPOCH_AUTH_KEY = 'auth:epoch:share';
