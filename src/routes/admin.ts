/**
 * 管理后台路由。对应 Cloudreve v4 `routers/router.go` 的 admin 分组
 * （`router.go:872-1238`）。
 *
 * 本文件负责：概览、设置、用户组、存储策略（含 OneDrive OAuth）、测试发信。
 * 内容类端点（用户 / 文件 / 实体 / 分享 / 任务 / 节点 / OAuth 应用）在
 * `admin-content.ts`，通过 `adminRoutes.route('/', adminContentRoutes)` 挂进来，
 * 共用下面这条管理员中间件。
 *
 * 已实现：
 *   GET    /api/v4/admin/summary                    概览统计
 *   POST   /api/v4/admin/settings                   读取设置
 *   PATCH  /api/v4/admin/settings                   修改设置
 *   POST   /api/v4/admin/group                      用户组列表
 *   GET    /api/v4/admin/group/:id                  单个用户组
 *   PUT    /api/v4/admin/group                      新建用户组
 *   PUT    /api/v4/admin/group/:id                  更新用户组
 *   DELETE /api/v4/admin/group/:id                  删除用户组
 *   POST   /api/v4/admin/policy                     存储策略列表
 *   GET    /api/v4/admin/policy/:id                 存储策略详情
 *   PUT    /api/v4/admin/policy                     新建策略
 *   PUT    /api/v4/admin/policy/:id                 更新策略
 *   DELETE /api/v4/admin/policy/:id                 删除策略
 *   POST   /api/v4/admin/policy/cors                一键建 CORS
 *   POST   /api/v4/admin/policy/oauth/signin        OneDrive 授权链接
 *   GET    /api/v4/admin/policy/oauth/redirect      OAuth 回调地址
 *   GET    /api/v4/admin/policy/oauth/status/:id    授权凭证状态
 *   POST   /api/v4/admin/policy/oauth/callback      处理 OAuth 回调
 *   GET    /api/v4/admin/policy/oauth/root/:id      SharePoint 站点根
 *   POST   /api/v4/admin/tool/mail                  测试发信
 *   DELETE /api/v4/admin/tool/entityUrlCache        清理直链缓存（边缘版无缓存，空操作）
 *
 * 仍未实现（返回「未启用」40019）：缩略图生成器测试（Worker 无法执行本机
 * 可执行文件）；WOPI 探测已实现（/tool/wopi）。
 * 集群节点相关操作同样返回 40019 —— 边缘版是单体 Worker，没有节点可管。
 *
 * 付费/订单/兑换码相关的一切在原版社区版里就不存在，边缘版同样没有。
 */
import { Hono } from 'hono';
import { safeFetch } from '../lib/ssrf';
import { maskPolicySecrets } from '../lib/settingValues';
import type { Context } from 'hono';
import type { AppBindings } from '../middleware/app';
import { ctxOf } from '../middleware/app';
import { permissionsOf } from '../services/context';
import { fail, ok } from '../lib/response';
import { kvFor } from '../lib/kvRouter';
import { UserService } from '../services/user';
import { MailService } from '../services/mail';
import { ShareService } from '../services/share';
import { SearchService } from '../services/search';
import { FileSystemService } from '../services/fs';
import { type ShareReportStatus } from '../db/shareReport';
import { BooleanSet, GroupPermission, PolicyType } from '../lib/boolset';
import {
  AppError,
  CodeFeatureNotEnabled,
  CodeInternalSetting,
  CodeInvalidSign,
  describeError,
  Err,
} from '../lib/errors';
import { invalidateSettings } from '../settings/provider';
import { AuditRepo } from '../db/audit';
import { logAudit } from '../services/audit';
import { SUPPORTED_POLICY_TYPES, getStorageDriver, isNodeBoundPolicyType, isPolicyTypeSupported, isSelectablePolicyType } from '../storage';
import { loadNodeById } from '../db/nodes';
import { validateLoadBalanceSettings } from '../storage/loadBalance';
import { BACKEND_VERSION } from './site';
import { adminContentRoutes } from './admin-content';
import { backfillMediaMeta } from '../services/media/backfill';
import { signOauthState, verifyOauthState } from '../lib/oauthState';
import { numericId, paginationArgs, paginationOf, unwrapBody } from './shared';
import { toByteaLiteral, type Sql } from '../db';
import { DEFAULT_SETTINGS } from '../settings/defaults';
import type { HashIDCodec } from '../lib/hashid';
import type { GroupRow, StoragePolicyRow } from '../db/types';

/**
 * 不允许通过接口读取或写入的设置键。
 *
 * `secret_key` 是 JWT 签名密钥（被改掉会导致全部会话失效）；
 * `siteID` / `hash_id_salt` 与存量 hashid、直链绑定。
 *
 * ⚠️ 读（GET /admin/settings 补默认值）与写（PATCH 忽略传入值）**必须用同一份
 * 集合**。以前两处各自写死了一份 `new Set([...])`，新增一个密钥键时只要漏改
 * 一边，就会出现「能读出来但改不掉」或更糟的「能改掉敏感键」—— 这类不一致
 * 在代码审查里极难看出，所以收到一处。
 */
const SETTINGS_SECRET_KEYS: ReadonlySet<string> = new Set([
  'secret_key',
  'siteID',
  'hash_id_salt',
]);

/**
 * 密钥类设置值（S24）：只读 scope 的 OAuth token **不得读出**这些值。
 *
 * `POST /admin/settings` 在 READ_ONLY_POSTS 里，`Admin.Read` 一个 scope 就能
 * 调。而 `AUTO_SCOPES` / 授权范围里含 `Admin.Read`：一个只读授权绑定管理员
 * 后即可拿到易支付商户 key（伪造支付回调白拿额度）、SMTP 密码、各 OAuth
 * secret、Meilisearch key。
 *
 * ⚠️ 不能并进 SETTINGS_SECRET_KEYS —— 那份集合还管写入过滤，并进去就
 * 再也保存不了支付/SMTP 配置。这里只在「读了会泄露」的路径按请求身份决定
 * 是否回传：内置会话（scopes 为 undefined）与带 Admin.Write 的 token 照常
 * （后者写权限本就等同管理员），仅 Admin.Read 的 token 不回。
 */
const SECRET_SETTING_KEYS: ReadonlySet<string> = new Set([
  'payment',
  'smtpPass',
  'oidc_client_secret',
  'qq_app_secret',
  'captcha_ReCaptchaSecret',
  'captcha_turnstile_site_secret',
  'captcha_cap_secret_key',
  'fts_meilisearch_api_key',
  'media_meta_geocoding_mapbox_ak',
  'map_mapbox_ak',
]);

export const adminRoutes = new Hono<AppBindings>();

/**
 * 只读的 POST 端点。管理后台的列表查询沿用原版写法：条件多、用 POST 传，不是写操作，
 * 不该要求 Admin.Write。新建/修改走 PUT / PATCH。
 */
const READ_ONLY_POSTS = new Set([
  '/audit/log',
  '/settings',
  '/group',
  '/policy',
  '/user',
  '/file',
  '/entity',
  '/share',
  '/queue',
  '/node',
  '/oauthClient',
]);

/**
 * 所有管理端点统一先做管理员校验，再按方法做 OAuth scope 校验。
 *
 * 对应上游 `routers/router.go` 里管理分组上的 `RequiredScopes(ScopeAdminRead)`
 * 与逐个写路由上的 `ScopeAdminWrite`。少了 scope 这一层，一个只申请了
 * `Files.Read` 的 OAuth 客户端只要绑定在管理员账号上，就能改站点设置、建用户、
 * 删存储策略 —— 这正是上游 4.15~4.19 连续几个安全提交在修的问题。
 * 内置登录签发的 token 没有 scopes，不受限制。
 */
adminRoutes.use('*', async (c, next) => {
  const ctx = ctxOf(c);
  if (!ctx.user) return fail(c, Err.loginRequired());
  if (!ctx.isAdmin) return fail(c, Err.adminRequired());
  if (!ctx.hasScopes(['Admin.Read'])) return fail(c, Err.scopeInsufficient('Admin.Read'));

  const method = c.req.method.toUpperCase();
  const path = (c.req.path.replace(/^\/api\/v4\/admin/, '') || '/').replace(/\/+$/, '') || '/';
  // 只豁免「POST + 只读列表端点」。原来写成 !READ_ONLY_POSTS.has(path)，
  // 落在同名路径上的 PATCH/PUT/DELETE（改设置、建组、建用户）也被当成只读，
  // 绕过了 Admin.Write scope 校验。
  const isReadOnlyPost = method === 'POST' && READ_ONLY_POSTS.has(path);
  const isWrite = method !== 'GET' && method !== 'HEAD' && !isReadOnlyPost;
  if (isWrite && !ctx.hasScopes(['Admin.Write'])) {
    return fail(c, Err.scopeInsufficient('Admin.Write'));
  }
  await next();
});

// 内容类管理端点挂在文件末尾（见下方注册处）——必须晚于本文件所有具体
// 路由，否则 `/share/:id` 这类带参数的路由会把 `/share/report` 抢走。

/**
 * 审计日志列表（管理端「事件」页的查看器，边缘版自建）。
 * 请求体 `{ page, page_size, types?, user_id? }`，page 为 1 基；
 * 响应 `{ audit_logs, pagination }`，pagination.page 回 0 基（见 paginationArgs）。
 */
