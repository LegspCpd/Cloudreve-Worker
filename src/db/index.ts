/// <reference types="node" />
/**
 * PostgreSQL 访问层（多驱动）。
 *
 * 两套驱动、同一套 SQL 与迁移：
 *   - Neon：`@neondatabase/serverless` 的 HTTP 驱动，一次查询一次 fetch；
 *   - 其它标准 PostgreSQL（Supabase / Xata / Prisma Postgres / PlanetScale
 *     Postgres / Railway / Render / 自建）：postgres.js 的 `workerd` 构建，
 *     走线协议。CockroachDB 的 PL/pgSQL 触发器与序列语义不兼容，未支持。
 *
 * 驱动返回格式有差异，读取路径统一过 `toNum()` / `toBytes()`：
 *   1. BIGINT 可能以 **字符串** 返回（避免 JSON 精度丢失）；
 *   2. BYTEA 返回的是 Buffer（或其 JSON 化形状），统一归一成普通 Uint8Array。
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { neon, neonConfig } from '@neondatabase/serverless';
import { buildPgSql, createPgClient, type PgClient } from './pgSql';
import {
  assertPostgresUrl,
  explicitProvider,
  normalizeDbUrl,
  providerOfUrl,
  sameDatabaseTarget,
} from '../lib/db-url.mjs';
import type { Env } from '../env';

// Re-exported for the platform contract tests and callers that historically
// imported these helpers from the db module.
export { normalizeDbUrl, providerOfUrl };

/**
 * 支持的数据库驱动。
 *
 *   - `neon`：`@neondatabase/serverless` 的 HTTP 驱动，一次查询一次 fetch，
 *     无需连接池，是 Neon 上最快的路径（也是本项目原本的行为）。
 *   - `postgres`：postgres.js（有专门的 `workerd` 构建），走标准 PostgreSQL
 *     线协议。Supabase / Xata（Postgres）/ Prisma Postgres / PlanetScale
 *     Postgres / Railway / Render / 自建 Postgres 都用它。
 *
 * 两者共用同一套 SQL 与迁移 —— 整个数据层是 PostgreSQL 方言，换驱动不改查询。
 */
export type DbProvider = 'neon' | 'postgres';

/**
 * 单条查询：可 `await`，PG 适配层还额外携带 `text` / `values` 供事务复用。
 *
 * 结构上兼容 Neon 的 `NeonQueryPromise`，所以 repo 里的
 * `await this.sql\`...\`` 与 `sql.transaction([...])` 都不用改。
 */
export interface SqlQuery<T = Record<string, unknown>> extends Promise<T[]> {
  readonly text?: string;
  readonly values?: readonly unknown[];
}

/**
 * 数据库句柄。
 *
 * `db/repo.ts` 不接收 `env` 而是接收它，`assertSameSql()` 靠引用相等
 * 拒绝跨库混用。
 */
export interface Sql {
  <T = Record<string, unknown>>(
    strings: TemplateStringsArray,
    ...values: unknown[]
  ): SqlQuery<T>;
  <T = Record<string, unknown>>(text: string, values?: readonly unknown[]): SqlQuery<T>;
  transaction<T = Record<string, unknown>>(queries: readonly SqlQuery<T>[]): Promise<T[][]>;
  /**
   * Driver-neutral COPY helpers used by db/replicate.ts.
   *
   * Neon HTTP accepts inline `COPY ... FROM STDIN` text, while postgres.js
   * exposes COPY as Node streams. Hiding that difference behind the driver
   * keeps replication working on every supported PostgreSQL provider.
   */
  copyOutText?(query: string): Promise<string>;
  copyInText?(query: string, data: string): Promise<void>;
}

// ---------------------------------------------------------------------------
// 驱动选择
// ---------------------------------------------------------------------------

/** 当前运行环境选定的驱动（保留 API 兼容；驱动按连接串逐个解析）。 */
export function setDefaultProvider(_provider: DbProvider): void {
  // Provider selection is per URL now: a Neon primary can fail over to a
  // standard PostgreSQL backup (or use a non-Neon audit/metadata domain).
  // A process-wide default would pick the wrong transport for those URLs.
}

/**
 * 给定 URL 的驱动：显式 DB_PROVIDER 优先，否则按域名识别。
 * 用于主库、备库、分域库各自独立的选型（混用不同供应商时不会串驱动）。
 */
export function resolveProviderForUrl(env: Env, url: string): DbProvider {
  return explicitProvider(env.DB_PROVIDER) ?? providerOfUrl(url);
}

/**
 * 解析本次部署该用哪个驱动。
 *
 * 优先级：显式 `DB_PROVIDER` > 绑定了 Hyperdrive（走 postgres）> URL 域名。
 * 现有 Neon 部署不配任何新变量，仍然走 neon，行为完全不变。
 */
export function resolveProvider(env: Env): DbProvider {
  const explicit = explicitProvider(env.DB_PROVIDER);
  if (explicit) return explicit;
  if (env.HYPERDRIVE?.connectionString) return 'postgres';
  return providerOfUrl(primaryDatabaseUrl(env) ?? '');
}

/** Normalized Hyperdrive connection string when the deployment binds one. */
export function hyperdriveRuntimeUrl(env: Env): string | null {
  const hyper = normalizeDbUrl(env.HYPERDRIVE?.connectionString ?? '');
  return hyper || null;
}

export function isHyperdriveRuntimeUrl(env: Env, url: string): boolean {
  const hyper = hyperdriveRuntimeUrl(env);
  return Boolean(hyper) && url === hyper;
}

/**
 * 运行时主库连接串：绑了 Hyperdrive 就用它的本地地址（边缘连接池），
 * 否则用 `DATABASE_URL` / `POSTGRES_URL`。迁移/种子脚本仍然优先读 `DATABASE_URL`。
 */
