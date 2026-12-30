/**
 * 请求级数据库解析（"分片"，但只有一个可写主库）。
 *
 * ## 模型
 *
 * 这是**单写多读**结构，不是分库：
 *
 *   - **主库**（`DATABASE_URL`）：唯一可写。所有业务读写都打它。
 *   - **备库**（`DATABASE_URL_2..5`）：冷备。平时不接流量；主库彻底不可用、
 *     开了 `DB_FAILOVER=1` 且已经观测到可用性失败时，切到第一个备库
 *     （最后一个备库只作冷备，不参与切换）。
 *   - **分域库**（`AUDIT_DB` / `METADATA_DB`）：见下方分域说明。
 *
 * 注意：本版本**不再内置构建期主备全量同步**（`scripts/db-sync.mjs` 已移除）；
 * 备库的数据需要自行维护，日常备份走 Worker 的每日快照（services/backup.ts）。
 *
 * ## 为什么「请求只打主库」这条要在代码里显式表达
 *
 * 一旦请求能随意写备库，备库与主库就会分叉；故障切换必须只在主库被判定
 * 不可用时、且有明确开关（`DB_FAILOVER=1`）才发生，并且健康上报统一由查询
 * 结果驱动（见 `db/index.ts` 的 `observeSqlForSlot`）。
 */
import type { Env } from '../env';
import {
  auditDomainUrl,
  getSql,
  metadataDomainUrl,
  noteDbFailure,
  noteDbSuccess,
  observeSqlForSlot,
  resolveActiveDb,
  sqlForUrl,
  type Sql,
} from './index';

export { isDegraded, noteDbFailure, noteDbSuccess, resetPrimaryHealth } from './index';

/** 解析结果：客户端 + 本次请求实际绑定到哪个库。 */
export interface DbHandle {
  sql: Sql;
  /**
   * 库索引：`0` = 主库，`1+` = 备库（`DATABASE_URL_{index+1}`）。
   * 会写进日志和响应头，方便排查「这次请求到底落在哪」。
   */
  index: number;
  /** 从哪个 env 变量来的（`DATABASE_URL` / `DATABASE_URL_2` ...），仅用于诊断。 */
  source: string;
  /** 是否已降级到备库（主库不可用且开了 DB_FAILOVER）。 */
  degraded: boolean;
}

const SOURCE_NAMES = [
  'DATABASE_URL',
  'DATABASE_URL_2',
  'DATABASE_URL_3',
  'DATABASE_URL_4',
  'DATABASE_URL_5',
] as const;

/**
 * 解析出本次请求使用的数据库客户端。
 *
 * 正常路径（主库健康）：解析主库 URL + 查缓存，无 IO。备库列表只在已处于
 * 降级窗口且开了 `DB_FAILOVER=1` 时才解析。具体选库逻辑在
 * `db/index.ts` 的 `resolveActiveDb`（`getSql` 也走同一套，确保请求内所有
 * 入口拿到的是同一个库）。返回的句柄带结果观察回调，用于健康上报。
 */
export function resolveDb(env: Env): DbHandle {
  const active = resolveActiveDb(env);
  return {
    sql: observeSqlForSlot(active.sql, active.index),
    index: active.index,
    source: active.source,
    degraded: active.degraded,
  };
}

// ---------------------------------------------------------------------------
// 分域库（多库分摊：AUDIT_DB=日志域，METADATA_DB=元数据域）
// ---------------------------------------------------------------------------

/**
 * 「分域」与上面 failover 的关系：
 *
 *   - `AUDIT_DB` / `METADATA_DB` 是**干活域**：分别承载 `audit_logs`（写极多
 *     的审计日志）与 `metadata`（列表热路径的文件元数据），把这两类与核心表
 *     （users/files/entities/shares…）天然无 JOIN、无同库事务的数据从主库
 *     分走 —— 主库往返减少，单库限流压力直接下降。它们不占 `_2.._5` 的备库
 *     槽位。
 *   - 域库独立于主库的 failover：主库挂了切备库，但审计/元数据继续打
 *     各自的域库（数据都在那边），互不影响。
 *   - **只配主库时域解析回退主库**，绝不往不存在的库写一行。
 *
 * 健康降级：域库失败过（建表/搬迁失败或查询报错）后，30s 内该域回退主库
 * —— 主库上对应表的 schema 永远保留（迁移只搬数据不删表），回退可用。
 */
const DOMAIN_DOWN_TTL_MS = 30_000;
const domainDownUntil = new Map<string, number>();

export type DomainName = 'audit' | 'metadata';

const DOMAIN_SOURCE: Record<DomainName, string> = {
  audit: 'AUDIT_DB',
  metadata: 'METADATA_DB',
};

/**
 * 记录某分域库一次失败：TTL 内该域回退主库。
 * 运行时查询失败用短 TTL（30s，自愈快）；建表/搬迁失败用长 TTL
 * （persistDomainDown 落 KV，1h，等 cron 修好）。
 */
