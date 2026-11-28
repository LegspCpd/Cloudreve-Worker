/**
 * 缓存回填的「代际栅栏」。
 *
 * 防的是这类竞态：
 *   t0 读请求回源数据库，拿到快照 V1
 *   t1 写请求改库成 V2，并失效缓存（清 KV / colo / 内存）
 *   t2 读请求的后台回填把 V1 写进 KV —— 旧值复活，最长活到 TTL
 *
 * 根因是「回填写的是读那一刻的快照，不是写回时的最新值」。修法不是加锁，
 * 而是给每个缓存域一个单调递增的代际号：回源开始时记下 g0，写缓存前再看
 * 一眼，若代际变了（说明中间有人失效过）就丢弃这次回填。
 *
 * 两级：
 *   - 进程内计数器：零成本，挡同一 isolate 内的竞态（冷启动自举、并发请求）
 *   - DB 版本号（site_state 表）：挡跨 isolate 的竞态 —— 别的节点失效后
 *     本节点的在途回填也能发现。只在**回填路径**查（cache miss 才会走到），
 *     热路径零额外查询。
 *
 * 用法：
 *   const fence = beginRefill('settings');
 *   const data = await loadFromDb();
 *   if (!fence.valid()) return data;             // 进程内已失效，直接放弃
 *   if (!(await fence.validDb(sql))) return data; // 跨 isolate 再确认一次
 *   await writeCache(data);
 */
import type { Sql } from '../db';

const generations = new Map<string, number>();

/** 当前进程内代际。从未失效过就是 0。 */
export function cacheGeneration(domain: string): number {
  return generations.get(domain) ?? 0;
}

/**
 * 失效时调用：递增进程内代际。
 * 必须在清缓存之前调 —— 反过来的话，回写在 bump 与清缓存之间仍能落地。
 */
export function bumpCacheGeneration(domain: string): void {
  generations.set(domain, cacheGeneration(domain) + 1);
}

/** site_state 里的版本号行名。 */
function dbRowName(domain: string): string {
  return `cache_gen:${domain}`;
}

let tableReady: Promise<void> | null = null;
/**
 * 防御性建表。`site_state` 由 0013 迁移创建，但已部署的库可能没重跑迁移；
 * 少一张表就让缓存失效 500 不值得。只在首次调用时执行一次。
 */
async function ensureSiteState(sql: Sql): Promise<void> {
  if (!tableReady) {
    tableReady = (async () => {
      await sql`
        CREATE TABLE IF NOT EXISTS site_state (
          name TEXT PRIMARY KEY,
          value TEXT NOT NULL DEFAULT '',
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
      `;
    })().catch((e) => {
      tableReady = null;
      throw e;
    });
  }
  await tableReady;
}

/** 读 DB 版本号；行不存在视为 0（与进程内初值一致）。 */
export async function readDbGeneration(sql: Sql, domain: string): Promise<number> {
  await ensureSiteState(sql);
  const rows = (await sql`
    SELECT value FROM site_state WHERE name = ${dbRowName(domain)}
  `) as Array<{ value: string }>;
  const n = Number(rows[0]?.value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/**
 * 原子递增 DB 版本号。用 Postgres 的行锁串行化，两个并发失效不会拿到同一个
 * 值（KV 做不到这点，所以不能放 KV）。
 */
export async function bumpDbGeneration(sql: Sql, domain: string): Promise<number> {
  await ensureSiteState(sql);
  const rows = (await sql`
    INSERT INTO site_state (name, value) VALUES (${dbRowName(domain)}, '1')
    ON CONFLICT (name) DO UPDATE SET
      value = (
        CASE WHEN site_state.value ~ '^[0-9]+$'
             THEN (site_state.value::bigint + 1)::text
             ELSE '1' END
      ),
      updated_at = now()
    RETURNING value
  `) as Array<{ value: string }>;
  const n = Number(rows[0]?.value ?? 1);
  return Number.isFinite(n) ? n : 1;
}

export interface RefillFence {
  /** 回填开始时记下的进程内代际。 */
  readonly at: number;
  /** 进程内是否仍然有效（零成本）。 */
  valid(): boolean;
  /** 跨 isolate 校验：DB 版本号是否仍是起始值。一次轻量主键查询。 */
  validDb(sql: Sql): Promise<boolean>;
  /** 回源前读到的 DB 版本号（调试 / 测试用）。 */
  readonly dbAt: number;
}

/**
 * 回源前开一道栅栏。会读一次 DB 版本号（主键查询，毫秒级）。
 * 只在 cache miss 路径调用，不影响热路径。
 */
export async function beginRefill(sql: Sql, domain: string): Promise<RefillFence> {
  const at = cacheGeneration(domain);
  const dbAt = await readDbGeneration(sql, domain);
  return {
    at,
    dbAt,
    valid: () => cacheGeneration(domain) === at,
    validDb: async (s: Sql) => (await readDbGeneration(s, domain)) === dbAt,
  };
}

/**
 * 只开进程内栅栏（不查 DB）。用于拿不到 Sql 的路径，或已知只可能同 isolate
 * 竞态的场景。跨 isolate 的旧回填仍需 `validDb` 或 TTL 兜底。
 */
export function beginLocalRefill(domain: string): RefillFence {
  const at = cacheGeneration(domain);
  return {
    at,
    dbAt: -1,
    valid: () => cacheGeneration(domain) === at,
    validDb: async () => true,
  };
}
