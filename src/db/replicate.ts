/**
 * 主库 → 备库全量同步（手动调用）。
 *
 * ## 为什么是全量覆盖，以及它意味着什么
 *
 * 这个模块的语义是：**以主库为唯一事实来源，把备库刷成主库的完整副本。**
 * 只有显式调用才会执行。
 *
 * 这条语义有一个**必须记住的前提**：备库上任何不在主库里的数据都会消失。
 * 所以备库**绝对不能承接业务写入** —— 用户写到备库的东西会在下次同步时
 * 被静默冲掉。`db/shard.ts` 保证了正常路径下请求只打主库；`DB_FAILOVER=1`
 * 是唯一的例外，开启它就等于接受「故障期间写入的数据会在下次同步后丢失」。
 *
 * ## 为什么用 COPY 而不是逐行 INSERT
 *
 *   - **subrequest 预算**：Workers 免费版单请求 50 个 subrequest。逐行
 *     INSERT 一张 users 表（几百行）就爆了；COPY 整表导出是 **1 个请求**。
 *   - **速度**：COPY 是 Postgres 为批量搬运设计的路径，比 INSERT 快一个
 *     数量级。
 *   - **保真**：COPY 原样搬运 bytea / jsonb / 时间，不用逐个列做类型转换。
 *
 * 分批（`CHUNK_ROWS`）是为了避开单次响应体过大 —— Neon 的 HTTP 端点在
 * 响应体过大时会截断或报错，而一行一个文件的 `files` 表可能很大。
 *
 * ## 顺序
 *
 * 先检查同步范围，再按外键顺序导入。跳过的表不得因父表清理而丢失记录。
 */
import type { Env } from '../env';
import { encodeCopyText } from '../lib/pgCopy';
import { sqlForUrl, withRetry, type Sql } from './index';
import {
  auditDomainUrl,
  backupDatabaseUrls,
  metadataDomainUrl,
  primaryDatabaseUrl,
  resolveProviderForUrl,
  sameSqlTarget,
} from './index';

/**
 * 需要同步的表，按「被引用 → 引用者」顺序排列。
 *
 * 表名逐一对齐 `migrations/*.sql` 的 `CREATE TABLE` （已用 grep 核对），
 * 加上 `provision.ts` 里动态建的 `group_storage_policies`。**新增表时必须
 * 同步加到这里**，否则新表不会被复制；`verifyTables()` 会在同步前报出
 * 「主库有、备库没有」的表，防止漏加。
 *
 * 注意几个容易看错的：
 *   - `file_entities` 关联 files↔entities（不是 entities 的别名）；
 *   - `user_tasks` / `file_shares` / `user_shares` 都是**列名**不是表名；
 *   - `nodes` 边缘版用不到（NodeSettings 是设置项），但迁移里建了，照搬。
 */
const TABLES = [
  'settings',
  'storage_policies',
  'groups',
  'group_storage_policies',
  'nodes',
  'users',
  'files',
  'entities',
  'file_entities',
  'metadata',
  'shares',
  'share_purchases',
  'direct_links',
  'tasks',
  'dav_accounts',
  'passkeys',
  'oauth_clients',
  'oauth_grants',
  'user_oidc_bindings',
  'orders',
  'gift_codes',
  'audit_logs',
  // --- 以下 6 张表此前**漏在清单里**，导致主库→备库同步时整表被跳过 ---
  // 它们全都在 migrations/ 里有定义、且承载真实业务数据；故障切到备库时
  // 这部分数据等于凭空消失（用户「登录不上」「付了钱没权益」「举报没了」）。
  //
  // 注意 `verifyTables()` 查不出这类问题：它只在清单**范围之内**比对主备库
  // 有没有这张表 —— 清单本身漏了表，它无从发现。所以清单完整性必须用
  // test/replicate-tables-contract.mjs 这类测试盯着。
  'share_reports', // 分享举报（0015）
  'user_social_bindings', // QQ/微信绑定（0016）—— 丢了就登不上
  'payment_grants', // 支付权益发放账本（0024）—— 丢了会重复发放
  'archive_entries', // 归档条目索引（0010）
  'site_state', // 缓存代际号（0013）—— 主备切换后必须一致
  'schema_migrations', // 迁移账本（0023）—— 决定备库会不会重跑迁移
] as const;