export function primaryRuntimeUrl(env: Env): string | undefined {
  if (resolveProvider(env) === 'postgres') {
    const hyper = hyperdriveRuntimeUrl(env);
    if (hyper) return hyper;
  }
  return primaryDatabaseUrl(env);
}

/** 连接串秘密名 → 部署页展示用。下标 1 是主库。 */
const DB_SECRET_NAMES = [
  'DATABASE_URL',
  'DATABASE_URL_2',
  'DATABASE_URL_3',
  'DATABASE_URL_4',
  'DATABASE_URL_5',
] as const;

/** 单次请求内允许访问的最大库数（硬上限定为 5，与构建期校验一致）。 */
export const MAX_DATABASES = 5;

/**
 * 长连接客户端缓存（**仅**给 Neon 与 Worker 之外的 CLI 用）。
 *
 * `neon()` 是无状态的 HTTP 驱动，每次查询一次 fetch，缓存它只为少建对象；
 * `migrate` / `seed` / `db:rotate-key` 这类脚本没有「请求」概念，缓存 TCP 连接也安全。
 *
 * ⚠️ **postgres.js 在 Worker 请求内绝不能进这个缓存**：它用的是
 * `cloudflare:sockets` 的 TCP socket，socket 绑定创建它的那个请求的 I/O 上下文，
 * 跨请求复用会抛
 * `Cannot perform I/O on behalf of a different request`
 * （Cloudflare 官方 troubleshooting 明确列为配置错误）。请求内的 PG 连接走
 * 下面的 `pgScope`，随请求创建、随请求关闭。
 */
const clients = new Map<string, Sql>();

/**
 * 隐藏属性：记录这个 `Sql` 句柄连的是哪个数据库（驱动 + 归一化连接串）。
 *
 * 运行期 DDL 兜底（`key_values` / `site_state` / 审计状态表）需要「每个库
 * 每个 isolate 只准备一次」：只按对象身份记（WeakMap）会在 Workers 上失效
 * —— postgres.js 的请求级句柄每请求新建，导致每个请求都重跑一遍
 * `CREATE TABLE IF NOT EXISTS`；只按模块级标记记又会漏掉主备切换后的新库。
 * 以连接目标为键同时满足两者。
 */
export const SQL_DB_KEY = Symbol('cloudreve.sql.dbKey');

/** 取 `Sql` 句柄的连接目标键；手工构造的假句柄（测试）返回 null。 */
export function sqlDbKey(sql: Sql): string | null {
  const v = (sql as unknown as { [SQL_DB_KEY]?: unknown })[SQL_DB_KEY];
  return typeof v === 'string' && v.length > 0 ? v : null;
}

/** Compare the database targets, ignoring differences in driver and
 * preparation mode. Health-reporting wrappers preserve this handle key. */
export function sameSqlTarget(a: Sql, b: Sql): boolean {
  if (a === b) return true;
  const source = sqlDbKey(a)?.split('\0')[1];
  const target = sqlDbKey(b)?.split('\0')[1];
  return !!source && !!target && sameDatabaseTarget(source, target);
}

function tagSqlHandle(sql: Sql, key: string): void {
  Object.defineProperty(sql, SQL_DB_KEY, { value: key, enumerable: false, configurable: true });
}

// ---------------------------------------------------------------------------
// 请求级 PG 作用域
// ---------------------------------------------------------------------------

/** 一个请求内建立的 PG 连接（同请求内复用，避免一次请求内反复握手）。 */
export interface PgScope {
  readonly conns: Map<string, { client: PgClient; sql: Sql }>;
}

/** 在中间件里为每个请求建一个作用域。 */
export function createPgScope(): PgScope {
  return { conns: new Map() };
}

/** 把后续（含异步）执行绑定到该作用域。 */
export function enterPgScope<T>(scope: PgScope, fn: () => T): T {
  return pgScope.run(scope, fn);
}

/**
 * 关闭作用域内的全部连接。
 *
 * 必须在**同一请求**的 `waitUntil` 里调用（跨请求关闭同样会踩 I/O 上下文限制）。
 *
 * ⚠️ **不要用 `timeout: 0`**：`logAudit` 这类审计写走的是 `ctx.waitUntil`，
 * 请求响应返回后才真正执行查询。立即断开会把它们的 insert 掐掉（只留一行
 * console.error）。这里用驱动默认的等待窗口，让已发出的查询跑完再断。
 */
export async function closePgScope(scope: PgScope): Promise<void> {
  const all = [...scope.conns.values()];
  scope.conns.clear();
  await Promise.allSettled(
    all.map(({ client }) => {
      try {
        return client.end();
      } catch {
        return Promise.resolve();
      }
    }),
  );
}

const pgScope = new AsyncLocalStorage<PgScope>();

/**
 * Whether the runtime needs per-request PG sockets.
 *
 * Cloudflare Workers sockets are bound to the request I/O context and cannot be
 * reused across requests, so they must be opened and closed per request. Node
 * runtimes (EdgeOne Pages / Vercel) have ordinary TCP sockets and can keep a
 * small pool in module scope, avoiding a full TCP + TLS + auth handshake on
 * every request (and connection-limit pressure on providers).
 */
export function needsRequestPgScope(): boolean {
  const g = globalThis as unknown as {
    caches?: { default?: { match?: unknown } };
    navigator?: { userAgent?: string };
  };
  if (typeof g.caches?.default?.match === 'function') return true;
  // Fallback for Workers runtimes where caches.default is hidden/renamed.
  return /^Cloudflare-Workers\b/i.test(g.navigator?.userAgent ?? '');
}

