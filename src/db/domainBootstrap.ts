/**
 * 分域库自举：建表 + 把存量数据从主库搬过去。
 *
 * ## 触发时机
 *
 *   1. 冷启动自举（index.ts bootstrap，在 provision/ensureSettings 之后）；
 *   2. 定时任务兜底（cron 每小时跑一次，幂等靠 KV 标记）——自举时域库
 *      恰好不可用的话，一小时后会自动补上。
 *
 * ## 语义
 *
 *   - `AUDIT_DB`（日志域）：建 `audit_logs`，搬主库存量行，之后
 *     新写入经 AuditRepo 直打域库；
 *   - `METADATA_DB`（元数据域）：建 `metadata`（含唯一索引），搬存量；
 *   - **没配对应环境变量 → 该域整体跳过**，一行都不会往主库之外的库写；
 *   - 主库上对应表的 schema 永远保留（迁移只搬数据不删表）：域库故障时
 *     resolveDomainHandle 会回退主库（空表 = 功能降级但站点存活）。
 *
 * ## 幂等与并发
 *
 *   - DDL 全部 IF NOT EXISTS，天然幂等；
 *   - 数据搬迁用 KV 标记（`shard:migrated:<domain>:<fingerprint>`）按目标库记录；
 *   - 按主键重试时只接受完全一致的记录。写入目标库并校准序列后，
 *     在主库锁内核对每一批的行版本，发现源数据变化则保留主库并停止迁移。
 */
import type { Env } from '../env';
import { kvFor } from '../lib/kvRouter';
import {
  auditDomainUrl,
  isHyperdriveRuntimeUrl,
  metadataDomainUrl,
  primaryRuntimeUrl,
  resolveProviderForUrl,
  sqlForUrl,
} from './index';
import { clearDomainDown, persistDomainDown } from './shard';
import type { Sql } from './index';

// DDL 逐条执行（Neon HTTP 单请求不保证多语句，provision 的教训）
const AUDIT_DDL = [
  `CREATE TABLE IF NOT EXISTS audit_logs (
    id         BIGSERIAL   PRIMARY KEY,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    user_id    INTEGER,
    type       INTEGER     NOT NULL,
    meta       JSONB       NOT NULL DEFAULT '{}'::jsonb
  )`,
  `CREATE INDEX IF NOT EXISTS audit_logs_created_at ON audit_logs (created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS audit_logs_type ON audit_logs (type)`,
  `CREATE INDEX IF NOT EXISTS audit_logs_user_id ON audit_logs (user_id)`,
];

const METADATA_DDL = [
  `CREATE TABLE IF NOT EXISTS metadata (
    id         SERIAL PRIMARY KEY,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    deleted_at TIMESTAMPTZ,
    name       TEXT    NOT NULL,
    value      TEXT    NOT NULL,
    file_id    INTEGER NOT NULL,
    is_public  BOOLEAN NOT NULL DEFAULT false
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS metadata_file_id_name ON metadata (file_id, name)`,
];

const BATCH = 500;

/**
 * Short fingerprint of the domain connection string. The KV flags must be
 * per-target: switching AUDIT_DB / METADATA_DB to a new database (or provider)
 * with the old global flag in place would skip DDL/migration on the new target
 * and leave its tables missing.
 */
