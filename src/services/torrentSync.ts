/**
 * 种子网关任务同步（cron 调用）。
 *
 * 生命周期（每一步的状态都写回 `tasks` 表，前端任务列表直接可见）：
 *
 *   queued     → 网关 swarm 下载中，每轮同步进度（percentage / total）
 *   ready      → 网关给出文件清单。**容量预检在这里**：需要字节数 >
 *                用户剩余配额 → 立刻取消网关侧下载 + 任务置错（中英双语），
 *                也就是「先看一遍，能下完才下，下不完就停」
 *   processing → 逐文件流式写入用户空间（复用 writeChunk 分片上传，
 *                配额预占 / 实体 / 审计都在既有链路上，不占 Worker 内存）
 *   completed  → 全部写完
 *
 * 单轮预算：每个 tick 最多写 TORRENT_SYNC_FILES_PER_TICK 个文件 —— Workers 的
 * cron 有 wall time 与子请求上限，翻不完的下一轮接着来；网关侧文件是持久
 * 的，中断没有任何副作用。
 */
import type { Env } from '../env';
import { getSql } from '../db';
import { loadSettings } from '../settings/provider';
import { describeError } from '../lib/errors';
import { AppContext } from './context';
import { isGatewayConfigured, newSeedrGateway, type GatewayFile, type TorrentGateway } from './torrentGateway';
import { WorkflowService } from './workflow';
import { FileSystemService } from './fs';
import { URI } from './uri';
import { AppError, CodeFeatureNotEnabled } from '../lib/errors';

/** 单轮 cron 最多写入的文件数。 */
export const TORRENT_SYNC_FILES_PER_TICK = 2;

/** cron 互斥标记（同一 isolate 内防重入，跨 isolate 由 DB 行级推进保证安全）。 */
let syncing = false;

interface TorrentTaskState {
  gateway: string;
  gateway_job: string;
  phase: 'downloading' | 'fetching';
  files_done: number;
  files: GatewayFile[];
  name?: string;
}