/**
 * 明确**不同步**的表，以及为什么。
 *
 * 这不是「漏了」，是决策。写在这里是为了让下一个读者知道这些表被考虑过，
 * 而不是被遗忘 —— `verifyTables()` 只比对清单范围之内，看不出清单外的表，
 * 所以缺一张表在运行时是无声的。
 *
 * - `cron_leases`：按**实例**持有的互斥租约。同步过去等于让备库实例抢到别的
 *   实例的租约，两个实例同时跑 cron。备库从空开始各自竞争才是对的。
 * - `rate_limits`：窗口 60~3600 秒的计数器。同步旧计数只会让限速在切换后
 *   短时失准，不涉及可恢复的业务状态。宁可短暂放宽，也不拿旧窗口误伤正常请求。
 * - `key_values`：KV 兜底表，存的是与环境绑定的东西 —— 自举标记、
 *   DAV/WOPI **锁行**、缓存代际号。锁行丢失意味着切换瞬间正在进行的
 *   WebDAV/WOPI 编辑会话丢锁；这是**有意接受**的：锁本来绑定在持有它的那个
 *   实例上，跨库复制一把锁没有意义（原持有者已不在），客户端重连会重新加锁。
 *   自举标记丢失则让备库重新自举一次（幂等，代价是一次全表扫描）。
 *
 * 若将来 `key_values` 开始存**不可重建**的业务数据，这条决策必须重审。
 */
export const NOT_SYNCED_TABLES = [
  'cron_leases',
  'rate_limits',
  'key_values',
  // S14：上传会话分片进度。主备切换时上传会话本来就是断点续传语义，
  // 丢掉进度行等于「这一片重传一次」，不值得把进行中的临时状态同步过去。
  'upload_session_chunks',
  // S27：refresh token 已用 jti。同步过去会让主备两侧各持一份「已用」记录，
  // 倒也不会错；但这张表的生命周期 ≤ refresh token TTL，切换窗口内丢掉只会
  // 让同一 jti 多成功一次（旧 KV 时代本来就是这个语义），不值得常备同步。
  'used_refresh_tokens',
] as const;

/** 每批搬多少行。太大 → 单次响应体过大；太小 → subrequest 数上去了。 */
const CHUNK_ROWS = 500;

export interface SyncTableResult {
  table: string;
  rows: number;
  chunks: number;
  /** 跳过原因（表不存在等）；有值时 `rows` 恒为 0。 */
  skipped?: string;
}

export interface SyncReport {
  primary: string;
  backups: string[];
  startedAt: string;
  finishedAt: string;
  tables: SyncTableResult[];
  ok: boolean;
  error?: string;
}

