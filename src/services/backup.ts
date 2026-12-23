/**
 * 每日数据库快照 → R2。
 *
 * 为什么放在 Worker 里而不是 GitHub Actions：CI 那条路径依赖仓库 Secret 里的
 * 连接串，而生产库的连接串只在 Cloudflare 面板的运行时变量里（CI 里那个
 * DATABASE_URL 指向的是另一个库）。改由 Worker 自己按 Cron 做，不依赖任何
 * 外部凭据，也不会因为有人在 Actions 里配错连接串而备份到错的库。
 *
 * ## 备份什么
 *
 * 配置与账号类表（见 `BACKUP_TABLES`）。**不含** files / entities /
 * file_entities：那是文件索引，行数随文件量线性增长，一次导出会把 Worker 的
 * 内存和 CPU 打满。这些表的恢复手段是「重新扫描存储」（对象还在，索引能重建），
 * 而账号、用户组、存储策略、OAuth 客户端这些是真丢了就回不来的。
 *
 * 每张表最多导 `MAX_ROWS_PER_TABLE` 行，超了就在快照里标 truncated。宁可
 * 拿到一份「部分但真实」的快照，也不要因为某张表太大导致整次备份失败。
 *
 * ## 非强制
 *
 * R2 没绑定、KV 标记读不到、某张表不存在 —— 一律跳过并记日志，不抛错。
 * 定时任务里任何一次抛错都可能让后续任务不执行，备份失败的代价必须小于
 * 其它业务任务。
 */
import type { Env } from '../env';
import { getSql } from '../db';
import { kvFor } from '../lib/kvRouter';
import { describeError } from '../lib/errors';
import { encryptBackup } from '../lib/backupCrypto';

/** 备份的表：配置与账号。顺序无关，但保持稳定便于对比两次快照。 */
const BACKUP_TABLES = [
  'settings',
  'groups',
  'group_storage_policies',
  'storage_policies',
  'users',
  'passkeys',
  'oauth_clients',
  'oauth_grants',
  'user_oidc_bindings',
  'user_social_bindings',
  'nodes',
  'site_state',
];

const MAX_ROWS_PER_TABLE = 20000;
const KEEP_DAYS = 7;
const LAST_RUN_KEY = 'backup:last';

/** 备份时段（UTC 小时）。默认 18 = 北京凌晨 2 点。 */
function backupHour(env: Env): number {
  const raw = Number(env.BACKUP_HOUR);
  return Number.isInteger(raw) && raw >= 0 && raw <= 23 ? raw : 18;
}

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

async function gzipJson(value: unknown): Promise<ArrayBuffer> {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
}

/**
 * 每小时 Cron 都会调到这里；只有到了备份时段、且今天还没备份过，才真正执行。
 */