/** `COPY ... TO STDOUT` result shape varies by driver: pull the first string. */
function copyTextOf(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    for (const row of value) {
      if (typeof row === 'string') return row;
      if (row && typeof row === 'object') {
        for (const v of Object.values(row as Record<string, unknown>)) {
          if (typeof v === 'string' && v.length > 0) return v;
        }
      }
    }
  }
  return '';
}

/**
 * Optional per-client options for `sqlForUrl`.
 *
 * `prepare` enables named prepared statements (postgres.js `.unsafe()` disables
 * them by default). Cloudflare Hyperdrive requires prepared statements for its
 * statement cache and recommends them to avoid pool exhaustion; transaction
 * poolers such as Supabase Supavisor / Prisma pooled do NOT support them, so
 * this is opt-in and only enabled for Hyperdrive connections.
 */
export interface SqlUrlOptions {
  prepare?: boolean;
}

/** 取指定连接串的客户端。不做任何可用性判断。 */
export function sqlForUrl(url: string, provider?: DbProvider, options: SqlUrlOptions = {}): Sql {
  const normalized = normalizeDbUrl(url);
  if (!normalized) throw new Error('数据库连接串为空');
  // Validate the scheme before handing the URL to a driver: `prisma+postgres://`
  // or `mysql://` would otherwise fail later with a confusing driver error.
  assertPostgresUrl(normalized);
  const p = provider ?? providerOfUrl(normalized);
  const prepare = p === 'postgres' && options.prepare === true;
  const key = `${p}\u0000${normalized}${prepare ? '\u0000prepare' : ''}`;

  if (p === 'neon') {
    // HTTP 驱动，无状态，跨请求复用安全
    const cached = clients.get(key);
    if (cached) return cached;
    installRetryingFetch();
    // ⚠️ neon 1.x 起，返回的模板函数**只能当标签模板用**（sql`...`）；
    // 原来的普通调用 sql('SELECT ...', [params]) 会直接抛错
    // （1.0.0 breaking change，为的是堵住字符串插值导致的注入）。
    // 业务代码里还有 23 处那种写法，这里补一层适配：字符串首参转发到
    // 驱动的 .query()（同样是 $1 占位 + 参数数组，参数化语义不变），
    // 模板调用原样透传 —— transaction 收的也是模板查询，不受影响。
    const raw = neon(normalized) as unknown as {
      (strings: TemplateStringsArray, ...values: unknown[]): SqlQuery;
      query(text: string, values?: readonly unknown[]): SqlQuery;
      transaction<T = Record<string, unknown>>(queries: readonly SqlQuery<T>[]): Promise<T[][]>;
    };
    const params = (values: readonly unknown[] | undefined) =>
      (values ?? []).map((v) => (v === undefined ? null : v));
    // Neon serializes the whole batch for the receiving connection. Preserve
    // lazy query identity across observers, without retaining finished queries.
    const ownQueries = new WeakSet<object>();
    const sql = ((first: TemplateStringsArray | string, ...rest: unknown[]) => {
      const query = typeof first === 'string'
        ? raw.query(first, params(Array.isArray(rest[0]) ? (rest[0] as unknown[]) : rest))
        : raw(first, ...params(rest));
      ownQueries.add(query);
      return query;
    }) as unknown as Sql;
    sql.transaction = async (queries) => {
      if (queries.some(q => !ownQueries.has(q))) {
        throw new Error('sql.transaction() only accepts queries created by the same client');
      }
      return raw.transaction(queries);
    };
    sql.copyOutText = async (query) => copyTextOf(await raw.query(query, []));
    sql.copyInText = async (query, data) => {
      await raw.query(`${query}\n${data}\\.\n`, []);
    };
    tagSqlHandle(sql, key);
    clients.set(key, sql);
    return sql;
  }

  // postgres.js：socket 绑定请求的 I/O 上下文，必须按请求建、按请求关
  const scope = pgScope.getStore();
  if (scope) {
    const hit = scope.conns.get(key);
    if (hit) return hit.sql;
    const client = createPgClient(normalized, { max: 1, prepare });
    const sql = buildPgSql(client, { prepare });
    tagSqlHandle(sql, key);
    scope.conns.set(key, { client, sql });
    return sql;
  }

  // 无请求作用域（Node 运行时 / CLI）：跨请求复用连接池
  const cached = clients.get(key);
  if (cached) return cached;
  const max = needsRequestPgScope() ? 1 : 5;
  const sql = buildPgSql(createPgClient(normalized, { max, prepare }), { prepare });
  tagSqlHandle(sql, key);
  clients.set(key, sql);
  return sql;
}

/**
 * 收集 env 上全部已配置的连接串，主库在前。
 *
 * 主库（`DATABASE_URL`，缺省回落 `POSTGRES_URL`）为必需；备库按 _2.._5 顺序
 * 收集，空字符串与重复项会被剔除（同一连接串配两遍没有意义，还会让同步任务
 * 自己覆盖自己）。
 */
export function databaseUrls(env: Env): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const primary = primaryDatabaseUrl(env);
  if (primary) {
    seen.add(primary);
    out.push(primary);
  }
  for (const url of backupDatabaseUrls(env).map((b) => b.url)) {
    if (seen.has(url)) continue;
    seen.add(url);
    out.push(url);
  }
  return out;
}

/** Env variables checked for the primary connection string, in order. */
const PRIMARY_DB_ENV_NAMES = ['DATABASE_URL', 'POSTGRES_URL', 'POSTGRES_URL_NON_POOLING'] as const;

