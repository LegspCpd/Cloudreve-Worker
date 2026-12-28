/**
 * 文件路由。对应 Cloudreve v4 `routers/router.go` 的 file 分组。
 *
 * 已实现的端点（路径与请求/响应字段对齐原版）：
 *   GET    /api/v4/file                      列目录 / 回收站 / 搜索
 *   GET    /api/v4/file/info                 单文件详情
 *   POST   /api/v4/file/create               新建文件夹/文件
 *   POST   /api/v4/file/rename               重命名
 *   POST   /api/v4/file/move                 移动 / 复制
 *   POST   /api/v4/file/url                  取下载/预览地址
 *   GET    /api/v4/file/thumb                缩略图地址
 *   GET    /api/v4/file/content/:id/:speed/:name   实体内容（代理下载，需签名）
 *   PUT    /api/v4/file/content              覆盖文件内容
 *   DELETE /api/v4/file                      删除（进回收站）
 *   POST   /api/v4/file/restore              从回收站恢复
 *   DELETE /api/v4/file/trash                清空回收站
 *   PATCH  /api/v4/file/metadata             修改元数据
 *   PATCH  /api/v4/file/view                 保存目录视图
 *   PUT    /api/v4/file/upload               创建上传会话
 *   POST   /api/v4/file/upload/:sid/:index   上传分片
 *   DELETE /api/v4/file/upload               取消上传
 *   PUT|DELETE /api/v4/file/pin              固定 / 取消固定
 *   PUT    /api/v4/file/source               创建直链
 *   DELETE /api/v4/file/source/:id           删除直链
 */
import { Hono } from 'hono';
import { assertSafeRemoteUrl, safeFetch } from '../lib/ssrf';
import { safeRedirectUrl } from '../lib/redirect';
import type { Context } from 'hono';
import type { AppBindings, AppRequest } from '../middleware/app';
import { ctxOf } from '../middleware/app';
import { fail, ok } from '../lib/response';
import { kvFor } from '../lib/kvRouter';
import { edgeCacheMatch, edgeCachePut } from '../lib/edgeCache';
import type { AppContext } from '../services/context';
import type { EncryptMetadata, FileRow } from '../db/types';
import { decryptFull, importCtrKey, deriveFileMasterKeys, resolveFileKey } from '../lib/encCrypto';
import { decryptAeadStream } from '../lib/encAead';
import { AppContext as AppContextClass } from '../services/context';
import { FileSystemService } from '../services/fs';
import { parseFileViewers } from '../settings/fileViewers';
import { SearchService } from '../services/search';
import { hookMediaMeta } from '../services/media/indexer';
import { relativeTargetName } from '../services/wopi-relative';
import { extractCover } from '../services/media/cover';
import { UploadService } from '../services/upload';
import { DownloadService } from '../services/download';
import { UserService } from '../services/user';
import { subscribe, type FsEvent } from '../services/events';
import { WorkflowService } from '../services/workflow';
import {
  ZipIOError,
  type ArchiveEntry,
  type RangeReader,
} from '../lib/zipread';
import {
  detectArchiveFormat,
  listArchive,
  type ArchiveSource,
} from '../lib/archive';
import { createZipStream } from '../lib/zip';
import { drain, nameDecoder } from '../services/workflow';
import { URI, validateName } from '../services/uri';
import { FileType } from '../lib/boolset';
import {
  AppError,
  CodeEncryptError,
  CodeFeatureNotEnabled,
  CodeNotFound,
  CodeRootProtected,
  Err,
  RangeNotSatisfiable,
} from '../lib/errors';
import { attachmentDisposition, safeContentType } from '../lib/disposition';
import { checkEmojiPatch } from '../lib/emojiPresets';
import { timingSafeEqual } from '../lib/crypto';
import { acquireLock, forceReleaseLocks, readLock, releaseLock } from '../lib/atomicLock';
import { throttleStream } from '../lib/throttle';
import { sseClientId } from '../lib/sse';

export const fileRoutes = new Hono<AppBindings>();

/**
 * 语义上是「读」的写方法端点：下载地址、预览会话、目录视图偏好。
 * 它们用 POST 只是为了传参，OAuth 只读客户端（Files.Read）也该能用。
 */
const FILE_READ_ONLY_POSTS = new Set(['/url', '/viewerSession', '/view']);

/**
 * OAuth scope 校验。
 *
 * 对应上游 `routers/router.go:606` —— `file` 分组整体挂 `RequiredScopes(Files.Read)`，
 * 写路由再叠加 `Files.Write`（`checkScope` 里 `.Write` 隐式包含对应的 `.Read`）。
 * 原来只查了写路径的 Files.Write：一个只授 `openid profile` 的 token 能
 * `GET /file` 列全盘、`POST /file/url` 签出全盘下载地址 —— 这些读权限从未
 * 被同意过（S26）。
 * 内置登录签发的 token 没有 scopes，不受影响。
 */
fileRoutes.use('*', async (c, next) => {
  const ctx = ctxOf(c);
  if (!ctx.hasScopes(['Files.Read'])) {
    return fail(c, Err.scopeInsufficient('Files.Read'));
  }
  const method = c.req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD') return next();
  const path = c.req.path.replace(/^\/api\/v4\/file/, '') || '/';
  if (FILE_READ_ONLY_POSTS.has(path) || path.startsWith('/wopi/')) return next();
  if (!ctx.hasScopes(['Files.Write'])) {
    return fail(c, Err.scopeInsufficient('Files.Write'));
  }
  await next();
});

/** 统一的「需要登录」守卫 */
function guard(c: AppRequest): boolean {
  return Boolean(ctxOf(c).user);
}

// ---------------------------------------------------------------------------
// 列表
// ---------------------------------------------------------------------------

fileRoutes.get('/', async (c) => {
  const ctx = ctxOf(c);

  const rawUri = c.req.query('uri');
  if (!rawUri) return fail(c, Err.param('uri is required'));

  let uri: URI;
  try {
    uri = URI.parse(rawUri);
  } catch {
    return fail(c, Err.param('Invalid uri'));
  }

  // 这里**不能**一刀切要求登录：匿名访问分享目录是合法路径（原版靠匿名用户组放行，
  // share navigator 自己会校验密码与 ShareDownload 权限）。
  // my / trash 的登录要求由 resolveMy / resolveTrash 内部抛 401。

  const page = Math.max(0, Number(c.req.query('page') ?? 0) || 0);
  const pageSize = Number(c.req.query('page_size') ?? 0) || 0;
  const orderBy = c.req.query('order_by') ?? '';
  const orderDirection = c.req.query('order_direction') ?? '';
  const typeRaw = c.req.query('type');

  let typeFilter: number | null = null;
  if (typeRaw === 'file') typeFilter = FileType.File;
  else if (typeRaw === 'folder') typeFilter = FileType.Folder;

  try {
    const service = new FileSystemService(ctx);
    const res = await service.list(uri, { page, pageSize, orderBy, orderDirection, typeFilter });
    return ok(c, res);
  } catch (e) {
    return fail(c, e);
  }
});

fileRoutes.get('/info', async (c) => {
  const ctx = ctxOf(c);

  const rawUri = c.req.query('uri');
  const idHash = c.req.query('id');
  const extended = c.req.query('extended') === 'true';
  const wantSummary = c.req.query('folder_summary') === 'true';

  const service = new FileSystemService(ctx);
  try {
    let file;
    if (rawUri) {
      // 走 navigator：分享要过密码与权限，my 要求是本人
      file = await service.mustResolve(URI.parse(rawUri));
    } else if (idHash) {
      const id = ctx.codec.decodeFileID(idHash);
      if (id === null) throw Err.fileNotFound();
      const target = await ctx.files.byId(id);
      if (!target || target.owner_id !== ctx.requireUser().id) throw Err.fileNotFound();
      // 与原版 `GetFileInfoService.Get` 一致：id 先还原成 URI（`m.TraverseFile`），
      // 再交给 navigator 做权限校验 —— 否则就是凭 hashid 越权读元数据。
      const backUri = service.isInTrash(target)
        ? URI.trash(target.name)
        : URI.my(await service.pathOf(target));
      file = await service.mustResolve(backUri);
      if (file.id !== id) throw Err.fileNotFound();
    } else {
      return fail(c, Err.param('uri or id is required'));
    }
    // 必须把「请求视角」传进响应构造：分享 URI 要走分享视图的 path 与
    // capability。不传的话 buildFileResponse 会回落到属主视角
    // （`cloudreve://my/<path>` + my 的能力位），前端拿这个 path 导航会跳到
    // 「我的文件」（匿名访客进不去），表现就是分享链接「点开就失效」。
    const info = await service.buildFileResponse(file, {
      extended,
      folderSummary: wantSummary,
      uri: rawUri ? URI.parse(rawUri) : undefined,
    });
    // metadata 必须回填（上游 service/explorer/response.go:428 的
    // BuildFileResponse 对 info 路径也总是填）：列表路径自己批量填了，info
    // 这里原来恒为 {}，前端详情页/视频封面（thumb:cover 等存在 metadata 里）
    // 全部拿不到。含私密键（第二个参数 true），与列表行为一致。
    for (const m of await ctx.metadata.listByFile(file.id, true)) {
      info.metadata[m.name] = m.value;
    }
    return ok(c, info);
  } catch (e) {
    return fail(c, e);
  }
});

// ---------------------------------------------------------------------------
// 创建 / 重命名 / 移动
// ---------------------------------------------------------------------------

fileRoutes.post('/create', async (c) => {
  const ctx = ctxOf(c);
  if (!ctx.user) return fail(c, Err.loginRequired());
  const body = (await c.req.json().catch(() => ({}))) as {
    uri?: string;
    type?: string;
    metadata?: Record<string, string>;
    err_on_conflict?: boolean;
    /** Pro：显式指定上传策略（属主在组策略集内自选）。不传则继承父目录绑定策略。 */
    policy_id?: number;
  };
  if (!body.uri || !body.type) return fail(c, Err.param('uri and type are required'));
  if (body.type !== 'file' && body.type !== 'folder') {
    return fail(c, Err.param('type must be "file" or "folder"'));
  }
  try {
    const res = await new FileSystemService(ctx).create(URI.parse(body.uri), body.type, {
      metadata: body.metadata,
      errOnConflict: body.err_on_conflict,
      policyId: body.policy_id != null ? ctx.codec.decodePolicyID(String(body.policy_id)) ?? undefined : undefined,
    });
    return ok(c, res);
  } catch (e) {
    return fail(c, e);
  }
});

fileRoutes.post('/rename', async (c) => {
  const ctx = ctxOf(c);
  if (!ctx.user) return fail(c, Err.loginRequired());
  const body = (await c.req.json().catch(() => ({}))) as {
    uri?: string;
    new_name?: string;
    /** 可选：发起请求时看到的文件 id（hashid），防止超时重试误伤同名新文件 */
    expected_id?: string;
  };
  if (!body.uri || !body.new_name) {
    return fail(c, Err.param('uri and new_name are required'));
  }
  try {
    // 传了却解不出来 = 客户端数据坏了，按参数错误处理，不要悄悄跳过校验
    let expectedId: number | null | undefined;
    if (body.expected_id != null) {
      expectedId = ctx.codec.decodeFileID(body.expected_id);
      if (expectedId === null) return fail(c, Err.param('invalid expected_id'));
    }
    const res = await new FileSystemService(ctx).rename(
      URI.parse(body.uri),
      body.new_name,
      expectedId,
    );
    return ok(c, res);
  } catch (e) {
    return fail(c, e);
  }
});

