/**
 * WebDAV 协议服务端。对应上游 `pkg/webdav`（golang.org/x/net/webdav 的 fork）+
 * `routers/router.go:1344-1358` 的 `initWebDAV`。
 *
 * 鉴权与上游 `middleware/auth.go:104-176`（WebDAVAuth）一致：
 *   - Basic Auth，用户名 = WebDAV 账号名，密码 = 创建账号时生成的随机串；
 *   - OPTIONS 不需要鉴权；
 *   - 用户组必须开了 WebDAV 权限，否则 403；
 *   - 只读账号禁 DELETE/PUT/MKCOL/COPY/MOVE/LOCK/UNLOCK，403。
 *
 * 路径映射与上游 stripPrefix 一致：URL 里 `/dav/<相对路径>`，接在**账号 URI**
 * （如 `my:///` 或 `my:///docs`）后面。
 *
 * 支持的方法：OPTIONS / PROPFIND / GET / HEAD / PUT / MKCOL / DELETE / MOVE /
 * COPY / PROPPATCH / LOCK / UNLOCK。客户端覆盖 RaiDrive、Windows 映射网络驱动器、
 * rclone（webdav backend）、Cyberduck。
 *
 * 已知取舍（写在明处，别装没看见）：
 *   - `share://` 账号走 `FileSystemService.resolveShare`：密码取自账号 URI 的
 *     userinfo（`cloudreve://<hash>:<pwd>@share/`），访问白名单、付费闸门、
 *     可写位全部与网页端同一套判定。写操作只在分享开了 `writable` 时放行
 *     （`fs` 内部有 `activeShare.writable` 检查），只读分享在 DAV 侧表现为 403。
 *   - `trash://` / `shared_with_me://` 不能作为 DAV 账号根：前者是扁平列表，
 *     后者只允许访问根，都不构成可挂载的树；
 *   - LOCK 实现了 RFC 4918 的写锁：exclusive / shared、Depth 0 / infinity、
 *     Timeout 续期、UNLOCK，并在 PUT / MKCOL / DELETE / COPY / MOVE / PROPPATCH
 *     上校验 If 头里的 lock token（缺 token → 423 Locked）。
 */
import { Hono } from 'hono';
import type { AppBindings, AppRequest } from '../middleware/app';
import { ctxOf } from '../middleware/app';
import { logAudit } from '../services/audit';
import { AppContext, permissionsOf } from '../services/context';
import { URI } from '../services/uri';
import { FileSystemService } from '../services/fs';
import { UploadService } from '../services/upload';
import type { FileRow } from '../db/types';
import type { DavAccountRow } from '../db/repo';
import { BooleanSet, GroupPermission, FileType } from '../lib/boolset';
import { parseBasicAuth } from '../lib/basicAuth';
import { readBodyLimited } from '../lib/bodyLimit';
import { RATE_LIMITS, clientIp, clientIpTrusted, hitRateLimit } from '../lib/rateLimit';
import {
  CodeFileNotFound,
  CodeInsufficientCapacity,
  CodeLockConflict,
  CodeNoPermissionErr,
  CodeObjectExist,
  CodeOwnerOnly,
  CodeParentNotExist,
  CodePolicyNotAllowed,
} from '../lib/errors';
import { DAV_PREFIX, davChildHref, davHref, resolveDavTarget, safeDecode } from '../lib/davPath';
import {
  acquireDavLock,
  loadDavLocks,
  lockCovers,
  readDavLock,
  rebaseDavLocks,
  refreshDavLock,
  releaseDavLock,
  type DavLockRow,
  type LockDepth,
  type LockScope,
} from '../lib/davLocks';

export const davRoutes = new Hono<AppBindings>();

/**
 * 给所有 WebDAV 响应（含 401 质询 / 403 / 404）都带上 `DAV` 与 `MS-Author-Via` 头。
 *
 * Windows WebClient(MRxDAV) 的硬要求：它收到 401 后会二次探测这两个头来判定
 * 「这到底是不是 WebDAV 服务器」。缺了就静默报「你输入的文件夹似乎无效」，
 * 而且**永远不弹凭据框** —— 表现就是 Explorer 里死活连不上，但 rclone / Android /
 * 桌面端（直接带凭据、不靠 401 探测）一切正常。上游 `pkg/webdav` 只在 OPTIONS
 * 的 200 上设这两个头，401 不带，所以 Windows 是 Cloudreve 系的通病。
 *
 * 放在鉴权中间件之前：401 由鉴权层提前 return，但头已经在 `c` 上挂好，会随响应发出去
 * （Hono 的 `c.header()` 在 `c.body()` 之前设置会保留，OPTIONS 处理已验证此模式）。
 */
davRoutes.use('*', async (c, next) => {
  c.header('DAV', '1, 2');
  c.header('MS-Author-Via', 'DAV');
  await next();
});

/** URL 前缀。与上游 `pkg/webdav/webdav.go` 的 `davPrefix` 一致。 */

/** 锁的默认时长（秒），客户端没给 Timeout 时用。 */
const LOCK_DEFAULT_TTL = 600;

/**
 * 每个 DAV 账号的活动锁上限。
 *
 * LOCK 不需要 body、也不读写文件内容，是最便宜的一类请求；不设上限时
 * 「同一账号对 N 个不同路径各锁一把」就能把 key_values 撑大，并让之后每次
 * 写操作的锁校验变慢。500 把远高于正常客户端（Office/系统挂载通常个位数）。
 */
const DAV_LOCK_MAX_PER_PRINCIPAL = 500;

/** PROPFIND 单目录最多枚举的子项数，超出则截断（防超大目录把响应体撑爆 Worker 内存）。 */
const PROPFIND_MAX = 5000;

/**
 * `Depth: infinity` PROPFIND 的**总**条目上限（含所有层级）。
 *
 * 递归遍历整棵树会把每一层的每条记录都塞进一个 XML 响应体，Worker 内存和
 * 客户端内存都吃不住；而且这类请求通常是客户端配错了 Depth 在试探。
 * 超过上限时按 RFC 4918 §9.1 回 403 + `DAV:propfind-finite-depth`
 * （见响应里的 X-Dav-Error），**绝不静默截断**。
 */
const PROPFIND_INFINITY_MAX = 20000;

/**
 * PROPFIND 请求体的上限。
 *
 * 正常的 PROPFIND body 只有几百字节（<D:propfind><D:prop>…</D:prop></D:propfind>）。
 * 64 KiB 足够容纳任何真实客户端的属性清单，同时挡住「POST 几 MB 把 isolate
 * 内存吃光」的形态 —— 与其它读 body 的路由保持一致（smtp/slave 同理）。
 */
const PROPFIND_MAX_BODY = 64 * 1024;

/** 拼一个已解码的 DAV 路径：父路径 + 子项名（父为 '/' 时不重复斜杠）。 */
function joinDecoded(parent: string, name: string): string {
  return parent === '/' ? `/${name}` : `${parent}/${name}`;
}

/** LOCK 能力声明（RFC 4918 §15.10）：exclusive 与 shared 都支持。 */
const SUPPORTED_LOCK_XML =
  '<D:supportedlock>' +
  '<D:lockentry><D:lockscope><D:exclusive/></D:lockscope><D:locktype><D:write/></D:locktype></D:lockentry>' +
  '<D:lockentry><D:lockscope><D:shared/></D:lockscope><D:locktype><D:write/></D:locktype></D:lockentry>' +
  '</D:supportedlock>';

/** 只读账号禁用的位号（DavAccountReadOnly）。 */
const DAV_OPT_READONLY = 0;

// ---------------------------------------------------------------------------
// 鉴权
// ---------------------------------------------------------------------------