/** Env variable that supplied the primary connection string (diagnostics). */
export function primaryDatabaseSource(env: Env): string {
  const raw = env as unknown as Record<string, string | undefined>;
  for (const name of PRIMARY_DB_ENV_NAMES) {
    if (normalizeDbUrl(raw[name] ?? '')) return name;
  }
  return 'DATABASE_URL';
}

/**
 * 主库连接串（只看主库槽位，不回落到 `_2.._5`）。
 *
 * 不能取「第一个非空槽位」：只配 Hyperdrive 不配 DATABASE_URL 时，第一个
 * 非空槽位其实是 `DATABASE_URL_2`（备库），会被误当成主库、同时让备库
 * 列表把 `_2` 当成「与主库重复」吞掉。
 *
 * 兼容 Vercel Marketplace 的 Supabase 集成：它注入的是 `POSTGRES_URL`
 * （连接池）/ `POSTGRES_URL_NON_POOLING`（直连），不叫 `DATABASE_URL`。
 * 有 `DATABASE_URL` 时它的优先级不变。
 */
export function primaryDatabaseUrl(env: Env): string | undefined {
  const raw = env as unknown as Record<string, string | undefined>;
  for (const name of PRIMARY_DB_ENV_NAMES) {
    const v = normalizeDbUrl(raw[name] ?? '');
    if (v) return v;
  }
  return undefined;
}

/** 分域库连接串（按环境变量名取，不做压缩对齐——_2 就是日志域，_3 就是元数据域）。 */
function domainUrlByName(env: Env, name: string): string | null {
  const v = normalizeDbUrl((env as unknown as Record<string, string | undefined>)[name] ?? '');
  if (!v) return null;
  // 连接串格式校验：管理后台手填容易带空格/引号/缺协议，坏串不能让它
  // 流进 neon() / postgres()（构造时同步抛异常会把整个 AppContext 打挂，全站 500）
  try {
    const u = new URL(v);
    if (!u.hostname || !/^postgres(?:ql)?:$/i.test(u.protocol)) return null;
  } catch {
    return null;
  }
  // 与主库是同一个库（含 pooled/direct 两种写法）→ 不算独立域。
  // 只比字符串不够：Neon 的 -pooler 主机 / Supabase 的 pooler 与直连写法
  // 不同，但指向同一个库，当成分域库会把迁移刚复制的数据又 DELETE 掉。
  const primary = primaryDatabaseUrl(env);
  return primary && sameDatabaseTarget(v, primary) ? null : v;
}

/** 日志域（audit_logs）。配了 `AUDIT_DB` 且不同于主库时返回其连接串。 */
export function auditDomainUrl(env: Env): string | null {
  return domainUrlByName(env, 'AUDIT_DB');
}

/** 元数据域（metadata）。配了 `METADATA_DB` 且不同于主库时返回其连接串。 */
export function metadataDomainUrl(env: Env): string | null {
  return domainUrlByName(env, 'METADATA_DB');
}

/** 一个冷备槽位：连接串 + 它所在的环境变量名（日志与展示用）。 */
export interface BackupDb {
  url: string;
  name: string;
}

/**
 * 冷备库列表（不含主库），按 `DATABASE_URL_2..5` 顺序。
 *
 * **除最后一个外都可作 failover 目标**（shard 负责跳过最后一个）；
 * 逐个槽位读取而不是对 `databaseUrls()` 做 slice：主库槽位为空（只配
 * Hyperdrive）时 `_2` 仍然是备库，且名称与归一化后的连接串保持一致
 * （之前先 trim 建表、再拿归一化串去查，带引号/ORM 参数的库会丢名字）。
 */
export function backupDatabaseUrls(env: Env): BackupDb[] {
  const primary = primaryDatabaseUrl(env);
  const raw = env as unknown as Record<string, string | undefined>;
  const out: BackupDb[] = [];
  const known: string[] = primary ? [primary] : [];
  for (const name of DB_SECRET_NAMES.slice(1)) {
    const url = normalizeDbUrl(raw[name] ?? '');
    if (!url) continue;
    // Skip exact duplicates and the same logical database under another
    // spelling (pooled vs direct): replicating from a DB to itself would
    // TRUNCATE it and then read zero rows from the source.
    if (known.some((existing) => sameDatabaseTarget(url, existing))) continue;
    known.push(url);
    out.push({ url, name });
  }
  return out;
}

/**
 * 故障切换是否开启。`DB_FAILOVER=1` / `true` / `yes` 视为开启。
 * 缺省关闭 —— 主库挂了直接报错，比「静默写到备库」安全。
 */
export function failoverEnabled(env: Env): boolean {
  return /^(1|true|yes)$/i.test(env.DB_FAILOVER?.trim() ?? '');
}

// ---------------------------------------------------------------------------
// 主库健康 / 故障切换
//
// 之前 noteDbFailure / noteDbSuccess 只定义、从未被调用：切到备库的前提
// `primaryDownUntil` 永远为 0，`DB_FAILOVER=1` 实际上从不生效。现在由每个
// 查询的结果统一上报（见 observeSqlForSlot）：只有「可用性错误」（连不上 /
// 网关 5xx / 连接被池化器回收）才算主库挂了；SQL 语法/约束/缺表等业务错误
// 不会触发切换，且下一次成功的查询会立刻取消降级窗口。
// ---------------------------------------------------------------------------

const HEALTH_TTL_MS = 30_000;
let primaryDownUntil = 0;

/** 测试 / 手动恢复用：清掉主库降级状态。 */
export function resetPrimaryHealth(): void {
  primaryDownUntil = 0;
}

/** 记录一次数据库失败：只有主库（index 0）的可用性失败才进入降级窗口。 */
export function noteDbFailure(index: number): void {
  if (index !== 0) return;
  primaryDownUntil = Date.now() + HEALTH_TTL_MS;
}