function urlFingerprint(url: string): string {
  let h = 2166136261;
  for (let i = 0; i < url.length; i++) {
    h ^= url.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

async function ensureDomainDdl(env: Env, domain: 'audit' | 'metadata', url: string): Promise<void> {
  const flag = `shard:ddl:${domain}:${urlFingerprint(url)}`;
  const kv = kvFor(env, 'flag');
  if (await kv.get(flag)) return;
  const sql = sqlForUrl(url);
  for (const stmt of domain === 'audit' ? AUDIT_DDL : METADATA_DDL) {
    await sql(stmt);
  }
  await kv.put(flag, '1');
}

// Keep the wire payload as PostgreSQL text. Converting BIGSERIAL, JSON numbers
// or timestamps through JS numbers and Date silently changes real records.
// Each page needs only one small receipt in memory during the next page.
const PAGE_STAMP = `encode(sha256(convert_to(
  string_agg(id::text || ':' || version, ',' ORDER BY id), 'UTF8'
)), 'hex')`;

type DomainPage = { last_id: string | null; payload: string; stamp: string };

async function copyAndPurge(primary: Sql, domain: Sql, table: 'audit_logs' | 'metadata'): Promise<void> {
  // Only these literals are interpolated as identifiers. All data is bound.
  const name = table === 'audit_logs' ? 'audit_logs' : 'metadata';
  const stamps: string[] = [];
  let cursor: string | null = null;
  for (;;) {
    const [page]: DomainPage[] = await primary(`
      SELECT max(id)::text AS last_id, jsonb_agg(payload ORDER BY id)::text AS payload,
             ${PAGE_STAMP} AS stamp
      FROM (
        SELECT t.id, t.xmin::text AS version, to_jsonb(t) AS payload
        FROM ${name} t WHERE $1::bigint IS NULL OR t.id > $1::bigint
        ORDER BY t.id LIMIT $2
      ) batch
    `, [cursor, BATCH]);
    if (page.last_id === null) break;
    if (stamps.length >= 10000) throw new Error('Domain migration exceeded its batch limit');

    // A conflict is a successful retry only when every column matches.
    // Rewriting an identical ID also changes xmin if two differently named
    // connections actually point at the same table, making cleanup fail safe.
    const [copied] = await domain<{ ok: boolean }>(`
      WITH incoming AS (
        SELECT * FROM jsonb_populate_recordset(NULL::${name}, $1::text::jsonb)
      ), written AS (
        INSERT INTO ${name} AS dest SELECT * FROM incoming
        -- jsonb_populate_recordset silently ignores unknown fields. Every
        -- row has the same source columns, so check the first one once.
        WHERE (SELECT to_jsonb(i) FROM incoming i LIMIT 1)
          ?& ARRAY(SELECT jsonb_object_keys($1::text::jsonb -> 0))
        ON CONFLICT (id) DO UPDATE SET id = dest.id
          WHERE dest IS NOT DISTINCT FROM EXCLUDED
        RETURNING dest.*
      )
      SELECT NOT EXISTS (SELECT * FROM incoming EXCEPT SELECT * FROM written) AS ok
    `, [page.payload]);
    if (!copied.ok) throw new Error(`Conflicting rows or schema in domain table ${name}`);
    stamps.push(page.stamp);
    cursor = page.last_id;
  }

  // Align the destination first, without winding an already advanced sequence
  // backwards. A failed alignment must leave the primary intact.
  const [, aligned] = await domain.transaction([
    domain(`LOCK TABLE ${name} IN SHARE ROW EXCLUSIVE MODE`),
    domain(`
      WITH position AS (
        SELECT pg_get_serial_sequence($1, 'id')::regclass AS seq, max(id) AS highest FROM ${name}
      )
      SELECT seq IS NOT NULL AS ok,
        CASE WHEN highest > COALESCE(pg_sequence_last_value(seq), 0) THEN setval(seq, highest) END
      FROM position
    `, [name]),
  ]);

  if (!aligned[0]?.ok) throw new Error(`Missing sequence on domain table ${name}`);

  // Take the snapshot AFTER the lock is acquired. Compare the ordered IDs and
  // row versions of all pages, so even a new row behind the cursor, an edit
  // or a concurrent deletion cancels the entire purge.
  const [, result] = await primary.transaction([
    primary(`LOCK TABLE ${name} IN SHARE ROW EXCLUSIVE MODE`),
    primary(`
      WITH pages AS (
        SELECT part, ${PAGE_STAMP} AS stamp
        FROM (
          SELECT id, xmin::text AS version, (row_number() OVER (ORDER BY id) - 1) / $1::int AS part
          FROM ${name}
        ) numbered GROUP BY part
      ), verified AS (
        SELECT COALESCE(jsonb_agg(stamp ORDER BY part), '[]'::jsonb) = $2::text::jsonb AS ok FROM pages
      ), removed AS (
        DELETE FROM ${name} WHERE (SELECT ok FROM verified)
      )
      SELECT ok FROM verified
    `, [BATCH, JSON.stringify(stamps)]),
  ]);
  if (!result[0]?.ok) throw new Error(`Source changed while migrating ${name}`);
}

/** 单域自举：DDL + 数据搬迁（KV 标记幂等）。 */
async function ensureDomain(
  env: Env,
  domain: 'audit' | 'metadata',
  url: string,
): Promise<void> {
  const kv = kvFor(env, 'flag');
  const migratedFlag = `shard:migrated:${domain}:${urlFingerprint(url)}`;
  if (await kv.get(migratedFlag)) {
    await clearDomainDown(env, domain);
    return;
  }

  try {
    await ensureDomainDdl(env, domain, url);
    const domainSql = sqlForUrl(url);

    // 主库句柄：域迁移只读/删主库侧的这两张表
    const primaryUrl = primaryUrlOf(env);
    const primary = sqlForUrl(primaryUrl, resolveProviderForUrl(env, primaryUrl), {
      prepare: isHyperdriveRuntimeUrl(env, primaryUrl),
    });

    await copyAndPurge(primary, domainSql, domain === 'audit' ? 'audit_logs' : 'metadata');
  } catch (e) {
    // 建表/搬迁失败：该域长 TTL 降级回主库（主库表 schema 永远在，搬迁
    // 语义保证主库侧数据完整直到全部复制成功），cron 每小时重试。
    await persistDomainDown(env, domain, 60 * 60);
    throw e;
  }
  // Cleanup committed. A failed KV write must not send reads back to the
  // emptied primary. Without the flag bootstrap can safely run again.
  await clearDomainDown(env, domain);
  try {
    await kv.put(migratedFlag, '1');
  } catch {
    console.warn(`Domain migration completed but its marker could not be saved for ${domain}`);
  }
}

function primaryUrlOf(env: Env): string {
  // 绑了 Hyperdrive 时运行时主库是它的本地地址；分域迁移也要落在同一个库上。
  const url = primaryRuntimeUrl(env);
  if (!url) throw new Error('DATABASE_URL is not configured');
  return url;
}

/**
 * 分域自举入口：有配置的域逐个建表 + 搬迁，失败只记日志（cron 会重试）。
 * 单库部署（没填 _2/_3）直接返回，零开销。
 */
export async function ensureDomainShards(env: Env): Promise<void> {
  const jobs: Array<[string, 'audit' | 'metadata', string]> = [];
  const auditUrl = auditDomainUrl(env);
  if (auditUrl) jobs.push(['audit', 'audit', auditUrl]);
  const metadataUrl = metadataDomainUrl(env);
  if (metadataUrl) jobs.push(['metadata', 'metadata', metadataUrl]);
  if (jobs.length === 0) return;

  for (const [name, domain, url] of jobs) {
    try {
      await ensureDomain(env, domain, url);
      console.log(`domain shard ready: ${name} (own database)`);
    } catch (e) {
      // 失败已在 ensureDomain 内做了长 TTL 降级（该域回退主库），cron 每小时重试
      console.error(`domain shard bootstrap failed for ${name}:`, e instanceof Error ? e.message : String(e));
    }
  }
}