// Basic 凭据解析在 lib/basicAuth.ts（UTF-8 与 scheme 大小写两个坑，见那里的注释）

/**
 * 401 质询头。带上 `charset="UTF-8"`（RFC 7617 §2.1）：中文账号名的客户端
 * 据此知道按 UTF-8 编码载荷，而不是系统默认的 GBK（MT管理器/ES 这类安卓
 * 客户端会看这个参数）。
 */
const DAV_CHALLENGE = 'Basic realm="cloudreve", charset="UTF-8"';

/**
 * 只读账号允许的方法（白名单，default-deny）。
 *
 * 上游 3216a8cb 把 WebDAVAuth 的黑名单改成白名单：只有 GET/HEAD/POST/
 * OPTIONS/PROPFIND 算读，其余一律要写权限。黑名单的漏洞是未知/自定义方法
 * （比如 PROPPATCH、REPORT、或者客户端自造的方法）不在名单里就被当成读放过去。
 * edge 目前没注册这些 handler，但按默认拒绝更稳，别等加了 handler 才出问题。
 */
const READ_METHODS = new Set(['GET', 'HEAD', 'POST', 'OPTIONS', 'PROPFIND']);

davRoutes.use('*', async (c, next) => {
  // 裸 `/dav`（不带尾斜杠）**不做重定向**，直接当根目录处理。
  // Hono 的 `app.route('/dav', …)` 本来就同时匹配 `/dav` 与 `/dav/*`，而
  // `targetUri()` 把 `/dav` 解析成「根」，`hrefFor()` 对目录统一补尾斜杠，
  // 所以客户端拿到的是标准形状。
  // 不能改成 301：多数客户端（curl、部分 Android/Go 客户端）对 301 会按
  // RFC 7231 把非 GET 方法降级成 GET，PROPFIND 收到 301 就变成 GET 首页 —— 
  // 表现正是「连接失败 / 打不开」。
  const method = c.req.method.toUpperCase();

  const auth = parseBasicAuth(c.req.header('Authorization'));
  if (!auth) {
    // OPTIONS 不需要鉴权（上游同款豁免），其余要求 Basic Auth
    if (method === 'OPTIONS') return next();
    c.header('WWW-Authenticate', DAV_CHALLENGE);
    return c.body(null, 401);
  }

  const ctx = ctxOf(c);
  // 用户名 = 登录邮箱（上游 GetActiveByDavAccount 的语义），密码 = 该用户任一
  // WebDAV 账号的密码。前端「连接信息」弹窗里显示的也是邮箱，照填即可。
  const hit = await ctx.davAccounts.byEmailAndPassword(
    auth.name,
    auth.password,
    ctx.settings.secretKey,
  );
  if (!hit) {
    // WebDAV 的 Basic Auth 是**每个请求**都带凭据的，攻击者可以拿它当登录接口
    // 无限试密码 —— 登录接口有邮箱/IP 限速，这条路径原来一条都没有。
    // 只对**失败**计数：正常客户端的大量 PROPFIND 不该被算进去。
    const gate = await hitRateLimit(ctx.env, { ...RATE_LIMITS.davAuthByIp, id: clientIp(c, c.env), ipTrusted: clientIpTrusted(c, c.env) });
    logAudit(ctx, 'webdav_login_failed', null, { name: auth.name });
    // Windows WebClient 收到没有 WWW-Authenticate 的 401 不会重试凭据
    c.header('WWW-Authenticate', DAV_CHALLENGE);
    if (!gate.ok) {
      c.header('Retry-After', String(gate.retryAfter));
      return c.body(null, 429);
    }
    return c.body(null, 401);
  }

  const full = await ctx.users.byIdWithGroup(hit.account.owner_id);
  if (!full) return c.body(null, 401);
  if (!permissionsOf(full.group).enabled(GroupPermission.WebDAV)) return c.body(null, 403);

  // 只读账号禁写方法。两道闸门：账号自身设了只读，或所在用户组设了只读
  // （组级是上游 issue #3409 的诉求 —— 管理员能一刀切，不用逐个账号改）。
  const opts = new BooleanSet(hit.account.options);
  const groupReadonly = (full.group?.settings as { dav_readonly?: boolean } | null)
    ?.dav_readonly === true;
  if ((opts.enabled(DAV_OPT_READONLY) || groupReadonly) && !READ_METHODS.has(method)) {
    return c.body(null, 403);
  }

  // 用已验证的身份重建请求上下文（后续 handler 里的 requireUser 全部生效）
  c.set('ctx', new AppContext(ctx.env, ctx.settings, ctx.codec, ctx.jwt, full));
  c.set('davAccount', hit.account);
  await next();
});

/** 取当前请求的 WebDAV 账号（鉴权中间件已写入）。 */
function davAccountOf(c: AppRequest): DavAccountRow {
  return c.get('davAccount');
}

// ---------------------------------------------------------------------------
// 路径 → URI
// ---------------------------------------------------------------------------

/** URL pathname + 账号 URI → 目标 URI。账号 URI 支持 my:// 与 share://（见 davPath.ts）。 */
function targetUri(c: AppRequest): URI | null {
  // 路径解析与穿越防护都在 lib/davPath.ts（可单测），这里只负责取账号与 pathname。
  return resolveDavTarget(davAccountOf(c).uri, new URL(c.req.url).pathname);
}

// ---------------------------------------------------------------------------
// XML 工具
// ---------------------------------------------------------------------------

function escapeXml(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/** RFC 1123（HTTP-date）。 */
function httpDate(d: Date): string {
  return d.toUTCString();
}

/** 生成单条 <D:response>。isCollection 决定 resourcetype。 */
/**
 * 我们真正会返回的属性（不含前缀的本地名）。请求里点名了但不在这个集合里的，
 * 一律归到 404 propstat。
 *
 * 注意：这里按**本地名**比对，因为客户端可能用任意前缀声明 DAV: 命名空间
 * （Windows 用 `D:`，rclone 用 `d:`，还有用默认命名空间的）。
 */
const SUPPORTED_PROPS = new Set([
  'displayname',
  'getcontentlength',
  'getcontenttype',
  'getlastmodified',
  'getetag',
  'creationdate',
  'resourcetype',
  'supportedlock',
  'lockdiscovery',
]);

/** 从未支持的属性名映射回客户端用的原始写法（保留其前缀）。 */
function unsupportedProps(requested?: string[]): string[] {
  if (!requested || requested.length === 0) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of requested) {
    const local = raw.includes(':') ? raw.slice(raw.indexOf(':') + 1) : raw;
    if (SUPPORTED_PROPS.has(local)) continue;
    if (seen.has(raw)) continue;
    seen.add(raw);
    out.push(raw);
  }
  return out;
}

