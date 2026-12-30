/**
 * postgres.js 适配层（Neon 之外的 PostgreSQL 供应商）。
 *
 * Supabase / Xata（Postgres）/ Prisma Postgres / PlanetScale Postgres /
 * Railway / Render / 自建 Postgres 都讲标准 PostgreSQL 线协议，用 postgres.js 连接；
 * 它有专门的 `workerd` 构建，能在 Workers 里跑，且没有原生依赖。
 *
 * 与 Neon HTTP 驱动的差异只在**传输层**：SQL 方言、schema、迁移完全一致。
 */
import postgres from 'postgres';
import { adaptPgUrlForRuntime, defaultPgSsl } from '../lib/db-url.mjs';
import type { Sql, SqlQuery } from './index';

export type PgClient = ReturnType<typeof postgres>;

/**
 * 惰性查询。
 *
 * 必须是惰性的：`sql.transaction([...])` 会把多条查询放进同一个事务，
 * 如果 `sql\`...\`` 在创建时就已经开始执行，事务就只是「事后包一层」，
 * 起不到原子性作用。Neon 的驱动同样是惰性的，语义一致。
 */
class PgQuery<T = Record<string, unknown>> implements SqlQuery<T> {
  constructor(
    private readonly client: PgClient,
    readonly text: string,
    readonly values: readonly unknown[],
    private readonly prepare = false,
  ) {}

  belongsTo(client: PgClient): boolean {
    return this.client === client;
  }

  private run(): Promise<T[]> {
    // postgres.js's `.unsafe()` forces `prepare: false`; pass it explicitly
    // when this client was created for Hyperdrive (named prepared statements
    // are required for Hyperdrive's statement cache).
    const pending = this.prepare
      ? this.client.unsafe(this.text, this.values as never[], { prepare: true } as never)
      : this.client.unsafe(this.text, this.values as never[]);
    return pending.then((rows) => rows as unknown as T[]);
  }

  then<TResult1 = T[], TResult2 = never>(
    onfulfilled?: ((value: T[]) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return this.run().then(onfulfilled, onrejected);
  }

  catch<TResult = never>(
    onrejected?: ((reason: unknown) => TResult | PromiseLike<TResult>) | null,
  ): Promise<T[] | TResult> {
    return this.run().catch(onrejected);
  }

  finally(onfinally?: (() => void) | null): Promise<T[]> {
    return this.run().finally(onfinally);
  }

  get [Symbol.toStringTag](): string {
    return 'Promise';
  }
}

/** 把「模板标签」与「(text, params)」两种调用形式统一成 text + values。 */
function pendingQuery<T>(
  client: PgClient,
  first: TemplateStringsArray | string,
  rest: unknown[],
  prepare: boolean,
): PgQuery<T> {
  if (typeof first === 'string') {
    const values = Array.isArray(rest[0]) ? (rest[0] as unknown[]) : rest;
    return new PgQuery<T>(client, first, values.map(nullIfUndefined), prepare);
  }
  let text = '';
  for (let i = 0; i < first.length; i++) {
    text += first[i];
    if (i < rest.length) text += `$${i + 1}`;
  }
  return new PgQuery<T>(client, text, rest.map(nullIfUndefined), prepare);
}

/** postgres.js rejects `undefined` parameters; Neon's HTTP JSON body treats it as null. */
function nullIfUndefined(v: unknown): unknown {
  return v === undefined ? null : v;
}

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

interface CopyReadable {
  readable?: () => Promise<AsyncIterable<unknown>>;
}

interface CopyWritable {
  writable?: () => Promise<{
    once(event: string, cb: (arg?: unknown) => void): unknown;
    end(data?: string): void;
  }>;
}

export interface PgSqlOptions {
  /** Enable named prepared statements (Hyperdrive). Default false. */
  prepare?: boolean;
}

/** 用给定客户端构造 `Sql`（导出给单测用；业务代码走 `sqlForUrl`）。 */
export function buildPgSql(client: PgClient, options: PgSqlOptions = {}): Sql {
  const prepare = options.prepare === true;
  const sql = ((first: TemplateStringsArray | string, ...rest: unknown[]) =>
    pendingQuery(client, first, rest, prepare)) as unknown as Sql;

  sql.transaction = async <T = Record<string, unknown>>(queries: readonly SqlQuery<T>[]) => {
    // A query carries the client it was created for. Checking only its class
    // sends another database's SQL to this transaction. Validate the whole
    // batch before BEGIN, including statements with non-rollbackable effects.
    const batch = queries.map(q => {
      if (!(q instanceof PgQuery) || !q.belongsTo(client)) {
        throw new Error('sql.transaction() only accepts queries created by the same client');
      }
      return q;
    });
    return (await client.begin(async (tx) => {
      const out: T[][] = [];
      for (const q of batch) {
        const rows = prepare
          ? await tx.unsafe(q.text, q.values as never[], { prepare: true } as never)
          : await tx.unsafe(q.text, q.values as never[]);
        out.push(rows as unknown as T[]);
      }
      return out;
    })) as T[][];
  };

  sql.copyOutText = async (query) => {
    const pending = client.unsafe(query) as unknown as CopyReadable;
    if (typeof pending.readable !== 'function') {
      return copyTextOf(await client.unsafe(query, []));
    }
    const stream = await pending.readable();
    const decoder = new TextDecoder();
    let out = '';
    for await (const chunk of stream) {
      if (typeof chunk === 'string') out += chunk;
      else out += decoder.decode(chunk as Uint8Array, { stream: true });
    }
    out += decoder.decode();
    return out;
  };

  sql.copyInText = async (query, data) => {
    const pending = client.unsafe(query) as unknown as CopyWritable;
    if (typeof pending.writable !== 'function') {
      // Fallback for fake/minimal clients: inline form understood by Neon.
      await client.unsafe(`${query}\n${data}\\.\n`, []);
      return;
    }
    const stream = await pending.writable();
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const done = (err?: unknown) => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve();
      };
      stream.once('error', (err) => done(err));
      stream.once('finish', () => done());
      try {
        stream.end(data);
      } catch (err) {
        done(err);
      }
    });
  };

  return sql;
}

