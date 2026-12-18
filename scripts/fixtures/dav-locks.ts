/**
 * WebDAV 协议测试用的内存版锁存储。
 *
 * 真实实现在 `src/lib/davLocks.ts`（DB + 原子 SQL），其语义与并发安全由
 * `test-dav-locks.mjs` 用 PGlite 覆盖。协议测试关心的是状态码 / XML / If 头
 * 行为，不需要真库，这里用 Map 实现同一套契约。
 */
export type LockScope = 'exclusive' | 'shared';
export type LockDepth = '0' | 'infinity';

export interface DavLockRow {
  token: string;
  path: string;
  isDir: boolean;
  depth: LockDepth;
  scope: LockScope;
  owner: string;
  principal: number;
  realm?: string;
  createdAt: number;
  expiresAt: number;
}

const locks = new Map<string, DavLockRow>();

function pathPrefix(path: string): string {
  return path === '/' ? '/' : `${path}/`;
}

export function lockCovers(lockPath: string, depth: LockDepth, targetPath: string): boolean {
  if (lockPath === targetPath) return true;
  if (depth !== 'infinity') return false;
  return targetPath.startsWith(pathPrefix(lockPath));
}

function alive(lock: DavLockRow): boolean {
  return lock.expiresAt > Date.now();
}

export async function loadDavLocks(
  _sql: unknown,
  scope: number | string | undefined,
  _useCache = false,
): Promise<DavLockRow[]> {
  const out: DavLockRow[] = [];
  for (const lock of locks.values()) {
    if (!alive(lock)) continue;
    if (typeof scope === 'string') {
      if ((lock.realm ?? '') !== scope) continue;
    } else if (scope !== undefined && lock.principal !== scope) continue;
    out.push({ ...lock });
  }
  return out;
}

export async function readDavLock(_sql: unknown, token: string): Promise<DavLockRow | null> {
  const lock = locks.get(token);
  return lock && alive(lock) ? { ...lock } : null;
}

export async function acquireDavLock(_sql: unknown, lock: DavLockRow): Promise<boolean> {
  for (const existing of locks.values()) {
    if (!alive(existing)) continue;
    // P2-5：互斥按资源域（同一分享跨用户共享锁），不再按 principal 隔离
    if ((existing.realm ?? '') !== (lock.realm ?? '')) continue;
    const overlap =
      lockCovers(existing.path, existing.depth, lock.path) ||
      lockCovers(lock.path, lock.depth, existing.path);
    if (overlap && (existing.scope === 'exclusive' || lock.scope === 'exclusive')) return false;
  }
  locks.set(lock.token, { ...lock });
  return true;
}

export async function refreshDavLock(
  _sql: unknown,
  previous: DavLockRow,
  next: DavLockRow,
): Promise<boolean> {
  const current = locks.get(previous.token);
  if (!current || JSON.stringify(current) !== JSON.stringify(previous)) return false;
  locks.set(next.token, { ...next });
  return true;
}

export async function releaseDavLock(_sql: unknown, lock: DavLockRow): Promise<boolean> {
  const current = locks.get(lock.token);
  if (!current || JSON.stringify(current) !== JSON.stringify(lock)) return false;
  locks.delete(lock.token);
  return true;
}

export async function rebaseDavLocks(
  _sql: unknown,
  scope: number | string,
  fromPath: string,
  toPath: string,
): Promise<void> {
  const prefix = pathPrefix(fromPath);
  for (const lock of Array.from(locks.values())) {
    if (typeof scope === 'string') {
      if ((lock.realm ?? '') !== scope) continue;
    } else if (lock.principal !== scope) continue;
    if (lock.path !== fromPath && !lock.path.startsWith(prefix)) continue;
    locks.set(lock.token, { ...lock, path: `${toPath}${lock.path.slice(fromPath.length)}` });
  }
}

/** 测试用：清空。 */
export function resetDavLocks(): void {
  locks.clear();
}