adminRoutes.post('/audit/log', async (c) => {
  const ctx = ctxOf(c);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const { page, pageSize, offset } = paginationArgs(body);

  const rawTypes = body.types;
  const types = Array.isArray(rawTypes)
    ? rawTypes.map((t) => Number(t)).filter((t) => Number.isInteger(t) && t >= 0)
    : undefined;
  const rawUid = body.user_id;
  const userId = rawUid === undefined || rawUid === null || rawUid === '' ? undefined : Number(rawUid);

  const { rows, total } = await new AuditRepo(ctx.env).list({
    types,
    userId: Number.isFinite(userId) ? userId : undefined,
    limit: pageSize,
    offset,
  });

  return ok(c, {
    audit_logs: rows.map((r) => ({
      id: r.id,
      created_at: r.created_at,
      user_id: r.user_id,
      type: r.type,
      meta: r.meta ?? {},
    })),
    pagination: paginationOf(page, pageSize, total),
  });
});

/**
 * 分享举报列表（边缘版自建 Pro 功能）。按状态过滤（pending/resolved/ignored）；
 * 不传 status 返回全部。page 为 1 基。
 */
adminRoutes.get('/share/report', async (c) => {
  const ctx = ctxOf(c);
  const page = Math.max(1, Number(c.req.query('page') ?? '1') || 1);
  const pageSize = Math.min(100, Math.max(1, Number(c.req.query('page_size') ?? '20') || 20));
  const rawStatus = c.req.query('status');
  const status = rawStatus === 'pending' || rawStatus === 'resolved' || rawStatus === 'ignored'
    ? (rawStatus as ShareReportStatus)
    : undefined;
  const res = await new ShareService(ctx, new FileSystemService(ctx)).listReports(page, pageSize, status);
  return ok(c, res);
});

/**
 * 处理分享举报（边缘版自建 Pro 功能）。body: { status: 'resolved' | 'ignored' }。
 * 其它值一律按忽略处理。
 */
adminRoutes.post('/share/report/:id', async (c) => {
  const ctx = ctxOf(c);
  const body = (await c.req.json().catch(() => ({}))) as { status?: string };
  const status: ShareReportStatus = body.status === 'resolved' ? 'resolved' : 'ignored';
  // 裸 Number() 会把 "abc" 变成 NaN 塞进 SQL 参数，驱动层直接报错成 500
  const id = numericId(c.req.param('id'), () => null);
  if (id === null) return fail(c, Err.param('Invalid report id'));
  try {
    await new ShareService(ctx, new FileSystemService(ctx)).resolveReport(id, status, ctx.user!.id);
    return ok(c);
  } catch (e) {
    return fail(c, e);
  }
});

/**
 * 概览（管理面板首页）。对齐上游 `service/admin/site.go` 的 `SiteGetSummary`：
 * 返回 `HomepageSummary` —— `site_urls` / `version{version,pro,commit}` /
 * `metrics_summary`（近 12 天文件/用户/分享新增 + 总量）。
 *
 * 前端 `Home.tsx` 第 80 行对 `site_urls` 调 `.find`，第 136 行用 `metrics_summary`
 * 画趋势图；缺任何一个都会崩或让「计算」功能失效，所以必须按上游契约返回，
 * 不能像以前那样回一套自定义字段。
 *
 * `?generate=true` 才计算趋势（按钮触发）；否则只回 `site_urls` + `version`，
 * 前端会显示「计算」按钮让用户主动触发，避免每次进首页都打一堆统计查询。
 */
const SUMMARY_RANGE_DAYS = 12;

adminRoutes.get('/summary', async (c) => {
  const ctx = ctxOf(c);
  const generate = c.req.query('generate') === 'true' || c.req.query('generate') === '1';

  const version = { version: BACKEND_VERSION, pro: false, commit: 'edge' };
  // siteURL 设置值是**逗号分隔的 URL 列表**（前端 SiteUrlWarning 用
  // urls.join(",") 提交、上游 siteUrlPreProcessor 按逗号切分），逐段拆开。
  // 这里只回**已配置的**值，不能用 settings.siteUrl —— 那个 getter 在未配置时
  // 会回落到请求域名，前端拿它跟当前域名一比就「看起来已经配好了」，
  // 站点地址警告再也不会出现。
  const siteUrls = (ctx.settings.get('siteURL', '') || ctx.env.SITE_URL || '')
    .split(',')
    .map((u) => u.trim())
    .filter(Boolean);

  if (!generate) {
    return ok(c, { site_urls: siteUrls, version } as never);
  }

  let metrics_summary: Record<string, unknown> | null = null;
  try {
    metrics_summary = await computeMetrics(ctx);
  } catch (e) {
    // 统计失败不该让整个概览 500；缺趋势数据前端会显示「计算」按钮重试
    console.error('computeMetrics failed', e);
  }

  return ok(c, { site_urls: siteUrls, version, metrics_summary } as never);
});

/** 近 SUMMARY_RANGE_DAYS 天的每日新增统计。对齐上游 `CountByTimeRange` 语义。 */
async function computeMetrics(ctx: ReturnType<typeof ctxOf>): Promise<Record<string, unknown>> {
  const sql = (await import('../db')).getSql(ctx.env);
  const now = new Date();
  // 以 UTC 零点为边界，避免本地时区导致 SQL 与前端日期序列错位
  const windowStart = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() - (SUMMARY_RANGE_DAYS - 1),
  );

  const dates: string[] = [];
  for (let d = 0; d < SUMMARY_RANGE_DAYS; d++) {
    dates.push(new Date(windowStart + d * 86400000).toISOString());
  }

  const [files, users, shares] = await Promise.all([
    dailyCounts(sql, 'files', windowStart),
    dailyCounts(sql, 'users', windowStart),
    dailyCounts(sql, 'shares', windowStart),
  ]);
  const [file_total, user_total, share_total, entities_total] = await Promise.all([
    countAll(sql, 'files'),
    countAll(sql, 'users'),
    countAll(sql, 'shares'),
    countAll(sql, 'entities'),
  ]);

  return {
    dates,
    files,
    users,
    shares,
    file_total,
    user_total,
    share_total,
    entities_total,
    generated_at: new Date().toISOString(),
  };
}

/** 单指标近 12 天逐日新增：用 generate_series 生成日期序列后 LEFT JOIN，一次查询搞定。
 *  `files` 表没有 `deleted_at`（见 migrations/0001_init.sql 注释），所以按表名跳过软删除过滤。 */
async function dailyCounts(sql: Sql, table: string, windowStart: number): Promise<number[]> {
  const startISO = new Date(windowStart).toISOString();
  const softDelete = table !== 'files';
  const rows = (await sql(
    `SELECT d.d AS day, COUNT(t.created_at)::bigint AS c
       FROM generate_series($1::timestamptz, $1::timestamptz + interval '${SUMMARY_RANGE_DAYS - 1} day', interval '1 day') AS d(d)
       LEFT JOIN ${table} t
         ON t.created_at >= d.d AND t.created_at < d.d + interval '1 day'
         ${softDelete ? 'AND t.deleted_at IS NULL' : ''}
       GROUP BY d.d ORDER BY d.d`,
    [startISO],
  )) as { c: unknown }[];
  return rows.map((r) => Number(r.c ?? 0));
}

/** 全量计数（不限时间）。`files` 表无 `deleted_at`，跳过软删除过滤。 */
async function countAll(sql: Sql, table: string): Promise<number> {
  const softDelete = table !== 'files';
  const rows = (await sql(
    `SELECT COUNT(*)::bigint AS c FROM ${table}${softDelete ? ' WHERE deleted_at IS NULL' : ''}`,
    [],
  )) as { c: unknown }[];
  return Number(rows[0]?.c ?? 0);
}

/** 读取设置。对库里不存在的键回落到默认值（官方设置页请求的键集很大，
 *  未写过的键也必须返回初始值，否则表单显示为空，保存后的 diff 也不对）。
 *
 *  走 `ctx.settings` 的多级缓存（内存 → colo → KV → DB），**不再自己打一条
 *  全表 SELECT**：设置页每切一个 Tab 都要读一次，管理端原来每次都是一次
 *  跨区全表扫 + JS 里过滤，既慢又绕过缓存。前端每个 Tab 只带本页的 `keys`，
 *  这里按需返回对应的键（缺的补默认值），payload 也从「全量」降到一屏字段。 */