export interface PgClientOptions {
  /** Pool size. Workers request scopes use 1; Node runtime reuse uses a small pool. */
  max?: number;
  /** Enable named prepared statements (Hyperdrive). Default false. */
  prepare?: boolean;
}

/** Cloudflare Workers runtime detection (same signal as needsRequestPgScope). */
function isWorkersRuntime(): boolean {
  const g = globalThis as unknown as {
    caches?: { default?: { match?: unknown } };
    navigator?: { userAgent?: string };
  };
  if (typeof g.caches?.default?.match === 'function') return true;
  return /^Cloudflare-Workers\b/i.test(g.navigator?.userAgent ?? '');
}

let warnedChannelBinding = false;

export function createPgClient(url: string, options: PgClientOptions = {}): PgClient {
  // Cloudflare Workers sockets cannot negotiate ALPN, read certificate files,
  // or expose the peer certificate for SCRAM channel binding. Strip/handle
  // those params so provider default strings (PlanetScale's
  // sslnegotiation=direct, Neon's channel_binding=require) still connect.
  const adapted = adaptPgUrlForRuntime(url, { workers: isWorkersRuntime() });
  const target = adapted.url;
  const channelBinding =
    adapted.channelBindingRequired && isWorkersRuntime() ? 'prefer' : undefined;
  if (channelBinding && !warnedChannelBinding) {
    warnedChannelBinding = true;
    console.warn(
      '[db] channel_binding=require downgraded to prefer on Workers: this runtime cannot hash the peer certificate. TLS is still used when sslmode requires it.',
    );
  }
  // Most managed providers require TLS even when the copied URL omits
  // sslmode. `prefer` negotiates TLS when available and falls back to
  // plaintext (e.g. self-hosted Postgres without TLS, local dev), while an
  // explicit sslmode/ssl in the URL always wins. SecureTransport in
  // postgres.js keeps the same semantics on Workers and Node.
  const ssl = defaultPgSsl(target);
  return postgres(target, {
    // Workers 里连接不能跨请求共享；每个请求作用域保留 1 条连接。
    // Node 运行时（EdgeOne / Vercel）跨请求复用连接池，省掉每次握手的
    // TCP+TLS+认证开销；高并发场景在 Cloudflare 侧建议配 Hyperdrive。
    max: options.max ?? 1,
    idle_timeout: 20,
    connect_timeout: 15,
    // Named prepared statements are disabled by default: Supabase Supavisor
    // (6543), Prisma pooled and PgBouncer transaction pools reject them across
    // back-end connections. Hyperdrive explicitly requires them (see
    // SqlUrlOptions.prepare in db/index.ts), so it opts in per connection.
    prepare: options.prepare === true,
    // 本库只用内置类型（无 enum / domain / 自定义复合类型），不需要 postgres.js
    // 在建连时多跑一次 pg_type 目录查询来发现自定义类型 —— Workers 上句柄是
    // 每请求新建的，这一次往返会摊到每个请求上；Node 池下也省掉建连开销。
    fetch_types: false,
    ...(ssl ? { ssl } : {}),
    ...(channelBinding ? { channel_binding: channelBinding } : {}),
    // JSON 参数沿用 Neon 的约定，在仓库层已经序列化为文本。
    // postgres.js 对推断出的 json/jsonb 参数默认再次 stringify，
    // 结果 jsonb 字段访问失效，合并设置时还会把对象变成数组。
    types: {
      wireJson: {
        to: 114, // json
        from: [114, 3802], // json, jsonb
        serialize: (value: unknown) => typeof value === 'string' ? value : JSON.stringify(value),
        parse: JSON.parse,
      },
    },
    onnotice: () => {},
  });
}
