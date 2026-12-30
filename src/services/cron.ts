/**
 * 定时任务主体。CF 的 `scheduled`（wrangler.toml crons）与 EdgeOne 的
 * HTTP cron 端点（`POST /api/v4/site/cron/tick`，见 routes/site.ts）共用。
 *
 * 做三件事，任何一件失败都不影响后面的：
 *   1. 缓存刷新：站点设置等缓存回源重写，防止「某条写路径漏了失效」长期陈旧。
 *   2. 回收站到期清理（原版队列任务 trash_collector）。
 *   3. 过期限速计数清理 + 从节点任务状态同步。
 *
 * ⚠️ 刻意不做「清空 KV」：逐键删会烧光免费档 50 subrequests 预算；
 * 「清空再重填」在构建期由 scripts/kv-purge-refill.mjs 完成。这里只负责刷新。
 */
import type { Env } from '../env';
import { AppContext } from './context';
import { kvFor } from '../lib/kvRouter';
import { getSql } from '../db';
import { loadSettings } from '../settings/provider';
import { HashIDCodec } from '../lib/hashid';
import { JWTService } from '../lib/jwt';
import { describeError } from '../lib/errors';

/** cron 心跳键（GET /site/cron-status 读取，无敏感字段）。 */
export const CRON_STATUS_KEY = 'cron:last_run:v1';
import { warmAllCaches } from './cacheWarmer';
import { applyDomainDownFromKv } from '../db/shard';
import { ensureDomainShards } from '../db/domainBootstrap';
import { warmPolicyCache } from './policyCache';
import { FileSystemService } from './fs';
import { syncNodeTasks } from './nodeTasks';
import { runDailyBackup } from './backup';
import { BOOTSTRAP_FLAG } from '../db/provision';
import { acquireCronLease } from '../lib/cronLease';
import { staleDavPlaceholders } from '../lib/davLocks';

/** EdgeOne HTTP cron 的节流窗口：这个端点是公开的，别让它被当 DoS 放大器。 */
export const CRON_TICK_THROTTLE_MS = 10 * 60 * 1000;

/**
 * 同一 isolate 内防止定时任务重入（对齐上游 `wrapNonOverlapping`）。
 *
 * CF 的 scheduled 与 EO 的 HTTP tick 可能在同一时刻各触发一次；两轮清理同时
 * 跑同一批回收站文件时，虽然删除本身幂等（release 带 reference_count > 0），
 * 但会把子请求预算翻倍、并让缓存预热互相覆盖。跨 isolate 做不到真正的互斥
 * （KV 没有 set-if-absent），这里至少挡住进程内重入。
 */
let cronRunning = false;

export async function runCronTasks(env: Env): Promise<void> {
  if (cronRunning) {
    console.warn('cron: previous run still active in this isolate, skipping overlapping tick');
    return;
  }
  cronRunning = true;
  let lease: { release: () => Promise<void> } | null = null;
  try {
    // 跨 isolate 互斥：isolate 内的标志管不到别的 isolate，EdgeOne 的
    // /cron/tick 又是公开端点，必须靠数据库租约。抢不到说明别人正在跑。
    lease = await acquireCronLease(env, 'cron:tick').catch((e) => {
      // 租约表不可用 = 无法证明「只有我在跑」。这里必须 fail-closed：
      // CF 与 EdgeOne 各有一套 isolate，EdgeOne 的 /cron/tick 还是公开端点，
      // 放开就会并行跑回收站清理、节点同步和备份。定时任务本身幂等，
      // 跳过一轮没有任何副作用，下一轮（或租约恢复后）接着跑。
      console.warn('cron: lease acquire failed, skipping this tick (fail-closed)', describeError(e));
      return null;
    });
    if (lease === null) {
      console.log('cron: another run holds the lease, skipping overlap');
      return;
    }
    await runCronTasksInner(env);
  } finally {
    cronRunning = false;
    if (lease) await lease.release().catch(() => undefined);
  }
}

