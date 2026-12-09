/**
 * 种子下载页（`/qbittorrent`）与配套 API。
 *
 * ## 这是什么
 *
 * 网盘内置的磁力/种子下载入口。两条路都能到同一个引擎：
 *   - 网盘里右键「离线下载」提交磁力（走 workflow/download，任务在官方任务
 *     列表里）；
 *   - 本页（`域名/qbittorrent`）——Cloudreve 风格的独立管理页，提交、看进度、
 *     取消，数据与网盘任务**完全同源**（同一张 tasks 表、同一个网关、同样的
 *     配额预检与落盘逻辑）。
 *
 * 引擎是「种子网关」（见 services/torrentGateway.ts）：Workers 没有 socket，
 * BT 的 peer 协议在运行时层面不可达；网关替我们加入 swarm，完成后给 HTTP
 * 直链，Worker 再分片流式写进**当前登录用户的空间**（占他的配额，容量不够
 * 在开始下载前就会被拦下并明确提示）。
 *
 * 页面登录态与网盘共用（同一套 session cookie），无独立账号体系。
 */
import { Hono } from 'hono';
import type { AppBindings } from '../middleware/app';
import { ctxOf } from '../middleware/app';
import { fail, ok } from '../lib/response';
import { AppError, CodeNotFound, Err } from '../lib/errors';
import { WorkflowService } from '../services/workflow';
import { FileSystemService } from '../services/fs';
import { isGatewayConfigured } from '../services/torrentGateway';
import { qbtPageHtml } from '../services/qbtPage';

export const qbtRoutes = new Hono<AppBindings>();

/** 全部端点都要登录；未登录的页面请求直接回登录提示页。 */
qbtRoutes.use('*', async (c, next) => {
  if (!ctxOf(c).user) {
    if (c.req.path === '/qbittorrent' || c.req.method === 'GET') {
      return c.html(qbtPageHtml({ authenticated: false }), 401);
    }
    return fail(c, Err.loginRequired());
  }
  await next();
});

/** 页面本体（登录后才看得到内容；未登录由上面的中间件拦下）。 */
export function registerQbtPage(app: import('hono').Hono<AppBindings>): void {
  app.get('/qbittorrent', (c) => {
    const ctx = ctxOf(c);
    return c.html(qbtPageHtml({ authenticated: Boolean(ctx.user) }));
  });
}

/** 网关状态：是否已配置 + 网关账号剩余空间。 */
qbtRoutes.get('/status', async (c) => {
  const ctx = ctxOf(c);
  const configured = isGatewayConfigured(ctx.settings);
  const out: Record<string, unknown> = {
    configured,
    provider: ctx.settings.get('torrent_gateway_provider', 'seedr'),
    max_file_size: ctx.settings.getInt('torrent_gateway_max_file_size', 524288000),
  };
  if (configured) {
    try {
      const { newSeedrGateway } = await import('../services/torrentGateway');
      const gw = newSeedrGateway(
        ctx.settings.get('torrent_gateway_username', '').trim(),
        ctx.settings.get('torrent_gateway_password', '').trim(),
      );
      out.account = gw.account ? await gw.account() : null;
    } catch (e) {
      out.account_error = e instanceof Error ? e.message : String(e);
    }
  }
  return ok(c, out);
});

/** 提交下载：URL 支持多行（与官方离线下载弹窗一致）。 */
qbtRoutes.post('/add', async (c) => {
  const ctx = ctxOf(c);
  const body = (await c.req.json().catch(() => ({}))) as { url?: string; dst?: string };
  const urls = (body.url ?? '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (urls.length === 0) return fail(c, Err.param('url is required'));
  if (!body.dst) return fail(c, Err.param('dst is required'));

  const service = new WorkflowService(ctx, new FileSystemService(ctx));
  const created: unknown[] = [];
  const errors: string[] = [];
  for (const url of urls) {
    try {
      const task = await service.createRemoteDownload({ url, dst: body.dst });
      created.push({
        id: ctx.codec.encodeTaskID(task.id),
        status: task.status,
        url,
      });
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e));
    }
  }
  if (created.length === 0 && errors.length > 0) {
    return fail(c, new AppError(400, errors[0]!));
  }
  return ok(c, { tasks: created, errors });
});

/** 当前用户的种子/下载任务（最近 50 条，带进度）。 */
qbtRoutes.get('/tasks', async (c) => {
  const ctx = ctxOf(c);
  const uid = ctx.requireUser().id;
  const rows = (await ctx.sql`
    SELECT id, status, type, public_state, created_at, updated_at
      FROM tasks
     WHERE user_tasks = ${uid}
       AND type = 'remote_download'
       AND deleted_at IS NULL
     ORDER BY id DESC
     LIMIT 50
  `) as Array<{
    id: number;
    status: string;
    type: string;
    public_state: { summary?: { props?: Record<string, unknown>; progress?: Record<string, unknown> } } | null;
    created_at: Date;
    updated_at: Date;
  }>;

  return ok(
    c,
    rows.map((r) => {
      const summary = r.public_state?.summary ?? {};
      const props = (summary.props ?? {}) as Record<string, unknown>;
      const progress = (summary.progress ?? {}) as Record<string, unknown>;
      const src = String(props.src ?? '');
      return {
        id: ctx.codec.encodeTaskID(r.id),
        status: r.status,
        name: String(props.name ?? (src.startsWith('magnet:') ? src.slice(0, 60) : src)),
        magnet: src.startsWith('magnet:'),
        dst: String(props.dst ?? ''),
        error: (r.public_state as { error?: string } | null)?.error,
        progress: {
          percent: typeof progress.percent === 'number' ? progress.percent : undefined,
          downloaded: typeof progress.downloaded === 'number' ? progress.downloaded : undefined,
          total: typeof progress.total === 'number' ? progress.total : undefined,
        },
        files_total: props.files_total,
        created_at: new Date(r.created_at).toISOString(),
        updated_at: new Date(r.updated_at).toISOString(),
      };
    }),
  );
});

/** 取消任务（网关侧的下载一并停掉）。 */
qbtRoutes.post('/tasks/:id/cancel', async (c) => {
  const ctx = ctxOf(c);
  const id = ctx.codec.decodeTaskID(c.req.param('id') ?? '');
  if (id === null) return fail(c, new AppError(CodeNotFound, 'Task not found'));
  const task = await ctx.tasks.byId(id);
  if (!task || task.user_tasks !== ctx.requireUser().id) {
    return fail(c, new AppError(CodeNotFound, 'Task not found'));
  }
  if (task.status === 'queued' || task.status === 'processing') {
    await ctx.tasks.updateStatus(id, 'canceled');
    if (task.private_state?.includes('gateway_job')) {
      const { cancelTorrentTask } = await import('../services/torrentSync');
      c.executionCtx.waitUntil(cancelTorrentTask(ctx, task.private_state).catch(() => undefined));
    }
  }
  return ok(c);
});
