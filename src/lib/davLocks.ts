/**
 * WebDAV 锁的存储层（DB / key_values 表）。
 *
 * 原来锁存 Workers KV：`loadLocks`（list）→ overlap 判定 → `putLock`（put）是
 * check-then-set，两个并发 LOCK 都能读到「无冲突」再各自写，exclusive 互斥失效；
 * 跨 isolate 更是完全靠运气。现在通过事务级资源域锁串行化重叠判定和写入。
 *
 * 代价是每次 LOCK/UNLOCK 多一次 DB 往返（DAV 锁是低频操作，可以接受）；
 * PROPFIND 的 activelock 展示走 5 秒 colo 缓存，避免每个列目录请求都打库。
 *
 * 过期：`expire_at` 列由 DB 判定，读时过滤；每次 LOCK 顺手清一次过期行
 * （低频，可接受），避免死锁行无限累积。
 */
import type { Sql } from '../db';

const PREFIX = 'dav_lock:';
/** PROPFIND 展示用的锁列表缓存（秒）。写操作校验永远读 DB。 */
const LIST_CACHE_TTL_S = 5;

export type LockScope = 'exclusive' | 'shared';
export type LockDepth = '0' | 'infinity';

export interface DavLockRow {
  token: string;
  /** 逐段已解码的账号内路径（如 `/docs/a b.txt`） */
  path: string;
  isDir: boolean;
  depth: LockDepth;
  scope: LockScope;
  /** <D:owner> 的内部内容（已是可回写的 XML） */
  owner: string;
  /** 属主用户 id：只有本人能续期 / 解锁 */
  principal: number;
  /**
   * 资源域（P2-5）：`my:<ownerId>` 或 `share:<shareHashId>`。
   * 锁互斥按资源而不是按账号：不同用户挂载同一个分享时共享同一组锁。
   */
  realm?: string;
  /** LOCK 创建的 0 字节占位文件 id，后续共享锁也要保留它。 */
  createdFileId?: number;
  createdAt: number;
  expiresAt: number;
}

let ready: Promise<void> | null = null;
async function ensureTable(sql: Sql): Promise<void> {
  if (!ready) {
    ready = (async () => {
      await sql`
        CREATE TABLE IF NOT EXISTS key_values (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          metadata TEXT,
          expire_at TIMESTAMPTZ
        )
      `;
    })().catch((e) => {
      ready = null;
      throw e;
    });
  }
  await ready;
}

function lockKey(token: string): string {
  return `${PREFIX}${token}`;
}

/** 路径前缀：根目录单独处理，避免 `'/' + '/'` 变成 `'//'`。 */
function pathPrefix(path: string): string {
  return path === '/' ? '/' : `${path}/`;
}

/** 锁是否覆盖某个路径：同路径，或 Depth:infinity 且目标在其子树内。 */
export function lockCovers(lockPath: string, depth: LockDepth, targetPath: string): boolean {
  if (lockPath === targetPath) return true;
  if (depth !== 'infinity') return false;
  return targetPath.startsWith(pathPrefix(lockPath));
}

interface LockMeta {
  path: string;
  depth: LockDepth;
  scope: LockScope;
  principal: number;
  realm: string;
  expiresAt: number;
}

function metaOf(lock: DavLockRow): LockMeta {
  return {
    path: lock.path,
    depth: lock.depth,
    scope: lock.scope,
    principal: lock.principal,
    realm: lock.realm ?? '',
    expiresAt: lock.expiresAt,
  };
}

/**
 * 读活动锁。`scope` 为资源域字符串（`my:<uid>` / `share:<hash>`，P2-5）
 * 或数字（旧 principal 过滤，保留给测试/兼容）。`useCache` 只给 PROPFIND 的
 * 展示用（5 秒 colo 缓存）；任何会决定「能不能写」的校验都必须 false。
 */
export async function loadDavLocks(
  sql: Sql,
  scope: number | string | undefined,
  useCache = false,
): Promise<DavLockRow[]> {
  await ensureTable(sql);

  if (useCache && scope !== undefined) {
    const cacheKey = `dav_locks:${typeof scope}:${scope}`;
    const { coloCacheGetJson, coloCachePutJson } = await import('./coloCache');
    const hit = await coloCacheGetJson<DavLockRow[]>(cacheKey, LIST_CACHE_TTL_S);
    if (hit) return hit;
    const fresh = await queryLocks(sql, scope);
    await coloCachePutJson(cacheKey, fresh, LIST_CACHE_TTL_S * 2).catch(() => undefined);
    return fresh;
  }

  return queryLocks(sql, scope);
}