export async function runDailyBackup(env: Env): Promise<void> {
  // 没配独立备份密钥就不写快照：宁可跳过，也不能把 settings 里的邮件密码、
  // 支付密钥、OAuth client secret 以 gzip 明文放进 R2。
  const backupSecret = env.BACKUP_ENCRYPTION_KEY?.trim();
  if (!backupSecret) {
    console.error('backup: skipped - BACKUP_ENCRYPTION_KEY is not configured (refusing plaintext snapshot)');
    return;
  }
  // 目标桶：优先独立 BACKUP_R2；只能落到主 R2 时，若主桶配了公开直读域名
  // （R2_PUBLIC_BASE）就拒绝写 —— 快照会按日期路径被直接下载（S16）。
  const bucket = env.BACKUP_R2 ?? env.R2;
  if (!bucket) {
    // 没绑 R2 就没有可写的目标。不是错误 —— R2 本来就是可选绑定。
    return;
  }
  if (!env.BACKUP_R2 && env.R2_PUBLIC_BASE?.trim()) {
    console.error(
      'backup: skipped - R2_PUBLIC_BASE is set and no dedicated BACKUP_R2 bucket is bound ' +
        '(snapshots must not land in a publicly readable bucket)',
    );
    return;
  }
  if (new Date().getUTCHours() !== backupHour(env)) return;

  const day = todayUtc();
  let flagKv: KVNamespace | null = null;
  try {
    flagKv = kvFor(env, 'flag');
    if ((await flagKv.get(LAST_RUN_KEY)) === day) return;
  } catch {
    // KV 读不出来也不挡备份：宁可多备份一次，也不要因为标记读不到就不备份。
  }

  const sql = getSql(env);
  const startedAt = Date.now();
  const tables: Record<string, { rows: number; truncated: boolean; data: unknown[] }> = {};
  const errors: string[] = [];

  for (const table of BACKUP_TABLES) {
    try {
      // 表名来自上方常量白名单，不来自请求；行数走参数占位。
      const rows = (await sql(`SELECT * FROM ${table} LIMIT $1`, [MAX_ROWS_PER_TABLE])) as unknown[]; // static-audit:allow - BACKUP_TABLES whitelist
      const list = Array.isArray(rows) ? rows : [];
      tables[table] = {
        rows: list.length,
        truncated: list.length >= MAX_ROWS_PER_TABLE,
        data: list,
      };
    } catch (e) {
      // 表不存在（版本差异、未迁移到的域库）就记一笔继续，不影响其它表。
      // describeError 会把整个堆栈带进来，快照里只留第一行，否则体积白涨。
      errors.push(`${table}: ${describeError(e).split('\n')[0]}`);
    }
  }

  const snapshot = {
    takenAt: new Date().toISOString(),
    format: 1,
    maxRowsPerTable: MAX_ROWS_PER_TABLE,
    excluded: ['files', 'entities', 'file_entities', 'audit_logs', 'rate_limits'],
    tables,
    errors,
  };

  try {
    const gzipped = await gzipJson(snapshot);
    const body = await encryptBackup(gzipped, backupSecret, day);
    const key = `backups/${day}/snapshot.cbe1`;
    await bucket.put(key, body, {
      httpMetadata: { contentType: 'application/octet-stream' },
      customMetadata: {
        takenAt: snapshot.takenAt,
        tables: String(Object.keys(tables).length),
        bytes: String(body.byteLength),
        format: 'cbe1-aes256gcm',
      },
    });
    console.log(
      `backup: wrote ${key} (${(body.byteLength / 1024).toFixed(1)} KiB, ` +
        `${Object.keys(tables).length} tables, ${Date.now() - startedAt}ms)` +
        (errors.length ? `, skipped=${errors.join(';')}` : '') + ' (encrypted)',
    );
    if (errors.length) {
      console.error('backup: table errors (snapshot incomplete): ' + errors.join('; '));
    }
    const truncated = Object.entries(tables).filter(([, v]) => v.truncated).map(([k]) => k);
    if (truncated.length) {
      console.error('backup: truncated tables in snapshot: ' + truncated.join(', '));
    }
    if (flagKv) {
      // 标记失败只是可能重复备份一次，不该让整次备份算失败。
      await flagKv.put(LAST_RUN_KEY, day).catch(() => undefined);
    }
  } catch (e) {
    console.error('backup: write failed', describeError(e));
    return;
  }

  // 只保留最近 KEEP_DAYS 份。列不出/删不掉都不影响已完成的这次备份。
  try {
    const listed = await bucket.list({ prefix: 'backups/' });
    const days = new Set(
      (listed.objects ?? [])
        .map((o) => /^backups\/(\d{4}-\d{2}-\d{2})\//.exec(o.key)?.[1])
        .filter((d): d is string => !!d),
    );
    const stale = [...days].sort().slice(0, Math.max(0, days.size - KEEP_DAYS));
    for (const old of stale) {
      const prefix = `backups/${old}/`;
      const oldList = await bucket.list({ prefix });
      for (const o of oldList.objects ?? []) await bucket.delete(o.key);
    }
    if (stale.length) console.log(`backup: pruned ${stale.length} snapshot(s) older than ${KEEP_DAYS} days`);
  } catch (e) {
    console.error('backup: prune failed', describeError(e));
  }
}