adminRoutes.post('/settings', async (c) => {
  const ctx = ctxOf(c);
  const body = (await c.req.json().catch(() => ({}))) as { keys?: unknown };
  const wanted = Array.isArray(body.keys) ? body.keys.filter((k): k is string => typeof k === 'string') : null;

  // 密钥类不能回给前端（与保存时的 PROTECTED_KEYS 同源）。
  // 必须与保存侧用**同一个**集合。原来这里硬编码 ['secret_key','siteID',
  // 'hash_id_salt']，而 POST /settings 过滤用的是 SETTINGS_SECRET_KEYS —— 两处
  // 一旦漂移就会出现「存进去但读不回来」或「读回来却改不了」的错位。
  const stored = ctx.settings.snapshot();
  const out: Record<string, string> = {};
  // 仅 Admin.Read 的 scope token 读不到 SECRET_SETTING_KEYS 的值（见上）。
  const scopedReadOnly = ctx.scopes !== undefined && !ctx.hasScopes(['Admin.Write']);
  const hidden = (key: string): boolean =>
    SETTINGS_SECRET_KEYS.has(key) || (scopedReadOnly && SECRET_SETTING_KEYS.has(key));

  /** 库里有值就用库里的（空串也算用户显式清空），否则补默认值。 */
  const valueOf = (key: string): string => {
    const raw = stored.get(key);
    if (raw !== undefined) return raw;
    return DEFAULT_SETTINGS[key] ?? '';
  };

  if (wanted && wanted.length > 0) {
    for (const key of wanted) {
      if (hidden(key)) continue;
      out[key] = valueOf(key);
    }
    return ok(c, out);
  }

  // 不带 keys（老客户端 / 手工调用）：整份配置，缺键补默认值。
  // 原来只在「请求带了 keys」时补，前端不带 keys 就会拿到一个缺键的对象 ——
  // 管理端设置页读 `values.siteURL` 得到 undefined，直接
  // `undefined.split(',')` 崩在渲染阶段（整页白屏）。
  for (const [key, value] of stored) {
    if (hidden(key)) continue;
    out[key] = value;
  }
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
    if (hidden(key) || key in out) continue;
    out[key] = value ?? '';
  }
  return ok(c, out);
});

/** 修改设置。请求体契约对齐上游 `SetSettingService`（service/admin/site.go:207）：
 *  `{ settings: { <key>: <value> } }` —— 值嵌在 `settings` 键下，不是顶层。
 *  之前直接遍历顶层键，前端 SiteUrlWarning 点「设为主要站点」发的
 *  `{settings: {siteURL: ...}}` 会被当成一个名为 "settings" 的设置存进库，
 *  siteURL 本身永远写不进去，确认弹窗因此每次刷新都重现。
 *
 *  返回值对齐上游 `SetSetting`（site.go:334）：**返回保存后的键值对本身**。
 *  官方前端会把响应合并回表单 state（SettingWrapper.submit 的 then 分支），
 *  如果返回别的形状（如 {updated:[...]}）会污染前端 state，表现为保存异常。 */
adminRoutes.patch('/settings', async (c) => {
  const ctx = ctxOf(c);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  // 兼容两种形态：上游标准 `{settings: {...}}` 与历史误用的平铺键值
  const raw = (body && typeof body.settings === 'object' && body.settings !== null ? body.settings : body) as Record<
    string,
    unknown
  >;
  if (!raw || typeof raw !== 'object') {
    return fail(c, Err.param('No settings provided'));
  }

  // 生成类键不允许通过接口改写：secret_key 是 JWT 签名密钥，被改掉会导致
  // 全部会话失效；siteID / hash_id_salt 与存量 hashid/直链绑定。上游对
  // secret_key 的做法是强制随机重写，这里直接忽略前端传入的值。

  const sql = (await import('../db')).getSql(ctx.env);

  // 先读旧值用于归档 —— 归档要的是「被覆盖前是什么」，必须在 UPDATE 之前读。
  const keys = Object.keys(raw).filter((k) => !SETTINGS_SECRET_KEYS.has(k));
  const oldRows = keys.length
    ? ((await sql`SELECT name, value FROM settings WHERE name = ANY(${keys})`) as {
        name: string;
        value: string | null;
      }[])
    : [];
  const oldValues = new Map(oldRows.map((r) => [r.name, r.value ?? '']));

  const saved: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (SETTINGS_SECRET_KEYS.has(key)) continue;
    const strValue = typeof value === 'string' ? value : JSON.stringify(value);

    // siteURL 预处理对齐上游 siteUrlPreProcessor：逗号分隔 URL 列表逐个规范化
    if (key === 'siteURL') {
      try {
        const urls = strValue
          .split(',')
          .map((u) => new URL(u.trim()).toString().replace(/\/+$/, ''))
          .filter(Boolean);
        if (urls.length === 0) throw new Error('empty');
        saved[key] = urls.join(',');
      } catch {
        return fail(c, Err.param(`Invalid siteURL value: ${strValue}`));
      }
    } else {
      saved[key] = strValue;
    }
  }
  // 一次 PATCH 的所有键必须在同一个事务里提交。逐条自提交时，并发的
  // loadSettings 回源可能读到「A 已改、B 未改」的混合快照，而这次读又会被
  // 回填进 KV —— 于是半数改动被旧值盖掉，且看起来像随机失效。
  if (Object.keys(saved).length > 0) {
    await sql.transaction(
      Object.entries(saved).map(([key, value]) => sql`
        INSERT INTO settings (name, value) VALUES (${key}, ${value})
        ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
      `),
    );
  }
  await invalidateSettings(ctx.env);

  // 归档被覆盖的旧值 —— 只记录**真的变了**的键（没变的不产生噪声）。
  // 归档是增强能力：失败不影响保存结果，所以整体 try/catch 且不 await
  // 太久（用 ctx 的 waitUntil 更好，但这些值很小、KV put 很快）。
  let changed: [string, string][] = [];
  try {
    changed = Object.entries(saved).filter(([k, v]) => oldValues.get(k) !== v) as [string, string][];
    if (changed.length) {
      const { archivePut } = await import('../services/archive');
      for (const [key] of changed) {
        // 归档存的是「被覆盖前的旧值」。payment / smtpPass / 各 OAuth secret
        // 这些密钥键的旧值不能落进 KV 归档（S37）：每轮换一次就在归档里多留
        // 一份旧凭据。只记一条占位，审计里仍能看到「这个键被改过」。
        const isSecret = SECRET_SETTING_KEYS.has(key);
        await archivePut(
          ctx.env,
          'settings',
          key,
          { name: key, value: isSecret ? '[redacted]' : (oldValues.get(key) ?? '') },
          {
            actor: ctx.user?.id,
            // 备注不写新值：非枚举的密钥键也不会在审计里留下明文。
            note: isSecret ? 'secret rotated' : 'updated',
          },
        );
      }
    }
  } catch {
    // 归档失败绝不影响设置保存本身
  }

  // 安全类开关单独记一条审计：归档表能查「旧值是什么」，但事件流里看不出来
  // 「谁把信任锚拧松了」。这几个键共同点是——一旦打开，攻击者不需要任何
  // 额外的漏洞就能拿到账号：
  //   oauth_auto_provision_external_redirect  授权码可被送到任意 https 外站
  //   oidc_allow_unsigned_id_token            跳过 IdP 验签（本版已禁止登录/建号，
  //                                           但仍会记录未验签尝试）
  //   oidc_auto_link_by_email                 凭 IdP 声明的邮箱接管本地已有账号
  //   email_active / oauth_*                   账号来源与可信度语义
  // 只记 key 与前后值（都是 "0"/"1"/短字符串，不含密钥）。
  const SECURITY_SETTINGS = new Set([
    'oauth_auto_provision_external_redirect',
    'oidc_allow_unsigned_id_token',
    'oidc_auto_link_by_email',
    'email_active',
    'register_enabled',
  ]);
  for (const [key, newValue] of changed) {
    if (!SECURITY_SETTINGS.has(key)) continue;
    logAudit(ctx, 'settings_security_change', ctx.user?.id ?? null, {
      key,
      from: oldValues.get(key) ?? '',
      to: newValue,
    });
  }

  return ok(c, saved);
});

// ---------------------------------------------------------------------------
// 用户组
// ---------------------------------------------------------------------------

/**
 * 用户组的对外形态。
 *
 * 字段名照抄前端 `GroupEnt`（`api/dashboard.ts:43`）与上游 `ent.Group`：
 *   - `id` 是**数字**（`CommonMixin.id: number`），hashid 另存 `hash_id`；
 *   - 权限位集叫 `permissions`（复数），不是 `permission`；
 *   - 绑定的策略走 `edges.storage_policies`，前端从 `?.id` 取数字，
 *     列表里的 `storage_policy_id` 它也读；
 *   - `total_users` 与 `pagination` 由 ListGroup 一并返回。
 */
function groupToResponse(
  codec: HashIDCodec,
  group: GroupRow,
  extras: { policies?: StoragePolicyRow[]; totalUsers?: number } = {},
) {
  const out: Record<string, unknown> = {
    id: group.id,
    hash_id: codec.encodeGroupID(group.id),
    created_at: group.created_at.toISOString(),
    updated_at: group.updated_at.toISOString(),
    deleted_at: group.deleted_at ? group.deleted_at.toISOString() : null,
    name: group.name,
    max_storage:
      group.max_storage === null || group.max_storage === undefined
        ? 0
        : Number(group.max_storage),
    speed_limit: group.speed_limit ?? 0,
    permissions: permissionsOf(group).toBase64(),
    settings: group.settings ?? {},
    storage_policy_id: group.storage_policy_id ?? 0,
    edges: {
      // 组多策略（edge 自建 Pro 功能）：edges.storage_policies 为数组。
      // 上游开源版这里是单对象 —— 前端已用补丁同步改为数组消费。
      storage_policies: (extras.policies ?? []).map((p) => maskPolicySecrets(policyToResponse(codec, p), true)),
    },
  };
  if (extras.totalUsers !== undefined) out.total_users = extras.totalUsers;
  return out;
}