async function queryLocks(sql: Sql, scope: number | string | undefined): Promise<DavLockRow[]> {
  const rows = (scope === undefined
    ? await sql`
        SELECT value FROM key_values
        WHERE key LIKE 'dav_lock:%' AND expire_at > now()
      `
    : typeof scope === 'string'
      ? await sql`
          SELECT value FROM key_values
          WHERE key LIKE 'dav_lock:%'
            AND expire_at > now()
            AND COALESCE(metadata::jsonb->>'realm', '') = ${scope}
        `
      : await sql`
          SELECT value FROM key_values
          WHERE key LIKE 'dav_lock:%'
            AND expire_at > now()
            AND (metadata::jsonb->>'principal')::int = ${scope}
        `) as Array<{ value: string }>;
  const out: DavLockRow[] = [];
  const now = Date.now();
  for (const r of rows) {
    try {
      const lock = JSON.parse(r.value) as DavLockRow;
      if (lock.expiresAt > now) out.push(lock);
    } catch {
      // 坏行跳过
    }
  }
  return out;
}

/** 读单把锁（不过期才算）。 */
export async function readDavLock(sql: Sql, token: string): Promise<DavLockRow | null> {
  await ensureTable(sql);
  const rows = (await sql`
    SELECT value FROM key_values
    WHERE key = ${lockKey(token)} AND expire_at > now()
    LIMIT 1
  `) as Array<{ value: string }>;
  if (!rows[0]) return null;
  try {
    return JSON.parse(rows[0].value) as DavLockRow;
  } catch {
    return null;
  }
}

/**
 * 同一资源域内串行抢锁，覆盖不同客户端、Worker 实例以及父子路径。
 *
 * 判定与原来一致（RFC 4918 §6.1）：同路径、或任一方 Depth:infinity 且路径在
 * 对方子树内；exclusive 与任何锁冲突，shared 只在撞上 exclusive 时冲突。
 * 返回 false 表示冲突（调用方回 423）。
 */
export async function acquireDavLock(sql: Sql, lock: DavLockRow): Promise<boolean> {
  await ensureTable(sql);
  const meta = JSON.stringify(metaOf(lock));
  const value = JSON.stringify(lock);
  const expireAt = new Date(lock.expiresAt).toISOString();

  const insert = sql(
    `INSERT INTO key_values (key, value, metadata, expire_at)
     SELECT $1, $2, $3, $4::timestamptz
     WHERE NOT EXISTS (
       SELECT 1 FROM key_values
       WHERE key LIKE 'dav_lock:%'
         AND expire_at > now()
         AND COALESCE(metadata::jsonb->>'realm', '') = $8
         AND (
           (metadata::jsonb->>'path') = $5::text
           OR (
             (metadata::jsonb->>'depth') = 'infinity'
             AND starts_with($5::text, CASE WHEN (metadata::jsonb->>'path') = '/'
                                            THEN '/' ELSE (metadata::jsonb->>'path') || '/' END)
           )
           OR (
             $6::text = 'infinity'
             AND starts_with((metadata::jsonb->>'path'),
                             CASE WHEN $5::text = '/' THEN '/' ELSE $5::text || '/' END)
           )
         )
         AND ((metadata::jsonb->>'scope') = 'exclusive' OR $7::text = 'exclusive')
     )
     AND ($9::int IS NULL OR EXISTS (SELECT 1 FROM files WHERE id = $9 FOR KEY SHARE))
     RETURNING key`,
    [lockKey(lock.token), value, meta, expireAt, lock.path, lock.depth, lock.scope, lock.realm ?? '',
      lock.createdFileId ?? null],
  );
  // NOT EXISTS cannot lock a missing row. Take the realm lock in a separate
  // statement so the insert gets a fresh READ COMMITTED snapshot after waiting.
  // Hash collisions merely serialize unrelated realms.
  const [, , rows] = await sql.transaction([
    sql`SELECT pg_advisory_xact_lock(hashtext('cloudreve:dav_lock'), hashtext(${lock.realm ?? ''}))`,
    sql`DELETE FROM key_values WHERE key LIKE 'dav_lock:%' AND expire_at <= now()`,
    insert,
  ]);
  return rows!.length > 0;
}