async function runCronTasksInner(env: Env): Promise<void> {
  // 自举没完成（刚部署、还没人访问过）时 settings 表可能还不存在，
  // 定时任务直接跳过 —— 第一次网页请求会完成自举。
  try {
    if (!(await kvFor(env, 'flag').get(BOOTSTRAP_FLAG))) {
      console.log('cron: skipped (bootstrap not finished yet)');
      return;
    }
  } catch {
    // KV 都不可用就没什么可刷新的，等下一轮
    return;
  }

  // 1. 缓存刷新。独立 try —— 刷新失败不能影响下面的回收站清理。
  try {
    const warmed = await warmAllCaches(env);
    const failed = warmed.filter((w) => !w.ok).map((w) => w.id);
    console.log(
      failed.length === 0
        ? `cron: cache refreshed (${warmed.length} entries)`
        : `cron: cache refresh partial, failed=[${failed.join(',')}]`,
    );
  } catch (e) {
    console.error('cron: cache refresh failed', describeError(e));
  }

  // 1.5 分域自举兜底（幂等，自举时域库恰好不可用的话这里补上）
  //     + 策略行预热进 L1/KV（读极多的热数据，空闲后首个请求直接命中缓存）。
  try {
    await applyDomainDownFromKv(env);
    await ensureDomainShards(env);
  } catch (e) {
    console.error('cron: domain shard bootstrap failed', describeError(e));
  }
  try {
    const n = await warmPolicyCache(env);
    console.log(`cron: policy cache warmed (${n} rows)`);
  } catch (e) {
    console.error('cron: policy cache warm failed', describeError(e));
  }

  // 2. 回收站到期清理。
  let cronCtx: AppContext | null = null;
  try {
    const settings = await loadSettings(env);
    cronCtx = new AppContext(
      env,
      settings,
      new HashIDCodec(settings.hashIdSalt),
      new JWTService(settings.secretKey),
    );
    const removed = await new FileSystemService(cronCtx).purgeExpiredTrash();
    if (removed > 0) {
      console.log(`trash collector: purged ${removed} expired item(s)`);
    }
  } catch (e) {
    // 定时任务不该因为一次失败就中断后续调度；这里只记日志，不向上抛。
    // 部分错误对象（跨序列化边界）会丢 message，把全部字段 dump 出来
    // 才能在日志里看到真实原因，而不是只剩一行堆栈帧。
    console.error('trash collector failed', describeError(e));
  }

  // 3. 清掉过期的限速计数（窗口外的行已经没用，留着只会越长越大）。
  try {
    const sql = getSql(env);
    await sql('DELETE FROM rate_limits WHERE window_start < EXTRACT(EPOCH FROM now())::bigint - 3600');
  } catch (e) {
    console.error('rate limit cleanup failed', describeError(e));
  }

  // 3a. 过期 refresh 已用标记 / 上传分片进度（S27/S14）。
  //     上传会话 KV 过期后，分片行也要清；保留 2 天宽限（会话最长 24h）。
  try {
    const sql = getSql(env);
    await sql('DELETE FROM used_refresh_tokens WHERE expires_at < now()');
    await sql(`DELETE FROM upload_session_chunks WHERE created_at < now() - interval '2 days'`);
  } catch (e) {
    console.error('refresh/upload session state cleanup failed', describeError(e));
  }

  // 3b. 清掉 key_values 里所有过期键（WebDAV 锁 / 验证码 / OAuth code /
  //     一次性会话 / 过期 auth epoch / 短命上传会话等）。CF 的 KV 绑定会
  //     自动让过期键消失，但 EdgeOne / Vercel 没有 KV 绑定，兜底落在
  //     Postgres 的 key_values 表 —— 过期行不删只增不减（原来只清了
  //     dav_lock，其余键会一直堆着）。
  try {
    const sql = getSql(env);
    await sql('DELETE FROM key_values WHERE expire_at IS NOT NULL AND expire_at <= now()');
  } catch (e) {
    console.error('key_values expired cleanup failed', describeError(e));
  }

  // 3c. P2-4：LOCK 无人认领的空占位文件（异常退出的 Office/Explorer 留下的）。
  //     只清 1 小时前、仍 0 字节且没有内容实体的 _davPlaceholder 文件；
  //     PUT 写过内容后 primary_entity 非空，不会被误删。
  try {
    const sql = getSql(env);
    const ids = await staleDavPlaceholders(sql);
    if (ids.length > 0 && cronCtx) {
      const removed = await new FileSystemService(cronCtx).cleanupDavPlaceholders(ids, true);
      if (removed) console.log(`dav placeholder cleanup: removed ${removed} empty lock placeholder(s)`);
    }
  } catch (e) {
    console.error('dav placeholder cleanup failed', describeError(e));
  }

  // 4. 从节点任务状态同步。没有从节点的部署这一步是零查询（LIKE 匹配为空）。
  try {
    const synced = await syncNodeTasks(env);
    if (synced.checked > 0) {
      console.log(`node task sync: checked=${synced.checked} updated=${synced.updated}`);
    }
  } catch (e) {
    console.error('node task sync failed', describeError(e));
  }

  // 5. 孤儿实体回收（上游 cron_entity_collect）：release → hardDelete 中途
  //    崩掉的残留行。24h 宽限期 + 上限 200，单轮查询规模可控。
  try {
    if (!cronCtx) throw new Error('app context unavailable');
    const collected = await new FileSystemService(cronCtx).collectStaleEntities(200);
    if (collected > 0) {
      console.log(`entity collect: removed ${collected} stale entity row(s)`);
    }
  } catch (e) {
    console.error('entity collect failed', describeError(e));
  }

  // 6. 每日数据库快照 → R2（配置与账号表）。没绑 R2 就整体跳过；
  //    不在备份时段内也直接 return，所以每小时都调到这里是零成本的。
  //    失败只记日志：备份是安全网，不能让它挡住别的定时任务。
  try {
    await runDailyBackup(env);
  } catch (e) {
    console.error('daily backup failed', describeError(e));
  }

  try {
    const { retryPaymentFulfillments } = await import('./paymentRetry');
    const retried = await retryPaymentFulfillments(env);
    if (retried.done > 0) console.log(`payment fulfillment retried: ${retried.done}`);
    if (retried.remaining > 0) {
      console.warn(`payment fulfillment: ${retried.remaining} order(s) still stuck after retry`);
    }
  } catch (e) {
    console.error('payment fulfillment retry failed', describeError(e));
  }

  // cron 心跳（审计清单 #47）：部署后「Cron Trigger 到底有没有生效」靠
  // 这里回答 —— GET /site/cron-status 读这把键。KV 写失败只影响可见性，
  // 不影响任务本身。
  try {
    await kvFor(env, 'site').put(
      CRON_STATUS_KEY,
      JSON.stringify({ at: new Date().toISOString(), task: 'cron:tick' }),
      { expirationTtl: 7 * 24 * 3600 },
    );
  } catch (e) {
    console.error('cron status write failed', describeError(e));
  }
}