/** 组响应里附带的策略边：取组绑定的全部策略（多对多）。 */
async function groupExtras(ctx: ReturnType<typeof ctxOf>, group: GroupRow) {
  const ids = await ctx.groups.listPolicyIds(group.id);
  const policies: StoragePolicyRow[] = [];
  for (const id of ids) {
    const p = await ctx.policies.byId(id);
    if (p) policies.push(p);
  }
  return { policies, totalUsers: await ctx.groups.countUsers(group.id) };
}

adminRoutes.post('/group', async (c) => {
  const ctx = ctxOf(c);
  const body = (await c.req.json().catch(() => ({}))) as {
    page?: number;
    page_size?: number;
  };
  const groups = await ctx.groups.list();
  const out = [];
  for (const g of groups) {
    out.push(groupToResponse(ctx.codec, g, await groupExtras(ctx, g)));
  }
  return ok(c, {
      groups: out,
      pagination: {
        page: Number(body.page ?? 0) || 0,
        page_size: Number(body.page_size ?? 20) || 20,
        total_items: groups.length,
      },
    });
});

adminRoutes.get('/group/:id', async (c) => {
  const ctx = ctxOf(c);
  const id = numericId(c.req.param('id'), (v) => ctx.codec.decodeGroupID(v));
  if (id === null) return fail(c, new AppError(40039, 'Group not found'));
  const group = await ctx.groups.byId(id);
  if (!group) return fail(c, new AppError(40039, 'Group not found'));
  return ok(c, groupToResponse(ctx.codec, group, await groupExtras(ctx, group)));
});


/** 从请求体解析权限位集：接受 base64 字符串（前端 Boolset）或权限位号数组。 */
function parsePermission(input: unknown, fallback: BooleanSet): BooleanSet {
  if (Array.isArray(input)) {
    const bs = new BooleanSet();
    for (const bit of input) {
      if (typeof bit === 'number' && bit >= 0 && bit <= 64) bs.set(bit, true);
    }
    return bs;
  }
  if (typeof input === 'string') return BooleanSet.fromBase64(input);
  return fallback;
}

/**
 * 从组请求体里取绑定的策略 ID 集（edge 自建 Pro：组多策略）。
 *
 * 接受 `edges.storage_policies` 为数组（`[{id}, ...]`，id 为数字或 hashid）
 * 或单对象（上游开源版旧形态，兼容）；也兼容顶层 `storage_policy_id`。
 * 返回 `undefined` 表示请求未提供（不改动），`[]` 表示显式清空全部绑定。
 */
function policyIdsFromGroupBody(
  body: Record<string, unknown>,
  codec: HashIDCodec,
): number[] | undefined {
  const decodeOne = (v: unknown): number | null => {
    if (typeof v === 'number') return v > 0 ? v : null;
    if (typeof v === 'string' && v) return numericId(v, (h) => codec.decodePolicyID(h));
    return null;
  };

  const edges = body.edges as { storage_policies?: unknown } | undefined;
  const sp = edges?.storage_policies;
  if (sp !== undefined) {
    const items = Array.isArray(sp) ? sp : [sp];
    const ids = items
      .map((item) =>
        item && typeof item === 'object' ? decodeOne((item as { id?: unknown }).id) : decodeOne(item),
      )
      .filter((n): n is number => n !== null);
    return [...new Set(ids)];
  }

  const raw = body.storage_policy_id;
  if (raw !== undefined) {
    const one = decodeOne(raw);
    return one === null ? [] : [one];
  }
  return undefined;
}

adminRoutes.put('/group', async (c) => {
  const ctx = ctxOf(c);
  const raw = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const body = unwrapBody<Record<string, unknown>>(raw, 'group');
  if (!body.name) return fail(c, Err.param('name is required'));

  const perms = parsePermission(body.permissions, new BooleanSet());

  try {
    const group = await ctx.groups.create({
      name: String(body.name),
      maxStorage: body.max_storage !== undefined ? Number(body.max_storage) : null,
      speedLimit: body.speed_limit !== undefined ? Number(body.speed_limit) : null,
      permissions: perms.toBytes(),
      settings: (body.settings as Record<string, unknown>) ?? {},
      storagePolicyId: null,
    });
    const policyIds = policyIdsFromGroupBody(body, ctx.codec);
    if (policyIds !== undefined) {
      await ctx.groups.setPolicyIds(group.id, policyIds);
    }
    const fresh = await ctx.groups.byId(group.id);
    return ok(c, groupToResponse(ctx.codec, fresh ?? group, await groupExtras(ctx, fresh ?? group)));
  } catch (e) {
    return fail(c, e);
  }
});

adminRoutes.put('/group/:id', async (c) => {
  const ctx = ctxOf(c);
  const id = numericId(c.req.param('id'), (v) => ctx.codec.decodeGroupID(v));
  if (id === null) return fail(c, new AppError(40039, 'Group not found'));
  const group = await ctx.groups.byId(id);
  if (!group) return fail(c, new AppError(40039, 'Group not found'));

  const raw = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const body = unwrapBody<Record<string, unknown>>(raw, 'group');
  const patch: Parameters<typeof ctx.groups.patch>[1] = {};

  if (body.name !== undefined) patch.name = String(body.name);

  // max_storage = -1 在原版表示「不限量」，这里映射为 NULL
  if (body.max_storage !== undefined) {
    const v = Number(body.max_storage);
    patch.maxStorage = v < 0 ? null : v;
  }
  if (body.speed_limit !== undefined) patch.speedLimit = Number(body.speed_limit);
  if (body.permissions !== undefined) {
    patch.permissions = parsePermission(body.permissions, new BooleanSet()).toBytes();
  }
  if (body.settings !== undefined) patch.settings = body.settings as Record<string, unknown>;
  const policyIds = policyIdsFromGroupBody(body, ctx.codec);

  try {
    await ctx.groups.patch(id, patch);
    if (policyIds !== undefined) {
      await ctx.groups.setPolicyIds(id, policyIds);
    }
    const updated = await ctx.groups.byId(id);
    return ok(c, groupToResponse(ctx.codec, updated!, await groupExtras(ctx, updated!)));
  } catch (e) {
    return fail(c, e);
  }
});

adminRoutes.delete('/group/:id', async (c) => {
  const ctx = ctxOf(c);
  const id = numericId(c.req.param('id'), (v) => ctx.codec.decodeGroupID(v));
  if (id === null) return fail(c, new AppError(40039, 'Group not found'));

  // 系统内置组（1=管理员 2=默认用户 3=匿名）禁止删除，与原版一致
  if ([1, 2, 3].includes(id)) {
    return fail(c, new AppError(40040, 'Cannot perform this action on system group'));
  }
  const used = await ctx.groups.countUsers(id);
  if (used > 0) {
    return fail(c, new AppError(40041, 'This group is being used by users'));
  }
  await ctx.groups.softDelete(id);
  return ok(c);
});

// ---------------------------------------------------------------------------
// 用户
// ---------------------------------------------------------------------------

// POST /user（用户列表）由 admin-content.ts 提供。这里曾有一份基于
// UserService.listUsers 的实现，因先注册而遮蔽了 admin-content 那份
// 对齐前端 User 形状（nick/avatar/edges.group）的实现，导致列表里
// 昵称/头像/用户组列全空、分页语义也不同。前端的增删改查（GET 详情、
// PUT 保存、batch/delete、calibrate）也都走 admin-content 那份实现，
// 列表理应同源。PATCH/DELETE /user/:id 与 reset-link 为边缘版独有，保留。

adminRoutes.patch('/user/:id', async (c) => {
  const ctx = ctxOf(c);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  try {
    const service = new UserService(ctx);
    await service.adminUpdateUser(c.req.param('id'), {
      groupId: body.group_id as string | undefined,
      status: body.status as string | undefined,
      nick: body.nick as string | undefined,
      email: body.email as string | undefined,
    });
    if (body.new_password) {
      await service.resetUserPassword(c.req.param('id'), String(body.new_password));
    }
    return ok(c);
  } catch (e) {
    return fail(c, e);
  }
});

adminRoutes.delete('/user/:id', async (c) => {
  const ctx = ctxOf(c);
  try {
    await new UserService(ctx).deleteUser(c.req.param('id'));
    return ok(c);
  } catch (e) {
    return fail(c, e);
  }
});

/**
 * 生成一条密码重置链接并直接返回。**边缘版新增，上游没有这个端点。**
 *
 * 存在的理由：邮件是外部依赖（Resend / 收件方），一旦发不出去，
 * Workers 上既没有 shell 也没有能翻的本地数据库文件，管理员就彻底没法帮用户
 * 重置密码。返回的链接走的是同一套 KV 令牌（`user_reset_<uid>`），
 * 和邮件里那条完全等价，可以手工转交。
 */
adminRoutes.post('/user/:id/reset-link', async (c) => {
  const ctx = ctxOf(c);
  const uid = ctx.codec.decodeUserID(c.req.param('id'));
  if (uid === null) return fail(c, Err.userNotFound());

  const user = await ctx.users.byId(uid);
  if (!user) return fail(c, Err.userNotFound());

  try {
    // 复用邮箱那条路：同样拒绝被封禁 / 未激活的账号
    const res = await new UserService(ctx).createResetUrl(user.email);
    return ok(c, res);
  } catch (e) {
    return fail(c, e);
  }
});

// ---------------------------------------------------------------------------
// 存储策略
// ---------------------------------------------------------------------------