/** 记录一次数据库成功：主库恢复 → 立刻取消降级窗口。 */
export function noteDbSuccess(index: number): void {
  if (index !== 0) return;
  primaryDownUntil = 0;
}

/** 当前是否处于降级状态（诊断 / 健康检查端点用）。 */
export function isDegraded(): boolean {
  return Date.now() < primaryDownUntil;
}

/**
 * 是否是「数据库不可用」类错误（值得触发故障切换）。
 *
 * 与 `isTransientError` 的区别：不包含 429（限流时切到另一个库只会把限流
 * 压力转移过去）、不包含任意 `TypeError`（可能是代码 bug）。只认连接层失败：
 *   - Neon 网关 5xx（`Server error (HTTP status 520)`）与 fetch 网络异常；
 *   - PostgreSQL SQLSTATE：08xxx 连接异常、53xxx 资源耗尽（连接数满）、
 *     57P01-57P03 管理员关停 / 启动中、40001 串行化失败、40P01 死锁；
 *   - postgres.js 连接错误码（CONNECTION_CLOSED / CONNECT_TIMEOUT / TLS…）；
 *   - 跨边界序列化后丢原型、但 message 里带网络/连接字样的错误。
 */
export function isAvailabilityError(err: unknown): boolean {
  if (!err) return false;
  if (isUpstream5xxError(err)) return true;
  const obj = err as { code?: unknown; errno?: unknown; cause?: { code?: unknown } };
  const rawCode = obj.code ?? obj.errno ?? obj.cause?.code;
  const code = typeof rawCode === 'string' ? rawCode.toUpperCase() : '';
  if (code) {
    if (/^(?:08|53)/.test(code)) return true;
    if (/^(?:40001|40P01|57P0[123])$/.test(code)) return true;
    if (
      /^(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|ENOTFOUND|EHOSTUNREACH|EAI_AGAIN|CONNECTION_CLOSED|CONNECTION_ENDED|CONNECTION_DESTROYED|CONNECT_TIMEOUT|CONNECTION_TIMEOUT|CONNECTION_FAILED|TLS_HANDSHAKE_FAILED)$/.test(
        code,
      )
    ) {
      return true;
    }
  }
  const msg = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  if (!msg) return false;
  if (/HTTP status 5\d\d/i.test(msg)) return true;
  return /fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|socket hang up|CONNECTION_CLOSED|CONNECTION_ENDED|CONNECT_TIMEOUT|TLS handshake|i\/o timeout/i.test(
    msg,
  );
}

/** 解析结果（原始句柄，未经 observeSql 包装）。 */
export interface ResolvedDbHandle {
  sql: Sql;
  /** 0 = 主库；1 = 第一个备库（仅 failover 时）。 */
  index: number;
  /** 环境变量名（诊断用）。 */
  source: string;
  /** 是否处于降级（已切到备库）。 */
  degraded: boolean;
  /** 是否启用了命名预处理语句（仅 Hyperdrive 连接）。 */
  prepared?: boolean;
}

/**
 * 解析本次请求该用哪个库的原始句柄。
 *
 * 正常路径只做一次 URL 归一化 + 缓存查表；备库列表只在「已处于降级窗口
 * 且开了 DB_FAILOVER」时才解析 —— 单库部署的热路径不会多扫 `_2.._5`。
 */
export function resolveActiveDb(env: Env): ResolvedDbHandle {
  const primaryUrl = primaryRuntimeUrl(env);
  if (!primaryUrl) throw new Error('DATABASE_URL is not configured');
  if (Date.now() < primaryDownUntil && failoverEnabled(env)) {
    // 候选：除最后一个以外的备库（最后一个只作冷备，不接流量）。
    const candidates = backupDatabaseUrls(env).slice(0, -1);
    if (candidates.length > 0) {
      const backup = candidates[0]!;
      return {
        // 驱动按备库 URL 单独解析：主库 Neon + 备库标准 PG（或反之）都能用。
        sql: sqlForUrl(backup.url),
        index: 1,
        source: backup.name,
        degraded: true,
      };
    }
  }
  // Hyperdrive requires prepared statements for its statement cache and
  // documents prepare:false as a cause of pool-acquisition failures. Other
  // providers (Supabase Supavisor 6543, Prisma pooled) reject prepared
  // statements across transaction pooling, so the default stays false.
  const prepared = isHyperdriveRuntimeUrl(env, primaryUrl);
  return {
    sql: sqlForUrl(primaryUrl, resolveProvider(env), { prepare: prepared }),
    index: 0,
    source: prepared ? 'HYPERDRIVE' : primaryDatabaseSource(env),
    degraded: false,
    prepared,
  };
}

/** 查询结果上报回调：ok=false 时带原始错误。 */
export type SqlOutcomeReporter = (ok: boolean, err?: unknown) => void;

const OBSERVED_INNER = Symbol('cloudreve.sql.innerQuery');

/**
 * 包在真实查询外面的可等待对象：只观察 settle 结果，不改惰性语义。
 *
 * 不能简单地对 NeonQueryPromise / PgQuery 调用 `.then()` 去挂观察——那会
 * 立刻触发执行，破坏 `sql.transaction([...])` 的批处理语义。
 */
class ObservedQuery<T> implements SqlQuery<T> {
  readonly [OBSERVED_INNER]: SqlQuery<T>;

  constructor(inner: SqlQuery<T>, private readonly report: SqlOutcomeReporter) {
    this[OBSERVED_INNER] = inner;
  }

  get text(): string | undefined {
    return this[OBSERVED_INNER].text;
  }

  get values(): readonly unknown[] | undefined {
    return this[OBSERVED_INNER].values;
  }