function davResponseXml(args: {
  href: string;
  displayName: string;
  isCollection: boolean;
  size: number;
  modifiedAt: Date;
  contentType?: string;
  /** 已序列化的 <D:lockdiscovery>（RFC 4918 §15.8），没有活动锁时给空元素。 */
  lockDiscovery?: string;
  /**
   * 客户端在 PROPFIND 请求体里点名的属性（已归一化的完整名，如 `D:getetag`
   * 或 `ns1:Win32FileAttributes`）。用于把它们之中我们不支持的部分归到
   * 404 propstat。省略表示「没有请求体 / allprop」—— 此时不做 404 归类。
   */
  requestedProps?: string[];
}): string {
  // getetag：Windows 的 WebClient(MRxDAV) 依赖它做资源身份/缓存判定，缺失会导致
  // 文件打不开、列表显示陈旧内容，甚至挂载后无法进入目录。
  const etag = `"${args.size}-${Math.floor(args.modifiedAt.getTime() / 1000)}"`;
  const props = [
    `<D:displayname>${escapeXml(args.displayName)}</D:displayname>`,
    `<D:getlastmodified>${httpDate(args.modifiedAt)}</D:getlastmodified>`,
    `<D:getetag>${etag}</D:getetag>`,
    args.isCollection ? '<D:resourcetype><D:collection/></D:resourcetype>' : '<D:resourcetype/>',
    // 目录也要给 getcontentlength（0）。RFC 4918 允许省略，但 Windows
    // Explorer / MrxDAV 对缺失该属性的集合会显示「大小不可用」，某些版本
    // 进一步拒绝进入目录 —— 表现为「挂载成功但双击打不开」。
    `<D:getcontentlength>${args.isCollection ? 0 : args.size}</D:getcontentlength>`,
    args.isCollection
      ? ''
      : `<D:getcontenttype>${escapeXml(args.contentType ?? 'application/octet-stream')}</D:getcontenttype>`,
    // creationdate 用 RFC 3339 的秒级形式：toISOString() 会带 ".000Z"，
    // 部分 WebDAV 客户端（含 Windows 的部分版本）对毫秒解析严格，
    // 拿不到创建时间就退化成 1970 或干脆不显示该资源。
    `<D:creationdate>${args.modifiedAt.toISOString().replace(/\.\d{3}Z$/, 'Z')}</D:creationdate>`,
    SUPPORTED_LOCK_XML,
    args.lockDiscovery ?? '<D:lockdiscovery/>',
  ]
    .filter(Boolean)
    .join('');
  // RFC 4918 §9.1：客户端请求了、但服务器不提供的属性，**必须**放在
  // 404 Not Found 的 propstat 里返回。Windows 11 Explorer 会一次性请求
  // 十几个属性，其中包含 MS 扩展（ns1:Win32CreationTime / Win32FileAttributes
  // 等）；如果我们只回 200 propstat（哪怕只带自己支持的那些），Explorer 就
  // 无法区分「这个属性没有值」和「这个服务器不支持它」，进而把条目当作
  // 不可访问 —— 挂载成功但打开目录/文件失败。
  //
  // 只对**请求体里明确点了名**的属性做 404 归类；没请求体（极简客户端）或
  // 只请求 allprop 时保持原样（全 200），避免把响应撑大。
  const unsupported = unsupportedProps(args.requestedProps);
  const notFound = unsupported.length
    ? `<D:propstat><D:prop>${unsupported.map((n) => `<${n}/>`).join('')}</D:prop>` +
      '<D:status>HTTP/1.1 404 Not Found</D:status></D:propstat>'
    : '';
  return `<D:response><D:href>${escapeXml(args.href)}</D:href><D:propstat><D:prop>${props}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat>${notFound}</D:response>`;
}

/**
 * 从 PROPFIND 请求体里抽出客户端点名的属性（保留原始前缀写法）。
 *
 * 只取 `<D:prop>` 下的自闭合/空元素；`<D:allprop/>`、`<D:propname/>` 和空体
 * 都返回 `undefined`（表示「没点名」，调用方不做 404 归类）。
 *
 * 用正则而不是 XML 解析器：请求体很小（几百字节），而 Workers 里没有
 * DOMParser。属性名只允许 XML 名字字符，不会误吞其它内容。
 */
/**
 * 从 PROPFIND 请求体里抽出 `xmlns:PREFIX="URI"` 声明。
 *
 * ⚠️ 必须做这一步：我们把客户端点名的属性原样回显（`<ns1:Win32FileAttributes/>`），
 * 但响应文档的根元素只声明了 `xmlns:D="DAV:"`。没声明的前缀是**不合法的 XML**，
 * Windows 会把整个 207 判为解析失败 —— 那就从「属性缺失」变成了「文档坏了」，
 * 挂载照样不可用，只是换了个原因。
 *
 * 只接受安全字符集（NCName 的前缀 + 不含引号的 URI），避免把请求体原样
 * 拼进响应导致 XML 注入。
 */
function parseNamespaceDecls(body: string | null | undefined): Array<[string, string]> {
  if (!body) return [];
  const out: Array<[string, string]> = [];
  const seen = new Set<string>();
  const re = /xmlns:([A-Za-z_][\w.-]*)\s*=\s*(["'])([^"'<>\s]{1,512})\2/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    const prefix = m[1]!;
    if (prefix === 'D' || prefix === 'd' || prefix === 'xml' || prefix === 'xmlns') continue;
    if (seen.has(prefix)) continue;
    seen.add(prefix);
    out.push([prefix, m[3]!]);
    if (out.length >= 16) break;
  }
  return out;
}

function parseRequestedProps(body: string | null | undefined): string[] | undefined {
  if (!body) return undefined;
  const propBlock = /<([A-Za-z_][\w.-]*:)?prop\b[^>]*>([\s\S]*?)<\/\1?prop>/i.exec(body);
  if (!propBlock) return undefined; // allprop / propname / 空体
  const inner = propBlock[2] ?? '';
  const out: string[] = [];
  const re = /<([A-Za-z_][\w.-]*:[A-Za-z_][\w.-]*|[A-Za-z_][\w.-]*)\s*\/?>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(inner)) !== null) {
    const name = m[1]!;
    // 排除 prop 自身的子块容器（极少见，但别把它们当成属性）
    if (/^(D|d|\w+):?(prop|allprop|propname)$/.test(name)) continue;
    out.push(name);
  }
  return out.length > 0 ? out : undefined;
}

function multistatus(responses: string[], extraNs = ''): string {
  return `<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:"${extraNs}>${responses.join('')}</D:multistatus>`;
}

// ---------------------------------------------------------------------------
// 文件系统助手
// ---------------------------------------------------------------------------

async function openEntityStream(
  ctx: AppContext,
  file: FileRow,
  range: string | null,
): Promise<{
  body: ReadableStream;
  size: number;
  contentType?: string;
  contentRange?: string | null;
} | null> {
  if (!file.primary_entity) return null;
  const entity = await ctx.entities.byId(file.primary_entity);
  if (!entity) return null;
  const policy = await ctx.policies.byId(entity.storage_policy_entities);
  if (!policy) return null;
  return ctx.driverFor(policy).get(entity.source, range);
}

/** 判断行是否目录。必须用 type 位（file_children 指向父容器，文件/目录都非空）；根行兜底。 */
function isFolderRow(fs: FileSystemService, file: FileRow): boolean {
  return file.type === FileType.Folder || fs.isRootFolder(file);
}

/** `<D:href>`：实现与两条硬要求见 lib/davPath.ts 的 `davHref`。 */
function hrefFor(target: URI, isDir: boolean): string {
  return davHref(target.path, isDir);
}

davRoutes.on('OPTIONS', '*', (c) => {
  c.header('DAV', '1, 2');
  c.header(
    'Allow',
    'OPTIONS, GET, HEAD, PUT, DELETE, PROPFIND, PROPPATCH, MKCOL, COPY, MOVE, LOCK, UNLOCK',
  );
  c.header('MS-Author-Via', 'DAV');
  return c.body(null, 200);
});