/**
 * 存储策略的对外形态。字段照抄上游 `ent.StoragePolicy` + `GetStoragePolicyResponse`：
 *
 *   - `id` 是**数字**（上游 `ID int`，前端 `CommonMixin.id: number`），
 *     路径参数也一样是数字；hashid 另存 `hash_id`（上游不下发，这里补上便于分享）；
 *   - `access_key` / `secret_key` **原样返回**。上游 `GetPolicyByID` 直接吐
 *     ent 实体，没有脱敏，而且前端要靠 `access_key` 判断 OneDrive 是否已授权
 *     （`OdSignInStatus.tsx:25`），靠 `secret_key` 回填 App Secret。
 *     这条端点有管理员门禁，与上游的暴露面一致；
 *   - `edges.groups` 是「哪些用户组绑了这条策略」，前端用它决定是否提示
 *     「没有组绑定此策略」（`StoragePolicyForm.tsx:21`）；
 *   - `countEntity` 查询参数带上时才回 `entities_count` / `entities_size`。
 */
/**
 * 上游前端 PolicyType 枚举的 11 个合法值（api/explorer.ts）。存储策略页用
 * `PolicyPropsMap[policy.type].img` 渲染卡片 —— 库里出现枚举外的 type 会让
 * 整页崩（'r2' 就这么炸过一次，见 provision.ts 的数据迁移）。响应层统一
 * 归一兜底：未知 type 按边缘版唯一的 S3 兼容实现呈现。
 */
const KNOWN_POLICY_TYPES: ReadonlySet<string> = new Set([
  'local',
  'remote',
  'oss',
  'qiniu',
  'onedrive',
  'cos',
  'upyun',
  's3',
  'ks3',
  'obs',
  'load_balance',
]);

function normalizePolicyType(type: string): string {
  return KNOWN_POLICY_TYPES.has(type) ? type : PolicyType.S3;
}

/** 仅 Admin.Read 的 scope 令牌不回存储策略的凭据（与 /settings 的 SECRET_SETTING_KEYS 同一威胁模型）。内置会话与 Admin.Write 令牌照常。 */
function readOnlyToken(ctx: { scopes?: unknown; hasScopes(s: string[]): boolean }): boolean {
  return ctx.scopes !== undefined && !ctx.hasScopes(['Admin.Write']);
}
function policyToResponse(
  codec: HashIDCodec,
  policy: StoragePolicyRow,
  extras: {
    entitiesCount?: number;
    entitiesSize?: number;
    groups?: { id: number; name: string }[];
  } = {},
) {
  const out: Record<string, unknown> = {
    id: policy.id,
    hash_id: codec.encodePolicyID(policy.id),
    created_at: policy.created_at.toISOString(),
    updated_at: policy.updated_at.toISOString(),
    deleted_at: policy.deleted_at ? policy.deleted_at.toISOString() : null,
    name: policy.name,
    type: normalizePolicyType(policy.type),
    server: policy.server ?? '',
    bucket_name: policy.bucket_name ?? '',
    is_private: policy.is_private === true,
    access_key: policy.access_key ?? '',
    secret_key: policy.secret_key ?? '',
    max_size: Number(policy.max_size ?? 0),
    dir_name_rule: policy.dir_name_rule ?? '',
    file_name_rule: policy.file_name_rule ?? '',
    settings: policy.settings ?? {},
    node_id: policy.node_id ?? 0,
    // 可选类型（有驱动 + 负载均衡虚拟策略）：否则管理页卡片会被标成
    // 「不支持」，负载均衡行显示异常
    supported: isSelectablePolicyType(normalizePolicyType(policy.type)),
    edges: {
      groups: extras.groups ?? [],
      users: [],
      files: [],
      entities: [],
      node: null,
    },
  };
  if (extras.entitiesCount !== undefined) out.entities_count = extras.entitiesCount;
  if (extras.entitiesSize !== undefined) out.entities_size = extras.entitiesSize;
  return out;
}

/** 绑定了该策略的用户组（上游靠 `LoadStoragePolicyGroup{}` 预加载 `edges.groups`）。 */
async function policyGroups(
  ctx: ReturnType<typeof ctxOf>,
  policyId: number,
): Promise<{ id: number; name: string }[]> {
  const sql = (await import('../db')).getSql(ctx.env);
  const rows = (await sql`
    SELECT id, name FROM groups WHERE storage_policy_id = ${policyId} AND deleted_at IS NULL ORDER BY id ASC
  `) as { id: unknown; name: string }[];
  return rows.map((r) => ({ id: Number(r.id), name: r.name }));
}

/** 策略下的实体总数与总大小，对应上游 `CountEntityByStoragePolicyID`。 */
async function policyEntityStats(
  ctx: ReturnType<typeof ctxOf>,
  policyId: number,
): Promise<{ count: number; size: number }> {
  const sql = (await import('../db')).getSql(ctx.env);
  const rows = (await sql`
    SELECT COUNT(*)::int AS total, COALESCE(SUM(size), 0) AS total_size
    FROM entities WHERE storage_policy_entities = ${policyId} AND deleted_at IS NULL
  `) as Record<string, unknown>[];
  return {
    count: Number(rows[0]?.total ?? 0),
    size: Number(rows[0]?.total_size ?? 0),
  };
}

adminRoutes.post('/policy', async (c) => {
  const ctx = ctxOf(c);
  const body = (await c.req.json().catch(() => ({}))) as { page?: number; page_size?: number };
  const policies = await ctx.policies.list();
  return ok(c, {
      policies: policies.map((p) => maskPolicySecrets(policyToResponse(ctx.codec, p), readOnlyToken(ctx))),
      // 前端 `ListStoragePolicyResponse` 要求 pagination 存在
      pagination: {
        page: Number(body.page ?? 0) || 0,
        page_size: Number(body.page_size ?? 20) || 20,
        total_items: policies.length,
      },
      supported_types: SUPPORTED_POLICY_TYPES,
    });
});

/** 策略详情。对应上游 `SingleStoragePolicyService.Get`（`service/admin/policy.go:229`）。 */
adminRoutes.get('/policy/:id', async (c) => {
  const ctx = ctxOf(c);
  const id = numericId(c.req.param('id'), (v) => ctx.codec.decodePolicyID(v));
  if (id === null) return fail(c, new AppError(40035, 'Policy not found'));

  const policy = await ctx.policies.byId(id);
  if (!policy) return fail(c, new AppError(40035, 'Policy not found'));

  const extras: Parameters<typeof policyToResponse>[2] = {
    groups: await policyGroups(ctx, id),
  };
  // 只有带上 countEntity 才统计，与上游一致
  if (c.req.query('countEntity') !== undefined) {
    const stats = await policyEntityStats(ctx, id);
    extras.entitiesCount = stats.count;
    extras.entitiesSize = stats.size;
  }

  return ok(c, maskPolicySecrets(policyToResponse(ctx.codec, policy, extras), readOnlyToken(ctx)));
});

/**
 * 把策略请求体（`{policy: {...}}`，前端一定包一层）映射成仓储层的创建参数。
 * 字段名与上游 `ent.StoragePolicy` 一致。
 */
