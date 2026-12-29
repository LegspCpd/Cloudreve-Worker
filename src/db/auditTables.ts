/**
 * 审计 v4 引入的「状态表」运行时兜底（R2）。
 *
 * `used_refresh_tokens` / `upload_session_chunks` 都来自迁移 0026，且都处在
 * 正确性关键路径上：前者不可用 → fail-closed 拒绝所有 refresh；后者不可用
 * → 并发分片丢进度。但存在会跳过自举迁移的部署形态（`ESA_SKIP_BOOTSTRAP=1`、
 * 手工按旧文档建库、`DB_FAILOVER` 切到没跑过迁移的备库）—— 这些部署在
 * refresh 路径会 100% 报 50005，用户表现为「登录态永远续不上」。
 *
 * 处理方式与 `kvStore.ts` 的 key_values 一致：首次使用时幂等
 * `CREATE TABLE IF NOT EXISTS`（与 0026 迁移同构），成功后记忆住不再重复。
 * 迁移照常负责索引/回填，这里只保证表壳存在，让核心路径不因缺表而整体失效。
 */
import type { Sql } from './index';

let readyPromise: Promise<void> | null = null;

async function createAll(sql: Sql): Promise<void> {
  await sql`
    CREATE TABLE IF NOT EXISTS used_refresh_tokens (
        jti        TEXT PRIMARY KEY,
        expires_at TIMESTAMPTZ NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        rotated_at TIMESTAMPTZ,
        result     JSONB
    )
  `;
  // 存量表（先于 0027 建好）补齐轮换结果列：并发刷新幂等依赖它们。
  await sql`ALTER TABLE used_refresh_tokens ADD COLUMN IF NOT EXISTS rotated_at TIMESTAMPTZ`;
  await sql`ALTER TABLE used_refresh_tokens ADD COLUMN IF NOT EXISTS result JSONB`;
  await sql`
    CREATE TABLE IF NOT EXISTS upload_session_chunks (
        session_id  TEXT NOT NULL,
        chunk_index INTEGER NOT NULL,
        part        JSONB,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (session_id, chunk_index)
    )
  `;
}

/** 首次调用时建表（幂等、按 isolate 记忆）；失败会重置以便下次重试。 */
export function ensureAuditTables(sql: Sql): Promise<void> {
  if (!readyPromise) {
    readyPromise = createAll(sql).catch((err) => {
      readyPromise = null;
      throw err;
    });
  }
  return readyPromise;
}

/** 是否为「表不存在」类错误（Postgres 42P01 undefined_table）。 */
export function isUndefinedTableError(e: unknown): boolean {
  const code = (e as { code?: string; cause?: { code?: string } })?.code;
  if (code === '42P01') return true;
  const cause = (e as { cause?: { code?: string } })?.cause?.code;
  return cause === '42P01';
}