davRoutes.on('PROPFIND', '*', async (c) => {
  const ctx = ctxOf(c);
  const uri = targetUri(c);
  if (!uri) return c.body(null, 404);

  const depthHeader = (c.req.header('Depth') ?? '1').trim();
  // RFC 4918 §9.1：Depth 只允许 0 / 1 / infinity，非法值按 1 处理。
  // infinity 以前被静默当成 1 —— 客户端以为拿到了整棵树，实际只有一层，
  // 后续同步/对比直接漏掉所有深层文件且没有任何迹象。现在真的递归，
  // 超过总量上限时按 RFC 返回 403 + DAV:propfind-finite-depth（见下方）。
  const depth: 0 | 1 | 'infinity' =
    depthHeader === '0' ? 0 : depthHeader === 'infinity' ? 'infinity' : 1;

  // 客户端点名的属性（Windows 11 会带一堆 MS 扩展）。不支持的要在 404
  // propstat 里明确回报，否则 Explorer 分不清「没值」和「不支持」。
  //
  // ⚠️ 请求体必须有大小上限：PROPFIND 的 body 通常只有几百字节，但没有任何
  // 协议约束它不能是几 MB —— 和其它读 body 的路由一样用 readBytesLimited，
  // 否则一个 POST 就能把 isolate 的内存吃光。
  const propfindBody = await readBodyLimited(c.req.raw, PROPFIND_MAX_BODY).catch(() => '');
  const requestedProps = parseRequestedProps(propfindBody);
  // 把客户端用到的命名空间前缀声明到响应根元素上，否则回显的
  // `<ns1:Win32FileAttributes/>` 是未绑定前缀，整个 207 变成非法 XML。
  const nsDecls = parseNamespaceDecls(propfindBody);
  const extraNs = nsDecls.map(([pfx, uri]) => ` xmlns:${pfx}="${escapeXml(uri)}"`).join('');

  const fs = new FileSystemService(ctx);
  let file: FileRow;
  try {
    file = await fs.mustResolve(uri);
  } catch {
    return c.body(null, 404);
  }

  const responses: string[] = [];
  const isDir = isFolderRow(fs, file);

  // 活动锁一次性取出（锁数量很少），每个资源按「覆盖关系」挂自己的 lockdiscovery：
  // 上级目录的 Depth:infinity 锁也会出现在子项的 lockdiscovery 里（RFC 4918 §6.1）。
  // 展示用途，允许 5 秒延迟（走 colo 缓存）；写操作校验永远读 DB。
  // DB 抖动时退化为「看不到锁」，不能让 PROPFIND 整个 500。
  const activeLocks = await loadDavLocks(ctx.sql, davAccountOf(c).owner_id, true).catch(() => []);
  const lockDiscoveryFor = (path: string): string => {
    const covering = activeLocks.filter((l) => lockCovers(l.path, l.depth, path));
    if (covering.length === 0) return '<D:lockdiscovery/>';
    return lockDiscoveryXml(covering);
  };

  responses.push(
    davResponseXml({
      href: hrefFor(uri, isDir),
      requestedProps,
      displayName: file.name || '/',
      isCollection: isDir,
      size: Number(file.size ?? 0),
      modifiedAt: file.updated_at ?? new Date(),
      lockDiscovery: lockDiscoveryFor(decodedPath(uri)),
    }),
  );

  if (isDir && depth !== 0) {
    const list = await fs.list(uri, {
      page: 0,
      pageSize: PROPFIND_MAX,
      orderBy: 'name',
      orderDirection: 'asc',
    });
    // ⚠️ 目录项超过上限时**必须显式失败**，不能静默截断。
    // PROPFIND 是 WebDAV 客户端（Windows 资源管理器、rclone、RaiDrive）枚举
    // 目录的**唯一**入口：只回前 5000 项的话，客户端会认为目录就这么多项，
    // 后续同步/对比直接漏掉其余文件 —— 而且没有任何迹象。仓库里其它遍历
    // （fs.eachChild）在超限时就是明确报错的，这里保持一致。
    const totalItems = list.pagination?.total_items ?? list.files.length;
    if (totalItems > PROPFIND_MAX) {
      console.error(
        `webdav PROPFIND truncated: ${totalItems} entries > ${PROPFIND_MAX} at ${uri.path}`,
      );
      return c.body(null, 507, {
        'X-Dav-Error': 'directory too large to enumerate in one request',
      });
    }
    for (const item of list.files) {
      const childUri = uri.child(item.name);
      const childIsDir = item.type === FileType.Folder;
      responses.push(
        davResponseXml({
          // ⚠️ 不能用 childUri.path：它已经被 encode 过一次，再编码就是双重编码
          // （中文/空格名字的 href 会变成 %25E7%2585… → 客户端 404）
          href: davChildHref(decodedPath(uri), item.name, childIsDir),
          requestedProps,
          displayName: item.name,
          isCollection: childIsDir,
          size: Number(item.size ?? 0),
          modifiedAt: new Date(item.updated_at ?? Date.now()),
          lockDiscovery: lockDiscoveryFor(decodedPath(childUri)),
        }),
      );
    }

    // Depth: infinity：继续下钻整棵树。
    //
    // RFC 4918 §9.1 允许服务器拒绝无限深，但**必须**用 403 +
    // DAV:propfind-finite-depth 明确告知。以前这里把 infinity 静默当成 1，
    // 客户端无法区分「树就这么浅」和「服务器没给」，后续同步直接漏文件。
    if (depth === 'infinity') {
      type Dir = { uri: URI; decoded: string };
      const queue: Dir[] = [];
      // 先把当前这一层的子目录排进队列（子项已经在上面的循环里输出过了）
      for (const item of list.files) {
        if (item.type !== FileType.Folder) continue;
        queue.push({
          uri: uri.child(item.name),
          decoded: joinDecoded(decodedPath(uri), item.name),
        });
      }
      let aborted = false;
      // BFS 而不是递归：目录树可能很深，递归会把 Worker 的调用栈打爆，
      // 而且 BFS 天然按层推进，超限时也已经给了客户端尽量多的内容。
      while (queue.length > 0 && !aborted) {
        const dir = queue.shift()!;
        let sub;
        try {
          sub = await fs.list(dir.uri, {
            page: 0,
            pageSize: PROPFIND_MAX,
            orderBy: 'name',
            orderDirection: 'asc',
          });
        } catch {
          continue; // 某个子目录读不了（权限/已删）不该让整次 PROPFIND 失败
        }
        if ((sub.pagination?.total_items ?? sub.files.length) > PROPFIND_MAX) {
          aborted = true;
          break;
        }
        for (const item of sub.files) {
          const itemIsDir = item.type === FileType.Folder;
          responses.push(
            davResponseXml({
              href: davChildHref(dir.decoded, item.name, itemIsDir),
              requestedProps,
              displayName: item.name,
              isCollection: itemIsDir,
              size: Number(item.size ?? 0),
              modifiedAt: new Date(item.updated_at ?? Date.now()),
              lockDiscovery: lockDiscoveryFor(joinDecoded(dir.decoded, item.name)),
            }),
          );
          if (itemIsDir) {
            queue.push({
              uri: dir.uri.child(item.name),
              decoded: joinDecoded(dir.decoded, item.name),
            });
          }
          if (responses.length > PROPFIND_INFINITY_MAX) { aborted = true; break; }
        }
      }
      if (aborted) {
        console.error(
          `webdav PROPFIND depth:infinity exceeded ${PROPFIND_INFINITY_MAX} entries at ${uri.path}`,
        );
        return c.body(null, 403, {
          'X-Dav-Error': 'depth infinity exceeds the server limit; retry with Depth: 1',
        });
      }
    }
  }

  const xml = multistatus(responses, extraNs);
  // Windows WebClient 拒绝分块（Transfer-Encoding: chunked）的 WebDAV 响应，
  // 必须带显式 Content-Length；Workers 对字符串体通常会自动算，这里再显式保底。
  return c.body(xml, 207, {
    'Content-Type': 'application/xml; charset=utf-8',
    'Content-Length': String(new TextEncoder().encode(xml).length),
  });
});