// Never pass an active lock, uploaded content, or a dependent record to
// recursive file deletion. Keep candidate selection and the final check aligned.
const EMPTY_PLACEHOLDER = `
  f.type = 0 AND NOT f.is_symbolic AND f.props->>'_davPlaceholder' = 'true'
  AND f.size = 0 AND f.primary_entity IS NULL
  AND NOT EXISTS (SELECT 1 FROM file_entities WHERE file_id = f.id)
  AND NOT EXISTS (SELECT 1 FROM metadata WHERE file_id = f.id)
  AND NOT EXISTS (SELECT 1 FROM direct_links WHERE file_id = f.id)
  AND NOT EXISTS (SELECT 1 FROM shares WHERE file_shares = f.id AND deleted_at IS NULL)
  AND NOT EXISTS (
    SELECT 1 FROM key_values k WHERE k.expire_at > now()
      AND CASE WHEN k.key LIKE 'dav_lock:%' THEN k.value::jsonb->>'createdFileId' END = f.id::text
  )`;

export async function staleDavPlaceholders(sql: Sql): Promise<number[]> {
  const rows = await sql(`
    SELECT f.id FROM files f WHERE ${EMPTY_PLACEHOLDER}
      AND f.updated_at < now() - interval '1 hour'
    ORDER BY f.updated_at, f.id LIMIT 200
  `);
  return rows.map(row => Number(row.id));
}

/** A PUT or another shared lock may arrive after the initial lookup.
 * Lock candidates first, then recheck against a fresh transaction snapshot.
 * LOCK holds a key-share lock on the same row while attaching a new token. */
export async function removeDavPlaceholders(sql: Sql, ids: number[], staleOnly: boolean) {
  if (!ids.length) return [];
  const [, removed] = await sql.transaction([
    sql`SELECT id FROM files WHERE id = ANY(${ids}::int[]) ORDER BY id FOR UPDATE`,
    sql(`
      DELETE FROM files f WHERE f.id = ANY($1::int[]) AND ${EMPTY_PLACEHOLDER}
        AND (NOT $2::boolean OR f.updated_at < now() - interval '1 hour')
      RETURNING f.owner_id, f.file_children
    `, [ids, staleOnly]),
  ]);
  return removed as { owner_id: number; file_children: number | null }[];
}

/**
 * 续期：CAS 更新（value 必须还是读到的那一份），避免覆盖并发改动。
 * 返回 false 表示锁已不存在或内容变了。
 */
export async function refreshDavLock(
  sql: Sql,
  previous: DavLockRow,
  next: DavLockRow,
): Promise<boolean> {
  await ensureTable(sql);
  const rows = (await sql(
    `UPDATE key_values
     SET value = $3, metadata = $4, expire_at = $5::timestamptz
     WHERE key = $1 AND value = $2 AND expire_at > now()
     RETURNING key`,
    [
      lockKey(previous.token),
      JSON.stringify(previous),
      JSON.stringify(next),
      JSON.stringify(metaOf(next)),
      new Date(next.expiresAt).toISOString(),
    ],
  )) as Array<{ key: string }>;
  return rows.length > 0;
}

/**
 * 解锁：CAS 删除（value 必须还是读到的那一份）。
 * 返回 false 表示锁已不存在或内容变了。
 */
export async function releaseDavLock(sql: Sql, lock: DavLockRow): Promise<boolean> {
  await ensureTable(sql);
  const rows = (await sql(
    `DELETE FROM key_values WHERE key = $1 AND value = $2 RETURNING key`,
    [lockKey(lock.token), JSON.stringify(lock)],
  )) as Array<{ key: string }>;
  return rows.length > 0;
}

/**
 * MOVE / COPY 之后重映射锁路径。逐条 CAS，冲突（并发续期/解锁）就跳过 ——
 * 那条锁会按旧路径过期，不会造成永久锁死。
 */
export async function rebaseDavLocks(
  sql: Sql,
  scope: number | string,
  fromPath: string,
  toPath: string,
): Promise<void> {
  const locks = await loadDavLocks(sql, scope);
  const prefix = pathPrefix(fromPath);
  for (const lock of locks) {
    if (lock.path !== fromPath && !lock.path.startsWith(prefix)) continue;
    const next: DavLockRow = {
      ...lock,
      path: `${toPath}${lock.path.slice(fromPath.length)}`,
    };
    await refreshDavLock(sql, lock, next).catch(() => false);
  }
}
