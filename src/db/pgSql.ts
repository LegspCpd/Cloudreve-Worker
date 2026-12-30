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
  ) {}

  private run(): Promise<T[]> {
    return this.client
      .unsafe(this.text, this.values as never[])
      .then((rows) => rows as unknown as T[]);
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
): PgQuery<T> {
  if (typeof first === 'string') {
    const values = Array.isArray(rest[0]) ? (rest[0] as unknown[]) : rest;
    return new PgQuery<T>(client, first, values.map(nullIfUndefined));
  }
  let text = '';
  for (let i = 0; i < first.length; i++) {
    text += first[i];
    if (i < rest.length) text += `$${i + 1}`;
  }
  return new PgQuery<T>(client, text, rest.map(nullIfUndefined));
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

/** 用给定客户端构造 `Sql`（导出给单测用；业务代码走 `sqlForUrl`）。 */
export function buildPgSql(client: PgClient): Sql {
  const sql = ((first: TemplateStringsArray | string, ...rest: unknown[]) =>
    pendingQuery(client, first, rest)) as unknown as Sql;

  sql.transaction = async <T = Record<string, unknown>>(queries: readonly SqlQuery<T>[]) => {
    return (await client.begin(async (tx) => {
      const out: T[][] = [];
      for (const q of queries) {
        if (q instanceof PgQuery) {
          const rows = await tx.unsafe(q.text, q.values as never[]);
          out.push(rows as unknown as T[]);
        } else {
          // 不是本驱动创建的查询：在这里 `await` 会落到事务**之外**执行，
          // 静默丢掉原子性。宁可报错，也不要一个假装成功的回滚。
          throw new Error('sql.transaction() only accepts queries created by the same driver');
        }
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
}

function isLocalHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '0.0.0.0' || h === '') return true;
  // Hyperdrive / local-dev endpoints use internal hostnames where TLS
  // negotiation may not be available.
  return h.endsWith('.local') || h.includes('hyperdrive') || !h.includes('.');
}

export function createPgClient(url: string, options: PgClientOptions = {}): PgClient {
  // Most managed providers require TLS even when the copied URL omits
  // sslmode. `prefer` negotiates TLS when available and falls back to
  // plaintext (e.g. self-hosted Postgres without TLS, local dev), while an
  // explicit sslmode/ssl in the URL always wins. SecureTransport in
  // postgres.js keeps the same semantics on Workers and Node.
  let ssl: 'prefer' | undefined;
  try {
    const parsed = new URL(url);
    if (!/(?:^|[?&])(?:sslmode|ssl)=/i.test(url) && !isLocalHost(parsed.hostname)) {
      ssl = 'prefer';
    }
  } catch {
    // Let postgres.js report malformed URLs.
  }
  return postgres(url, {
    // Workers 里连接不能跨请求共享；每个请求作用域保留 1 条连接。
    // Node 运行时（EdgeOne / Vercel）跨请求复用连接池，省掉每次握手的
    // TCP+TLS+认证开销；高并发场景在 Cloudflare 侧建议配 Hyperdrive。
    max: options.max ?? 1,
    idle_timeout: 20,
    connect_timeout: 15,
    // Supabase 事务池化（6543）、Prisma pooled、PgBouncer 等不支持
    // 命名预处理语句，必须关掉。
    prepare: false,
    // 本库只用内置类型（无 enum / domain / 自定义复合类型），不需要 postgres.js
    // 在建连时多跑一次 pg_type 目录查询来发现自定义类型 —— Workers 上句柄是
    // 每请求新建的，这一次往返会摊到每个请求上；Node 池下也省掉建连开销。
    fetch_types: false,
    ...(ssl ? { ssl } : {}),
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