/** max_size 归一：非数字 / 非有限值一律存 NULL，别把 NaN 塞进 SQL。 */
function toMaxSizeOrNull(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** 用 create 参数拼一行「将要入库的」存储策略，供驱动构造干跑用。 */
function policyProbeRow(args: ReturnType<typeof policyCreateArgs>): StoragePolicyRow {
  return {
    id: 0,
    name: args.name,
    type: args.type,
    server: args.server,
    bucket_name: args.bucketName,
    is_private: args.isPrivate,
    access_key: args.accessKey,
    secret_key: args.secretKey,
    max_size: args.maxSize,
    dir_name_rule: args.dirNameRule,
    file_name_rule: args.fileNameRule,
    settings: args.settings ?? {},
    node_id: args.nodeId,
  } as unknown as StoragePolicyRow;
}

function policyCreateArgs(body: Record<string, unknown>, type: string) {
  return {
    name: String(body.name),
    type,
    server: (body.server as string) || null,
    bucketName: (body.bucket_name as string) || null,
    isPrivate: body.is_private === undefined ? null : Boolean(body.is_private),
    accessKey: (body.access_key as string) || null,
    secretKey: (body.secret_key as string) || null,
    maxSize: body.max_size !== undefined ? toMaxSizeOrNull(body.max_size) : null,
    dirNameRule: (body.dir_name_rule as string) || null,
    fileNameRule: (body.file_name_rule as string) || null,
    settings: (body.settings as Record<string, unknown>) ?? {},
    nodeId: body.node_id === undefined || body.node_id === null ? null : Number(body.node_id) || null,
  };
}

/**
 * `local` / `remote` 把文件写到从节点的磁盘上，必须绑定一个可用的从节点。
 *
 * 边缘版没有「主站本地磁盘」这种东西，所以 `local` 在云函数里也只能由节点提供
 * （前端的新建向导里 `local` 没有节点选择框，实际请用 `remote` 类型 + 节点，
 * 两者在服务端是同一份驱动）。
 */
async function assertPolicyNode(
  c: Context<AppBindings>,
  type: string,
  rawNodeId: unknown,
): Promise<void> {
  if (!isNodeBoundPolicyType(type)) return;
  const nodeId = Number(rawNodeId ?? 0) || 0;
  if (!nodeId) {
    throw Err.param(
      '这一类型把文件写到从节点磁盘上，必须选一个节点。云函数没有本地磁盘，' +
        '「本地文件系统存储」请用「节点中转」类型并绑定节点。',
    );
  }
  const node = await loadNodeById(c.env, nodeId);
  if (!node) throw Err.param('Node not found');
  if (node.type !== 'slave') throw Err.param('Only slave nodes can hold storage policies');
  if (node.status !== 'active') throw Err.param(`Node "${node.name}" is suspended`);
}

adminRoutes.put('/policy', async (c) => {
  const ctx = ctxOf(c);
  const raw = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const body = unwrapBody<Record<string, unknown>>(raw, 'policy');
  if (!body.name || !body.type) {
    return fail(c, Err.param('name and type are required'));
  }
  const type = String(body.type);
  if (!isSelectablePolicyType(type)) {
    return fail(c, new AppError(40006, `Policy type "${type}" is not supported by the edge build`));
  }
  if (type === PolicyType.LoadBalance) {
    await validateLoadBalanceSettings(ctx.policies, body.settings as Record<string, unknown> | undefined);
  }
  try {
    await assertPolicyNode(c, type, body.node_id);
    const args = policyCreateArgs(body, type);
    // 保存前用「将要入库的这一行」干跑一遍驱动构造：配置错误（缺端点/密钥、
    // 非法 URL、节点绑定缺失）在这里以 400 暴露，而不是存进去之后让该策略
    // 的所有文件操作在运行时集中爆掉。构造是纯解析，不发任何网络请求。
    // （load_balance 是虚拟策略、没有驱动，跳过。）
    if (type !== PolicyType.LoadBalance) {
      try {
        getStorageDriver(c.env, policyProbeRow(args));
      } catch (e) {
        return fail(c, e instanceof AppError ? e : new AppError(40006, e instanceof Error ? e.message : 'Invalid policy settings'));
      }
    }
    const policy = await ctx.policies.create(args);
    return ok(c, policyToResponse(ctx.codec, policy));
  } catch (e) {
    return fail(c, e);
  }
});

adminRoutes.put('/policy/:id', async (c) => {
  const ctx = ctxOf(c);
  const id = numericId(c.req.param('id'), (v) => ctx.codec.decodePolicyID(v));
  if (id === null) return fail(c, new AppError(40035, 'Policy not found'));
  const policy = await ctx.policies.byId(id);
  if (!policy) return fail(c, new AppError(40035, 'Policy not found'));

  const raw = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const body = unwrapBody<Record<string, unknown>>(raw, 'policy');
  if (body.type !== undefined && !isSelectablePolicyType(String(body.type))) {
    return fail(c, new AppError(40006, `Policy type "${body.type}" is not supported`));
  }
  const nextType = body.type !== undefined ? String(body.type) : policy.type;
  // 换类型 = 换存储后端：老文件的实体 `source` 还是旧后端的键，切过去之后
  // 全部下载都会 40044。还有文件挂着时禁止换类型（删策略有同款防护）；
  // 空策略（刚建的、还没传过文件）随便换。
  if (nextType !== policy.type) {
    const [fileCount, entityCount] = await Promise.all([
      ctx.policies.countFiles(id),
      ctx.policies.countEntities(id),
    ]);
    if (fileCount > 0 || entityCount > 0) {
      return fail(c, new AppError(40037, 'Policy type cannot be changed while it still has files'));
    }
  }
  if (
    (nextType === PolicyType.LoadBalance || (body.type === undefined && policy.type === PolicyType.LoadBalance)) &&
    body.settings !== undefined
  ) {
    await validateLoadBalanceSettings(ctx.policies, body.settings as Record<string, unknown>);
  }

  try {
    await assertPolicyNode(
      c,
      nextType,
      body.node_id !== undefined ? body.node_id : policy.node_id,
    );
    // 与创建同款：先用「合并后的最终行」干跑一遍驱动构造，把配置错误挡在
    // 保存之前——缺端点/密钥、非法 URL、节点绑定缺失在这里以 400 暴露，
    // 而不是存进去之后让该策略的所有文件操作在运行时集中爆掉。构造是纯解析、
    // 不发网络请求。load_balance 是虚拟策略、没有驱动，跳过。
    if (nextType !== PolicyType.LoadBalance) {
      const mergedRow: StoragePolicyRow = {
        ...policy,
        type: nextType,
        server: body.server !== undefined ? ((body.server as string) || null) : policy.server,
        bucket_name: body.bucket_name !== undefined ? ((body.bucket_name as string) || null) : policy.bucket_name,
        access_key:
          body.access_key !== undefined && body.access_key !== null
            ? String(body.access_key)
            : policy.access_key,
        secret_key:
          body.secret_key !== undefined && body.secret_key !== null
            ? String(body.secret_key)
            : policy.secret_key,
        max_size: body.max_size !== undefined ? toMaxSizeOrNull(body.max_size) : policy.max_size,
        settings: body.settings !== undefined ? (body.settings as StoragePolicyRow['settings']) : policy.settings,
        node_id:
          body.node_id !== undefined
            ? body.node_id === null
              ? null
              : Number(body.node_id) || null
            : policy.node_id,
      };
      try {
        getStorageDriver(c.env, mergedRow);
      } catch (e) {
        return fail(c, e instanceof AppError ? e : new AppError(40006, e instanceof Error ? e.message : 'Invalid policy settings'));
      }
    }
    await ctx.policies.update(
      id,
      {
        ...(body.name !== undefined ? { name: String(body.name) } : {}),
        ...(body.type !== undefined ? { type: String(body.type) } : {}),
        ...(body.server !== undefined ? { server: (body.server as string) || null } : {}),
        ...(body.bucket_name !== undefined ? { bucket_name: (body.bucket_name as string) || null } : {}),
        ...(body.is_private !== undefined ? { is_private: body.is_private as boolean } : {}),
        ...(body.max_size !== undefined ? { max_size: toMaxSizeOrNull(body.max_size) } : {}),
        ...(body.dir_name_rule !== undefined ? { dir_name_rule: body.dir_name_rule as string } : {}),
        ...(body.file_name_rule !== undefined ? { file_name_rule: body.file_name_rule as string } : {}),
        ...(body.settings !== undefined ? { settings: body.settings } : {}),
        ...(body.node_id !== undefined
          ? { node_id: body.node_id === null ? null : Number(body.node_id) || null }
          : {}),
      },
      {
        // 空值表示「不改动」——前端会把读到的值原样回填，这里防的是空串把密钥冲掉
        ...(body.access_key !== undefined && body.access_key !== null
          ? { accessKey: String(body.access_key) }
          : {}),
        ...(body.secret_key !== undefined && body.secret_key !== null
          ? { secretKey: String(body.secret_key) }
          : {}),
      },
    );
    // 策略改动后，指向该策略的 OneDrive 凭证缓存需要失效（KV + isolate 内存两级）
    await kvFor(ctx.env, 'cred').delete(`cred_od_${id}`);
    const { invalidateOdCredentialCache } = await import('../storage/onedrive');
    invalidateOdCredentialCache(id);

    // 上游 Update 之后紧接着调 Get，这里照做：返回带 edges 的详情
    const updated = await ctx.policies.byId(id);
    return ok(c, policyToResponse(ctx.codec, updated!, { groups: await policyGroups(ctx, id) }));
  } catch (e) {
    return fail(c, e);
  }
});

adminRoutes.delete('/policy/:id', async (c) => {
  const ctx = ctxOf(c);
  const id = numericId(c.req.param('id'), (v) => ctx.codec.decodePolicyID(v));
  if (id === null) return fail(c, new AppError(40035, 'Policy not found'));

  // 不再有不可删除的默认策略：新库不播种，存量播种行由迁移 0021 清掉。
  // 只拦真实引用，避免删掉策略后文件/实体失去归属、组内仍显示可切换。
  const fileCount = await ctx.policies.countFiles(id);
  const entityCount = await ctx.policies.countEntities(id);
  if (fileCount > 0 || entityCount > 0) {
    return fail(c, new AppError(40037, 'This policy still has files'));
  }
  const groupCount = await ctx.policies.countGroups(id);
  const groupLinks = await ctx.policies.countGroupLinks(id);
  if (groupCount > 0 || groupLinks > 0) {
    return fail(c, new AppError(40038, 'This policy is bound to user groups'));
  }
  await ctx.policies.clearUploadPreference(id);
  await ctx.policies.softDelete(id);
  return ok(c);
});

// ---------------------------------------------------------------------------
// 存储策略 · CORS 与 OneDrive OAuth
// ---------------------------------------------------------------------------

/** 回调地址：站点根 + `/admin/policy/oauth`，强制 https。对应上游 `MasterPolicyOAuthCallback`。 */
function oauthCallbackUrlFor(siteUrl: string): string {
  let base: URL;
  try {
    base = new URL(siteUrl);
  } catch {
    base = new URL('https://localhost');
  }
  base.protocol = 'https:';
  return new URL('/admin/policy/oauth', base).toString();
}

/**
 * 一键建 CORS。对应上游 `PostCreateStoragePolicyCors`（router.go:1009）
 * → `service/admin/policy.go:325` `CreateStoragePolicyCorsService.Create`：
 * oss / cos / s3 / ks3 / obs 五种类型各取驱动后调 `driver.CORS()`，
 * 其余类型按上游 `default` 分支返回参数错误。
 *
 * 边缘版这五种类型底层共用 `S3CompatibleDriver`（PutBucketCors 是 S3 标准
 * 子资源，R2 / MinIO / 阿里 / 腾讯 / 华为 / 金山都实现），所以只需一次调用。
 * 内建「R2 Default」策略走 Worker 的 R2 绑定、本身没有桶 CORS 的概念，
 * 与 OneDrive 一样归入不支持的分支。
 *
 * **请求体里的策略对象就是权威来源**（与上游一致）：新建流程中调用发生在
 * 「保存策略」之前，库里的 id 还是 0，凭据只存在于表单。此时用表单里的
 * AK/SK 现取驱动。若请求体里没有凭据（编辑已有策略时前端回填的是掩码），
 * 才回落到按 id 读库，避免拿掩码去签名。
 */
adminRoutes.post('/policy/cors', async (c) => {
  const ctx = ctxOf(c);
  const raw = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const body = unwrapBody<Record<string, unknown>>(raw, 'policy');

  const type = String(body.type ?? '');
  if (!type) return fail(c, Err.param('policy type is required'));
  if (!isPolicyTypeSupported(type)) {
    return fail(c, Err.param(`CORS setup is not available for policy type "${type}"`));
  }

  // 1) 优先用请求体里的完整策略（新建向导场景：还没落库，凭据只在这儿）
  const inlineKey = typeof body.access_key === 'string' ? body.access_key : '';
  const inlineSecret = typeof body.secret_key === 'string' ? body.secret_key : '';
  const hasInlineCreds = inlineKey !== '' && inlineSecret !== '' && !inlineKey.includes('*');

  let policy: StoragePolicyRow | undefined;
  if (hasInlineCreds) {
    policy = {
      ...(body as unknown as StoragePolicyRow),
      id: Number(body.id ?? 0) || 0,
      type,
      settings: (body.settings as Record<string, unknown>) ?? {},
    } as StoragePolicyRow;
  } else {
    // 2) 回落：按 id 读库（编辑已有策略，前端只回填掩码）
    const id = numericId(String(body.id ?? ''), (v) => ctx.codec.decodePolicyID(v));
    if (id === null) return fail(c, Err.param('policy id is required'));
    const stored = await ctx.policies.byId(id);
    if (!stored) return fail(c, new AppError(40035, 'Policy not found'));
    policy = stored;
  }

  try {
    const driver = getStorageDriver(c.env, policy);
    if (typeof driver.setCors !== 'function') {
      return fail(c, Err.param(`CORS setup is not available for policy type "${policy.type}"`));
    }
    await driver.setCors();
    return ok(c);
  } catch (e) {
    return fail(c, new AppError(CodeInternalSetting, `Failed to create CORS: ${describeError(e)}`));
  }
});

/** 获取 OAuth 回调地址。对应 `AdminGetPolicyOAuthCallbackURL`。 */
adminRoutes.get('/policy/oauth/redirect', async (c) => {
  const ctx = ctxOf(c);
  return ok(c, oauthCallbackUrlFor(ctx.settings.siteUrl));
});

/**
 * 取 OneDrive 授权页 URL。对应上游 `GetOauthRedirectService.GetOAuth`。
 *
 * 上游在这里**顺手把表单上的 App ID / Secret 存进库里**，并把 `od_redirect`
 * 刷成当前站点地址（用户可能刚改过域名）。授权页是拿新参数生成的，
 * 所以这一步不能省——否则回调会因为 redirect_uri 对不上被微软拒绝。
 */
adminRoutes.post('/policy/oauth/signin', async (c) => {
  const ctx = ctxOf(c);
  const body = (await c.req.json().catch(() => ({}))) as {
    id?: unknown;
    secret?: unknown;
    app_id?: unknown;
  };

  const id = Number(body.id);
  if (!Number.isFinite(id) || id <= 0) {
    return fail(c, Err.param('Invalid policy ID'));
  }

  const policy = await ctx.policies.byId(id);
  if (!policy || policy.type !== 'onedrive') {
    return fail(c, new AppError(40035, 'Policy not found'));
  }

  const redirect = oauthCallbackUrlFor(ctx.settings.siteUrl);
  const settings = { ...(policy.settings ?? {}), od_redirect: redirect };

  try {
    await ctx.policies.update(
      id,
      { settings, bucket_name: String(body.app_id ?? '') },
      { secretKey: String(body.secret ?? '') },
    );
    await kvFor(ctx.env, 'cred').delete(`cred_od_${id}`);
    const { invalidateOdCredentialCache } = await import('../storage/onedrive');
    invalidateOdCredentialCache(id);

    const updated = await ctx.policies.byId(id);
    const { OneDriveDriver } = await import('../storage/onedrive');
    const driver = new OneDriveDriver(ctx.env, updated!);
    // state 必须签名并绑定当前管理员：回调只认这份签名，别人构造的回调验不过
    const state = await signOauthState(ctx.settings.secretKey, id, ctx.requireUser().id);
    // scope 与上游一致
    return ok(c, driver.authorizeUrl(['offline_access', 'files.readwrite.all'], state));
  } catch (e) {
    return fail(c, e);
  }
});

/** 查看授权凭证是否有效。对应 `GetOauthCredentialStatus`。 */
adminRoutes.get('/policy/oauth/status/:id', async (c) => {
  const ctx = ctxOf(c);
  const id = numericId(c.req.param('id'), (v) => ctx.codec.decodePolicyID(v));
  if (id === null) return fail(c, new AppError(40035, 'Policy not found'));

  const policy = await ctx.policies.byId(id);
  if (!policy || policy.type !== 'onedrive') {
    return fail(c, new AppError(40035, 'Policy not found'));
  }

  try {
    const { OneDriveDriver } = await import('../storage/onedrive');
    const status = await new OneDriveDriver(ctx.env, policy).credentialStatus();
    return ok(c, status);
  } catch (e) {
    return fail(c, e);
  }
});

/**
 * 处理微软回调。对应 `FinishOauthCallbackService`。
 *
 * `state` 就是策略 ID（授权 URL 里写进去的）。换到 token 后要把 refresh_token
 * **写回 `policy.access_key`**——上游在 `Credential.Refresh()` 里同样这么干
 * （`onedrive/oauth.go:122 UpdateAccessKey`）。不写回的话 Worker 重启、
 * KV 过期之后就再也刷不出新 token 了。
 */
adminRoutes.post('/policy/oauth/callback', async (c) => {
  const ctx = ctxOf(c);
  const body = (await c.req.json().catch(() => ({}))) as { code?: unknown; state?: unknown };
  if (!body.code || !body.state) {
    return fail(c, Err.param('code and state are required'));
  }

  const id = await verifyOauthState(ctx.settings.secretKey, String(body.state), ctx.requireUser().id);
  if (id === null) {
    // 不区分「过期 / 签名不对 / 换了个人」：三种都只说明这次回调不是本会话发起的
    return fail(c, new AppError(CodeInvalidSign, 'OAuth state is invalid or expired, restart the authorization'));
  }

  const policy = await ctx.policies.byId(id);
  if (!policy) return fail(c, new AppError(40035, 'Policy not found'));
  if (policy.type !== 'onedrive') {
    return fail(c, Err.param('Invalid policy type'));
  }

  try {
    const { OneDriveDriver } = await import('../storage/onedrive');
    const credential = await new OneDriveDriver(ctx.env, policy).exchangeCode(String(body.code));
    await ctx.policies.update(id, {}, { accessKey: credential.refresh_token });
    return ok(c);
  } catch (e) {
    return fail(c, Err.param(e instanceof Error ? e.message : String(e)));
  }
});

/**
 * SharePoint 站点 URL → 驱动根（`<siteId>/drive`）。对应 `GetSharePointDriverRoot`。
 * 结果会被前端塞进 `settings.od_driver`。
 */
adminRoutes.get('/policy/oauth/root/:id', async (c) => {
  const ctx = ctxOf(c);
  const id = numericId(c.req.param('id'), (v) => ctx.codec.decodePolicyID(v));
  if (id === null) return fail(c, new AppError(40035, 'Policy not found'));

  const policy = await ctx.policies.byId(id);
  if (!policy) return fail(c, new AppError(40035, 'Policy not found'));
  if (policy.type !== 'onedrive') {
    return fail(c, Err.param('Invalid policy type'));
  }

  const url = c.req.query('url');
  if (!url) return fail(c, Err.param('url is required'));

  try {
    const { OneDriveDriver } = await import('../storage/onedrive');
    const root = await new OneDriveDriver(ctx.env, policy).getSiteIdByUrl(url);
    return ok(c, root);
  } catch (e) {
    return fail(c, e);
  }
});

/**
 * 生成 OneDrive 授权链接。**边缘版保留的旧端点，上游没有。**
 * 与 `POST /policy/oauth/signin` 等价，只是不接收 App ID / Secret，
 * 直接用库里已存的凭据。留着是为了不破坏已有的运维脚本。
 */
adminRoutes.get('/policy/:id/oauth', async (c) => {
  const ctx = ctxOf(c);
  const id = numericId(c.req.param('id'), (v) => ctx.codec.decodePolicyID(v));
  if (id === null) return fail(c, new AppError(40035, 'Policy not found'));
  const policy = await ctx.policies.byId(id);
  if (!policy) return fail(c, new AppError(40035, 'Policy not found'));
  if (policy.type !== 'onedrive') {
    return fail(c, Err.param('Policy is not an OneDrive policy'));
  }

  const { OneDriveDriver } = await import('../storage/onedrive');
  const driver = new OneDriveDriver(ctx.env, policy);
  const state = await signOauthState(ctx.settings.secretKey, id, ctx.requireUser().id);
  return ok(c, driver.authorizeUrl(['offline_access', 'files.readwrite.all'], state));
});


/**
 * 测试发信。对应上游 `routers/router.go:939 tool.POST("mail")` →
 * `service/admin/tools.go:137 TestSMTPService.Test`。
 *
 * 请求体：`{ settings: {...}, to: "someone@example.com" }`。
 * `settings` 是**表单里当前的值**（未保存也生效）—— 这是「测试」的全部意义：
 * 验证你刚填的那套参数能不能发出去。所以整份 settings 都要透传给服务层，
 * 而不是只挑几个发件人字段。
 *
 * 端口非法报 40001，其余失败报 50005（都对齐上游）。
 */
adminRoutes.post('/tool/mail', async (c) => {
  const ctx = ctxOf(c);
  const body = (await c.req.json().catch(() => ({}))) as {
    settings?: Record<string, string>;
    to?: string;
  };

  if (!body.to) return fail(c, Err.param('Recipient is required'));
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(body.to)) {
    return fail(c, Err.param('Invalid email address'));
  }

  try {
    await new MailService(ctx).sendTestEmail(body.to, body.settings ?? {});
    return ok(c);
  } catch (e) {
    return fail(c, e);
  }
});