/**
 * Pro：为文件/目录绑定存储策略。
 * - 目录：设为该目录的「默认策略」，其下新建文件会继承（见 FileSystemService.create）。
 * - 文件：只改 `storage_policy_files` 归属，不搬动已有对象（需搬对象用 /file/transfer）。
 * 目标策略必须属于当前用户组的策略集，越界抛 40035。
 */
fileRoutes.post('/policy', async (c) => {
  const ctx = ctxOf(c);
  if (!ctx.user) return fail(c, Err.loginRequired());
  const body = (await c.req.json().catch(() => ({}))) as { uris?: string[]; policy_id?: number };
  if (!body.uris?.length || body.policy_id == null) {
    return fail(c, Err.param('uris and policy_id are required'));
  }
  if (body.uris.length > ctx.settings.maxBatchedFile) {
    return fail(c, new AppError(40074, 'Too many uris'));
  }
  try {
    const service = new FileSystemService(ctx);
    const policyId = ctx.codec.decodePolicyID(String(body.policy_id));
    if (policyId == null) return fail(c, Err.param('invalid policy_id'));
    const updated = await service.bindPolicy(
      body.uris.map((u) => URI.parse(u)),
      policyId,
    );
    return ok(c, { updated, policy_id: body.policy_id });
  } catch (e) {
    return fail(c, e);
  }
});

/**
 * Pro：把文件/目录的物理对象转移到目标存储策略（真实搬 blob）。
 * 与 /file/policy 不同，这里会跨后端读旧对象、写新后端、删旧的。
 */
fileRoutes.post('/transfer', async (c) => {
  const ctx = ctxOf(c);
  if (!ctx.user) return fail(c, Err.loginRequired());
  const body = (await c.req.json().catch(() => ({}))) as { uris?: string[]; policy_id?: number };
  if (!body.uris?.length || body.policy_id == null) {
    return fail(c, Err.param('uris and policy_id are required'));
  }
  if (body.uris.length > ctx.settings.maxBatchedFile) {
    return fail(c, new AppError(40074, 'Too many uris'));
  }
  try {
    const service = new FileSystemService(ctx);
    const policyId = ctx.codec.decodePolicyID(String(body.policy_id));
    if (policyId == null) return fail(c, Err.param('invalid policy_id'));
    await service.transferPolicy(
      body.uris.map((u) => URI.parse(u)),
      policyId,
    );
    return ok(c, { transferred: body.uris.length, policy_id: body.policy_id });
  } catch (e) {
    return fail(c, e);
  }
});

fileRoutes.post('/move', async (c) => {
  const ctx = ctxOf(c);
  if (!ctx.user) return fail(c, Err.loginRequired());
  const body = (await c.req.json().catch(() => ({}))) as {
    uris?: string[];
    dst?: string;
    copy?: boolean;
    /** 可选：与 uris 一一对应的文件 id（hashid），见 issue #3565 */
    expected_ids?: string[];
  };
  if (!body.uris?.length || !body.dst) {
    return fail(c, Err.param('uris and dst are required'));
  }
  if (body.uris.length > ctx.settings.maxBatchedFile) {
    return fail(c, new AppError(40074, 'Too many uris'));
  }
  try {
    let expectedIds: Array<number | null> | undefined;
    if (body.expected_ids != null) {
      if (body.expected_ids.length !== body.uris.length) {
        return fail(c, Err.param('expected_ids must match uris'));
      }
      expectedIds = body.expected_ids.map((raw) => ctx.codec.decodeFileID(raw));
      if (expectedIds.some((id) => id === null)) {
        return fail(c, Err.param('invalid expected_ids'));
      }
    }
    const service = new FileSystemService(ctx);
    await service.moveOrCopy(
      body.uris.map((u) => URI.parse(u)),
      URI.parse(body.dst),
      body.copy === true,
      undefined,
      expectedIds,
    );
    return ok(c);
  } catch (e) {
    return fail(c, e);
  }
});

// ---------------------------------------------------------------------------
// 下载地址
// ---------------------------------------------------------------------------

fileRoutes.post('/url', async (c) => {
  const ctx = ctxOf(c);
  const body = (await c.req.json().catch(() => ({}))) as {
    uris?: string[];
    download?: boolean;
    redirect?: boolean;
    entity?: string;
    no_cache?: boolean;
    archive?: boolean;
  };
  if (!body.uris?.length) return fail(c, Err.param('uris is required'));
  // 批量上限：缺了它一个请求就能让边缘对每条 URI 各解析/签名一次，
  // 是唯一一个连非空校验都没有的 uris 端点（会直接 TypeError）。
  if (body.uris.length > ctx.settings.maxBatchedFile) {
    return fail(c, new AppError(40074, 'Too many uris'));
  }

  try {
    const service = new FileSystemService(ctx);
    const download = new DownloadService(ctx, service);

    // 打包下载：返回一个签名过的 archive.zip 临时地址（上游 GetArchiveDownloadSession）
    if (body.archive) {
      return ok(c, await download.archiveDownload(body.uris.map((u) => URI.parse(u))));
    }

    const res = await download.getUrls(
      body.uris.map((u) => URI.parse(u)),
      { download: body.download, entity: body.entity, noCache: body.no_cache },
    );

    // 单个 uri 且要求 redirect 时直接 302（原版行为）
    if (body.redirect && body.uris.length === 1 && res.urls[0]) {
      return c.redirect(safeRedirectUrl(res.urls[0].url), 302);
    }
    return ok(c, res);
  } catch (e) {
    return fail(c, e);
  }
});

fileRoutes.get('/thumb', async (c) => {
  const ctx = ctxOf(c);
  const rawUri = c.req.query('uri');
  if (!rawUri) return fail(c, Err.param('uri is required'));
  try {
    const service = new FileSystemService(ctx);
    const download = new DownloadService(ctx, service);
    return ok(c, await download.thumb(URI.parse(rawUri)));
  } catch (e) {
    return fail(c, e);
  }
});

/**
 * 缩略图实际成像端点（GET）。由 `download.thumb()` 生成带签名 `src` 的 URL，
 * 浏览器以 `<img src>` 拉取。这里取出 `src`（已 HMAC 签名防篡改），用
 * Cloudflare Image Resizing 实时缩放后返回。
 *
 * 需要站点所在 zone 启用 Image Resizing 付费附加项；未启用（或缩放失败）时
 * 回退为原图（浏览器按 CSS 缩放），缩略图依然可用。
 */
fileRoutes.get('/thumbimg', async (c) => {
  const ctx = ctxOf(c);
  const src = c.req.query('src');
  const sign = c.req.query('sign');
  // 尺寸只接受 1..2048 的整数（签名覆盖它，非法值直接对不上签名）
  const dim = (raw: string | undefined): number => {
    const n = Number.parseInt(raw ?? '0', 10);
    return Number.isFinite(n) && n > 0 && n <= 2048 ? n : 0;
  };
  const w = dim(c.req.query('w'));
  const h = dim(c.req.query('h'));
  if (!src || !sign) return fail(c, Err.param('missing src or sign'));
  try {
    // 签名覆盖 src|w|h：缓存键里的 w/h 必须受签名保护（S18）
    await ctx.signer.check(`${src}|${w}|${h}`, sign);
    // src 受 HMAC 保护，但可能指向外部存储的自定义域名；补一道初始 URL
    // 校验，避免平台把畸形/内网地址签进 URL 后被直接 fetch。
    assertSafeRemoteUrl(src);
  } catch {
    return fail(c, Err.noPermission());
  }

  // 缩略图边缘缓存：列表页一次拉几十张，全部走 Worker 实时缩放是最重的
  // 回源热点。键规范化为「去 sign 后的稳定 URL」，签名轮换不影响命中。
  const u = new URL(c.req.url);
  const cacheKey = `/__edge_cache__/thumbimg?src=${encodeURIComponent(src)}&w=${w}&h=${h}`;
  const hit = await edgeCacheMatch(u.origin, cacheKey);
  if (hit) return hit;

  const opts: RequestInit & { cf?: { image?: Record<string, unknown> } } = { method: 'GET' };
  if (w > 0 && h > 0) opts.cf = { image: { width: w, height: h, fit: 'cover' } };

  // 每一跳都过 SSRF 校验（safeFetch 手动跟随重定向）。原来直接 fetch 会自动跟随：
  // 签名 src 指向的站点可以 302 到内网/元数据地址，绕过初始 URL 校验。
  let res: Response;
  try {
    res = await safeFetch(src, opts);
    if (!res.ok && opts.cf) {
      // Image Resizing 不可用 / 失败 → 回退原图
      res = await safeFetch(src);
    }
  } catch {
    return fail(c, new AppError(502, 'image source unavailable'));
  }
  if (!res.ok) {
    return fail(c, new AppError(res.status, 'image source unavailable'));
  }

  const headers = new Headers();
  // 存储侧 Content-Type 来自上传时客户端声明（S3/R2 都存这份元数据，可被
  // 写成 text/html）。本端点**同源直出**且把响应边缘缓存 24h —— 原样回显
  // 就是存储型 XSS（上传 evil.png + mime_type:text/html → 受害者打开就是
  // 本站脚本）。走与 /file/content 同一套安全归一：可执行类型拒绝，SVG 加
  // CSP 沙箱，其余按图片放行。
  const ct = res.headers.get('content-type');
  let srcPath = '';
  try {
    srcPath = new URL(src).pathname;
  } catch {
    /* src 经签名校验后一般能 parse；失败就让 safeContentType 只看 ct */
  }
  const safe = safeContentType(ct ?? undefined, srcPath);
  if (safe.forceAttachment) {
    // 可执行类型（HTML/JS/XML…）不是合法图片来源：不回源内容，直接 404。
    await res.body?.cancel().catch(() => undefined);
    return fail(c, Err.fileNotFound(), 404);
  }
  headers.set('content-type', safe.contentType);
  for (const [hk, hv] of Object.entries(safe.extraHeaders)) headers.set(hk, hv);
  headers.set('cache-control', 'public, max-age=86400');
  const disposition = res.headers.get('content-disposition');
  if (disposition) headers.set('content-disposition', disposition);
  // 先 clone 再拆流：res.body 一旦交给 out 就被锁定，届时再 clone 会抛错
  edgeCachePut(
    ctx.waitUntil,
    u.origin,
    cacheKey,
    new Response(res.clone().body, { status: 200, headers }),
    86400,
  );
  return new Response(res.body, { status: 200, headers });
});

/**
 * 音乐封面成像端点（GET）。由 `download.thumb()` 对 mp3/m4a 生成带签名的
 * URL，这里实时从实体的内嵌标签（ID3 APIC / M4A covr）里读出图片字节。
 * Workers 跑不了 ffprobe，但内嵌封面就是一段 JPEG/PNG 字节，纯 JS 即可取。
 *
 * 路径带 entityHash，签名覆盖 pathname；命中边缘缓存后不再回源解析。
 */