  private settled(): Promise<T[]> {
    return this[OBSERVED_INNER].then(
      (rows) => {
        this.report(true);
        return rows;
      },
      (err) => {
        this.report(false, err);
        throw err;
      },
    );
  }

  then<TResult1 = T[], TResult2 = never>(
    onfulfilled?: ((value: T[]) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return this.settled().then(onfulfilled, onrejected);
  }

  catch<TResult = never>(
    onrejected?: ((reason: unknown) => TResult | PromiseLike<TResult>) | null,
  ): Promise<T[] | TResult> {
    return this.settled().catch(onrejected);
  }

  finally(onfinally?: (() => void) | null): Promise<T[]> {
    return this.settled().finally(onfinally);
  }

  get [Symbol.toStringTag](): string {
    return 'Promise';
  }
}

/**
 * 给 `Sql` 句柄套一层结果观察（保持所有查询/事务的返回值与惰性不变）。
 *
 * - 单条查询：按 settle 结果上报；
 * - `transaction(queries)`：先把本包装生成的查询解包回驱动原始查询对象
 *   （Postgres 驱动要 `instanceof PgQuery`、Neon 要 `NeonQueryPromise`），
 *   整批成功/失败只上报一次；
 * - `copyOutText` / `copyInText` 同样上报。
 */
export function observeSql(base: Sql, report: SqlOutcomeReporter): Sql {
  const callBase = base as unknown as (
    first: TemplateStringsArray | string,
    ...rest: unknown[]
  ) => SqlQuery;
  const observed = ((first: TemplateStringsArray | string, ...rest: unknown[]) =>
    new ObservedQuery(callBase(first, ...rest), report)) as unknown as Sql;
  const key = sqlDbKey(base);
  if (key) tagSqlHandle(observed, key);

  observed.transaction = async <T = Record<string, unknown>>(
    queries: readonly SqlQuery<T>[],
  ): Promise<T[][]> => {
    const inner = queries.map((q) => {
      const unwrapped = (q as unknown as { [OBSERVED_INNER]?: SqlQuery<T> })[OBSERVED_INNER];
      return unwrapped ?? q;
    });
    try {
      const out = await base.transaction(inner);
      report(true);
      return out as T[][];
    } catch (err) {
      report(false, err);
      throw err;
    }
  };

  if (base.copyOutText) {
    const copyOut = base.copyOutText.bind(base);
    observed.copyOutText = async (query) => {
      try {
        const text = await copyOut(query);
        report(true);
        return text;
      } catch (err) {
        report(false, err);
        throw err;
      }
    };
  }
  if (base.copyInText) {
    const copyIn = base.copyInText.bind(base);
    observed.copyInText = async (query, data) => {
      try {
        await copyIn(query, data);
        report(true);
      } catch (err) {
        report(false, err);
        throw err;
      }
    };
  }
  return observed;
}

/** 按库槽位（0=主库）生成上报回调并包装句柄。 */
export function observeSqlForSlot(base: Sql, index: number): Sql {
  return observeSql(base, (ok, err) => {
    if (ok) noteDbSuccess(index);
    else if (isAvailabilityError(err)) noteDbFailure(index);
  });
}

/**
 * 取当前 env 对应的 SQL 客户端（主库，已带故障切换与健康上报）。
 *
 * 免费档 Neon 在并发突发时会回 5xx（实测并发 6 路 x 24 请求有 14 个失败，
 * 状态码 520 / 522 / 525 混杂，最长一次耗了 122 秒），用户侧表现为
 * 「数据库操作失败 (Server error (HTTP status 520))」。原先只有
 * `provision.ts` / `settings/provider.ts` 手动调 withRetry，**所有业务查询
 * （repo.ts 的 11 个类）完全没有重试**，一次抖动就直接报错。
 *
 * 重试只装一次（`neonConfig.fetchFunction`），在 **fetch 层**做：
 *   - 驱动 `execute()` 里读的是**模块级单例** `pg.defaults.fetchFunction`，
 *     传 `neon(url, {fetchFunction})` 是无效的（实测该选项根本到不了 fetch 调用点），
 *     必须走 `neonConfig` 这个全局入口；
 *   - 单条查询和事务都只自动重试能确认的普通读取。写入可能已提交，
 *     收不到回包不能证明事务失败；
 *   - 早于驱动 `throw`，所以不会出现「驱动已把响应体读完、重试却要重放查询」
 *     的错位，也不依赖 `NeonQueryPromise` 的惰性求值语义。
 *
 * **多库**：重试装在配置层，所以对**全部**库（主库 + 备库）统一生效，
 * 不需要按库分别安装。
 */
export function getSql(env: Env): Sql {
  const active = resolveActiveDb(env);
  setDefaultProvider(resolveProvider(env));
  return observeSqlForSlot(active.sql, active.index);
}

/**
 * 声明一个 Sql 的来源连接串。
 *
 * 给 repo 用：repo 的构造函数可能收到「已解析好的客户端」（多库同步场景），
 * 也可能只收到 env（主库），两种情况都要能回答「我绑在哪个库上」。
 */
export function assertSameSql(a: Sql, b: Sql): boolean {
  return (a as unknown) === (b as unknown);
}

// ---------------------------------------------------------------------------
// fetch 层重试
// ---------------------------------------------------------------------------

/** 免费档 Neon 的网关在突发时会回这些状态；`429` 是显式限流。 */
function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let fetchInstalled = false;

// Only inspect failed requests. Neon posts both reads and writes over HTTP,
// and a gateway error or disconnect can arrive after a successful COMMIT.
// Restrict automatic replay to simple SELECTs. Unknown calls, data-modifying
// CTEs, locks and mixed batches must go back to the caller for reconciliation.
function replayableNeonRead(body: RequestInit['body']): boolean {
  if (typeof body !== 'string') return false;
  try {
    const request = JSON.parse(body);
    const queries = Array.isArray(request?.queries) ? request.queries : [request];
    return queries.length > 0 && queries.every((item: { query?: unknown } | null) => {
      const sql = item?.query;
      if (typeof sql !== 'string' || !/^\s*SELECT\b/i.test(sql)) return false;
      if (/;|--|\/\*|\b(?:into|for)\b|\.\s*\w+\s*\(/i.test(sql)) return false;
      // Keep the common built-in aggregates and filters. Any remaining
      // opening parenthesis could be a call to a side-effecting function.
      return !sql.replace(/\b(?:count|min|max|sum|avg|coalesce|lower|upper|now|in)\s*\(/gi, '').includes('(');
    });
  } catch {
    return false;
  }
}

/**
 * 把 fetch 层重试装到 Neon 驱动上（幂等，全局只需一次）。
 *
 * 语义要点：**只在拿到可重试状态码时重试，用尽尝试次数后把原始响应交回驱动**，
 * 让驱动照旧抛 `Server error (HTTP status ...)`。这样：
 *   - 不吞错：最终失败的错误信息与不装重试时完全一致；
 *   - 不改契约：400（SQL 语法/约束）与 401（鉴权）立即透传，不浪费重试；
 *   - 仅重放普通读取，写入和无法识别的请求原样返回第一次失败。
 *
 * ⚠️ Workers 免费版单请求只有 50 个 subrequest，重试会成倍放大这个计数。
 * 之所以取 `ATTEMPTS = 4`（而不是更多）：本部署一个请求内的 DB 往返最多两三位数，
 * 正常路径一次就成（`passthrough`），只有当上游真在抖时才吃重试；4 次是
 * 「足够扛过一秒级的网关抖动」和「不把 subrequest 预算打光」之间的折中。
 * 需要更多次机会时，靠上层的 `withRetry` 再补（它重试的是整条查询）。
 */
function installRetryingFetch(): void {
  if (fetchInstalled) return;
  fetchInstalled = true;

  const realFetch: typeof fetch = neonConfig.fetchFunction ?? globalThis.fetch.bind(globalThis);
  const ATTEMPTS = 4;

  neonConfig.fetchFunction = async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    let lastRes: Response | undefined;
    let lastErr: unknown;
    for (let i = 0; i < ATTEMPTS; i++) {
      try {
        lastRes = await realFetch(input as RequestInfo, init);
      } catch (err) {
        // fetch 层自己抛（连接被重置 / TLS 失败 / 上游断开）：也属瞬态
        lastErr = err;
        if (i === ATTEMPTS - 1 || !replayableNeonRead(init?.body)) throw err;
        await sleep(300 * 2 ** i + Math.floor(Math.random() * 200));
        continue;
      }
      if (!isRetryableStatus(lastRes.status)) return lastRes;
      if (i === ATTEMPTS - 1 || !replayableNeonRead(init?.body)) return lastRes;
      // 必须把失败响应体读掉，否则连接不会被释放
      try {
        await lastRes.text();
      } catch {
        /* 读不动就算了，不影响重试 */
      }
      await sleep(300 * 2 ** i + Math.floor(Math.random() * 200));
    }
    if (lastErr) throw lastErr;
    return lastRes!;
  };
}

// ---------------------------------------------------------------------------
// 业务层重试（withRetry）
//
// fetch 层只自动重试普通读取。调用 withRetry 的操作本身必须可安全重放：
//   1. 覆盖 fetch 层用尽尝试后仍失败、但错误恰好属于瞬态的情况（多给几次机会）；
//   2. 给 `provision.ts` / `settings/provider.ts` 这类「整批操作」提供事务级重试
//      （一次 transaction = 一个 HTTP 请求，失败就整批重放，代价可控）。
// 驱动抛出的错误消息形如 `Server error (HTTP status 520): ...`，靠状态码识别。
// ---------------------------------------------------------------------------

export function isRateLimitError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /\b429\b|rate.?limit|too many/i.test(msg);
}

/**
 * Neon HTTP 端点回 5xx 时的错误。驱动源码（`@neondatabase/serverless`
 * `execute`）在非 400 错误分支里抛
 * `new Error(\`Server error (HTTP status ${status}): ${body}\`)`，
 * 所以这里靠消息里的 `HTTP status <code>` 识别。
 *
 * 这些是**上游网关层的瞬态失败**（520 unknown / 522 connection timed out /
 * 503 / 504），不是 SQL 本身的错误 —— 对**只读查询**和**幂等写**重试是安全的。
 * Cloudreve 的写操作绝大多数是 `UPDATE ... WHERE id = ?` 这类幂等形态。
 */
export function isUpstream5xxError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  const m = /HTTP status (\d{3})/.exec(msg);
  if (m) {
    const status = Number(m[1]);
    return status >= 500 && status <= 599;
  }
  return false;
}