/**
 * 存量文件的媒体元数据补扫。
 *
 * `hookMediaMeta` 只在上传完成时跑一次，功能上线前传的文件永远没有元数据。
 * 这个接口按 id 升序扫描，一次最多 200 个文件，返回还剩多少；反复调到
 * `remaining === 0` 就补完了。三个 `media_meta_*` 开关全关时直接报错 ——
 * 否则会一直把同一批文件扫成 0 条，看起来像卡住了。
 */
adminRoutes.post('/media/backfill', async (c) => {
  const ctx = ctxOf(c);
  const s = ctx.settings;
  if (!s.getBool('media_meta_exif', false) && !s.getBool('media_meta_music', false) && !s.getBool('media_meta_ffprobe', false)) {
    return fail(c, Err.param('All media_meta_* switches are off, nothing to extract'));
  }
  const body = (await c.req.json().catch(() => ({}))) as {
    limit?: number;
    afterId?: number;
    /** true = 连已抽过的文件也重抽（后来才打开某个开关时用） */
    force?: boolean;
  };
  try {
    return ok(
      c,
      await backfillMediaMeta(ctx, {
        limit: body.limit,
        afterId: body.afterId,
        force: body.force === true,
      }),
    );
  } catch (e) {
    return fail(c, e);
  }
});