fileRoutes.get('/thumbcover/:id/:name', async (c) => {
  const ctx = ctxOf(c);
  const entityHash = c.req.param('id') ?? '';
  const name = c.req.param('name') ?? '';
  const sign = c.req.query('sign');
  if (!sign) return fail(c, Err.param('missing sign'));
  try {
    await ctx.signer.check(new URL(c.req.url).pathname, sign);
  } catch {
    return fail(c, Err.noPermission());
  }

  const entityId = ctx.codec.decodeEntityID(entityHash);
  if (entityId === null) return fail(c, Err.fileNotFound());
  const u = new URL(c.req.url);
  const cacheKey = `/__edge_cache__/thumbcover/${entityHash}`;
  const hit = await edgeCacheMatch(u.origin, cacheKey);
  if (hit) return hit;

  try {
    const entity = await ctx.entities.byId(entityId);
    if (!entity) return fail(c, Err.fileNotFound());
    const cover = await extractCover(ctx, entity, name);
    if (!cover) return fail(c, Err.fileNotFound());

    const headers = new Headers();
    headers.set('Content-Type', cover.contentType);
    headers.set('Content-Length', String(cover.bytes.byteLength));
    headers.set('Cache-Control', 'public, max-age=86400');
    headers.set('X-Content-Type-Options', 'nosniff');
    const body = new Uint8Array(cover.bytes);
    const res = new Response(body.buffer as ArrayBuffer, { status: 200, headers });
    edgeCachePut(ctx.waitUntil, u.origin, cacheKey, res.clone(), 86400);
    return res;
  } catch (e) {
    return fail(c, e);
  }
});

/**
 * 视频封面收录（POST）。由前端注入的脚本在播放器出第一帧时截一张图回传。
 *
 * Workers 里没有 ffmpeg、也没有 H.264 解码器，服务端截帧做不到；但播放器
 * 本身已经把视频解出来了 —— 让浏览器把那一帧画到 canvas 上再传回来，
 * 就得到真正的「首帧缩略图」，之后的列表页直接用它。
 *
 * 请求体 `{ uri: "cloudreve://my/a.mp4", data: "data:image/jpeg;base64,..." }`
 * （也接受 `entity: <entityHash>`，两者的来源场景不同：页面脚本手上只有
 * URI，别的地方可能只有实体哈希）。只认文件属主（管理员也行），封面存在
 * metadata 的 `thumb:cover`。
 */
fileRoutes.post('/videocover', async (c) => {
  const ctx = ctxOf(c);
  if (!guard(c)) return fail(c, Err.loginRequired());
  const body = (await c.req.json().catch(() => ({}))) as {
    uri?: string;
    entity?: string;
    data?: string;
  };
  if ((!body.uri && !body.entity) || !body.data) {
    return fail(c, Err.param('uri or entity is required'));
  }

  const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=\s]+)$/.exec(body.data);
  if (!m) return fail(c, Err.param('data must be an image data URL'));
  const mime = `image/${m[1]}`;
  let bytes: Uint8Array;
  try {
    const bin = atob(m[2]!.replace(/\s+/g, ''));
    bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
  } catch {
    return fail(c, Err.param('data is not valid base64'));
  }
  // 一张 640x360 的 JPEG 通常 < 40KB；给到 256KB 已经够宽容
  if (bytes.byteLength > 256 * 1024) return fail(c, Err.param('cover image is too large'));

  let fileId: number;
  let ownerId: number;
  if (body.uri) {
    // URI 走导航器解析，顺带把权限判掉（别人的 URI 根本解析不出来）
    let row: FileRow | null = null;
    try {
      row = await new FileSystemService(ctx).resolve(URI.parse(body.uri));
    } catch {
      row = null;
    }
    if (!row || row.type !== FileType.File) return fail(c, Err.fileNotFound());
    fileId = row.id;
    ownerId = row.owner_id;
  } else {
    // 按实体哈希反查文件。走 file_entities 而不是 files.primary_entity：
    // 播放器可能放的是历史版本，那时 primary_entity 指向的是最新版实体。
    const entityId = ctx.codec.decodeEntityID(body.entity!);
    if (entityId === null) return fail(c, Err.fileNotFound());
    const found = (await ctx.sql`
      SELECT f.id, f.owner_id FROM file_entities fe
      JOIN files f ON f.id = fe.file_id
      WHERE fe.entity_id = ${entityId} LIMIT 1
    `) as unknown as Array<{ id: number; owner_id: number }>;
    if (!found[0]) return fail(c, Err.fileNotFound());
    fileId = found[0].id;
    ownerId = found[0].owner_id;
  }
  if (ownerId !== ctx.requireUser().id && !ctx.isAdmin) return fail(c, Err.noPermission());

  await ctx.metadata.upsert(fileId, 'thumb:cover', `data:${mime};base64,${m[2]!.replace(/\s+/g, '')}`, true);
  // 缩略图是按需现算的（`DownloadService.thumb`），不进列表缓存；这里不用
  // bumpAuthEpoch —— 播一个视频就让整页列表缓存失效不值当。
  return ok(c);
});

/**
 * 视频封面成像端点（GET）。签名规则与音乐封面一致（签名覆盖 pathname），
 * 命中边缘缓存后不再回源读库。
 */
fileRoutes.get('/videocover/:id/:name', async (c) => {
  const ctx = ctxOf(c);
  const entityHash = c.req.param('id') ?? '';
  const sign = c.req.query('sign');
  if (!sign) return fail(c, Err.param('missing sign'));
  try {
    await ctx.signer.check(new URL(c.req.url).pathname, sign);
  } catch {
    return fail(c, Err.noPermission());
  }

  const entityId = ctx.codec.decodeEntityID(entityHash);
  if (entityId === null) return fail(c, Err.fileNotFound());
  const u = new URL(c.req.url);
  const cacheKey = `/__edge_cache__/videocover/${entityHash}`;
  const hit = await edgeCacheMatch(u.origin, cacheKey);
  if (hit) return hit;

  try {
    const rows = (await ctx.sql`
      SELECT id FROM files WHERE primary_entity = ${entityId} LIMIT 1
    `) as unknown as Array<{ id: number }>;
    if (!rows[0]) return fail(c, Err.fileNotFound());
    const meta = await ctx.metadata.listByFile(rows[0].id, false);
    const cover = meta.find((mm) => mm.name === 'thumb:cover')?.value;
    if (!cover) return fail(c, Err.fileNotFound());
    // 只认图片 MIME：`thumb:cover` 存在 metadata 里，属主可以用
    // `PATCH /file/metadata` 把它改成 `data:text/html;base64,…` —— 原样回显
    // 就是同源存储型 XSS（且边缘缓存 24h）。POST /file/videocover 的写入口
    // 只收 image/(jpeg|png|webp)，读入口必须同样只认图片。
    const mm = /^data:(image\/(?:jpeg|png|webp|gif|avif));base64,([A-Za-z0-9+/=\s]+)$/.exec(cover);
    if (!mm) return fail(c, Err.fileNotFound());
    const bin = atob(mm[2]!);
    const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));

    const headers = new Headers();
    headers.set('Content-Type', mm[1]!);
    headers.set('Content-Length', String(bytes.byteLength));
    headers.set('Cache-Control', 'public, max-age=86400');
    headers.set('X-Content-Type-Options', 'nosniff');
    const res = new Response(bytes.buffer as ArrayBuffer, { status: 200, headers });
    edgeCachePut(ctx.waitUntil, u.origin, cacheKey, res.clone(), 86400);
    return res;
  } catch (e) {
    return fail(c, e);
  }
});

/**
 * 从 `bytes a-b/total` 形式的 Content-Range 里算出本次返回的字节数。
 *
 * 206 响应的 Content-Length 必须是**这一段**的长度，不是对象总大小。
 * 驱动返回的 `content.size` 在带 Range 时是总大小（S3 取 `content-range`
 * 的 total 段、OneDrive 取 Graph 的 size），直接拿它当 Content-Length 会让
 * 断点续传的客户端一直等后面永远不来的字节。
 */
function contentRangeLength(contentRange: string): number | null {
  const m = /^bytes\s+(\d+)-(\d+)\//i.exec(contentRange.trim());
  if (!m) return null;
  const start = Number(m[1]);
  const end = Number(m[2]);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  return end - start + 1;
}

/**
 * 内容响应的跨域策略：只对部署自己的源（siteURL 列表 + FRONTEND_URL）反射
 * Origin，其余一律不给 CORS 头。第三方站点的 <img>/<video>/直链嵌入**不需要**
 * CORS 头也能展示；需要跨域 JS fetch 才需要 —— 那正是「签名 URL 泄漏后被
 * 其它页面读取」的路径，不该用 `*` 把它放大。分离部署的前端（FRONTEND_URL）
 * 与反代同源场景不受影响。
 */
function contentCorsOrigin(c: AppRequest, ctx: AppContext): string | null {
  const origin = c.req.header('Origin');
  if (!origin) return null;
  const allowed = new Set<string>();
  for (const raw of [ctx.settings.siteUrl, c.env.FRONTEND_URL ?? '']) {
    for (const u of raw.split(',').map((x) => x.trim()).filter(Boolean)) {
      try {
        allowed.add(new URL(u).origin);
      } catch {
        // 非法配置项跳过
      }
    }
  }
  return allowed.has(origin) ? origin : null;
}

/**
 * 实体内容分发（代理下载）。
 * 需要 URL 签名；支持 Range，便于视频拖动。
 */