/** 从连接串里取出 `user@host/db` 这种可安全打印的标识（抹掉密码）。 */
export function describeUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.username}@${u.host}${u.pathname}`;
  } catch {
    return '(unparsable url)';
  }
}

/** 表在当前库里存不存在。用 `to_regclass` 避免 information_schema 的大小写坑。 */
async function tableExists(sql: Sql, table: string): Promise<boolean> {
  const rows = (await sql`SELECT to_regclass(${`public.${table}`}) AS reg`) as Array<{
    reg: string | null;
  }>;
  return Boolean(rows[0]?.reg);
}

/** 取表的列名（按 attnum 顺序，与 COPY 输出的列序一致）。 */
async function columnsOf(sql: Sql, table: string): Promise<string[]> {
  const rows = (await sql`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = ${table}
    ORDER BY ordinal_position
  `) as Array<{ column_name: string }>;
  return rows.map((r) => r.column_name);
}

/**
 * 把一张表从 `from` 搬到 `to`。
 *
 * 流程：读列 → 分批 `COPY ... TO STDOUT` 从源读、
 * `COPY ... FROM STDIN` 往目标写。
 *
 * 关于 `COPY ... TO STDOUT` 的返回值：Neon 的 HTTP 驱动在
 * `SELECT` 语义下把整个 COPY 输出当作**一个字符串**返回（字段名固定为
 * 某种内部名），这里不假设字段名，直接取第一行的第一个值。
 */
async function syncTable(
  from: Sql,
  to: Sql,
  table: string,
  columns: string[],
): Promise<SyncTableResult> {
  // The whole selection was checked and cleared before the first COPY.

  const colList = columns.map(ident).join(', ');
  let offset = 0;
  let chunks = 0;
  let total = 0;

  for (;;) {
    // 分批导出：文本格式、显式列序，保证与目标表列序无关（只依赖列名）。
    // Drivers hide COPY behind copyOutText/copyInText: Neon HTTP accepts inline
    // COPY text, postgres.js uses streams. Falling back to the Neon-style
    // inline query keeps PGlite/fake clients working.
    const copyOutSql = `COPY (SELECT ${colList} FROM public.${ident(table)} ORDER BY 1 OFFSET ${offset} LIMIT ${CHUNK_ROWS}) TO STDOUT WITH (FORMAT text)`; // static-audit:allow - ident() escaped identifiers
    const text = from.copyOutText
      ? await withRetry(() => from.copyOutText!(copyOutSql))
      : firstStringValue(await withRetry(() => from(copyOutSql)));
    if (!text) break;

    // ⚠️ `COPY ... TO STDOUT` **不输出表头**（列名走的是协议层的
    // RowDescription 字段，不是数据流）。已用本机 PostgreSQL 16.9
    // 在字节级验证：7 行数据 → 7 行输出，`cat -A` 看不到任何列名行。
    // 所以这里**不能**像 CSV 那样 slice(1)，否则每张表都会静默丢掉第一行。
    // Text format escapes embedded newlines, so '\n' is strictly the row
    // separator. Drop only the trailing empty element of the final newline;
    // an empty line can be a legitimate single-column empty-string row.
    const lines = text.split('\n');
    if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
    if (lines.length === 0) break;

    const copyInSql = `COPY public.${ident(table)} (${colList}) FROM STDIN WITH (FORMAT text)`;
    const data = `${lines.join('\n')}\n`;
    // COPY appends a whole chunk. A missing acknowledgement can mean the
    // chunk already committed. Abort this sync instead of appending it twice.
    if (to.copyInText) {
      await to.copyInText(copyInSql, data);
    } else {
      await to(`${copyInSql}\n${data}\\.\n`);
    }

    chunks += 1;
    total += lines.length;

    if (lines.length < CHUNK_ROWS) break;
    offset += CHUNK_ROWS;
  }

  await resetSequences(to, table);

  return { table, rows: total, chunks };
}

/**
 * Re-align serial / identity sequences after copying rows with explicit ids.
 *
 * `TRUNCATE` without `RESTART IDENTITY` leaves the target sequence untouched and
 * `COPY` does not advance it, so the first insert on a promoted backup would
 * start at 1 and collide with the copied primary keys. Works on every provider
 * (information_schema + pg_get_serial_sequence + setval are core Postgres).
 */
async function resetSequences(sql: Sql, table: string): Promise<void> {
  const cols = (await sql`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = ${table}
      AND (is_identity = 'YES' OR column_default LIKE 'nextval(%')
    ORDER BY ordinal_position
  `) as Array<{ column_name: string }>;
  for (const { column_name: col } of cols) {
    const seqRows = (await sql`
      SELECT pg_get_serial_sequence(${`public.${table}`}, ${col}) AS seq
    `) as Array<{ seq: string | null }>;
    const seq = seqRows[0]?.seq;
    if (!seq) continue;
    const identCol = ident(col);
    const identTable = 'public.' + ident(table);
    await withRetry(() =>
      sql(
        `SELECT setval($1::regclass,
           GREATEST(COALESCE((SELECT MAX(${identCol}) FROM ${identTable}), 0), 1),
           (SELECT MAX(${identCol}) FROM ${identTable}) IS NOT NULL)`, // static-audit:allow - ident() escaped identifiers
        [seq],
      ),
    );
  }
}

/**
 * 从驱动返回的随便什么形状里抠出第一个字符串值。
 *
 * `COPY ... TO STDOUT` 的返回值形状在不同驱动版本里不一致：可能是
 * `[{ copy: '...' }]`、`[{ copy_to: '...' }]`，也可能是裸字符串。
 * 与其绑定某个具体字段名（版本一升级就炸），不如遍历取第一个字符串。
 */
function firstStringValue(v: unknown): string | null {
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) {
    for (const row of v) {
      if (typeof row === 'string') return row;
      if (row && typeof row === 'object') {
        for (const val of Object.values(row as Record<string, unknown>)) {
          if (typeof val === 'string' && val.length > 0) return val;
        }
      }
    }
  }
  return null;
}

/** 标识符加引号，防注入也防保留字。表名/列名都是代码内常量，不来自用户输入。 */
function ident(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

async function clearSelection(to: Sql, tables: string[]): Promise<void> {
  const names = tables.map(table => 'public.' + ident(table));
  try {
    // Check every dependency before clearing even the first table.
    await to(`TRUNCATE TABLE ${names.join(', ')} RESTRICT`);
  } catch (error) {
    if ((error as { code?: string })?.code !== '0A000') throw error;
    // PostgreSQL also rejects TRUNCATE when an excluded child (for example
    // sharded metadata) is empty. In that case lock all selected parents,
    // then each outside child. Only empty children allow row-wise cleanup.
    // Keep all checks and deletes in one transaction and never use CASCADE.
    await to.transaction([
      to(`LOCK TABLE ${names.join(', ')} IN SHARE ROW EXCLUSIVE MODE`),
      to(`SELECT set_config('cloudreve.sync_tables', $1, true), set_config('row_security', 'off', true)`,
        [JSON.stringify(names)]),
      to(`
        DO $check_scope$
        DECLARE
          selected oid[] := ARRAY(
            SELECT name::regclass::oid
            FROM jsonb_array_elements_text(current_setting('cloudreve.sync_tables')::jsonb) AS names(name)
          );
          child regclass;
          occupied boolean;
        BEGIN
          FOR child IN
            SELECT DISTINCT conrelid FROM pg_catalog.pg_constraint
            WHERE contype = 'f' AND confrelid = ANY(selected) AND NOT (conrelid = ANY(selected))
            ORDER BY conrelid
          LOOP
            EXECUTE format('LOCK TABLE %s IN SHARE ROW EXCLUSIVE MODE', child);
            EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s)', child) INTO occupied;
            IF occupied THEN
              RAISE EXCEPTION 'Replication would change excluded table %', child;
            END IF;
          END LOOP;
          IF NOT FOUND THEN
            RAISE EXCEPTION 'Replication could not confirm the foreign key dependencies';
          END IF;
        END
        $check_scope$
      `),
      ...names.reverse().map(name => to(`DELETE FROM ${name}`)), // static-audit:allow - public table names escaped by ident()
    ]);
  }
}

async function canReceive(to: Sql, table: string, columns: string[]): Promise<boolean> {
  const [row] = await to<{ reg: string | null; incompatible: boolean }>`
    WITH incoming AS (
      SELECT jsonb_array_elements_text(${JSON.stringify(columns)}::text::jsonb) AS name
    ), destination AS (
      SELECT column_name::text AS name, is_nullable, column_default, is_identity, is_generated
      FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ${table}
    )
    SELECT to_regclass(${'public.' + ident(table)}) AS reg,
      EXISTS (
        SELECT 1 FROM incoming i FULL JOIN destination d USING (name)
        WHERE d.name IS NULL OR (i.name IS NOT NULL AND d.is_generated <> 'NEVER')
          OR (i.name IS NULL AND d.is_nullable = 'NO' AND d.column_default IS NULL
              AND d.is_identity = 'NO' AND d.is_generated = 'NEVER')
      ) AS incompatible
  `;
  if (!row?.reg) return false;
  if (row.incompatible) throw new Error(`Incompatible replication columns for ${table}`);
  return true;
}

/** Resolve both sides before touching the destination. In particular, a
 * skipped child table is never implicitly part of a parent replacement. */
async function copySelection(from: Sql, to: Sql, tables: readonly string[]): Promise<SyncTableResult[]> {
  if (sameSqlTarget(from, to)) {
    throw new Error('The replication source and destination must be different databases');
  }
  const plan = new Map<string, string[]>();
  const skipped = new Map<string, string>();
  const selected = [...new Set(tables)];
  for (const table of selected) {
    if (!(await tableExists(from, table))) {
      skipped.set(table, '源库无此表');
    } else {
      const columns = await columnsOf(from, table);
      if (!columns.length) skipped.set(table, '读不到列定义');
      else if (!await canReceive(to, table, columns)) skipped.set(table, '目标库无此表（先让它自举一次建表）');
      else plan.set(table, columns);
    }
  }
  if (plan.size) await clearSelection(to, [...plan.keys()]);
  const out: SyncTableResult[] = [];
  for (const table of selected) {
    const columns = plan.get(table);
    out.push(columns ? await syncTable(from, to, table, columns)
      : { table, rows: 0, chunks: 0, skipped: skipped.get(table) });
  }
  return out;
}

/**
 * 同步前的一致性检查：主库里有、备库里没有的表。
 *
 * 漏表会导致「主库有数据、备库查询报 relation does not exist」——
 * 在故障切换时是致命的（切过去站点直接 500）。所以宁可在这里报出来。
 */
export async function verifyTables(
  primary: Sql,
  backup: Sql,
  tables: readonly string[] = TABLES,
): Promise<{ missingInBackup: string[] }> {
  const missingInBackup: string[] = [];
  for (const t of tables) {
    if ((await tableExists(primary, t)) && !(await tableExists(backup, t))) {
      missingInBackup.push(t);
    }
  }
  return { missingInBackup };
}

export interface SyncOptions {
  /** 只同步这些表（缺省全部）。 */
  only?: string[];
  /** 跳过这些表。 */
  skip?: string[];
  /** 是否在写入前后做表结构校验（缺省 true）。 */
  verify?: boolean;
  /** 进度回调（CI 里打日志用）。 */
  onProgress?: (msg: string) => void;
}

/**
 * 执行一次全量同步：主库 → 全部备库。
 *
 * `env.DB_SYNC_SKIP` 环境变量里的表名会被跳过（逗号分隔），
 * 与 `options.skip` 合并。
 */
export async function syncDatabases(env: Env, options: SyncOptions = {}): Promise<SyncReport> {
  const startedAt = new Date().toISOString();
  const primaryUrl = primaryDatabaseUrl(env);
  const backupUrls = backupDatabaseUrls(env);
  const log = options.onProgress ?? (() => {});

  const skipSet = new Set(
    [...(options.skip ?? []), ...(env.DB_SYNC_SKIP ?? '').split(',')]
      .map((s) => s.trim())
      .filter(Boolean),
  );

  // ⚠️ 分域表必须跳过，否则同步会**清空备库**：
  //
  // 配了 AUDIT_DB / METADATA_DB 时，domainBootstrap 搬完存量会执行
  // `DELETE FROM audit_logs` / `DELETE FROM metadata` 清空主库侧
  // （见 domainBootstrap.ts 的 copyAndPurge），此后主库上这两张表恒为空
  // 而数据全在各自的域库。复制流程是「读主库 → TRUNCATE 备库 → 灌入」，
  // 于是每次构建同步都会拿空表把备库存量冲掉 —— 审计日志与文件元数据
  // 在备库上凭空消失，且报告里显示「0 行」看起来一切正常。
  //
  // 这两张表的数据来源是域库，不在「主库 → 备库」这条链路上；域库自身
  // 的备份策略由数据库服务商负责，不归本模块管。
  const shardedTables = new Set<string>();
  if (auditDomainUrl(env)) shardedTables.add('audit_logs');
  if (metadataDomainUrl(env)) shardedTables.add('metadata');
  for (const t of shardedTables) skipSet.add(t);
  const onlySet = options.only?.length ? new Set(options.only) : null;

  const report: SyncReport = {
    primary: primaryUrl ? describeUrl(primaryUrl) : '(未配置)',
    backups: backupUrls.map((b) => `${b.name}(${describeUrl(b.url)})`),
    startedAt,
    finishedAt: startedAt,
    tables: [],
    ok: false,
  };

  if (!primaryUrl) throw new Error('DATABASE_URL 未配置，无法同步');
  if (backupUrls.length === 0) throw new Error('没有配置任何备库（DATABASE_URL_2..5），无需同步');

  const primary = sqlForUrl(primaryUrl, resolveProviderForUrl(env, primaryUrl));

  for (const [i, backup] of backupUrls.entries()) {
    log(`→ 同步到备库 ${i + 1}/${backupUrls.length}（${backup.name}）：${describeUrl(backup.url)}`);
    // Each backup is resolved independently: a Neon primary may replicate to
    // a standard PostgreSQL backup (and vice versa).
    const backupSql = sqlForUrl(backup.url);

    const selected: string[] = [];
    for (const table of TABLES) {
      if (onlySet && !onlySet.has(table)) continue;
      if (skipSet.has(table)) {
        log(
          shardedTables.has(table)
            ? `  - ${table}：跳过（该表已分域，数据在独立域库，不在主备同步链路上）`
            : `  - ${table}：按配置跳过`,
        );
        continue;
      }
      selected.push(table);
    }
    if (options.verify !== false) {
      const { missingInBackup } = await verifyTables(primary, backupSql, selected);
      if (missingInBackup.length > 0) {
        throw new Error(
          `备库缺少这些表：${missingInBackup.join(', ')}。` +
            `让备库先自举一次（把它的连接串临时配成 DATABASE_URL 部署一次），或手工建表。`,
        );
      }
    }
    for (const r of await copySelection(primary, backupSql, selected)) {
      const { table } = r;
      report.tables.push(r);
      if (r.skipped) {
        log(`  - ${table}：跳过（${r.skipped}）`);
      } else {
        log(`  - ${table}：${r.rows} 行 / ${r.chunks} 批`);
      }
    }
  }

  report.finishedAt = new Date().toISOString();
  report.ok = true;
  return report;
}

/**
 * 只把这些表从主库拷进**当前库**（用于备库提升后补齐自身缺失的数据）。
 *
 * 与 `syncDatabases` 的方向不同：这里是「往我自己这个库写」，
 * 供备库自举时使用。
 */
export async function pullFromPrimary(
  env: Env,
  target: Sql,
  tables: readonly string[] = TABLES,
): Promise<SyncTableResult[]> {
  const primaryUrl = primaryDatabaseUrl(env);
  if (!primaryUrl) throw new Error('DATABASE_URL 未配置');
  const primary = sqlForUrl(primaryUrl, resolveProviderForUrl(env, primaryUrl));
  const skip = new Set((env.DB_SYNC_SKIP ?? '').split(',').map(t => t.trim()));
  if (auditDomainUrl(env)) skip.add('audit_logs');
  if (metadataDomainUrl(env)) skip.add('metadata');
  return copySelection(primary, target, tables.filter(t => !skip.has(t)));
}

export { TABLES as SYNC_TABLES, encodeCopyText };