/**
 * fetch 层自己抛出的网络异常（连不上、TLS、连接被重置），也值得重试。
 *
 * Only a `TypeError` produced by fetch ("fetch failed", "Failed to fetch")
 * counts: a plain TypeError is a programming bug and retrying it just hides
 * the stack and triples the latency.
 */
function isNetworkError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return /network|fetch failed|failed to fetch|ECONNRESET|ETIMEDOUT|socket hang up|connection/i.test(err.message);
}

/**
 * 值得重试的瞬态错误：
 *   1. 限流（429）
 *   2. **上游网关 5xx**（520/522/503/504）—— 免费档 Neon 在并发突发时的
 *      典型表现，用户侧表现为「数据库操作失败 (HTTP status 520)」
 *   3. fetch 层网络异常
 *   4. **没有任何 message** 的错误（跨序列化边界丢内容）
 *
 * 正常的数据库错误（缺表、语法、约束冲突）都带明确 message 且非 5xx，
 * 不会被误重试。
 */
function isTransientError(err: unknown): boolean {
  if (isRateLimitError(err)) return true;
  if (isUpstream5xxError(err)) return true;
  if (isNetworkError(err)) return true;
  // PostgreSQL SQLSTATE classes for transient failures: connection exceptions
  // (08xxx), insufficient resources / too many connections (53xxx), admin
  // shutdown / cannot connect now (57P01-57P03), serialization failure and
  // deadlock (40001 / 40P01). Provider poolers evict idle connections, so a
  // first attempt can fail on a dead socket and succeed on retry.
  const code = (err as { code?: unknown })?.code;
  if (typeof code === 'string' && /^(?:08|53|40001|40P01|57P01|57P02|57P03)/.test(code)) return true;
  const msg = err instanceof Error ? err.message : String(err);
  return msg.trim().length === 0;
}