davRoutes.on(['GET', 'HEAD'], '*', async (c) => {
  const ctx = ctxOf(c);
  const uri = targetUri(c);
  if (!uri) return c.body(null, 404);

  const fs = new FileSystemService(ctx);
  let file: FileRow;
  try {
    file = await fs.mustResolve(uri);
  } catch {
    return c.body(null, 404);
  }

  if (isFolderRow(fs, file)) {
    // HEAD 只探存在性/类型：不该为了一个 HTML 列表去查一次目录（边缘→新加坡
    // 一次往返 200~300ms，而响应体最终还会被平台丢掉）。
    if (c.req.method === 'HEAD') {
      c.header('Content-Type', 'text/html; charset=utf-8');
      c.header('Content-Length', '0');
      return c.body(null, 200);
    }
    // 目录：返回简单 HTML 列表（浏览器直接打开时用）
    const list = await fs.list(uri, {
      page: 0,
      pageSize: 1000,
      orderBy: 'name',
      orderDirection: 'asc',
    });
    // href 必须是**站内路径**（/dav/…）。之前直接拼 `uri.path`，出来是
    // `cloudreve://my/…`，浏览器点进去是未知协议，等于列表全是死链。
    const base = uri.path
      .split('/')
      .filter(Boolean)
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    const items = list.files
      .map((f) => {
        const isDir = f.type === FileType.Folder;
        const href = `${DAV_PREFIX}/${base ? `${base}/` : ''}${encodeURIComponent(f.name)}${isDir ? '/' : ''}`;
        return `<li><a href="${escapeXml(href)}">${escapeXml(f.name)}${isDir ? '/' : ''}</a></li>`;
      })
      .join('');
    const html = `<!doctype html><meta charset="utf-8"><title>${escapeXml(file.name || '/')}</title><ul>${items}</ul>`;
    return c.html(html);
  }

  const content = await openEntityStream(ctx, file, c.req.header('Range') ?? null);
  if (!content) return c.body(null, 404);

  c.header('Content-Type', content.contentType ?? 'application/octet-stream');
  c.header('Accept-Ranges', 'bytes');
  c.header('Last-Modified', httpDate(file.updated_at ?? new Date()));
  c.header('ETag', `"${Number(file.size ?? 0)}-${Math.floor((file.updated_at ?? new Date()).getTime() / 1000)}"`);

  if (content.contentRange && c.req.header('Range')) {
    // 上游存储按 206 语义应答（content-range 已带），这里同样回 206
    c.header('Content-Range', content.contentRange);
    if (c.req.method === 'HEAD') return c.body(null, 206);
    return c.body(content.body as ReadableStream, 206);
  }

  // HEAD 必须带实体长度，否则部分客户端（Explorer 映射、播放器）拿不到大小
  const length = Number(
    content.contentRange?.match(/\/(\d+)$/)?.[1] ?? content.size ?? file.size ?? 0,
  );
  if (Number.isFinite(length) && length > 0) c.header('Content-Length', String(length));
  if (c.req.method === 'HEAD') return c.body(null, 200);
  return c.body(content.body as ReadableStream, 200);
});

davRoutes.on('PUT', '*', async (c) => {
  const ctx = ctxOf(c);
  const uri = targetUri(c);
  if (!uri) return c.body(null, 404);
  if (!uri.elements.length) return c.body(null, 405); // 不能写根目录

  const fs = new FileSystemService(ctx);
  const upload = new UploadService(ctx, fs);
  const lengthHeader = c.req.header('Content-Length');
  const length = lengthHeader === undefined ? NaN : Number(lengthHeader);
  // RFC 9110 §8.6：没有 Content-Length 就无法确定写入长度。驱动的 put 需要
  // 确切字节数（S3  multipart / 哨兵校验都靠它），长度不明时宁可拒掉，
  // 也不能默默写出一个 0 字节文件（客户端会以为传成功了）。
  if (!Number.isFinite(length) || length < 0) {
    return c.body(null, 411);
  }
  const body = c.req.raw.body;
  if (!body) return c.body(null, 400);

  const existing = await fs.resolve(uri);
  // 目标是目录 → 405。判目录必须看 `type` 位：`file_children` 存的是**父目录 id**，
  // 文件和目录都不为 null（只有根/回收站项才是 null）。之前用
  // `file_children !== null` 判「是目录」，等于把每个已存在的文件都当成目录，
  // 于是 PUT 覆盖已有文件恒定 405 —— 新建能成功、保存（覆盖）永远失败，
  // 正是客户端「能打开、改完存不进去」的形态。
  if (existing && isFolderRow(fs, existing)) {
    return c.body(null, 405);
  }

  const blocked = await lockedWriteResponse(c, [uri]);
  if (blocked) return blocked;

  try {
    if (!existing) {
      // 先建文件行（父目录不存在会抛 CodeParentNotExist → 409）
      await fs.create(uri, 'file', { errOnConflict: true });
    }
    await upload.overwriteContent(
      uri,
      body,
      length,
      c.req.header('Content-Type') ?? 'application/octet-stream',
      { ignoreMaxEdit: true },
    );
    // RFC 4918 §9.7.1：新建 201，覆盖 204。Windows / rclone 会据此判断
    // 文件是不是刚创建的（覆盖时不该提示「已创建」）。
    return c.body(null, existing ? 204 : 201);
  } catch (e) {
    const code = (e as { code?: number }).code;
    if (code === CodeParentNotExist) return c.body(null, 409); // 父目录不存在
    if (code === CodeInsufficientCapacity) return c.body(null, 507); // 配额不足
    if (code === CodePolicyNotAllowed) return c.body(null, 403);
    // 只读分享（或组权限不足）：fs 抛 CodeNoPermissionErr。原来落到 500，
    // 客户端只看到「服务器错误」，分不清是没权限还是真故障。
    if (code === CodeNoPermissionErr) return c.body(null, 403);
    if (code === CodeObjectExist) return c.body(null, 409);
    console.error('webdav put failed', e);
    return c.body(null, 500);
  }
});

davRoutes.on('MKCOL', '*', async (c) => {
  const ctx = ctxOf(c);
  const uri = targetUri(c);
  if (!uri) return c.body(null, 404);
  if (!uri.elements.length) return c.body(null, 405);

  const fs = new FileSystemService(ctx);
  const blocked = await lockedWriteResponse(c, [uri]);
  if (blocked) return blocked;
  try {
    await fs.create(uri, 'folder', { errOnConflict: true });
    return c.body(null, 201);
  } catch (e) {
    if ((e as { code?: number }).code === CodeObjectExist) return c.body(null, 405);
    // 只读分享下建目录：fs.create 抛 CodeNoPermissionErr
    if ((e as { code?: number }).code === CodeNoPermissionErr) return c.body(null, 403);
    return c.body(null, 409); // 父目录不存在等
  }
});

davRoutes.on('DELETE', '*', async (c) => {
  const ctx = ctxOf(c);
  const uri = targetUri(c);
  if (!uri || !uri.elements.length) return c.body(null, 403); // 不能删根

  const fs = new FileSystemService(ctx);
  // 删目录时，树内子孙上的锁同样要求携带 token（RFC 4918 §7.5）
  const blocked = await lockedWriteResponse(c, [uri], { includeDescendants: true });
  if (blocked) return blocked;
  try {
    await fs.delete([uri], { skipSoftDelete: true });
    return c.body(null, 204);
  } catch (e) {
    // 只读分享：fs.delete 抛 CodeNoPermissionErr，回 403 而不是 404
    if ((e as { code?: number }).code === CodeNoPermissionErr) return c.body(null, 403);
    return c.body(null, 404);
  }
});