const serveContent = async (c: AppRequest) => {
  const ctx = ctxOf(c);
  const entityHash = c.req.param('id') ?? '';
  const name = c.req.param('name') ?? '';

  // 校验签名：路径参与签名，query 里的 sign 本身不参与
  const url = new URL(c.req.url);
  const sign = url.searchParams.get('sign');
  if (!sign) {
    const authHeader = c.req.header('Authorization');
    if (!authHeader?.startsWith('Bearer Cr ')) {
      return fail(c, new AppError(403, 'authorization header is missing'));
    }
    try {
      await ctx.signer.check(url.pathname, authHeader.slice('Bearer Cr '.length));
    } catch (e) {
      return fail(c, e);
    }
  } else {
    try {
      await ctx.signer.check(url.pathname, sign);
    } catch (e) {
      return fail(c, e);
    }
  }

  try {
    const service = new FileSystemService(ctx);
    const download = new DownloadService(ctx, service);
    // 边缘 CDN 缓存：策略开关在 serveEntity 内判定（policy.settings.edge_cache）；
    // HEAD 请求无响应体，不参与缓存。
    const edgeCache =
      c.req.method === 'HEAD'
        ? undefined
        : { origin: url.origin, waitUntil: ctx.waitUntil };
    const content = await download.serveEntity(
      entityHash,
      name,
      c.req.header('Range') ?? null,
      edgeCache,
      c.req.method === 'HEAD',
    );

    const headers = new Headers();
    // 客户端声明的 Content-Type 不可信：HTML/SVG 同源直出就是存储型 XSS。
    // 归一化后，可执行类型降级为纯文本 + attachment，SVG 加 CSP sandbox。
    const safe = safeContentType(content.contentType, name);
    headers.set('Content-Type', safe.contentType);
    for (const [k, v] of Object.entries(safe.extraHeaders)) headers.set(k, v);
    if (safe.forceAttachment) headers.set('Content-Disposition', attachmentDisposition(name));
    headers.set('Accept-Ranges', 'bytes');
    if (content.contentRange) {
      headers.set('Content-Range', content.contentRange);
      // 206 的 Content-Length 取本段长度，取不到再退回总大小
      headers.set(
        'Content-Length',
        String(contentRangeLength(content.contentRange) ?? content.size),
      );
    } else {
      headers.set('Content-Length', String(content.size));
    }
    // 跨域策略见 contentCorsOrigin：反射部署自身源，其它不给 CORS 头
    const corsOrigin = contentCorsOrigin(c, ctx);
    if (corsOrigin) {
      headers.set('Access-Control-Allow-Origin', corsOrigin);
      headers.append('Vary', 'Origin');
    }
    headers.set('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Content-Disposition');

    // 强制下载（上游 IsDownloadQuery="download"，非空即真 → attachment 头）。
    // 没有它，JSON/文本等浏览器可渲染的类型会在新标签页直接打开而非下载。
    if (url.searchParams.get('download')) {
      headers.set('Content-Disposition', attachmentDisposition(name));
    }

    if (c.req.method === 'HEAD') {
      // HEAD 必须和同条件下的 GET 返回相同状态码：带 Range 时是 206，
      // 否则 Content-Range + 部分 Content-Length 配 200 是自相矛盾的响应。
      // 多区间 Range（multipart/byteranges）没有单一 Content-Range，也算 206。
      const partial = Boolean(content.contentRange) || content.multipart === true;
      return new Response(null, { status: partial ? 206 : 200, headers });
    }
    // 限速：代理 URL 的 :speed 段（铸造时编入属主组限速，字节/秒），0 = 不限
    const speed = Number(c.req.param('speed')) || 0;
    const body = speed > 0 ? throttleStream(content.body, speed) : content.body;
    return new Response(body, {
      status: Boolean(content.contentRange) || content.multipart === true ? 206 : 200,
      headers,
    });
  } catch (e) {
    // Range 越界必须是真正的 HTTP 416 + `Content-Range: bytes */总长`：
    // 本站默认的错误信封是「HTTP 200 + 业务码」，播放器和下载器识别不了，
    // 会当成「这段没拿到」无限重试。
    if (e instanceof RangeNotSatisfiable) {
      const corsOrigin = contentCorsOrigin(c, ctx);
      const corsHeaders: Record<string, string> = {
        'Accept-Ranges': 'bytes',
        'Content-Range': `bytes */${e.totalSize}`,
      };
      if (corsOrigin) {
        corsHeaders['Access-Control-Allow-Origin'] = corsOrigin;
        corsHeaders['Vary'] = 'Origin';
      }
      return new Response(null, {
        status: 416,
        headers: corsHeaders,
      });
    }
    return fail(c, e);
  }
};

fileRoutes.get('/content/:id/:speed/:name', serveContent);
fileRoutes.on('HEAD', '/content/:id/:speed/:name', serveContent);

/** CORS 预检 */
fileRoutes.options('/content/*', (c) => {
  const corsOrigin = contentCorsOrigin(c, ctxOf(c));
  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Max-Age': '86400',
  };
  if (corsOrigin) {
    headers['Access-Control-Allow-Origin'] = corsOrigin;
    headers['Vary'] = 'Origin';
  }
  return new Response(null, { status: 204, headers });
});

/** 覆盖文件内容（PUT 原始字节流） */
fileRoutes.put('/content', async (c) => {
  const ctx = ctxOf(c);
  if (!ctx.user) return fail(c, Err.loginRequired());
  const rawUri = c.req.query('uri');
  if (!rawUri) return fail(c, Err.param('uri is required'));

  const body = c.req.raw.body;
  if (!body) return fail(c, Err.param('Request body is required'));

  try {
    const service = new FileSystemService(ctx);
    const upload = new UploadService(ctx, service);
    upload.onUploadFinished = (file) => hookAfterUpload(c, ctx, file);
    await upload.overwriteContent(URI.parse(rawUri), body, Number(c.req.header('Content-Length') ?? 0), c.req.header('Content-Type') ?? '', {
      previous: c.req.query('previous') ?? undefined,
    });
    // 前端 sendUpdateFile 期望拿到保存后的文件对象（FileResponse）：
    // savedFile.primary_entity 驱动编辑器版本号与列表刷新，返回空体会让
    // 「已保存」提示与版本更新全部失效（上游 UpdateContent 返回文件）。
    // 注意 mustResolve 重取一次 —— 上面刚换过 primary_entity，旧行是脏的。
    const fresh = await service.mustResolve(URI.parse(rawUri));
    return ok(c, await service.buildFileResponse(fresh));
  } catch (e) {
    return fail(c, e);
  }
});

// ---------------------------------------------------------------------------
// 删除 / 恢复 / 清空
// ---------------------------------------------------------------------------

fileRoutes.delete('/', async (c) => {
  const ctx = ctxOf(c);
  if (!ctx.user) return fail(c, Err.loginRequired());
  const body = (await c.req.json().catch(() => ({}))) as {
    uris?: string[];
    unlink?: boolean;
    skip_soft_delete?: boolean;
  };
  if (!Array.isArray(body?.uris) || !body.uris.length) return fail(c, Err.param('uris is required'));
  if ((body.unlink !== undefined && typeof body.unlink !== 'boolean') ||
      (body.skip_soft_delete !== undefined && typeof body.skip_soft_delete !== 'boolean')) {
    return fail(c, Err.param('Deletion options must be boolean'));
  }
  // 批量上限：与其它 uris 端点保持一致。缺了它，一个请求就能让边缘把
  // 每条 URI 各做一次解析/查库（/metadata 还是 for 循环逐个写），
  // 既放大延迟也放大连接占用。
  if (body.uris.length > ctx.settings.maxBatchedFile) {
    return fail(c, new AppError(40074, 'Too many uris'));
  }
  try {
    await new FileSystemService(ctx).delete(
      body.uris.map((u) => URI.parse(u)),
      { unlinkOnly: body.unlink, skipSoftDelete: body.skip_soft_delete },
    );
    return ok(c);
  } catch (e) {
    return fail(c, e);
  }
});

fileRoutes.post('/restore', async (c) => {
  const ctx = ctxOf(c);
  if (!ctx.user) return fail(c, Err.loginRequired());
  const body = (await c.req.json().catch(() => ({}))) as { uris?: string[] };
  if (!body.uris?.length) return fail(c, Err.param('uris is required'));
  // 批量上限：与其它 uris 端点保持一致。缺了它，一个请求就能让边缘把
  // 每条 URI 各做一次解析/查库（/metadata 还是 for 循环逐个写），
  // 既放大延迟也放大连接占用。
  if (body.uris.length > ctx.settings.maxBatchedFile) {
    return fail(c, new AppError(40074, 'Too many uris'));
  }
  try {
    await new FileSystemService(ctx).restore(body.uris.map((u) => URI.parse(u)));
    return ok(c);
  } catch (e) {
    return fail(c, e);
  }
});

fileRoutes.delete('/trash', async (c) => {
  const ctx = ctxOf(c);
  if (!ctx.user) return fail(c, Err.loginRequired());
  try {
    await new FileSystemService(ctx).emptyTrash();
    return ok(c);
  } catch (e) {
    return fail(c, e);
  }
});

/**
 * 强制解锁（上游 UnlockFileService）。管理端传 tokens[]，不检查持有者直接删。
 * edge 的锁在 key_values 里（DAV + WOPI 两套），之前这里是空操作，按钮点了没效果。
 *
 * 「不检查持有者」意味着它是**管理动作**：只给 Files.Write 的话，任何登录
 * 用户只要拿到别人的锁 token 就能替人解锁。锁 token 由编辑器随机生成、不可猜，
 * 但权限模型该严的地方不能靠「猜不到」。
 */
fileRoutes.delete('/lock', async (c) => {
  const ctx = ctxOf(c);
  if (!ctx.user) return fail(c, Err.loginRequired());
  if (!ctx.isAdmin) return fail(c, Err.adminRequired());
  if (!ctx.hasScopes(['Files.Write'])) return fail(c, Err.scopeInsufficient('Files.Write'));
  const body = (await c.req.json().catch(() => ({}))) as { tokens?: unknown };
  const tokens = Array.isArray(body.tokens)
    ? body.tokens.map(String).filter(Boolean)
    : [];
  if (tokens.length === 0) return fail(c, Err.param('tokens are required'));
  try {
    for (const token of tokens) await forceReleaseLocks(ctx.sql, token);
    return ok(c);
  } catch (e) {
    return fail(c, e);
  }
});

// ---------------------------------------------------------------------------
// 元数据与视图
// ---------------------------------------------------------------------------

fileRoutes.patch('/metadata', async (c) => {
  const ctx = ctxOf(c);
  if (!ctx.user) return fail(c, Err.loginRequired());
  const body = (await c.req.json().catch(() => ({}))) as {
    uris?: string[];
    patches?: { key: string; value?: string; private?: boolean; remove?: boolean }[];
  };
  if (!body.uris?.length || !body.patches?.length) {
    return fail(c, Err.param('uris and patches are required'));
  }
  // 批量上限：与其它 uris 端点一致。这里还是 for 循环逐个写库，缺上限时
  // 一个请求就能把一次批量编辑放大成上千次往返。
  if (body.uris.length > ctx.settings.maxBatchedFile) {
    return fail(c, new AppError(40074, 'Too many uris'));
  }
  try {
    const service = new FileSystemService(ctx);
    for (const raw of body.uris) {
      const file = await service.mustResolve(URI.parse(raw));
      // 分享的 mustResolve 只验「分享有效/密码/购买」，不验属主。
      // 不加这一行，拿到任意只读分享链接就能改属主文件的元数据（写越权）。
      service.assertOwnerAccess(file);
      for (const patch of body.patches) {
        // sys: 是内部保留键（restore_uri / upload_session_id 等），客户端禁写
        if (typeof patch.key === 'string' && patch.key.startsWith('sys:')) {
          return fail(c, Err.param('Reserved metadata keys cannot be modified'));
        }
        // 上游 customize:emoji 校验器：图标必须是站点预设里的一个。
        // edge 原来完全没有这道校验，任意字符串都能写进元数据。
        if (patch.key === 'customize:emoji') {
          const err = checkEmojiPatch(
            ctx.settings.get('emojis', '{}'),
            patch.value,
            Boolean(patch.remove),
          );
          if (err) return fail(c, Err.param(err));
        }
        if (patch.remove) {
          await ctx.metadata.remove(file.id, patch.key);
        } else {
          // 原版要求元数据必须是 public（private=true 会被 binding 拒绝）
          await ctx.metadata.upsert(file.id, patch.key, patch.value ?? '', !patch.private);
        }
      }
    }
    return ok(c);
  } catch (e) {
    return fail(c, e);
  }
});

