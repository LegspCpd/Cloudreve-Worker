/**
 * 审计日志数据访问（audit_logs，migrations/0006_audit_log.sql）。
 *
 * 写入方 services/audit.ts（waitUntil fire-and-forget）；
 * 读取方 routes/admin.ts 的 GET /admin/audit/log（管理端「事件」页查看器）。
 *
 * 分域：配了 `AUDIT_DB` 时 audit_logs 落在独立「日志域」库（写极多
 * 的审计日志从主库分走）；未配置回退主库，零行为差异。见 db/shard.ts。
 *
 * 域库查询遇到可用性错误（连不上 / 连接被回收）时，记 30s 降级并立即在
 * 主库重跑一次 —— 与 AppContext 里 metadata 域的 Proxy 同款兜底。否则
 * 域库一挂，审计列表页面直接 500（写路径虽然是 fire-and-forget，读路径
 * 是管理端同步等结果的）。
 */
import {
  getSql,
  isAvailabilityError,
  toDate,
  toJson,
  toNum,
  toNumOrNull,
  type Sql,
} from './index';
import { noteDomainFailure, noteDomainSuccess, resolveDomainHandle } from './shard';
import type { AuditLogRow } from './types';

function normalizeAuditLog(r: Record<string, unknown>): AuditLogRow {
  return {
    id: toNum(r.id),
    created_at: toDate(r.created_at) ?? new Date(),
    user_id: toNumOrNull(r.user_id),
    type: toNum(r.type),
    meta: toJson<Record<string, unknown>>(r.meta, {}),
  };
}

export class AuditRepo {
  private readonly sql: Sql;
  /** 非空表示当前真的在用独立的日志域库，失败时可回退到主库重试。 */
  private readonly fallback: Sql | null;

  constructor(env: import('../env').Env) {
    const handle = resolveDomainHandle(env, 'audit');
    this.sql = handle.sql;
    this.fallback = handle.index !== 0 && !handle.degraded ? getSql(env) : null;
  }

  /** 在域库上执行；遇到可用性错误就降级回主库重跑一次。 */
  private async run<T>(fn: (sql: Sql) => Promise<T>): Promise<T> {
    try {
      const out = await fn(this.sql);
      // Clear a previous 30s degrade window as soon as the domain answers again.
      if (this.fallback) noteDomainSuccess('audit');
      return out;
    } catch (err) {
      if (!this.fallback || !isAvailabilityError(err)) throw err;
      noteDomainFailure('audit');
      console.error(
        'audit domain query failed, falling back to primary:',
        err instanceof Error ? err.message : String(err),
      );
      return await fn(this.fallback);
    }
  }

  async create(row: { user_id: number | null; type: number; meta: unknown }): Promise<void> {
    await this.run(
      (sql) => sql`
        INSERT INTO audit_logs (user_id, type, meta)
        VALUES (${row.user_id}, ${row.type}, ${JSON.stringify(row.meta ?? {})}::jsonb)
      `,
    );
  }

  /** 管理端列表：可按 type / user_id 过滤，page 为 1 基（响应里回 0 基，见 paginationArgs 惯例）。 */
  async list(args: {
    types?: number[];
    userId?: number;
    limit: number;
    offset: number;
  }): Promise<{ rows: AuditLogRow[]; total: number }> {
    const types = args.types && args.types.length ? args.types : null;
    const uid = typeof args.userId === 'number' && Number.isFinite(args.userId) ? args.userId : null;

    const rows = (
      await this.run(
        (sql) => sql`
          SELECT id, created_at, user_id, type, meta
          FROM audit_logs
          WHERE (${types}::int[] IS NULL OR type = ANY(${types}::int[]))
            AND (${uid}::int IS NULL OR user_id = ${uid}::int)
          ORDER BY id DESC
          LIMIT ${args.limit} OFFSET ${args.offset}
        `,
      )
    ).map(normalizeAuditLog) as AuditLogRow[];

    const [{ count }] = (await this.run(
      (sql) => sql`
        SELECT count(*)::int AS count FROM audit_logs
        WHERE (${types}::int[] IS NULL OR type = ANY(${types}::int[]))
          AND (${uid}::int IS NULL OR user_id = ${uid}::int)
      `,
    )) as Array<{ count: number }>;

    return { rows, total: count };
  }
}