davRoutes.on(['COPY', 'MOVE'], '*', async (c) => {
  const ctx = ctxOf(c);
  const srcUri = targetUri(c);
  if (!srcUri || !srcUri.elements.length) return c.body(null, 403);

  const destHeader = c.req.header('Destination');
  if (!destHeader) return c.body(null, 400);
  // Destination 是绝对 URL 或绝对路径，取 pathname 部分。
  // 绝对 URL 且主机不是自己时回 502（RFC 4918 §9.8.5）：否则一个指向别人家的
  // Destination 会被我们当成站内路径执行，行为对客户端来说完全不可预期。
  let destUrl: URL;
  try {
    destUrl = new URL(destHeader, c.req.url);
  } catch {
    return c.body(null, 400);
  }
  const selfHost = new URL(c.req.url).host.toLowerCase();
  if (destUrl.host.toLowerCase() !== selfHost) return c.body(null, 502);
  const destPath = destUrl.pathname;
  if (!destPath.startsWith(DAV_PREFIX)) return c.body(null, 502);

  const account = davAccountOf(c);
  const base = URI.tryParse(account.uri);
  if (!base || (base.fsType !== 'my' && base.fsType !== 'share')) return c.body(null, 403);
  const rel = safeDecode(destPath.slice(DAV_PREFIX.length));
  if (rel === null) return c.body(null, 400);
  const dstUri = base.withPath(
    (base.path.replace(/\/+$/, '') + '/' + rel.replace(/^\/+/, '')).replace(/\/{2,}/g, '/'),
  );
  // 同样校验目标仍在账号根内，防止通过 Destination 头做路径穿越。
  if (base.path !== '/' && dstUri.path !== base.path && !dstUri.path.startsWith(base.path + '/')) {
    return c.body(null, 403);
  }

  const fs = new FileSystemService(ctx);
  const isCopy = c.req.method === 'COPY';
  // Overwrite 只接受 T / F（缺省 T）。其他值按上游 parseOverwrite 回 400，
  // 不能默默当成 T —— 否则客户端写错头会被当成「允许覆盖」，直接毁掉目标文件。
  const overwriteHeader = (c.req.header('Overwrite') ?? 'T').toUpperCase();
  if (overwriteHeader !== 'T' && overwriteHeader !== 'F') return c.body(null, 400);
  const overwrite = overwriteHeader === 'T';

  // MOVE 会改动源，COPY 只读源；目标两者都要写 —— 两侧都过锁校验
  const blocked = await lockedWriteResponse(
    c,
    isCopy ? [dstUri] : [srcUri, dstUri],
    { includeDescendants: !isCopy },
  );
  if (blocked) return blocked;

  try {
    const src = await fs.mustResolve(srcUri);
    const dst = await fs.resolve(dstUri);
    // 目标是否已存在：决定成功时的状态码（已存在 → 204 No Content，新建 → 201
    // Created），与上游 performCopyMove 一致。
    const dstExists = dst !== null;

    // 目标语义（RFC 4918 + 上游 handleCopyMove）：
    //   dst 是目录  → 目标落在 dst/<src.name>
    //   dst 是文件  → Overwrite=T 先删，再落到 dst.parent()/src.name
    //   dst 不存在 → dst.parent() 是落点，最后一段是新名字
    let targetParent: URI;
    let targetName = srcUri.name;
    // 覆盖模式下「待删除的旧目标」：**先复制成功再删**，见下面那段的说明。
    let overwriteTarget: URI | null = null;
    if (dst && isFolderRow(fs, dst)) {
      targetParent = dstUri;
    } else if (dst) {
      if (!overwrite) return c.body(null, 412);
      // ⚠️ 不能在这里直接 skipSoftDelete 删掉目标。
      //
      // skipSoftDelete 是**彻底删除**：释放实体引用、删物理对象、退配额，
      // 不可恢复。而紧接着的 moveOrCopy 完全可能失败（容量不足 507、
      // 存储驱动报错、名称冲突 412）—— 那时目标文件已被永久删除，
      // 用户既没得到新文件，也没了旧文件。
      //
      // 正确顺序：先写到「临时名字」，成功后再删目标、把临时名改成目标名。
      // 这样任何一步失败，目标文件都原封不动。
      targetParent = dstUri.parent();
      targetName = dstUri.name;
      overwriteTarget = dstUri;
    } else {
      targetParent = dstUri.parent();
      targetName = dstUri.name;
    }

    // 父目录必须存在且是目录（否则 409）
    const parent = await fs.resolve(targetParent);
    if (!parent || !isFolderRow(fs, parent)) return c.body(null, 409);

    // 同目录 MOVE 改名：走 rename（少几次查询，且它自带同名冲突校验）。
    if (!isCopy && targetParent.path === srcUri.parent().path) {
      await fs.rename(srcUri, targetName);
      // 锁跟着资源走（RFC 4918 §7.5）
      await moveLockRoots(c, decodedPath(srcUri), decodedPath(targetParent.child(targetName)));
      return c.body(null, dstExists ? 204 : 201);
    }

    // 覆盖模式：目标占着最终名字，先复制到临时名，成功后再换。
    const finalName = overwriteTarget ? `${targetName}.cr-overwrite-${Date.now()}` : targetName;
    // `destName` 一步到位。之前是「先按原名落、再 rename 成目标名」，同目录
    // COPY 另存为新名字时前半步会撞到源文件自己（`(parent, name)` 唯一），
    // 直接 412 —— 也就是「复制一份」永远失败。
    await fs.moveOrCopy([srcUri], targetParent, isCopy, finalName);

    if (overwriteTarget) {
      // 复制已经成功落到临时名，现在才删除旧目标并改名 —— 顺序反了就会
      // 在复制失败时丢掉用户的文件（见上面 overwriteTarget 的说明）。
      try {
        await fs.delete([overwriteTarget], { skipSoftDelete: true });
        await fs.rename(targetParent.child(finalName), targetName);
      } catch (e) {
        // 删旧目标或改名失败：临时副本还在，别把它留成垃圾。
        // 清理失败不影响上报原始错误（先记录）。
        // ⚠️ 只记错误**类型与码**，不要把整个错误对象丢进日志。
        // 这里的路径来自 WebDAV 请求，DAV 的 Destination 头允许带 userinfo
        // （user:pass@host），而错误对象常常把入参带在 message 里 ——
        // 直接 console.error(err) 会把凭据写进日志（CodeQL: clear-text
        // logging of sensitive information）。
        await fs.delete([targetParent.child(finalName)], { skipSoftDelete: true }).catch((cleanupErr) => {
          const name = cleanupErr instanceof Error ? cleanupErr.name : typeof cleanupErr;
          const code = (cleanupErr as { code?: unknown })?.code;
          console.error('webdav overwrite cleanup failed:', name, typeof code === 'number' ? code : '');
        });
        throw e;
      }
    }

    if (!isCopy) {
      await moveLockRoots(c, decodedPath(srcUri), decodedPath(targetParent.child(targetName)));
    }
    return c.body(null, dstExists ? 204 : 201);
  } catch (e) {
    const code = (e as { code?: number }).code;
    // 按原因给状态码：客户端（尤其 Windows 与 rclone）只靠它判断该重试还是报错。
    if (code === CodeObjectExist) return c.body(null, 412); // 目标已存在且 Overwrite=F
    if (code === CodeParentNotExist) return c.body(null, 409);
    if (code === CodeInsufficientCapacity) return c.body(null, 507);
    if (code === CodeLockConflict) return c.body(null, 423);
    if (code === CodeOwnerOnly) return c.body(null, 403);
    if (code === CodeFileNotFound) return c.body(null, 404);
    console.error('webdav copy/move failed', e);
    return c.body(null, 409);
  }
});