fileRoutes.patch('/view', async (c) => {
  const ctx = ctxOf(c);
  if (!ctx.user) return fail(c, Err.loginRequired());
  const body = (await c.req.json().catch(() => ({}))) as {
    uri?: string;
    view?: Record<string, unknown>;
  };
  if (!body.uri) return fail(c, Err.param('uri is required'));
  try {
    const service = new FileSystemService(ctx);
    const file = await service.mustResolve(URI.parse(body.uri));
    // 收藏视图是个人配置：必须属主，不能通过分享链接改属主的
    service.assertOwnerAccess(file);
    const props = { ...(file.props ?? {}) };
    if (body.view) props.view = body.view as never;
    await ctx.files.patchProps(file.id, props as Record<string, unknown>);
    return ok(c);
  } catch (e) {
    return fail(c, e);
  }
});

// ---------------------------------------------------------------------------
// 上传
// ---------------------------------------------------------------------------

fileRoutes.put('/upload', async (c) => {
  const ctx = ctxOf(c);
  if (!ctx.user) return fail(c, Err.loginRequired());
  const body = (await c.req.json().catch(() => ({}))) as {
    uri?: string;
    size?: number;
    last_modified?: number;
    mime_type?: string;
    policy_id?: string;
    metadata?: Record<string, string>;
    entity_type?: string;
    /** 客户端声明的加密算法能力（对齐上游 UploadSessionRequest）。 */
    encryption_supported?: string[];
  };
  if (!body.uri) return fail(c, Err.param('uri is required'));

  try {
    const service = new FileSystemService(ctx);
    const upload = new UploadService(ctx, service);
    const res = await upload.createSession({
      uri: body.uri,
      size: Number(body.size ?? 0),
      lastModified: body.last_modified,
      mimeType: body.mime_type,
      policyId: body.policy_id,
      metadata: body.metadata,
      entityType: body.entity_type,
      encryptionSupported: body.encryption_supported,
    });
    return ok(c, res);
  } catch (e) {
    return fail(c, e);
  }
});

fileRoutes.post('/upload/:sessionId/:index', async (c) => {
  const ctx = ctxOf(c);
  if (!ctx.user) return fail(c, Err.loginRequired());

  const sessionId = c.req.param('sessionId');
  const index = Number(c.req.param('index'));
  const contentLength = Number(c.req.header('Content-Length') ?? 0);

  if (!Number.isInteger(index) || index < 0) {
    return fail(c, new AppError(40012, 'Invalid chunk index'));
  }
  const body = c.req.raw.body;
  if (!body) return fail(c, Err.param('Request body is required'));

  try {
    const service = new FileSystemService(ctx);
    const upload = new UploadService(ctx, service);
    upload.onUploadFinished = (file) => hookAfterUpload(c, ctx, file);
    await upload.uploadChunk(
      sessionId,
      index,
      body,
      contentLength,
      c.req.header('X-Upload-Callback-Secret') ?? undefined,
    );
    return ok(c);
  } catch (e) {
    return fail(c, e);
  }
});

fileRoutes.delete('/upload', async (c) => {
  const ctx = ctxOf(c);
  if (!ctx.user) return fail(c, Err.loginRequired());
  const body = (await c.req.json().catch(() => ({}))) as { id?: string; uri?: string };
  if (!body.id) return fail(c, Err.param('id is required'));
  try {
    const service = new FileSystemService(ctx);
    const upload = new UploadService(ctx, service);
    await upload.deleteSession(body.id);
    return ok(c);
  } catch (e) {
    return fail(c, e);
  }
});

// ---------------------------------------------------------------------------
// 固定
// ---------------------------------------------------------------------------

fileRoutes.put('/pin', async (c) => {
  const ctx = ctxOf(c);
  if (!ctx.user) return fail(c, Err.loginRequired());
  const body = (await c.req.json().catch(() => ({}))) as { uri?: string; name?: string };
  if (!body.uri) return fail(c, Err.param('uri is required'));
  try {
    await new UserService(ctx).pin(body.uri, body.name, true);
    return ok(c);
  } catch (e) {
    return fail(c, e);
  }
});

fileRoutes.delete('/pin', async (c) => {
  const ctx = ctxOf(c);
  if (!ctx.user) return fail(c, Err.loginRequired());
  const body = (await c.req.json().catch(() => ({}))) as { uri?: string };
  if (!body.uri) return fail(c, Err.param('uri is required'));
  try {
    await new UserService(ctx).pin(body.uri, undefined, false);
    return ok(c);
  } catch (e) {
    return fail(c, e);
  }
});

// ---------------------------------------------------------------------------
// 直链
// ---------------------------------------------------------------------------

fileRoutes.put('/source', async (c) => {
  const ctx = ctxOf(c);
  if (!ctx.user) return fail(c, Err.loginRequired());
  const body = (await c.req.json().catch(() => ({}))) as { uris?: string[] };
  if (!body.uris?.length) return fail(c, Err.param('uris is required'));
  // 批量上限：与其它 uris 端点保持一致。缺了它，一个请求就能让边缘把
  // 每条 URI 各做一次解析/查库（/metadata 还是 for 循环逐个写），
  // 既放大延迟也放大连接占用。
  if (body.uris.length > ctx.settings.maxBatchedFile) {
    return fail(c, new AppError(40074, 'Too many uris'));
  }
  try {
    const service = new FileSystemService(ctx);
    const download = new DownloadService(ctx, service);
    const uris = body.uris.map((u) => URI.parse(u));
    const links = await download.createDirectLink(uris, 0);
    return ok(c, links);
  } catch (e) {
    return fail(c, e);
  }
});

fileRoutes.delete('/source/:id', async (c) => {
  const ctx = ctxOf(c);
  if (!ctx.user) return fail(c, Err.loginRequired());
  try {
    const service = new FileSystemService(ctx);
    const download = new DownloadService(ctx, service);
    await download.deleteDirectLink(c.req.param('id'));
    return ok(c);
  } catch (e) {
    return fail(c, e);
  }
});

// ---------------------------------------------------------------------------
// 版本管理
//
// 历史版本列表不在这里 —— 它由 `GET /file/info?extended=true` 的
// `extended_info.entities` 下发（对齐 `service/explorer/response.go:280-287`），
// 这两个端点只负责「切当前版本」和「删某个版本」。
// ---------------------------------------------------------------------------

/** 把文件的当前版本切换成指定历史版本。 */
fileRoutes.post('/version/current', async (c) => {
  const ctx = ctxOf(c);
  if (!ctx.user) return fail(c, Err.loginRequired());
  const body = (await c.req.json().catch(() => ({}))) as { uri?: string; version?: string };
  if (!body.uri || !body.version) {
    return fail(c, Err.param('uri and version are required'));
  }

  const versionId = ctx.codec.decodeEntityID(body.version);
  if (versionId === null) {
    return fail(c, Err.param('unknown version id'));
  }

  try {
    await new FileSystemService(ctx).setCurrentVersion(URI.parse(body.uri), versionId);
    return ok(c);
  } catch (e) {
    return fail(c, e);
  }
});

/** 删除文件的某个历史版本。 */
fileRoutes.delete('/version', async (c) => {
  const ctx = ctxOf(c);
  if (!ctx.user) return fail(c, Err.loginRequired());
  const body = (await c.req.json().catch(() => ({}))) as { uri?: string; version?: string };
  if (!body.uri || !body.version) {
    return fail(c, Err.param('uri and version are required'));
  }

  const versionId = ctx.codec.decodeEntityID(body.version);
  if (versionId === null) {
    return fail(c, Err.param('unknown version id'));
  }

  try {
    await new FileSystemService(ctx).deleteVersion(URI.parse(body.uri), versionId);
    return ok(c);
  } catch (e) {
    return fail(c, e);
  }
});

// ---------------------------------------------------------------------------
// 上传收尾钩子：全文索引
// ---------------------------------------------------------------------------

/**
 * 上传完成后把文件送进全文索引。
 *
 * 用 `waitUntil` 挂在请求生命周期上：响应不等它，但 Workers 会保证它跑完，
 * 不出现「上传成功响应已回、索引却因请求结束被掐断」的半途状态。
 * 索引失败只记日志 —— 上传本身已经成功，不该因此报错。
 */
function hookFtsIndex(
  c: Context<AppBindings>,
  ctx: AppContext,
  file: FileRow,
): void {
  const search = new SearchService(ctx);
  if (!search.available) return;
  c.executionCtx.waitUntil(
    search.indexFile(file).catch((e) => console.error('FTS index after upload failed', e)),
  );
}

/** 上传收尾的附加工作：全文索引 + 媒体元数据抽取（互不阻塞、失败隔离）。 */
function hookAfterUpload(c: Context<AppBindings>, ctx: AppContext, file: FileRow): void {
  hookFtsIndex(c, ctx, file);
  hookMediaMeta(ctx, file);
}

// ---------------------------------------------------------------------------
// 搜索
// ---------------------------------------------------------------------------

/**
 * 搜索文件。对应上游 `service/explorer/file.go` → `manager.SearchFullText`。
 *
 * 与原版**同构**：配了 Meilisearch + Tika 就走真正的全文检索（正文片段带高亮），
 * 没配则回落到文件名匹配 —— 保证「开了能用，没开也能搜」，不会突然搜不到。
 *
 * 响应结构 `{ hits: [{ file, content }], total }` 两种路径完全一致。
 */
fileRoutes.get('/search', async (c) => {
  const ctx = ctxOf(c);
  if (!guard(c)) return fail(c, Err.loginRequired());

  const query = (c.req.query('query') ?? '').trim();
  if (!query) return ok(c, { hits: [], total: 0 });

  const offset = Math.max(0, Number(c.req.query('offset') ?? 0) || 0);
  const limit = 50;
  const service = new FileSystemService(ctx);
  const search = new SearchService(ctx);

  if (search.available) {
    try {
      const found = await search.search(query, offset);
      const hits = [];
      for (const hit of found.hits) {
        const file = await ctx.files.byId(hit.fileId);
        // 索引里可能残留已删除 / 已进回收站的文件，这里按原版规则过滤
        if (!file || file.owner_id !== ctx.user!.id) continue;
        if (service.isInTrash(file)) continue;
        hits.push({ file: await service.buildFileResponse(file), content: hit.text });
      }
      return ok(c, { hits, total: found.total });
    } catch (e) {
      // 索引服务挂了不该让整个搜索不可用，静默回落到文件名匹配
      console.error('full text search failed, falling back to name match', e);
    }
  }

  try {
    const { files, total } = await ctx.files.searchByName({
      ownerId: ctx.user!.id,
      keyword: query,
      offset,
      limit,
    });
    const hits = [];
    for (const file of files) {
      hits.push({
        file: await service.buildFileResponse(file),
        content: '',
      });
    }
    return ok(c, { hits, total });
  } catch (e) {
    return fail(c, e);
  }
});

// ---------------------------------------------------------------------------
// 压缩包浏览（ZIP）
// ---------------------------------------------------------------------------