export function noteDomainFailure(domain: DomainName, ttlMs = DOMAIN_DOWN_TTL_MS): void {
  domainDownUntil.set(domain, Date.now() + ttlMs);
}

/** 某分域库恢复成功：取消降级窗口。 */
export function noteDomainSuccess(domain: DomainName): void {
  domainDownUntil.delete(domain);
}

/**
 * 把「域不可用」持久化到 KV（TTL 秒）——跨 isolate 生效。
 * 冷启动/自举时用 `applyDomainDownFromKv` 装回内存。
 */
export async function persistDomainDown(env: Env, domain: DomainName, ttlSeconds: number): Promise<void> {
  domainDownUntil.set(domain, Date.now() + ttlSeconds * 1000);
  try {
    const { kvFor } = await import('../lib/kvRouter');
    await kvFor(env, 'flag').put(`shard:down:${domain}`, '1', { expirationTtl: ttlSeconds });
  } catch {
    // KV 不可用时内存降级仍生效
  }
}

/** 清除 KV 里的持久降级（域库修好后 cron 调用）。 */
export async function clearDomainDown(env: Env, domain: DomainName): Promise<void> {
  domainDownUntil.delete(domain);
  try {
    const { kvFor } = await import('../lib/kvRouter');
    await kvFor(env, 'flag').delete(`shard:down:${domain}`);
  } catch {
    // ignore
  }
}

/**
 * 冷启动时把 KV 里的持久降级装回内存。resolveDomainHandle 是同步热路径
 * （不能每请求读 KV），所以在自举/cron 里调用一次即可覆盖整个 isolate。
 */
export async function applyDomainDownFromKv(env: Env): Promise<void> {
  // 没配分域的部署（绝大多数）根本不会有降级键：直接返回，冷启动**一次 KV
  // 都不读**。原来这里固定串行读两个键，等于给每个新 isolate 的首个请求
  // 白加两跳 KV（各几十到几百毫秒）。
  const configured = (['audit', 'metadata'] as const).filter((domain) => {
    const raw = (env as unknown as Record<string, string | undefined>)[DOMAIN_SOURCE[domain]]?.trim();
    return Boolean(raw);
  });
  if (configured.length === 0) return;

  try {
    const { kvFor } = await import('../lib/kvRouter');
    const kv = kvFor(env, 'flag');
    // 两个键并行读：串行会让冷启动成本翻倍。
    const flags = await Promise.all(
      configured.map((domain) => kv.get(`shard:down:${domain}`).catch(() => null)),
    );
    configured.forEach((domain, i) => {
      if (flags[i]) {
        // 具体剩余 TTL 拿不到，给足一个保守窗口；cron 每小时会重新评估
        domainDownUntil.set(domain, Date.now() + 60 * 60 * 1000);
      }
    });
  } catch {
    // KV 不可用就不装，靠运行时查询失败触发短降级
  }
}

/** 解析分域库句柄：`AUDIT_DB` / `METADATA_DB` 存在且健康 → 域库；否则回退主库。 */
export function resolveDomainHandle(env: Env, domain: DomainName): DbHandle {
  // Reuse the validating/normalizing accessors (quotes, missing scheme, same
  // DB as primary) so a malformed domain URL cannot reach a driver constructor.
  const url = domain === 'audit' ? auditDomainUrl(env) : metadataDomainUrl(env);

  if (!url || Date.now() < (domainDownUntil.get(domain) ?? 0)) {
    return { sql: getSql(env), index: 0, source: SOURCE_NAMES[0], degraded: url !== null };
  }

  // 域库客户端创建是同步的：连接串畸形时驱动构造函数可能同步抛异常，而
  // 本函数在 AppContext 构造里 —— 不兜住就是「全站每个请求 500」。抛错即
  // 视为该域短期不可用，回退主库（30s 后重试；连接串修好后自然恢复）。
  try {
    return {
      // Domain databases may live on a different provider than the primary.
      sql: sqlForUrl(url),
      index: domain === 'audit' ? 1 : 2,
      source: DOMAIN_SOURCE[domain],
      degraded: false,
    };
  } catch (e) {
    noteDomainFailure(domain);
    console.error(`domain "${domain}" client init failed, falling back to primary:`, e instanceof Error ? e.message : String(e));
    return { sql: getSql(env), index: 0, source: SOURCE_NAMES[0], degraded: true };
  }
}

/**
 * 在指定数据库上执行一段操作，并在成功 / 失败时更新健康状态。
 *
 * 调用方（`AppContext`）用它包一层，这样任何一次业务查询的成败都会
 * 自动反馈到 `primaryDownUntil`，无需业务代码关心。
 */
export async function runWithHealth<T>(handle: DbHandle, fn: () => Promise<T>): Promise<T> {
  try {
    const out = await fn();
    noteDbSuccess(handle.index);
    return out;
  } catch (err) {
    noteDbFailure(handle.index);
    throw err;
  }
}