davRoutes.on('PROPPATCH', '*', async (c) => {
  // 属性修改（如修改时间）不支持但也不阻塞客户端 —— 逐属性标 403。
  // 但被锁的资源仍要先按 RFC 4918 §9.2 校验 token（否则 423）。
  const uri = targetUri(c);
  if (!uri) return c.body(null, 404);
  const blocked = await lockedWriteResponse(c, [uri]);
  if (blocked) return blocked;
  const href = `${DAV_PREFIX}${uri.path}`;
  const xml =
    `<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">` +
    `<D:response><D:href>${escapeXml(href)}</D:href>` +
    `<D:propstat><D:prop/><D:status>HTTP/1.1 403 Forbidden</D:status></D:propstat>` +
    `</D:response></D:multistatus>`;
  return c.body(xml, 207, { 'Content-Type': 'application/xml; charset=utf-8' });
});

// ---------------------------------------------------------------------------
// RFC 4918 写锁（exclusive / shared，Depth 0 / infinity）
// ---------------------------------------------------------------------------
//
// 存储已从 Workers KV 搬到 DB（`src/lib/davLocks.ts`）：KV 没有 CAS，
// `loadLocks → overlap 判定 → putLock` 是 check-then-set，两个并发 LOCK
// 都能读到「无冲突」再各自写，exclusive 互斥失效（跨 isolate 更是必然）。
// DB 用一条 `INSERT ... WHERE NOT EXISTS` 把判定与插入做成原子操作。
//
// 代价是 LOCK/UNLOCK 多一次 DB 往返（DAV 锁是低频操作）；PROPFIND 的
// activelock 展示走 5 秒 colo 缓存，不会让列目录打库。

/**
 * 单把锁的最长有效期（秒）。
 *
 * 原来给 7 天：`Timeout: Second-604800` 直接照单全收，`Infinite` 也按它封顶。
 * 锁是「写到一半别被人改」的临时状态，正常客户端几十秒内就 UNLOCK；
 * 给一天已经足够宽容，7 天只会让异常退出的锁在库里躺一周。
 */
const LOCK_MAX_TTL = 3600;

type DavLock = DavLockRow;

/** 逐段解码的规范路径：URI.path 可能是编码过的（child() 会编码），锁比较统一用它。 */
function decodedPath(uri: URI): string {
  return uri.elements.length === 0 ? '/' : `/${uri.elements.join('/')}`;
}

/**
 * href：逐段编码 + 目录补尾斜杠。**直接复用 `davHref`** —— 之前这里复制了一份
 * 同样的实现，两份一起漂移就是双重编码这类 bug 的温床。
 */
function pathHref(path: string, isDir = false): string {
  return davHref(path, isDir);
}

/** `Timeout: Second-3600, Infinite` → 秒数。缺省 10 分钟，封顶 1 小时。 */
function parseTimeout(header: string | undefined): number {
  const m = /Second-(\d+)/i.exec(header ?? '');
  if (m) {
    const n = Number(m[1]);
    if (Number.isFinite(n) && n > 0) return Math.min(n, LOCK_MAX_TTL);
  }
  // `Infinite` 以前直接给 7 天上限。客户端本来就会续期，给这么长唯一的
  // 效果是「不续期的锁在库里躺一周」，缩到默认 10 分钟。
  if (/Infinite/i.test(header ?? '')) return LOCK_DEFAULT_TTL;
  return LOCK_DEFAULT_TTL;
}

/** 解析 <D:lockinfo>；没有 lockinfo 说明是「续期」请求（RFC 4918 §9.10.2）。 */
function parseLockInfo(xml: string): { scope: LockScope; owner: string } | null {
  if (!/<(?:\w+:)?lockinfo\b/i.test(xml)) return null;
  const scope: LockScope = /<(?:\w+:)?shared\b[^>]*>/i.test(xml) ? 'shared' : 'exclusive';
  const owner = /<(?:\w+:)?owner\b[^>]*>([\s\S]*?)<\/(?:\w+:)?owner>/i.exec(xml);
  const rawOwner = owner ? owner[1]!.trim() : '';
  // owner 内部本身是 XML（通常是 <D:href>）就原样回写；纯文本转义后当文本节点
  return { scope, owner: rawOwner.includes('<') ? rawOwner : escapeXml(rawOwner) };
}

function parseLockToken(header: string | undefined): string | null {
  const m = /opaquelocktoken:([^>\s,]+)/i.exec(header ?? '');
  return m ? m[1]! : null;
}

interface IfCondition {
  not: boolean;
  token?: string;
  etag?: string;
}

interface IfList {
  /** Resource-Tag（可缺省） */
  tag?: string;
  conditions: IfCondition[];
}

/**
 * 解析 If 头（RFC 4918 §10.4）。只关心状态令牌；ETag 条件保留但暂不求值。
 * 顶层 `<...>` 一律视为 Resource-Tag —— 状态令牌只会出现在括号列表内部。
 */
function parseIfHeader(raw: string | undefined): IfList[] {
  if (!raw) return [];
  const lists: IfList[] = [];
  let tag: string | undefined;
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i]!;
    if (ch === '(') {
      const end = raw.indexOf(')', i);
      if (end < 0) break;
      const inner = raw.slice(i + 1, end);
      const conditions: IfCondition[] = [];
      const re = /(Not\s+)?(?:<([^>]*)>|\[([^\]]*)\])/gi;
      let m: RegExpExecArray | null;
      while ((m = re.exec(inner))) {
        const not = Boolean(m[1]);
        if (m[2] !== undefined) {
          const token = parseLockToken(m[2]);
          if (token) conditions.push({ not, token });
        } else if (m[3] !== undefined) {
          conditions.push({ not, etag: m[3].trim() });
        }
      }
      lists.push({ tag, conditions });
      tag = undefined;
      i = end + 1;
      continue;
    }
    if (ch === '<') {
      const end = raw.indexOf('>', i);
      if (end < 0) break;
      tag = raw.slice(i + 1, end).trim();
      i = end + 1;
      continue;
    }
    i += 1;
  }
  return lists;
}

/** If 头里是否有「肯定断言」该 token（被 Not 否定的不算）。 */
function ifAssertsToken(lists: IfList[], token: string): boolean {
  for (const list of lists) {
    if (list.conditions.some((cond) => cond.not && cond.token === token)) continue;
    if (list.conditions.some((cond) => !cond.not && cond.token === token)) return true;
  }
  return false;
}

/** 单个 <D:activelock>（RFC 4918 §14.11）。 */
function activelockXml(lock: DavLock): string {
  const remaining = Math.max(0, Math.round((lock.expiresAt - Date.now()) / 1000));
  return (
    '<D:activelock>' +
    '<D:locktype><D:write/></D:locktype>' +
    `<D:lockscope><D:${lock.scope}/></D:lockscope>` +
    `<D:depth>${lock.depth === 'infinity' ? 'infinity' : '0'}</D:depth>` +
    (lock.owner ? `<D:owner>${lock.owner}</D:owner>` : '') +
    `<D:timeout>Second-${remaining}</D:timeout>` +
    `<D:locktoken><D:href>opaquelocktoken:${lock.token}</D:href></D:locktoken>` +
    `<D:lockroot><D:href>${escapeXml(pathHref(lock.path, lock.isDir))}</D:href></D:lockroot>` +
    '</D:activelock>'
  );
}

function lockDiscoveryXml(locks: DavLock[]): string {
  if (locks.length === 0) return '<D:lockdiscovery/>';
  return `<D:lockdiscovery>${locks.map(activelockXml).join('')}</D:lockdiscovery>`;
}

function lockResponse(c: AppRequest, lock: DavLock, status: 200 | 201): Response {
  const xml =
    '<?xml version="1.0" encoding="utf-8"?><D:prop xmlns:D="DAV:">' +
    lockDiscoveryXml([lock]) +
    '</D:prop>';
  const remaining = Math.max(0, Math.round((lock.expiresAt - Date.now()) / 1000));
  return c.body(xml, status, {
    'Content-Type': 'application/xml; charset=utf-8',
    'Lock-Token': `<opaquelocktoken:${lock.token}>`,
    Timeout: `Second-${remaining}`,
    'Content-Length': String(new TextEncoder().encode(xml).length),
  });
}