/**
 * 实体直链缓存清理。对应上游 `AdminClearEntityUrlCache`。
 *
 * 上游把带签名的直链缓存进 KV，所以这个按钮有意义。边缘版**不缓存直链**
 * （每次现算，见 `services/download.ts`），因此这里确实是无事可做 ——
 * 返回成功是如实回答，不是假装。
 */
// ---------------------------------------------------------------------------
// 工具端点
// ---------------------------------------------------------------------------

/**
 * WOPI discovery 探测。对应上游 `routers/router.go` `tool.GET("wopi")`：
 * 请求 `?endpoint=<WOPI 服务地址>`，服务端取 `{endpoint}/hosting/discovery`，
 * 解析 XML 成 `ViewerGroup`（对齐 `pkg/wopi/discovery.go` 的
 * `DiscoveryXmlToViewerGroup`：`embedview`/`view` → view 动作，`edit` → edit，
 * 无 ext 的 action 跳过，无有效 action 的 app 丢弃）。前端「文件预览」设置页
 * 保存 WOPI 配置前靠它验证服务可用。
 */
adminRoutes.get('/tool/wopi', async (c) => {
  const endpoint = c.req.query('endpoint')?.trim();
  if (!endpoint) return fail(c, Err.param('endpoint is required'));

  let discoveryUrl: URL;
  try {
    discoveryUrl = new URL('hosting/discovery', endpoint);
  } catch {
    return fail(c, Err.param('Invalid WOPI endpoint URL'));
  }

  let res: Response;
  try {
    // endpoint 是管理员可填的外部地址；裸 fetch 会跟随 302 到内网。
    res = await safeFetch(discoveryUrl.toString(), { signal: AbortSignal.timeout(15000) });
  } catch (e) {
    return fail(c, Err.param(`Failed to reach WOPI discovery: ${(e as Error).message}`));
  }
  if (!res.ok) {
    return fail(c, Err.param(`WOPI discovery endpoint returned HTTP ${res.status}`));
  }
  const xml = await res.text();

  const attr = (tag: string, name: string): string =>
    new RegExp(`${name}="([^"]*)"`).exec(tag)?.[1] ?? '';

  const viewers: Record<string, unknown>[] = [];
  const appRe = /<app\b([^>]*?)(?:\/>|>([\s\S]*?)<\/app>)/g;
  let m: RegExpExecArray | null;
  while ((m = appRe.exec(xml)) !== null) {
    const appTag = m[1];
    const inner = m[2] ?? '';
    const actions: Record<string, Record<string, string>> = {};
    const actionRe = /<action\b([^>]*?)\/>/g;
    let a: RegExpExecArray | null;
    while ((a = actionRe.exec(inner)) !== null) {
      const ext = attr(a[1], 'ext');
      if (!ext) continue;
      const name = attr(a[1], 'name');
      const urlsrc = attr(a[1], 'urlsrc');
      if (name === 'embedview' || name === 'view') {
        (actions[ext] ??= {}).view = urlsrc;
      } else if (name === 'edit') {
        (actions[ext] ??= {}).edit = urlsrc;
      }
    }
    const exts = Object.keys(actions);
    if (exts.length === 0) continue;
    viewers.push({
      id: crypto.randomUUID(),
      type: 'wopi',
      display_name: attr(appTag, 'name'),
      exts,
      icon: attr(appTag, 'favIconUrl'),
      wopi_actions: actions,
    });
  }

  return ok(c, { viewers });
});

/**
 * `GET /admin/tool/ftsStatus` —— 全文索引健康快照。
 *
 * 上游把索引维护藏在任务队列里，管理员只能从「重建索引」按钮猜状态；边缘版
 * 没有常驻 worker，索引失败只写 console（`hookFtsIndex` 是 fire-and-forget）。
 * 这里把「配置是否完整 / Meilisearch 活没活 / 索引里有多少文档 / 库里有多少
 * 可索引文件」摆到管理端，配了但没生效一眼可见。
 */
adminRoutes.get('/tool/ftsStatus', async (c) => {
  const ctx = ctxOf(c);
  const search = new SearchService(ctx);
  const health = await search.health();
  let dbFiles: number | null = null;
  try {
    dbFiles = await ctx.files.countIndexableFilesAll(ctx.settings.fts.tikaExts);
  } catch (e) {
    // 数据库抖动不该让「索引挂了」这个更重要的信息消失
    console.error('fts status: count indexable files failed', e);
  }
  return ok(c, {
    ...health,
    db_indexable_files: dbFiles,
    // documents 是 chunk 数，正常情况下 >= db_indexable_files。反过来
    // （库里有可索引文件、索引里 0 条）就是「配了但没索引」，最常见的故障形态。
    empty_index: health.documents === 0 && (dbFiles ?? 0) > 0,
  });
});

/**
 * `DELETE /admin/tool/entityUrlCache` —— 清理直链缓存。
 *
 * 上游在本地磁盘上缓存预签名 URL，删目录就是清理。边缘版**不缓存直链**：
 * 每次 `getUrls` 现签（`download.ts`），TTL 由 `entity_url_default_ttl` 决定，
 * 所以这里没有可清的条目。返回 `purged: 0` 而不是空 `{}`，让管理端能如实
 * 显示「0 条」，而不是看起来像清了什么。
 */
adminRoutes.delete('/tool/entityUrlCache', async (c) =>
  ok(c, { purged: 0, note: 'Edge builds sign entity URLs on demand; there is no cache to purge.' }),
);

// ---------------------------------------------------------------------------
// 未实现的工具端点
// ---------------------------------------------------------------------------

const NOT_IMPLEMENTED_ADMIN: Record<string, string> = {
  '/tool/thumbExecutable':
    'Edge 版缩略图由 Cloudflare Image Resizing 实时生成（需 zone 启用 Image Resizing），无本地可执行文件需检测。',
};

for (const [path, message] of Object.entries(NOT_IMPLEMENTED_ADMIN)) {
  adminRoutes.all(path, (c) =>
    fail(c, new AppError(CodeFeatureNotEnabled, message)),
  );
}

// 内容类管理端点（用户 / 文件 / 实体 / 分享 / 任务 / 节点 / OAuth 应用）。
// ⚠️ 必须放在本文件所有具体路由之后：Hono 按注册顺序匹配，
// `adminContentRoutes.get('/share/:id')` 会把 `/share/report` 当成
// id="report" 抢先命中，举报列表直接报 40058 Share link not found（生产实测）。
// 上面那条管理员中间件对挂载进来的路由同样生效。
adminRoutes.route('/', adminContentRoutes);

export { toByteaLiteral, GroupPermission };