/** 带退避的重试：只对瞬态错误生效，其他错误原样抛出。 */
export async function withRetry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (!isTransientError(err) || i === attempts - 1) throw err;
      // 指数退避 + 抖动：并发突发时让重试错开，避免同一波请求同时回打
      await sleep(400 * 2 ** i + Math.floor(Math.random() * 250));
    }
  }
  throw lastErr;
}

/**
 * 把可能以字符串形式返回的 BIGINT / NUMERIC 归一化成 number。
 * 数据库里 size / storage 这类值不可能超过 Number.MAX_SAFE_INTEGER
 * （2^53 字节 ≈ 9 PB），因此直接转换是安全的。
 */
export function toNum(v: unknown): number {
  if (v === null || v === undefined) return 0;
  if (typeof v === 'number') return v;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'string') {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

/** 同上，但保留 null 语义。 */
export function toNumOrNull(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  return toNum(v);
}

/**
 * 把 bytea 列归一化成**普通 Uint8Array**。
 *
 * ⚠️ 两个驱动的 bytea 解析器返回的都是 `Buffer`（继承自 Uint8Array，但重写了
 * `toJSON`，`JSON.stringify` 出来是 `{"type":"Buffer","data":[...]}` 而不是
 * `{"0":..,"1":..}`）。此前直接原样返回 Buffer，结果写进 KV / colo / Runtime
 * Cache 的用户组行在 JSON 往返后 `permissions` 变成 Buffer 对象，复活时按
 * 「数字键对象」解析得到空字节集 —— 权限位静默清空。这里统一复制成普通
 * Uint8Array（JSON 序列化就是数字键），并兼容旧缓存里 `{type:'Buffer',data}`
 * 的形状，读到旧缓存也能自愈。
 */
export function toBytes(v: unknown): Uint8Array {
  if (!v) return new Uint8Array(0);
  if (v instanceof Uint8Array) {
    // Plain Uint8Array (incl. cross-realm ones whose prototype differs) is
    // safe to use as-is once we know it is not a Buffer-like subclass.
    if (Object.getPrototypeOf(v) === Uint8Array.prototype) return v;
    return Uint8Array.from(v);
  }
  if (typeof v === 'string') {
    let hex = v;
    if (hex.startsWith('\\x')) hex = hex.slice(2);
    else if (hex.startsWith('0x')) hex = hex.slice(2);
    if (hex.length === 0) return new Uint8Array(0);
    // 容错：奇数长度时左侧补 0
    if (hex.length % 2 !== 0) hex = `0${hex}`;
    const out = new Uint8Array(hex.length / 2);
    for (let i = 0; i < out.length; i++) {
      out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    }
    return out;
  }
  if (Array.isArray(v)) return Uint8Array.from(v as number[], (b) => Number(b) & 0xff);
  if (typeof v === 'object') {
    const src = v as Record<string, unknown>;
    // `JSON.stringify(Buffer.from(...))` → {"type":"Buffer","data":[...]}
    if (src.type === 'Buffer' && Array.isArray(src.data)) {
      return Uint8Array.from(src.data as number[], (b) => Number(b) & 0xff);
    }
    // KV 缓存复活：JSON.stringify(Uint8Array) 会把字节序列变成 {"0":1,"1":2} 的
    // 普通对象（数字键）。按数字键序还原字节；其余对象视为空。
    const keys = Object.keys(src)
      .filter((k) => /^\d+$/.test(k))
      .map(Number)
      .sort((a, b) => a - b);
    const out = new Uint8Array(keys.length);
    for (let i = 0; i < keys.length; i++) {
      out[i] = Number(src[String(keys[i])]) & 0xff;
    }
    return out;
  }
  return new Uint8Array(0);
}

/** 把 Uint8Array 编码成 Postgres 的 bytea 十六进制字面量。 */
export function toByteaLiteral(bytes: Uint8Array): string {
  let hex = '';
  for (const b of bytes) hex += b.toString(16).padStart(2, '0');
  return `\\x${hex}`;
}

/** JSON 列：驱动可能返回对象，也可能是字符串，统一解成对象。 */
export function toJson<T>(v: unknown, fallback: T): T {
  if (v === null || v === undefined) return fallback;
  if (typeof v === 'string') {
    try {
      return JSON.parse(v) as T;
    } catch {
      return fallback;
    }
  }
  if (typeof v === 'object') return v as T;
  return fallback;
}

/** 时间列：驱动可能返回 Date 对象，也可能是 ISO 字符串。 */
export function toDate(v: unknown): Date | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v;
  const d = new Date(v as string);
  return Number.isNaN(d.getTime()) ? null : d;
}