/**
 * 写前的锁校验（RFC 4918 §7.2 / §9.10.1）：
 *   - 目标被锁且请求没在 If 头里给出对应 token → 423 Locked；
 *   - `includeDescendants`（DELETE / MOVE）时，树内子孙上的锁同样要求 token。
 *
 * 严格按 RFC：不做「属主放行」—— 锁要防的正是同一个人的两个客户端并发写，
 * 放行等于把锁的意义抹掉。Windows / RaiDrive / Cyberduck 在写完 LOCK 之后
 * 都会在 If 头里带 token；rclone 这类根本不发 LOCK 的客户端不会触发校验。
 */
async function lockedWriteResponse(
  c: AppRequest,
  targets: URI[],
  opts: { includeDescendants?: boolean } = {},
): Promise<Response | null> {
  const ctx = ctxOf(c);
  // 决定「能不能写」的校验必须读 DB（不走 5 秒展示缓存）。
  const locks = await loadDavLocks(ctx.sql, davAccountOf(c).owner_id);
  if (locks.length === 0) return null;

  const lists = parseIfHeader(c.req.header('If'));

  for (const target of targets) {
    const path = decodedPath(target);
    const prefix = path === '/' ? '/' : `${path}/`;
    const related = locks.filter(
      (lock) =>
        lockCovers(lock.path, lock.depth, path) ||
        (opts.includeDescendants === true && lock.path.startsWith(prefix)),
    );
    for (const lock of related) {
      if (ifAssertsToken(lists, lock.token)) continue;
      return c.body(null, 423);
    }
  }
  return null;
}

/** MOVE 成功后把源树上的锁根一起挪过去（RFC 4918 §7.5）。 */
async function moveLockRoots(c: AppRequest, fromPath: string, toPath: string): Promise<void> {
  if (fromPath === toPath) return;
  const ctx = ctxOf(c);
  await rebaseDavLocks(ctx.sql, davAccountOf(c).owner_id, fromPath, toPath);
}

/**
 * 同一个 principal 的锁操作在本 isolate 内串行。
 *
 * 互斥的正确性现在由 DB 的原子插入保证（`acquireDavLock`）；这个队列只是
 * 减少无谓的并发冲突（同一客户端的 LOCK/UNLOCK 本来就有先后依赖），
 * 顺带让「续期读旧值 → CAS 更新」不会自己跟自己抢。
 */
const lockQueues = new Map<number, Promise<unknown>>();

async function withLockQueue<T>(key: number, fn: () => Promise<T>): Promise<T> {
  const prev = lockQueues.get(key) ?? Promise.resolve();
  // 前一任务失败也要让后面的跑起来（then 的第二参数）。
  const run = prev.then(fn, fn);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  lockQueues.set(key, tail);
  try {
    return await run;
  } finally {
    // 只有自己仍是队尾时才删，避免把后一个任务的前驱引用清掉
    if (lockQueues.get(key) === tail) lockQueues.delete(key);
  }
}

davRoutes.on('LOCK', '*', async (c) => {
  const ctx = ctxOf(c);
  const uri = targetUri(c);
  if (!uri) return c.body(null, 404);

  const fs = new FileSystemService(ctx);
  const ttl = parseTimeout(c.req.header('Timeout'));
  const bodyText = await c.req.text();
  const info = parseLockInfo(bodyText);
  // 锁的属主统一用 DAV 账号的 owner（鉴权中间件已用它重建了 ctx，两者
  // 目前恒等；显式取同一个源，免得将来改鉴权时一处用 user.id 一处用
  // owner_id 把锁写成孤儿）。
  const principal = davAccountOf(c).owner_id;

  return withLockQueue(principal, async () => {
    // —— 续期：无实体，token 在 If 头里 ——
    if (!info) {      const lists = parseIfHeader(c.req.header('If'));
      const tokens = new Set<string>();
      for (const list of lists) {
        for (const cond of list.conditions) if (!cond.not && cond.token) tokens.add(cond.token);
      }
      const hit = (await loadDavLocks(ctx.sql, principal)).find(
        (lock) => tokens.has(lock.token) && lockCovers(lock.path, lock.depth, decodedPath(uri)),
      );
      if (!hit) return c.body(null, 412);
      if (hit.principal !== principal) return c.body(null, 403);
      const next: DavLock = { ...hit, expiresAt: Date.now() + ttl * 1000 };
      // CAS：读到之后若锁被并发删掉/改掉，这里失败 → 412（重试即可）
      if (!(await refreshDavLock(ctx.sql, hit, next))) return c.body(null, 412);
      return lockResponse(c, next, 200);
    }

    // —— 新建锁 ——
    // 活动锁上限：见 DAV_LOCK_MAX_PER_PRINCIPAL。withLockQueue 已按账号串行，
    // 这里的「读数量再插」不会因为同一账号并发而绕过。
    if ((await loadDavLocks(ctx.sql, principal)).length >= DAV_LOCK_MAX_PER_PRINCIPAL) {
      logAudit(ctx, 'dav_lock_limit', ctx.user?.id ?? principal, { limit: DAV_LOCK_MAX_PER_PRINCIPAL });
      return c.body(null, 429);
    }
    const depth: LockDepth = (c.req.header('Depth') ?? 'infinity').trim() === '0' ? '0' : 'infinity';

    let file = await fs.resolve(uri);
    let created = false;
    if (!file) {
      // RFC 4918 §7.3：锁一个还不存在的 URL → 先建一个空资源
      try {
        await fs.create(uri, 'file', { errOnConflict: true });
        file = await fs.mustResolve(uri);
        created = true;
      } catch {
        return c.body(null, 409);
      }
    }
    const isDir = isFolderRow(fs, file);

    const path = decodedPath(uri);
    const now = Date.now();
    const lock: DavLock = {
      token: crypto.randomUUID(),
      path,
      isDir,
      depth,
      scope: info.scope,
      owner: info.owner,
      principal,
      createdAt: now,
      expiresAt: now + ttl * 1000,
    };
    // overlap 判定与插入在一条 SQL 里完成（exclusive 与任何锁冲突，
    // shared 只在撞 exclusive 时冲突，RFC 4918 §6.1）。返回 false 即冲突。
    if (!(await acquireDavLock(ctx.sql, lock))) return c.body(null, 423);
    return lockResponse(c, lock, created ? 201 : 200);
  });
});

davRoutes.on('UNLOCK', '*', async (c) => {
  const ctx = ctxOf(c);
  const uri = targetUri(c);
  if (!uri) return c.body(null, 404);

  const token = parseLockToken(c.req.header('Lock-Token'));
  if (!token) return c.body(null, 409);
  const principal = davAccountOf(c).owner_id;
  // 与 LOCK 共用队列：同一客户端的解锁与加锁有先后依赖。
  return withLockQueue(principal, async () => {
    const lock = await readDavLock(ctx.sql, token);
    if (!lock) return c.body(null, 409);
    // Lock-Token 必须指向覆盖该资源的锁（RFC 4918 §9.11）
    if (!lockCovers(lock.path, lock.depth, decodedPath(uri))) return c.body(null, 409);
    if (lock.principal !== principal) return c.body(null, 403);
    // CAS 删除：读到之后若被并发续期/改动，value 不匹配 → 409
    if (!(await releaseDavLock(ctx.sql, lock))) return c.body(null, 409);
    return c.body(null, 204);
  });
});
