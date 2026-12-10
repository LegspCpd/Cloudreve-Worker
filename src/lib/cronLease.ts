/**
 * 跨 isolate 的 cron 互斥（数据库租约）。
 *
 * 为什么不能用 KV：KV 没有 CAS，`get` 再 `put` 之间是窗口；EdgeOne 部署靠
 * 公开的 `POST /cron/tick` 触发，并发请求会同时通过检查，各跑一轮清理/同步/
 * 备份。isolate 内的 `cronRunning` 标志只能挡住同一个 isolate。
 *
 * 为什么用数据库：它是这套部署里唯一有原子条件写的存储。一条
 * `INSERT ... ON CONFLICT DO UPDATE ... WHERE expires_at < now()` 由行锁串行化，
 * 抢到的 holder 才执行，抢不到直接跳过本轮。
 *
 * 租约带过期时间，所以进程被切断也不会永久锁死：下一轮过期即可接手。
 */
import type { Env } from '../env';
import { getSql } from '../db';

/** 租约长度。必须大于一轮 cron 的最长耗时（备份 + 清理通常数秒）。 */
const LEASE_SEC = 300;

/**
 * 尝试抢租约。
 *
 * @returns 抢到时返回 `release` 函数（执行完必须调用，把租约置为过期，
 *          让下一轮能立刻接手）；没抢到返回 `null`。
 */
export async function acquireCronLease(
  env: Env,
  name: string,
): Promise<{ release: () => Promise<void> } | null> {
  const holder = crypto.randomUUID();
  const sql = getSql(env);
  const rows = (await sql(
    `INSERT INTO cron_leases (name, holder, expires_at)
     VALUES ($1, $2, now() + make_interval(secs => $3))
     ON CONFLICT (name) DO UPDATE
       SET holder = EXCLUDED.holder,
           expires_at = EXCLUDED.expires_at,
           updated_at = now()
       WHERE cron_leases.expires_at < now()
     RETURNING holder`,
    [name, holder, LEASE_SEC],
  )) as Array<{ holder: string }>;

  // 没抢到：ON CONFLICT 的 WHERE 拦住了更新，RETURNING 无行
  if (!rows[0] || rows[0].holder !== holder) return null;

  return {
    release: async () => {
      await sql(
        `UPDATE cron_leases SET expires_at = now(), updated_at = now()
          WHERE name = $1 AND holder = $2`,
        [name, holder],
      ).catch(() => undefined);
    },
  };
}