fileRoutes.get('/archive', async (c) => {
  const ctx = ctxOf(c);
  if (!guard(c)) return fail(c, Err.loginRequired());

  const rawUri = c.req.query('uri');
  if (!rawUri) return fail(c, Err.param('uri is required'));

  try {
    const uri = URI.parse(rawUri);
    const service = new FileSystemService(ctx);
    const file = await service.mustResolve(uri);
    if (file.type === FileType.Folder) return fail(c, Err.param('Target is a folder'));
    if (!file.primary_entity) throw new AppError(CodeFeatureNotEnabled, 'File has no entity');

    const entity = await ctx.entities.byId(file.primary_entity);
    if (!entity) throw new AppError(CodeFeatureNotEnabled, 'Entity is missing');
    const policy = await ctx.policies.byId(entity.storage_policy_entities);
    if (!policy) throw Err.policyNotAllowed();
    const driver = ctx.driverFor(policy);

    // 加密 ZIP：中心目录的多次 Range 读取都基于明文，这里一次性解密并缓存，
    // 后续按区间切片即可（避免每个 Range 都把整包拉一遍）。
    // 代价是「密文 + 明文」两份内存，所以给一个比明文包更低的上限（Worker 128MB）。
    const MAX_ENC_ARCHIVE_BYTES = 32 * 1024 * 1024;
    let plainCache: Uint8Array<ArrayBuffer> | null = null;
    let encMeta: EncryptMetadata | null = null;
    if (entity.enc_meta) {
      if (Number(entity.size) > MAX_ENC_ARCHIVE_BYTES) {
        throw new AppError(
          CodeFeatureNotEnabled,
          `Encrypted archive is larger than ${MAX_ENC_ARCHIVE_BYTES} bytes; download it to browse`,
        );
      }
      try {
        encMeta = JSON.parse(entity.enc_meta) as EncryptMetadata;
      } catch {
        throw new AppError(CodeEncryptError, 'Corrupted encryption metadata');
      }
    }

    // 加密归档：多次 Range 读都基于明文，解密一次后按区间切片。
    const ensurePlain = async (): Promise<Uint8Array<ArrayBuffer>> => {
      if (plainCache) return plainCache;
      const full = await driver.get(entity.source, null);
      if (!full?.body) throw new ZipIOError('Failed to read encrypted archive');
      const masterKeys = await deriveFileMasterKeys(ctx.env, ctx.settings.secretKey);
      const resolved = await resolveFileKey(encMeta!, 'decrypt', masterKeys);
      plainCache = resolved.kind === 'aead'
        ? new Uint8Array(await new Response(decryptAeadStream(full.body as ReadableStream<Uint8Array>, resolved.key, resolved.meta)).arrayBuffer())
        : await decryptFull(full.body as ReadableStream<Uint8Array>, resolved.key, resolved.iv);
      return plainCache;
    };

    const read: RangeReader = async (start, end) => {
      if (encMeta) return (await ensurePlain()).slice(start, end + 1);
      const content = await driver.get(entity.source, `bytes=${start}-${end}`);
      if (!content) throw new ZipIOError(`Failed to read range ${start}-${end}`);
      return drain(content.body as ReadableStream<Uint8Array>);
    };

    const source: ArchiveSource = {
      read,
      size: entity.size,
      // gzip 家族必须顺序解压，拿不到整段就没法解析
      openFull: async () => {
        if (encMeta) {
          const plain = await ensurePlain();
          return new Blob([plain as BlobPart]).stream() as ReadableStream<Uint8Array>;
        }
        const full = await driver.get(entity.source, null);
        if (!full?.body) throw new ZipIOError('Failed to read archive');
        return full.body as ReadableStream<Uint8Array>;
      },
    };

    // 按扩展名分派：zip / 7z / rar / tar / tar.gz / gz 各有解析器，
    // 其余（bz2、xz）明确报「不支持」，别落到 ZIP 解析器上去报乱码错误。
    const fmt = detectArchiveFormat(file.name);
    const entries: ArchiveEntry[] = await listArchive(fmt, source, {
      displayName: file.name,
      decodeName: nameDecoder(c.req.query('text_encoding') ?? undefined),
    });

    return ok(c, {
      files: entries.map((e) => ({
        // 目录名统一去掉尾斜杠：ZIP 存 `dir/`、7z 存 `dir`，前端列表要一致
        name: e.isDir ? e.name.replace(/\/+$/, '') : e.name,
        size: e.size,
        updated_at: e.mtime.toISOString(),
        is_directory: e.isDir,
      })),
    });
  } catch (e) {
    return fail(c, e);
  }
});

// ---------------------------------------------------------------------------
// 事件推送（SSE）
// ---------------------------------------------------------------------------