function formatBytes(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024).toFixed(0)} KB`;
}

function insufficientMessage(need: number, available: number): string {
  return (
    `存储空间不足：该任务需要 ${formatBytes(need)}，你的剩余空间只有 ${formatBytes(available)}，` +
    `任务已停止，不会占用你的空间。Insufficient storage: this task needs ${formatBytes(need)} ` +
    `but only ${formatBytes(available)} is available. Task aborted, nothing was written.`
  );
}

export async function syncTorrentTasks(env: Env): Promise<{ checked: number; updated: number }> {
  if (syncing) return { checked: 0, updated: 0 };
  syncing = true;
  try {
    return await syncTorrentTasksInner(env);
  } finally {
    syncing = false;
  }
}

async function syncTorrentTasksInner(env: Env): Promise<{ checked: number; updated: number }> {
  const settings = await loadSettings(env);
  if (!isGatewayConfigured(settings)) return { checked: 0, updated: 0 };

  const sql = getSql(env);
  // 只找网关任务（private_state 带 gateway_job），从节点分派的任务（node_id）
  // 由 syncNodeTasks 管，互不干扰。
  const rows = (await sql`
    SELECT id, user_tasks, private_state, public_state, status
      FROM tasks
     WHERE type = 'remote_download'
       AND status IN ('queued', 'processing')
       AND private_state LIKE '%gateway_job%'
     ORDER BY id ASC
     LIMIT 10
  `) as Array<{ id: number; user_tasks: number; private_state: string; public_state: unknown; status: string }>;

  if (rows.length === 0) return { checked: 0, updated: 0 };

  const { AppContext: Ctx } = await import('./context');
  const { HashIDCodec } = await import('../lib/hashid');
  const { JWTService } = await import('../lib/jwt');

  let updated = 0;
  for (const row of rows) {
    try {
      const base = new Ctx(
        env,
        settings,
        new HashIDCodec(settings.hashIdSalt),
        new JWTService(settings.secretKey),
      );
      // 任务属主的上下文：配额、存储策略、审计都按他的身份走。
      const owner = await base.users.byIdWithGroup(row.user_tasks);
      if (!owner || owner.status !== 'active') {
        await base.tasks.updateStatus(row.id, 'error', {
          error: 'Task owner no longer exists or is banned',
        });
        updated += 1;
        continue;
      }
      const ctx = base.withUser(owner);

      let state: TorrentTaskState;
      try {
        state = JSON.parse(row.private_state) as TorrentTaskState;
      } catch {
        continue;
      }
      if (!state?.gateway_job || !state.phase) continue;

      const gateway: TorrentGateway = newSeedrGateway(
        settings.get('torrent_gateway_username', '').trim(),
        settings.get('torrent_gateway_password', '').trim(),
      );

      const changed = await advanceTorrentTask(ctx, gateway, row.id, state);
      let touched = changed;
      if (state.phase === 'fetching') {
        const latest = await base.tasks.byId(row.id);
        touched =
          (await fetchReadyFiles(
            ctx,
            gateway,
            row.id,
            state,
            (latest?.public_state ?? {}) as Record<string, unknown>,
          )) || touched;
      }
      updated += Number(touched);
    } catch (e) {
      // 单个任务失败不影响其它任务；下一轮重试
      console.error(`torrent task sync failed for task ${row?.id}:`, describeError(e));
    }
  }
  return { checked: rows.length, updated };
}

function publicStateWithProgress(
  base: Record<string, unknown>,
  progress: { percent?: number; downloaded?: number; total?: number },
  extra?: Record<string, unknown>,
): Record<string, unknown> {
  const summary = (base.summary as Record<string, unknown> | undefined) ?? {};
  return {
    ...base,
    summary: {
      ...summary,
      props: (summary.props as Record<string, unknown> | undefined) ?? {},
      progress: { ...((summary.progress as Record<string, unknown>) ?? {}), ...progress },
      ...(extra ?? {}),
    },
  };
}

async function failTask(
  ctx: AppContext,
  gateway: TorrentGateway,
  taskId: number,
  state: TorrentTaskState,
  message: string,
): Promise<void> {
  // 网关侧的数据一并删掉：既然不写了，就别占用户在网关的配额
  await gateway.cancel(state.gateway_job).catch(() => undefined);
  const task = await ctx.tasks.byId(taskId);
  const summary = (task?.public_state as Record<string, unknown> | undefined)?.summary;
  await ctx.tasks.updateStatus(taskId, 'error', {
    summary,
    error: message,
    error_history: [message],
  });
}

async function advanceTorrentTask(
  ctx: AppContext,
  gateway: TorrentGateway,
  taskId: number,
  state: TorrentTaskState,
): Promise<boolean> {
  const task = await ctx.tasks.byId(taskId);
  if (!task) return false;
  const basePublic = (task.public_state ?? {}) as Record<string, unknown>;

  const st = await gateway.status(state.gateway_job, { name: state.name });
  if (st.state === 'error') {
    await failTask(ctx, gateway, taskId, state, st.error ?? 'Torrent gateway reported an error');
    return true;
  }

  if (st.state === 'downloading' || st.state === 'pending') {
    if (st.name) state.name = st.name;
    // 容量预检（趁元数据拿到就查，别等下完了才发现装不下）
    const total = st.total ?? 0;
    if (total > 0) {
      const max = ctx.maxStorage;
      const remaining = max === null ? Number.POSITIVE_INFINITY : max - ctx.usedStorage;
      if (remaining < total) {
        await failTask(ctx, gateway, taskId, state, insufficientMessage(total, Math.max(0, remaining)));
        return true;
      }
    }
    await ctx.tasks.updateState(
      taskId,
      'queued',
      publicStateWithProgress(basePublic, {
        percent: st.progress,
        total: st.total,
        downloaded: st.total !== undefined && st.progress !== undefined
          ? Math.round((st.total * st.progress) / 100)
          : undefined,
      }),
      JSON.stringify(state),
    );
    return true;
  }

  // ready：拿到文件清单 → 容量预检 → 进入 fetching
  const files = st.files ?? [];
  if (files.length === 0) return false;

  const total = files.reduce((sum, f) => sum + (f.size || 0), 0);
  const max = ctx.maxStorage;
  const remaining = max === null ? Number.POSITIVE_INFINITY : max - ctx.usedStorage;
  if (remaining < total) {
    await failTask(ctx, gateway, taskId, state, insufficientMessage(total, Math.max(0, remaining)));
    return true;
  }

  state.files = files;
  state.phase = 'fetching';
  state.files_done = 0;
  await ctx.tasks.updateState(
    taskId,
    'processing',
    publicStateWithProgress(basePublic, { percent: 0, total, downloaded: 0 }, { name: st.name }),
    JSON.stringify(state),
  );
  return true;
}

/** 供路由层取消用：把网关侧的下载一并停掉。 */
export async function cancelTorrentTask(ctx: AppContext, privateState: string): Promise<void> {
  let state: TorrentTaskState;
  try {
    state = JSON.parse(privateState) as TorrentTaskState;
  } catch {
    return;
  }
  if (!state?.gateway_job) return;
  const gateway = newSeedrGateway(
    ctx.settings.get('torrent_gateway_username', '').trim(),
    ctx.settings.get('torrent_gateway_password', '').trim(),
  );
  await gateway.cancel(state.gateway_job).catch(() => undefined);
}

/** 推进 fetching 阶段：每轮写 TORRENT_SYNC_FILES_PER_TICK 个文件。 */
async function fetchReadyFiles(
  ctx: AppContext,
  gateway: TorrentGateway,
  taskId: number,
  state: TorrentTaskState,
  basePublic: Record<string, unknown>,
): Promise<boolean> {
  const dst = URI.parse(((basePublic.summary as { props?: { dst?: string } } | undefined)?.props?.dst) ?? '');
  const files = state.files ?? [];
  let written = 0;

  while (state.files_done < files.length && written < TORRENT_SYNC_FILES_PER_TICK) {
    const file = files[state.files_done]!;
    const maxFileSize = ctx.settings.getInt('torrent_gateway_max_file_size', 524288000);
    if (file.size > maxFileSize) {
      await failTask(
        ctx,
        gateway,
        taskId,
        state,
        `文件 ${file.name}（${formatBytes(file.size)}）超过单文件上限 ${formatBytes(maxFileSize)}，任务已停止。` +
          ` File ${file.name} exceeds the ${formatBytes(maxFileSize)} per-file limit, task aborted.`,
      );
      return true;
    }

    const res = await gateway.fetchFile(file.fileId);
    if (!res.ok || !res.body) {
      throw new AppError(
        CodeFeatureNotEnabled,
        `Failed to fetch ${file.name} from gateway: HTTP ${res.status}`,
      );
    }

    const target = dst.child(file.name).toString();
    // 分片流式写入：Worker 内存里最多同时一个分片，不整包载入
    await new WorkflowService(ctx, new FileSystemService(ctx)).writeToUri(
      target,
      file.size || 0,
      res.body as ReadableStream<Uint8Array>,
    );
    state.files_done += 1;
    written += 1;

    const doneBytes = files
      .slice(0, state.files_done)
      .reduce((sum, f) => sum + (f.size || 0), 0);
    const total = files.reduce((sum, f) => sum + (f.size || 0), 0);
    const finished = state.files_done >= files.length;

    await ctx.tasks.updateState(
      taskId,
      finished ? 'completed' : 'processing',
      publicStateWithProgress(basePublic, {
        percent: total > 0 ? Math.round((doneBytes / total) * 100) : undefined,
        downloaded: doneBytes,
        total,
      }, finished ? { files_total: files.length } : undefined),
      JSON.stringify(state),
    );
  }
  return written > 0;
}