fileRoutes.get('/events', async (c) => {
  const ctx = ctxOf(c);
  if (!guard(c)) return fail(c, Err.loginRequired());

  const rawUri = c.req.query('uri');
  if (!rawUri) return fail(c, Err.param('uri is required'));
  // 客户端 ID 的头名必须认全：官方桌面端发的是 `X-Cr-Client-Id`
  // （cloudreve-api 里 `format!("{}Client-Id", CR_HEADER_PREFIX)`，前缀就是 `X-Cr-`）。
  // 只认 `X-Client-Id` 的时候桌面端会拿到 400 信封 → 判「SSE 没升级」→
  // 界面上那行「实时事件推送丢失」（2026-10-26 实测）。见 lib/sse.ts。
  const clientId = sseClientId(
    (name) => c.req.header(name),
    c.req.query('client_id'),
  );

  try {
    const uri = URI.parse(rawUri);
    const service = new FileSystemService(ctx);
    const folder = await service.mustResolve(uri);
    if (folder.type !== FileType.Folder) {
      return fail(c, Err.param('Events can only be subscribed on a folder'));
    }
    const ownerId = ctx.requireUser().id;
    const folderId = folder.id;

    // 目录快照：DB diff 轮询用。内存事件总线只在同 isolate 内有效，
    // 而上传请求与 SSE 请求常常落在不同 isolate，所以必须以快照对比
    // 兜底，否则前端永远收不到事件。
    const snapshot = new Map<string, { name: string; size: number; updatedAt: string }>();
    const loadSnapshot = async (): Promise<void> => {
      const { files } = await ctx.files.list({
        parentId: folderId,
        ownerId,
        page: 0,
        pageSize: 1000,
        orderBy: 'name',
        orderDirection: 'asc',
      });
      const next = new Map<string, { name: string; size: number; updatedAt: string }>();
      for (const f of files) {
        next.set(ctx.codec.encodeFileID(f.id), {
          name: f.name,
          size: f.size,
          updatedAt: f.updated_at.toISOString(),
        });
      }
      snapshot.clear();
      for (const [k, v] of next) snapshot.set(k, v);
    };
    await loadSnapshot();

    /** 对比快照的逻辑在 poll() 内实现；snapshot 初始即为当前目录内容。 */
    const encoder = new TextEncoder();
    const pending: FsEvent[] = [];
    let closed = false;
    let send: (event: string, data: unknown) => void = () => {};

    const poll = async (): Promise<void> => {
      try {
        const { files } = await ctx.files.list({
          parentId: folderId,
          ownerId,
          page: 0,
          pageSize: 1000,
          orderBy: 'name',
          orderDirection: 'asc',
        });
        const next = new Map<string, { name: string; size: number; updatedAt: string }>();
        for (const f of files) {
          next.set(ctx.codec.encodeFileID(f.id), {
            name: f.name,
            size: f.size,
            updatedAt: f.updated_at.toISOString(),
          });
        }
        // 新增 / 变更
        for (const [id, v] of next) {
          const prev = snapshot.get(id);
          if (!prev) {
            pending.push({ type: 'create', file_id: id, from: '', to: v.name });
          } else if (prev.name !== v.name) {
            pending.push({ type: 'rename', file_id: id, from: prev.name, to: v.name });
          } else if (prev.size !== v.size || prev.updatedAt !== v.updatedAt) {
            pending.push({ type: 'modify', file_id: id, from: '', to: v.name });
          }
        }
        // 删除
        for (const [id, v] of snapshot) {
          if (!next.has(id)) {
            pending.push({ type: 'delete', file_id: id, from: v.name, to: '' });
          }
        }
        snapshot.clear();
        for (const [k, v] of next) snapshot.set(k, v);
      } catch {
        // 轮询失败静默，下一轮再试
      }
    };

    let stopStream: (() => void) | null = null;
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        send = (event: string, data: unknown) => {
          if (closed) return;
          controller.enqueue(
            encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data ?? '')}\n\n`),
          );
        };
        send('subscribed', null);

        // 即时通道：同 isolate 内的发布直接推送
        const unsubscribe = subscribe(folderId, clientId, (event) => send('event', event));

        // 兜底通道：DB 快照 diff 轮询（跨 isolate 可靠）
        const POLL_MS = 4000;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const tick = async (): Promise<void> => {
          if (closed) return;
          await poll();
          while (pending.length) {
            send('event', pending.shift());
          }
          if (!closed) timer = setTimeout(tick, POLL_MS);
        };
        timer = setTimeout(tick, POLL_MS);

        const keepAlive = setInterval(() => send('keep-alive', null), 25_000);
        let cap: ReturnType<typeof setTimeout> | null = null;

        const cleanup = () => {
          if (closed) return;
          closed = true;
          if (timer) clearTimeout(timer);
          if (cap) clearTimeout(cap);
          clearInterval(keepAlive);
          unsubscribe();
          try {
            controller.close();
          } catch {
            // already closed
          }
        };
        stopStream = cleanup;

        // 主动断开：留给客户端一个明确信号去重连。
        // 为什么要断开 —— 每轮轮询都是一次 DB 子请求，Workers 单请求子请求数有限
        // （免费档 50），一直挂着会在中途被平台掐断，客户端只看到流突然结束。
        // 先回 reconnect-required 再关，客户端按约定重连，比被默默掐断干净。
        cap = setTimeout(() => {
          send('reconnect-required', null);
          cleanup();
        }, 120_000);

        c.req.raw.signal.addEventListener('abort', cleanup);
      },
      // 客户端主动断开（关窗口 / 换目录）时，Workers 取消流走这里 ——
      // 不加的话 interval 与订阅会挂到这个 isolate 被回收为止。
      cancel() {
        stopStream?.();
      },
    });

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      },
    });
  } catch (e) {
    return fail(c, e);
  }
});

// ---------------------------------------------------------------------------
// 在线查看器会话 + WOPI host
// ---------------------------------------------------------------------------

/**
 * WOPI 会话缓存键前缀。TTL 读设置 `viewer_session_timeout`（上游默认 10h）。
 *
 * 这个会话令牌会以 `?access_token=` 出现在 WOPISrc 里 —— Office 套件只接受
 * query 形式 —— 于是它会进浏览器历史、可能进 Referer 与平台侧访问日志。
 * 上游默认 10h 保留（编辑器要在会话期内一直能回调），但**夹一个 12h 上限**：
 * 配置成几天等于把一份长期有效的凭据写进日志。
 */
const WOPI_SESSION_PREFIX = 'wopi_session:';
const WOPI_SESSION_MAX_TTL = 12 * 3600;
const WOPI_SESSION_TTL = (ctx: AppContext): number =>
  Math.min(WOPI_SESSION_MAX_TTL, Math.max(300, ctx.settings.getInt('viewer_session_timeout', 36000)));

interface WopiSessionCache {
  uid: number;
  fileId: number;
  fileUri: string;
  viewerId: string;
  action: string;
  token: string;
}

interface ViewerDef {
  id: string;
  type: string;
  display_name?: string;
  disabled?: boolean;
  wopi_actions?: Record<string, Record<string, string>>;
}

function fileExt(name: string): string {
  const idx = name.lastIndexOf('.');
  return idx >= 0 ? name.slice(idx + 1).toLowerCase() : '';
}

/** 按 WOPI discovery 的 action URL 模板拼出最终 iframe 地址。 */
function buildWopiSrc(template: string, fileSrc: string): string {
  let srcReplaced = false;
  let url: URL;
  try {
    url = new URL(template.replace(/[<>]/g, ''));
  } catch {
    return '';
  }
  const query = url.searchParams;
  const replaced = new URLSearchParams();
  for (const [k, v] of query.entries()) {
    if (v === 'WOPI_SOURCE') {
      replaced.set(k, fileSrc);
      srcReplaced = true;
    } else if (k.toLowerCase() === 'wopisrc') {
      replaced.set(k, fileSrc);
      srcReplaced = true;
    } else {
      replaced.set(k, v);
    }
  }
  if (!srcReplaced) replaced.set('WOPISrc', fileSrc);
  replaced.set('lang', 'lng');
  url.search = replaced.toString();
  return url.toString();
}

/**
 * 创建预览会话（WOPI / OnlyOffice）。
 *
 * ⚠️ 前端用的是 **PUT**（`api.ts` 里 `sendCreateViewerSession` 显式 `method: "PUT"`），
 * 上游 Go 也是 `file.PUT("viewerSession", …)`。这里只注册 POST 的话，点开 Office
 * 文件会 404 —— 又一个「代码写了但用不了」。两种方法都收，POST 兼容旧调用方。
 */
const viewerSessionHandler = async (c: AppRequest) => {
  const ctx = ctxOf(c);
  if (!guard(c)) return fail(c, Err.loginRequired());
  // 上游 routers/router.go:755-759 是 `file.PUT("viewerSession", RequiredScopes(FilesWrite))`。
  // 这里 POST 被归进「语义读」白名单，但建会话是编辑的入口，只读 token 不能建。
  if (!ctx.hasScopes(['Files.Write'])) return fail(c, Err.scopeInsufficient('Files.Write'));

  const body = (await c.req.json().catch(() => ({}))) as {
    uri?: string;
    viewer_id?: string;
    preferred_action?: string;
    version?: string;
  };
  if (!body.uri || !body.viewer_id || !body.preferred_action) {
    return fail(c, Err.param('uri, viewer_id and preferred_action are required'));
  }

  try {
    const uri = URI.parse(body.uri);
    const service = new FileSystemService(ctx);
    const file = await service.mustResolve(uri);
    if (file.type === FileType.Folder) return fail(c, Err.param('Target is a folder'));

    // 找 viewer（file_viewers 设置：ViewerGroup[]；空集/坏值回落内置默认集，
    // 与 site.ts 的 explorer 配置同一套解析，别在这里裸 JSON.parse）
    const groups = parseFileViewers(ctx.settings.get('file_viewers')) as ViewerDef[][];
    let viewer: ViewerDef | undefined;
    for (const group of groups) {
      const list = Array.isArray(group) ? group : (group as unknown as { viewers?: ViewerDef[] }).viewers ?? [];
      viewer = list.find((v) => v.id === body.viewer_id && !v.disabled);
      if (viewer) break;
    }
    if (!viewer) return fail(c, Err.param('unknown viewer id'));

    // token 必须先生成：wopisrc 指向的 /api/v4/file/wopi/:id 端点要求
    // `?access_token=...`，OnlyOffice / Collabora 是**服务端**回调这个 URL，
    // 拿不到前端 session.access_token。之前把不带 token 的 URL 塞进 wopisrc，
    // 编辑器 checkFileInfo 一律 403（上游 2026-12-02 discussion #3635 同款）。
    // 同文件 1961 行的 PUT_RELATIVE 返回值本来就带 token，保持一致。
    const sessionId = crypto.randomUUID();
    const token = `${sessionId}.${crypto.randomUUID()}${crypto.randomUUID()}`.replace(/-/g, '');

    let wopiSrc: string | undefined;
    if (viewer.type === 'wopi') {
      const actions = viewer.wopi_actions?.[fileExt(file.name)] ?? {};
      const template = actions[body.preferred_action] ?? actions.view ?? actions.edit;
      if (!template) {
        return fail(
          c,
          new AppError(CodeFeatureNotEnabled, 'Action not supported by current wopi endpoint'),
        );
      }
      const base = ctx.settings.siteUrl.replace(/\/+$/, '');
      const fileSrc = `${base}/api/v4/file/wopi/${ctx.codec.encodeFileID(file.id)}?access_token=${encodeURIComponent(token)}`;
      wopiSrc = buildWopiSrc(template, fileSrc);
    }

    const session: WopiSessionCache = {
      uid: ctx.requireUser().id,
      fileId: file.id,
      fileUri: uri.toString(),
      viewerId: viewer.id,
      action: body.preferred_action,
      token,
    };
    await kvFor(ctx.env, 'upload').put(WOPI_SESSION_PREFIX + sessionId, JSON.stringify(session), {
      expirationTtl: WOPI_SESSION_TTL(ctx),
    });

    return ok(c, {
      session: {
        id: sessionId,
        access_token: token,
        expires: Date.now() + WOPI_SESSION_TTL(ctx) * 1000,
      },
      ...(wopiSrc ? { wopi_src: wopiSrc } : {}),
    });
  } catch (e) {
    return fail(c, e);
  }
};

// 前端用 PUT，上游也是 PUT；POST 只是兼容旧调用方。
fileRoutes.put('/viewerSession', viewerSessionHandler);
fileRoutes.post('/viewerSession', viewerSessionHandler);

/**
 * 撤销预览会话。
 *
 * 会话令牌本身就是预览凭据（query 里带着它就能读写这一份文件），编辑器关掉
 * 之后没有任何理由让它活到 TTL 结束。前端不调也不会出问题，但至少给管理员
 * 和「关窗口就撤权」的实现留了个明确的出口；只有会话属主能撤。
 */
fileRoutes.delete('/viewerSession/:id', async (c) => {
  const ctx = ctxOf(c);
  if (!guard(c)) return fail(c, Err.loginRequired());
  const id = c.req.param('id') ?? '';
  if (!id) return fail(c, Err.param('session id is required'));
  const key = WOPI_SESSION_PREFIX + id;
  const kv = kvFor(ctx.env, 'upload');
  const raw = await kv.get(key);
  if (raw) {
    try {
      const session = JSON.parse(raw) as WopiSessionCache;
      if (session.uid !== ctx.requireUser().id) return fail(c, Err.noPermission());
    } catch {
      // 坏数据/解析失败：按可删处理，留着也只是死键
    }
    await kv.delete(key);
  }
  return ok(c, {});
});

/** WOPI 会话校验。合法时返回会话与文件行；否则 null。 */
async function wopiSessionOf(
  ctx: AppContext,
  fileIdRaw: string,
  accessToken: string | undefined,
): Promise<{ session: WopiSessionCache; file: FileRow } | null> {
  if (!accessToken || !accessToken.includes('.')) return null;
  const sessionId = accessToken.slice(0, accessToken.indexOf('.'));
  const raw = await kvFor(ctx.env, 'upload').get(WOPI_SESSION_PREFIX + sessionId);
  if (!raw) return null;
  let session: WopiSessionCache;
  try {
    session = JSON.parse(raw) as WopiSessionCache;
  } catch {
    return null;
  }
  // 常量时间比较：token 是高熵随机串，网络侧计时攻击不现实，但仓库里其它
  // 密钥比对（回调密钥、分享密码、cron secret）都用 timingSafeEqual，保持一致。
  if (!timingSafeEqual(session.token, accessToken)) return null;
  const fileId = ctx.codec.decodeFileID(fileIdRaw);
  if (fileId === null || fileId !== session.fileId) return null;
  const file = await ctx.files.byId(fileId);
  if (!file) return null;
  return { session, file };
}

function wopiVersionHeader(ctx: AppContext, file: FileRow): Record<string, string> {
  return file.primary_entity
    ? { 'X-WOPI-ItemVersion': ctx.codec.encodeEntityID(file.primary_entity) }
    : {};
}

fileRoutes.get('/wopi/:id', async (c) => {
  const ctx = ctxOf(c);
  const found = await wopiSessionOf(ctx, c.req.param('id') ?? '', c.req.query('access_token'));
  if (!found) return c.text('invalid access token', 401);
  const { session, file } = found;

  const user = await ctx.users.byId(session.uid);
  const canEdit =
    file.owner_id === session.uid &&
    (c.req.query('preferred_action') ?? 'view') !== 'view' &&
    Boolean(file.primary_entity);

  return c.json({
    BaseFileName: file.name,
    Version: ctx.codec.encodeEntityID(file.primary_entity ?? file.id),
    Size: file.size,
    UserId: ctx.codec.encodeUserID(session.uid),
    UserFriendlyName: user?.nick ?? '',
    IsAnonymousUser: false,
    ReadOnly: !canEdit,
    UserCanWrite: canEdit,
    UserCanReview: canEdit,
    UserCanNotWriteRelative: true,
    SupportsRename: true,
    SupportsReviewing: true,
    SupportsLocks: true,
    SupportsUpdate: canEdit,
    SupportsGetLock: true,
    FileSharingPostMessage: file.owner_id === session.uid,
    EnableShare: file.owner_id === session.uid,
    FileVersionPostMessage: true,
    ClosePostMessage: true,
    PostMessageOrigin: '*',
    FileNameMaxLength: 255,
    LastModifiedTime: file.updated_at.toISOString(),
    BreadcrumbBrandName: ctx.settings.get('siteName', 'Cloudreve'),
    BreadcrumbBrandUrl: ctx.settings.siteUrl,
    BreadcrumbFolderName: '',
    BreadcrumbFolderUrl: ctx.settings.siteUrl,
  });
});

fileRoutes.get('/wopi/:id/contents', async (c) => {
  const ctx = ctxOf(c);
  const found = await wopiSessionOf(ctx, c.req.param('id') ?? '', c.req.query('access_token'));
  if (!found) return c.text('invalid access token', 401);
  const { file } = found;
  if (!file.primary_entity) return c.text('file has no entity', 404);

  // 走 serveEntity：加密实体在这里被还原成明文（AES-CTR 密文对 OnlyOffice
  // 是坏文件），Range 也按块偏移解出所需片段。PUT 回去时由 overwriteContent
  // 重新加密，所以「打开 → 编辑 → 保存」对加密文件是闭环的。
  try {
    const download = new DownloadService(ctx, new FileSystemService(ctx));
    const content = await download.serveEntity(
      ctx.codec.encodeEntityID(file.primary_entity),
      file.name,
      c.req.header('Range') ?? null,
    );
    const length = content.contentRange
      ? (contentRangeLength(content.contentRange) ?? content.size)
      : content.size;
    const headers: Record<string, string> = {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(length),
      ...wopiVersionHeader(ctx, file),
    };
    if (content.contentRange) headers['Content-Range'] = content.contentRange;
    return new Response(content.body, {
      status: content.contentRange ? 206 : 200,
      headers,
    });
  } catch (e) {
    if (e instanceof RangeNotSatisfiable) {
      return new Response(null, {
        status: 416,
        headers: { 'Content-Range': `bytes */${e.totalSize}` },
      });
    }
    return c.text(e instanceof AppError ? e.msg : 'failed to read content', 404);
  }
});

fileRoutes.post('/wopi/:id/contents', async (c) => {
  const ctx = ctxOf(c);
  const found = await wopiSessionOf(ctx, c.req.param('id') ?? '', c.req.query('access_token'));
  if (!found) return c.text('invalid access token', 401);
  const { session, file } = found;
  if (file.owner_id !== session.uid) return c.text('not allowed', 403);

  // WOPI 的「另存为」也打在这个端点上，靠 X-WOPI-Override 区分。
  if ((c.req.header('X-WOPI-Override') ?? '').toUpperCase() === 'PUT_RELATIVE') {
    return wopiPutRelative(c, ctx, session, file);
  }

  if (!file.primary_entity) return c.text('file has no entity', 404);

  // 上游 service/explorer/viewer.go:170-199：保存时确认 X-WOPI-Lock 与当前锁
  // 一致，否则 409 并把持有者回给客户端。原来我们的 LOCK/UNLOCK 存了锁却不
  // 校验，锁形同虚设（两个编辑器能同时覆盖）。
  const submittedLock = c.req.header('X-WOPI-Lock') ?? '';
  if (submittedLock) {
    const held = await readLock(ctx.sql, `wopi_lock:${file.id}`);
    if (held && held !== submittedLock) {
      return new Response(null, {
        status: 409,
        headers: {
          'X-WOPI-Lock': held,
          'X-WOPI-LockFailureReason': 'File is locked by another session',
        },
      });
    }
  }

  const length = Number(c.req.header('Content-Length') ?? 0);
  if (!Number.isFinite(length) || length <= 0) {
    return c.text('content-length is required', 400);
  }
  if (!c.req.raw.body) return c.text('missing body', 400);

  // 以会话属主身份走正规覆盖写链路（容量、实体转正与手动上传一致）
  const owner = await ctx.users.byIdWithGroup(session.uid);
  if (!owner) return c.text('owner not found', 404);
  const ownerCtx = new AppContextClass(ctx.env, ctx.settings, ctx.codec, ctx.jwt, owner);
  try {
    await new UploadService(ownerCtx, new FileSystemService(ownerCtx)).overwriteContent(
      URI.parse(session.fileUri),
      c.req.raw.body,
      length,
      'application/octet-stream',
      { ignoreMaxEdit: true },
    );
    const fresh = await ctx.files.byId(file.id);
    return new Response(null, {
      status: 200,
      headers: wopiVersionHeader(ctx, fresh ?? file),
    });
  } catch (e) {
    return c.text((e as Error).message || 'failed to save', 500);
  }
});

/** LOCK / UNLOCK / REFRESH_LOCK / GET_LOCK。锁状态存 KV，30 分钟自动过期。 */
fileRoutes.post('/wopi/:id', async (c) => {
  const ctx = ctxOf(c);
  const found = await wopiSessionOf(ctx, c.req.param('id') ?? '', c.req.query('access_token'));
  if (!found) return c.text('invalid access token', 401);
  const { file } = found;

  const override = c.req.header('X-WOPI-Override') ?? '';
  const lockToken = c.req.header('X-WOPI-Lock') ?? '';
  const lockKey = `wopi_lock:${file.id}`;
  const version = wopiVersionHeader(ctx, file);

  // 原子 CAS：原来 kv.get → 判断 → kv.put/delete 是 check-then-set，两个并发
  // LOCK 都能读到「无锁」再各自写入 → 两把锁同时生效。改走 DB 条件写，
  // 由行锁串行化；失败时重读持有者填 X-WOPI-Lock 头。
  const conflict = (holder: string | null) =>
    new Response(null, {
      status: 409,
      headers: {
        ...(holder ? { 'X-WOPI-Lock': holder } : {}),
        'X-WOPI-LockFailureReason': 'Locked by another session',
      },
    });

  switch (override) {
    case 'GET_LOCK': {
      const locked = await readLock(ctx.sql, lockKey);
      return new Response(null, {
        status: 200,
        headers: { ...(locked ? { 'X-WOPI-Lock': locked } : {}), ...version },
      });
    }
    case 'LOCK':
    case 'REFRESH_LOCK': {
      if (!(await acquireLock(ctx.sql, lockKey, lockToken))) {
        return conflict(await readLock(ctx.sql, lockKey));
      }
      return new Response(null, { status: 200, headers: version });
    }
    case 'UNLOCK': {
      if (!(await releaseLock(ctx.sql, lockKey, lockToken))) {
        return conflict(await readLock(ctx.sql, lockKey));
      }
      return new Response(null, { status: 200, headers: version });
    }
    default:
      return new Response(null, {
        status: 501,
        headers: { 'X-WOPI-LockFailureReason': `Override "${override}" is not supported` },
      });
  }
});

/**
 * WOPI PutRelativeFile —— Office 里的「另存为 / 保存副本」。
 *
 * 请求体是新文件的完整内容，`X-WPI-SuggestedTarget`（实际头名
 * `X-WOPI-SuggestedTarget`）给建议文件名，两种形态：
 *   - `.docx`       只给扩展名 → 原文件名换扩展名
 *   - `副本.docx`   直接当新文件名
 * 前缀 `*` 表示「允许换扩展名」，按字面理解即可，星号去掉就行。
 *
 * 落点是原文件的同一目录、同一属主，走正规的「建行 + 覆盖写」链路，
 * 容量与策略约束和手动上传完全一致。
 */
async function wopiPutRelative(
  c: AppRequest,
  ctx: AppContext,
  session: WopiSessionCache,
  file: FileRow,
) {
  const length = Number(c.req.header('Content-Length') ?? 0);
  if (!Number.isFinite(length) || length <= 0) return c.text('content-length is required', 400);
  if (!c.req.raw.body) return c.text('missing body', 400);

  const suggested = (c.req.header('X-WOPI-SuggestedTarget') ?? '').trim();
  const newName = relativeTargetName(file.name, suggested);
  const nameError = validateName(newName);
  if (nameError) return c.text(nameError, 400);

  const owner = await ctx.users.byIdWithGroup(session.uid);
  if (!owner) return c.text('owner not found', 404);
  const ownerCtx = new AppContextClass(ctx.env, ctx.settings, ctx.codec, ctx.jwt, owner);
  const fsOwner = new FileSystemService(ownerCtx);

  const srcUri = URI.parse(session.fileUri);
  const dirPath = srcUri.parent().path.replace(/\/+$/, '');
  const newUri = new URI(
    srcUri.fsType,
    srcUri.id,
    srcUri.password,
    `${dirPath}/${encodeURIComponent(newName)}`,
    new URLSearchParams(),
  );

  try {
    // 已存在同名文件：按 WOPI 约定回 409，让编辑器提示用户改名
    // （静默覆盖别人已有的文件是最糟糕的选择）。
    const existing = await ownerCtx.files.resolvePath(owner.id, [...srcUri.parent().elements, newName]);
    if (existing) {
      return new Response('target file already exists', {
        status: 409,
        headers: { 'X-WOPI-Result': 'FileAlreadyExists' },
      });
    }

    await fsOwner.create(newUri, 'file', {});
    await new UploadService(ownerCtx, fsOwner).overwriteContent(
      newUri,
      c.req.raw.body,
      length,
      'application/octet-stream',
      { ignoreMaxEdit: true },
    );

    const created = await ownerCtx.files.resolvePath(owner.id, [...srcUri.parent().elements, newName]);
    if (!created) return c.text('failed to create file', 500);

    // 给新文件签发一条 WOPI 会话：编辑器拿返回的 Url 继续读写这份副本
    const sessionId = crypto.randomUUID();
    const token = `${sessionId}.${crypto.randomUUID()}${crypto.randomUUID()}`.replace(/-/g, '');
    const nextSession: WopiSessionCache = {
      uid: session.uid,
      fileId: created.id,
      fileUri: newUri.toString(),
      viewerId: session.viewerId,
      action: session.action,
      token,
    };
    await kvFor(ctx.env, 'upload').put(
      WOPI_SESSION_PREFIX + sessionId,
      JSON.stringify(nextSession),
      { expirationTtl: WOPI_SESSION_TTL(ctx) },
    );

    const base = ctx.settings.siteUrl.replace(/\/+$/, '');
    return new Response(
      JSON.stringify({
        Name: newName,
        Url: `${base}/api/v4/file/wopi/${ctx.codec.encodeFileID(created.id)}?access_token=${encodeURIComponent(token)}`,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  } catch (e) {
    return c.text(e instanceof AppError ? e.msg : (e as Error).message || 'failed to save as', 500);
  }
}

/**
 * 流式打包下载。
 *
 * 对应上游 `ArchiveService.DownloadArchived`（service/explorer/file.go:57）：
 * `/file/url` 带 `archive:true` 时在 KV 里铸造 `archive_<uuid>` 会话并签名本
 * 路径；这里校验签名后恢复会话里的请求者身份，把 URI 递归展开成 zip 条目，
 * 用 store 模式 zip 流式吐给浏览器（不占内存、不经磁盘）。
 */
fileRoutes.get('/archive/:sessionID/archive.zip', async (c) => {
  const ctx = ctxOf(c);

  // 与实体内容分发同一套签名校验：签名只覆盖 pathname
  const url = new URL(c.req.url);
  const sign = url.searchParams.get('sign');
  if (!sign) {
    const authHeader = c.req.header('Authorization');
    if (!authHeader?.startsWith('Bearer Cr ')) {
      return fail(c, new AppError(403, 'authorization header is missing'));
    }
    try {
      await ctx.signer.check(url.pathname, authHeader.slice('Bearer Cr '.length));
    } catch (e) {
      return fail(c, e);
    }
  } else {
    try {
      await ctx.signer.check(url.pathname, sign);
    } catch (e) {
      return fail(c, e);
    }
  }

  try {
    const sessionID = c.req.param('sessionID') ?? '';
    const raw = await kvFor(ctx.env, 'upload').get(`archive_${sessionID}`);
    if (!raw) {
      return fail(c, new AppError(CodeNotFound, 'Archive session not exist'));
    }
    const session = JSON.parse(raw) as { uris?: string[]; requester_id?: number };
    if (!session.uris?.length || !session.requester_id) {
      return fail(c, new AppError(CodeNotFound, 'Archive session not exist'));
    }

    // 恢复请求者身份（collect/权限校验都依赖 ctx.user）
    const requester = await ctx.users.byIdWithGroup(session.requester_id);
    if (!requester) return fail(c, new AppError(CodeNotFound, 'Archive session not exist'));
    const userCtx = ctx.withUser(requester);

    const wf = new WorkflowService(userCtx, new FileSystemService(userCtx));
    const entries = await wf.archiveEntries(session.uris);
    const stream = createZipStream(entries);

    return new Response(stream, {
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': attachmentDisposition('archive.zip'),
      },
    });
  } catch (e) {
    return fail(c, e);
  }
});

export { guard };
