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
import { FileSystemService, type FileResponse } from '../services/fs';
import { DownloadService } from '../services/download';
import { UploadService } from '../services/upload';
import type { FileRow } from '../db/types';
import type { DavAccountRow } from '../db/repo';
import { BooleanSet, GroupPermission, FileType } from '../lib/boolset';
import { parseBasicAuth } from '../lib/basicAuth';
import { revealDavPassword } from '../lib/davPassword';
import { joinDavAccountUri } from '../lib/davAccountUri';
import { coloCacheGetJson, coloCachePutJson } from '../lib/coloCache';
import { sha256Hex } from '../lib/crypto';
import { attachmentDisposition, safeContentType } from '../lib/disposition';
import { RATE_LIMITS, clientIp, clientIpTrusted, hitRateLimit } from '../lib/rateLimit';
import {
  CodeFileNotFound,
  CodeConflict,
  CodeFileTypeNotAllowed,
  CodeInsufficientCapacity,
  CodeLockConflict,
  CodeNoPermissionErr,
  CodeObjectExist,
  CodeOwnerOnly,
  CodeParentNotExist,
  CodePolicyNotAllowed,
  CodeRootProtected,
} from '../lib/errors';
import { DAV_PREFIX, davChildHref, davHref, davRelPath, resolveDavTarget, safeDecode } from '../lib/davPath';
import { readBytesLimited } from '../lib/bodyLimit';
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
 * Depth: infinity 时整棵树允许的最大条目数。
 *
 * infinity 是「客户端要全树」，不能照单全收：一棵几十万文件的树会把响应体
 * 撑爆 Worker 内存。超过就按 RFC 4918 §9.1 明确回 403 +
 * DAV:propfind-finite-depth，让客户端改用 Depth: 1 逐层取 —— 而不是静默
 * 截断（那样客户端会以为树就这么多）。
 */
const PROPFIND_INFINITY_MAX = 20000;

/** 拼一个已解码的 DAV 路径：父路径 + 子项名（父为 '/' 时不重复斜杠）。 */
function joinDecoded(parent: string, name: string): string {
  return parent === '/' ? `/${name}` : `${parent}/${name}`;
}

/** PROPFIND 请求体上限（Windows 的 propfind 约 400 字节，64KB 只是防滥用）。 */
const DAV_PROPFIND_BODY_MAX = 64 * 1024;

/**
 * GET/HEAD 允许「先读进内存再回」的单次上限。
 *
 * Windows WebClient 不接受分块（`Transfer-Encoding: chunked`）的响应体，而我们
 * 回一条流时 Workers 就是分块发出去的 —— 这正是「能列目录、双击文件报错」的
 * 经典成因（错误码 0x800700DF / 0x80070020）。小文件整块读入后响应就带真实
 * Content-Length；大文件仍然流式（Workers 内存有限，几十 MB 的读入会打爆隔离区）。
 *
 * P1-2：阈值从 4 MiB 提到 16 MiB（读入 + 拼一次约 32 MiB 峰值，仍在 128 MiB
 * 隔离区预算内），覆盖绝大多数日常文件；超过 16 MiB 的仍只能流式（平台没有
 * 固定长度流响应，硬要 Content-Length 就得整文件进内存）。
 */
const DAV_BUFFER_MAX = 16 * 1024 * 1024;

/** LOCK 能力声明（RFC 4918 §15.10）：exclusive 与 shared 都支持。 */
const SUPPORTED_LOCK_XML =
  '<D:supportedlock>' +
  '<D:lockentry><D:lockscope><D:exclusive/></D:lockscope><D:locktype><D:write/></D:locktype></D:lockentry>' +
  '<D:lockentry><D:lockscope><D:shared/></D:lockscope><D:locktype><D:write/></D:locktype></D:lockentry>' +
  '</D:supportedlock>';

/** 账号选项位号（与上游 `types.DavAccountOption` iota 顺序一致，见 devices.ts）。 */
const DAV_OPT_READONLY = 0;
/** 阻止通过 DAV 上传系统文件（`.` 开头的文件，如 `._foo` / `.DS_Store`）。 */
const DAV_OPT_DISABLE_SYS_FILES = 2;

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

/**
 * 已注册实现的方法集合（其余方法在鉴权前直接 405）。
 *
 * 不列 POST：路由没有 POST handler，列进来会穿透到 SPA 兜底返回 200 HTML
 * （第五节 #4）。REPORT/SEARCH/POST 一律走下面的 405 + Allow。
 */
const KNOWN_METHODS = new Set([
  'OPTIONS',
  'GET',
  'HEAD',
  'PUT',
  'MKCOL',
  'DELETE',
  'COPY',
  'MOVE',
  'PROPFIND',
  'PROPPATCH',
  'LOCK',
  'UNLOCK',
]);

// ---------------------------------------------------------------------------
// Basic 凭据的 colo 级缓存
//
// Explorer / RaiDrive 挂载后**每个请求**都带同一对凭据，原来每次都要跑一次
// 「跨区 DB 查 dav_accounts + 逐个验密码」，列目录的每个请求都排在这 200ms
// 后面。同一对凭据 60 秒内直接命中 colo 缓存（键是凭据的 SHA-256，明文不落盘）。
//
// 正确性边界：
//  - 用户封禁/停用**不受**这份缓存影响 —— 紧接着的 `byIdWithGroup` 每次实时
//    查库（它自己有 30s L1，但封禁走写失效）。
//  - 账号增删/改密：本 colo 写路径会打 `dav:epoch` 标记，标记存活期内本 colo
//    强制回源；其它 colo 最多晚 60 秒 —— 与上游 JWT 访问令牌的 TTL 同量级。
// ---------------------------------------------------------------------------

const DAV_AUTH_CACHE_TTL = 60;
const DAV_AUTH_EPOCH_KEY = 'dav:auth-epoch';

function bytesToB64(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function b64ToBytes(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i += 1) out[i] = s.charCodeAt(i);
  return out;
}

async function cachedDavAccount(
  ctx: AppContext,
  email: string,
  password: string,
): Promise<DavAccountRow | null> {
  // 曾有账号被增删/改密（60 秒内）：强制回源，不做读缓存
  const epoch = await coloCacheGetJson<number>(DAV_AUTH_EPOCH_KEY, DAV_AUTH_CACHE_TTL);
  const key = `dav:auth:${await sha256Hex(`${email}\u0000${password}`)}`;
  const keyMaterial = ctx.settings.davPasswordKeyMaterial;
  if (!epoch) {
    const cached = await coloCacheGetJson<{
      id: number;
      uri: string;
      uriSecret?: string | null;
      optionsB64: string;
      ownerId: number;
    }>(key, DAV_AUTH_CACHE_TTL);
    if (cached) {
      // 缓存里只存无密码 URI + 加密封存的分享密码（第五节 #2），每次用时
      // 解密还原；不在 colo 缓存里落分享密码明文。
      const sharePwd = cached.uriSecret
        ? await revealDavPassword(keyMaterial, cached.uriSecret)
        : null;
      return {
        id: cached.id,
        created_at: new Date(0),
        updated_at: new Date(0),
        deleted_at: null,
        name: '',
        uri: joinDavAccountUri(cached.uri, sharePwd ?? ''),
        uri_secret: cached.uriSecret ?? null,
        password: '',
        options: b64ToBytes(cached.optionsB64),
        owner_id: cached.ownerId,
      };
    }
  }
  const hit = await ctx.davAccounts.byEmailAndPassword(email, password, keyMaterial);
  if (!hit) return null;
  const raws = hit.account;
  await coloCachePutJson(
    key,
    {
      id: raws.id,
      uri: raws.uri,
      uriSecret: raws.uri_secret,
      optionsB64: bytesToB64(raws.options),
      ownerId: raws.owner_id,
    },
    DAV_AUTH_CACHE_TTL,
  );
  const sharePwd = raws.uri_secret
    ? await revealDavPassword(keyMaterial, raws.uri_secret)
    : null;
  return { ...raws, uri: joinDavAccountUri(raws.uri, sharePwd ?? '') };
}

davRoutes.use('*', async (c, next) => {
  // 裸 `/dav`（不带尾斜杠）**不做重定向**，直接当根目录处理。
  // Hono 的 `app.route('/dav', …)` 本来就同时匹配 `/dav` 与 `/dav/*`，而
  // `targetUri()` 把 `/dav` 解析成「根」，`hrefFor()` 对目录统一补尾斜杠，
  // 所以客户端拿到的是标准形状。
  // 不能改成 301：多数客户端（curl、部分 Android/Go 客户端）对 301 会按
  // RFC 7231 把非 GET 方法降级成 GET，PROPFIND 收到 301 就变成 GET 首页 —— 
  // 表现正是「连接失败 / 打不开」。
  const method = c.req.method.toUpperCase();

  // 未实现的方法直接 405 + Allow。不拦的话请求会落到 SPA 兜底，返回 200 的
  // HTML —— Cyberduck/RaiDrive 的 REPORT/SEARCH 探测会把 200 当成「服务器
  // 有这个接口但返回内容不对」，多轮重试后报一个莫名其妙的错。405 让客户端
  // 立刻走它准备好的降级路径。
  if (!KNOWN_METHODS.has(method)) {
    c.header('Allow', [...KNOWN_METHODS].sort().join(', '));
    return c.body(null, 405);
  }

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
  // 命中 colo 缓存时省掉一次跨区 DB 往返（边界见 cachedDavAccount 注释）。
  const account = await cachedDavAccount(ctx, auth.name, auth.password);
  const hit = account ? { account } : null;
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

/**
 * 账号根在网盘内的解码路径（`cloudreve://my/docs` → `/docs`；根账号 → `/`）。
 *
 * WebDAV 的 `<D:href>` 必须**相对挂载点** `/dav`：客户端把 href 与请求 URL 逐字节
 * 比对，账号根不是 `/` 时（如 `cloudreve://my/docs`）如果返回 `/dav/docs/` 这种
 * 带绝对路径的 href，客户端会拼成 `/dav/docs/docs/...` → 全线 404。
 */
function accountBasePath(c: AppRequest): string {
  const base = URI.tryParse(davAccountOf(c).uri);
  if (!base || base.elements.length === 0) return '/';
  return `/${base.elements.join('/')}`;
}

/**
 * 锁的资源域（P2-5）：同一资源上的锁互斥必须跨账号生效。
 * 本人的文件系统按用户隔离（`my:<ownerId>`）；分享挂载按**分享本身**
 * （`share:<shareId>`）—— 两个不同用户挂同一个分享时共享同一组锁。
 */
function davLockRealm(c: AppRequest): string {
  const account = davAccountOf(c);
  const base = URI.tryParse(account.uri);
  if (base?.fsType === 'share' && base.id) return `share:${base.id}`;
  return `my:${account.owner_id}`;
}

// ---------------------------------------------------------------------------
// XML 工具
// ---------------------------------------------------------------------------

const XML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
};

function escapeXml(s: string): string {
  return s.replace(/[&<>"]/g, (ch) => XML_ESCAPES[ch]!);
}

/** RFC 1123（HTTP-date）。 */
function httpDate(d: Date): string {
  return d.toUTCString();
}

/**
 * PROPFIND 请求体（RFC 4918 §9.1）的解析结果。
 *
 * 以前整段请求体被忽略、固定回一套核心属性。这在本机测试里看不出来，但
 * Windows 资源管理器会点名要四个 Microsoft 扩展属性（Win32FileAttributes /
 * Win32CreationTime / Win32LastAccessTime / Win32LastModifiedTime）：要不到
 * 就把条目当成「属性不全」，表现是能列出名字、双击却打不开；要不到时按
 * RFC 还必须出现在 404 propstat 里，否则客户端只能一直等。
 */
interface DavPropQuery {
  /** `<D:allprop/>`：要全部属性 */
  allprop: boolean;
  /** `<D:propname/>`：只要属性名 */
  propname: boolean;
  /** 显式列出的属性名（保留客户端大小写，去命名空间前缀） */
  names: string[];
}

/** `Content-Range: bytes 0-99/12345` → 100（字节数）；`*` 或畸形 → null。 */
function rangeLength(contentRange: string): number | null {
  const m = /bytes\s+(\d+)-(\d+)\//i.exec(contentRange);
  if (!m) return null;
  const start = Number(m[1]);
  const end = Number(m[2]);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  return end - start + 1;
}

/** `allprop` / 没有请求体时返回的属性集（只含 DAV: 核心属性，不加 MS 扩展）。 */
const DAV_DEFAULT_PROPS = [
  'displayname',
  'getlastmodified',
  'getetag',
  'resourcetype',
  'getcontentlength',
  'getcontenttype',
  'creationdate',
  'supportedlock',
  'lockdiscovery',
  // MS 扩展（进程/属性）：`allprop` 客户端也应拿到（第五节 #6）。RFC 允许
  // allprop 返回额外属性，显式点名时同样可查。
  'win32fileattributes',
  'win32creationtime',
  'win32lastaccesstime',
  'win32lastmodifiedtime',
] as const;

/** 小写名 → 规范大小写（`propname` 请求要原样回元素名，XML 是大小写敏感的）。 */
const DAV_PROP_CANON: Record<string, string> = {
  displayname: 'displayname',
  getlastmodified: 'getlastmodified',
  getetag: 'getetag',
  resourcetype: 'resourcetype',
  getcontentlength: 'getcontentlength',
  getcontenttype: 'getcontenttype',
  creationdate: 'creationdate',
  supportedlock: 'supportedlock',
  lockdiscovery: 'lockdiscovery',
  win32fileattributes: 'Win32FileAttributes',
  win32creationtime: 'Win32CreationTime',
  win32lastaccesstime: 'Win32LastAccessTime',
  win32lastmodifiedtime: 'Win32LastModifiedTime',
};

const PROP_NAME_RE = /^[A-Za-z0-9_.-]{1,64}$/;

/**
 * 解析 `<D:propfind>`。只提取属性名，不建 DOM：请求体很小（Windows 约 400 字节），
 * 但它是**客户端可控**的，所以调用方按 64KB 截断后才进来。
 */
function parsePropQuery(xml: string): DavPropQuery {
  const empty: DavPropQuery = { allprop: false, propname: false, names: [] };
  if (!xml) return { ...empty, allprop: true };
  if (/<(?:\w+:)?allprop\b/i.test(xml)) return { ...empty, allprop: true };
  if (/<(?:\w+:)?propname\b/i.test(xml)) return { ...empty, propname: true };
  const block = /<(?:\w+:)?prop\b[^>]*>([\s\S]*?)<\/(?:\w+:)?prop>/i.exec(xml);
  if (!block) return { ...empty, allprop: true };
  const names: string[] = [];
  const re = /<(?:\w+:)?([A-Za-z0-9_.-]+)\s*\/?>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(block[1]!))) {
    if (PROP_NAME_RE.test(m[1]!)) names.push(m[1]!);
  }
  return { allprop: false, propname: false, names };
}

/** Win32 属性位（`FILE_ATTRIBUTE_*`）：目录 / 归档 / 隐藏。 */
const WIN32_ATTR_DIRECTORY = 0x10;
const WIN32_ATTR_ARCHIVE = 0x20;
const WIN32_ATTR_HIDDEN = 0x02;

/** 生成某一资源的全部属性片段，key 用小写名。 */
function davPropFragments(args: {
  displayName: string;
  isCollection: boolean;
  size: number;
  modifiedAt: Date;
  contentType?: string;
  /** 已序列化的 <D:lockdiscovery>（RFC 4918 §15.8），没有活动锁时给空元素。 */
  lockDiscovery?: string;
  /** 主实体 id（哈希形式）：内容版本标识，进 ETag 防止同尺寸同秒覆盖不换 ETag。 */
  etagSeed?: string;
}): Record<string, string> {
  // getetag：Windows 的 WebClient(MRxDAV) 依赖它做资源身份/缓存判定，缺失会导致
  // 文件打不开、列表显示陈旧内容，甚至挂载后无法进入目录。
  // 原写法只用 size + mtime 秒级，同尺寸同秒内覆盖会得到同一个 ETag（第五节 #7）；
  // 加上主实体版本号后每次覆盖写都变。
  const baseEtag = `${args.size}-${Math.floor(args.modifiedAt.getTime() / 1000)}`;
  const etag = `"${baseEtag}${args.etagSeed ? `-${args.etagSeed}` : ''}"`;
  const modified = httpDate(args.modifiedAt);
  let attributes = args.isCollection ? WIN32_ATTR_DIRECTORY : WIN32_ATTR_ARCHIVE;
  if (args.displayName.startsWith('.')) attributes |= WIN32_ATTR_HIDDEN;

  const frags: Record<string, string> = {
    displayname: `<D:displayname>${escapeXml(args.displayName)}</D:displayname>`,
    getlastmodified: `<D:getlastmodified>${modified}</D:getlastmodified>`,
    getetag: `<D:getetag>${etag}</D:getetag>`,
    resourcetype: args.isCollection
      ? '<D:resourcetype><D:collection/></D:resourcetype>'
      : '<D:resourcetype/>',
    // creationdate 用 RFC 3339 秒级形式：toISOString() 带 ".000Z"，部分客户端
    // （含 Windows 的部分版本）对毫秒解析严格，拿不到时间就退化或丢弃资源。
    creationdate: `<D:creationdate>${args.modifiedAt.toISOString().replace(/\.\d{3}Z$/, 'Z')}</D:creationdate>`,
    supportedlock: SUPPORTED_LOCK_XML,
    lockdiscovery: args.lockDiscovery ?? '<D:lockdiscovery/>',
    // 四个 MS 扩展（DAV: 命名空间，Windows 就是这么问的）：
    win32fileattributes: `<D:Win32FileAttributes>${attributes
      .toString(16)
      .padStart(8, '0')}</D:Win32FileAttributes>`,
    win32creationtime: `<D:Win32CreationTime>${modified}</D:Win32CreationTime>`,
    win32lastaccesstime: `<D:Win32LastAccessTime>${modified}</D:Win32LastAccessTime>`,
    win32lastmodifiedtime: `<D:Win32LastModifiedTime>${modified}</D:Win32LastModifiedTime>`,
  };
  // 集合**不**提供 getcontentlength / getcontenttype：按 RFC 4918 §9.1 它们
  // 归到 404 propstat，Windows 正是靠这个区分「属性不存在」与「服务器没实现」。
  // （我曾让集合回 getcontentlength:0，但那只是推测；upstream 在真机 Windows
  // 上验证过 404 这条路可用，以它为准。）
  if (!args.isCollection) {
    frags.getcontentlength = `<D:getcontentlength>${args.size}</D:getcontentlength>`;
    frags.getcontenttype = `<D:getcontenttype>${escapeXml(
      args.contentType ?? 'application/octet-stream',
    )}</D:getcontenttype>`;
  }
  return frags;
}

/** 生成单条 <D:response>：按请求的属性列表分 200 / 404 两个 propstat。 */
function davResponseXml(args: {
  href: string;
  displayName: string;
  isCollection: boolean;
  size: number;
  modifiedAt: Date;
  contentType?: string;
  lockDiscovery?: string;
  etagSeed?: string;
  query: DavPropQuery;
}): string {
  const frags = davPropFragments(args);
  // 200 propstat 取**并集**：默认核心属性 + 客户点名的我们支持的属性。
  // RFC 允许服务器多回属性，而像 MT管理器 这类客户端不点名要 displayname 却
  // 依赖它显示名字 —— 固定只回请求列表会把这类客户端坑死。
  const ok: string[] = [];
  const missing: string[] = [];
  const included = new Set<string>();

  if (args.query.propname) {
    for (const key of Object.keys(frags)) ok.push(`<D:${DAV_PROP_CANON[key] ?? key}/>`);
  } else {
    for (const key of DAV_DEFAULT_PROPS) {
      const frag = frags[key];
      if (frag) {
        ok.push(frag);
        included.add(key);
      }
    }
    const requestedMissing = new Set<string>();
    for (const name of args.query.names) {
      const key = name.toLowerCase();
      if (included.has(key)) continue;
      const frag = frags[key];
      if (frag) {
        ok.push(frag);
        included.add(key);
      } else if (!requestedMissing.has(key) && PROP_NAME_RE.test(name)) {
        requestedMissing.add(key);
        missing.push(`<D:${name}/>`);
      }
    }
  }

  const propstats =
    (ok.length ? `<D:propstat><D:prop>${ok.join('')}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat>` : '') +
    (missing.length
      ? `<D:propstat><D:prop>${missing.join('')}</D:prop><D:status>HTTP/1.1 404 Not Found</D:status></D:propstat>`
      : '');

  return `<D:response><D:href>${escapeXml(args.href)}</D:href>${propstats}</D:response>`;
}

function multistatus(responses: string[]): string {
  return `<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">${responses.join('')}</D:multistatus>`;
}

// ---------------------------------------------------------------------------
// 文件系统助手
// ---------------------------------------------------------------------------

async function openEntityStream(
  ctx: AppContext,
  file: FileRow,
  range: string | null,
  head = false,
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
  // 加密实体（客户端加密 / 服务端 AEAD）：存储里是密文，DAV 原来直接
  // driver.get → 下到密文（浏览器端上传的密文原样下发、自己 PUT 上去被加密
  // 的又读不回明文）。必须走 DownloadService 的统一解密路径：v1 CTR/v2
  // AEAD 双格式、Range 按**明文**偏移解密、Content-Length 用明文 size。
  if (entity.enc_meta) {
    if (head) {
      // HEAD 只要元信息：明文大小就是 entity.size（不需要拉回密文解密）
      return { body: new Response(null).body as ReadableStream, size: Number(entity.size ?? 0) };
    }
    const dl = new DownloadService(ctx, new FileSystemService(ctx));
    const content = await dl.serveEntity(ctx.codec.encodeEntityID(entity.id), file.name, range);
    return {
      body: content.body as ReadableStream,
      size: Number(content.size ?? entity.size ?? 0),
      ...(content.contentType !== undefined ? { contentType: content.contentType } : {}),
      ...(content.contentRange !== undefined ? { contentRange: content.contentRange } : {}),
    };
  }
  return ctx.driverFor(policy).get(entity.source, range);
}

/** 判断行是否目录。必须用 type 位（file_children 指向父容器，文件/目录都非空）；根行兜底。 */
function isFolderRow(fs: FileSystemService, file: FileRow): boolean {
  return file.type === FileType.Folder || fs.isRootFolder(file);
}

/**
 * 把流整个读进内存（上限 `cap`），超限返回 null 让调用方继续流式回。
 *
 * 只有 GET 的小响应体用它，目的见 `DAV_BUFFER_MAX`：给响应一个真实
 * Content-Length，避免 Workers 分块发送。读失败（驱动中途报错）也返回 null，
 * 此时已经丢掉的字节不可能再拼回去，调用方只能回 500。
 */
async function readStreamCapped(body: ReadableStream, cap: number): Promise<Uint8Array | null> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > cap) {
        // 超过上限：把已读到的丢掉，让调用方走流式（这里不能 cancel 后再用同一个流）
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } catch {
    await reader.cancel().catch(() => undefined);
    return null;
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* 已 cancel */
    }
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * `<D:href>`：实现与两条硬要求见 lib/davPath.ts 的 `davHref`。
 *
 * 输入必须是**已解码**且**相对账号根**的路径 —— 直接喂 `target.path`（已
 * 百分号编码的绝对路径）会双重编码（中文根目录 `/dav/%25E5...`）且把账号
 * 子路径重复带进 href（`/dav/docs/a.txt`）。
 */
function hrefFor(target: URI, isDir: boolean, basePath: string): string {
  return davHref(davRelPath(decodedPath(target), basePath), isDir);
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

/**
 * 目录内容翻页拉满（PROPFIND 专用）。
 *
 * `fs.list` 会把 pageSize clamp 到站点设置 `max_page_size`（默认 2000），而
 * PROPFIND 的上限是 5000 —— 一次 `pageSize: PROPFIND_MAX` 实际只拿回 2000 条，
 * 2001~5000 项的目录被静默截断（P1-3）。这里按实际页大小循环取回，超过 cap
 * 返回 null 让调用方回 507/终止，绝不截断。
 */
async function listDirForPropfind(
  fs: FileSystemService,
  uri: URI,
  cap: number,
): Promise<{ files: FileResponse[]; total: number } | null> {
  const files: FileResponse[] = [];
  let total = 0;
  for (let page = 0; page < 1000; page += 1) {
    const chunk = await fs.list(uri, {
      page,
      pageSize: PROPFIND_MAX,
      orderBy: 'name',
      orderDirection: 'asc',
    });
    total = chunk.pagination?.total_items ?? chunk.files.length;
    if (total > cap) return null;
    if (chunk.files.length === 0) break;
    for (const f of chunk.files) files.push(f);
    if (files.length >= total) break;
  }
  return { files, total };
}

davRoutes.on('PROPFIND', '*', async (c) => {
  const ctx = ctxOf(c);
  const uri = targetUri(c);
  if (!uri) return c.body(null, 404);

  const depthHeader = (c.req.header('Depth') ?? '1').trim();
  // RFC 4918 §9.1：Depth 只允许 0 / 1 / infinity，非法值按 1 处理。
  // infinity 以前被静默当成 1 —— 客户端以为拿到了整棵树，实际只有一层，
  // 后续同步/对比直接漏掉所有深层文件且没有任何迹象。现在真的下钻整棵树，
  // 超过总量上限时按 RFC 返回 403 + DAV:propfind-finite-depth（见下方）。
  const depth: 0 | 1 | 'infinity' =
    depthHeader === '0' ? 0 : depthHeader === 'infinity' ? 'infinity' : 1;

  // 请求体是客户端可控的 XML：按 64KB 截断（Windows 那份约 400 字节），
  // 畸形/超长一律按 allprop 处理，不能让一个 PROPFIND 把 Worker 拖住。
  const bodyBytes = await readBytesLimited(c.req.raw, DAV_PROPFIND_BODY_MAX).catch(
    () => new Uint8Array(),
  );
  const query = parsePropQuery(new TextDecoder().decode(bodyBytes));

  const fs = new FileSystemService(ctx);
  let file: FileRow;
  try {
    file = await fs.mustResolve(uri);
  } catch {
    return c.body(null, 404);
  }

  const responses: string[] = [];
  const isDir = isFolderRow(fs, file);
  const basePath = accountBasePath(c);

  // 活动锁一次性取出（锁数量很少），每个资源按「覆盖关系」挂自己的 lockdiscovery：
  // 上级目录的 Depth:infinity 锁也会出现在子项的 lockdiscovery 里（RFC 4918 §6.1）。
  // 展示用途，允许 5 秒延迟（走 colo 缓存）；写操作校验永远读 DB。
  // DB 抖动时退化为「看不到锁」，不能让 PROPFIND 整个 500。
  const activeLocks = await loadDavLocks(ctx.sql, davLockRealm(c), true).catch(() => []);
  const lockDiscoveryFor = (path: string): string => {
    const covering = activeLocks.filter((l) => lockCovers(l.path, l.depth, path));
    if (covering.length === 0) return '<D:lockdiscovery/>';
    return lockDiscoveryXml(covering, basePath);
  };

  responses.push(
    davResponseXml({
      // 集合统一带尾斜杠（Windows 对不带斜杠的集合报「找不到网络路径」；
      // 请求 /dav 与响应 /dav/ 的差异 Alist 等服务器同样存在，客户端都接受）。
      href: hrefFor(uri, isDir, basePath),
      displayName: file.name || '/',
      isCollection: isDir,
      size: Number(file.size ?? 0),
      modifiedAt: file.updated_at ?? new Date(),
      ...(file.primary_entity ? { etagSeed: String(file.primary_entity) } : {}),
      lockDiscovery: lockDiscoveryFor(decodedPath(uri)),
      query,
    }),
  );

  if (isDir && depth !== 0) {
    // ⚠️ 目录项超过上限时**必须显式失败**，不能静默截断。
    // PROPFIND 是 WebDAV 客户端枚举目录的**唯一**入口：只回前 5000 项的话，
    // 客户端会认为目录就这么多项，后续同步直接漏掉其余文件且没有任何迹象。
    // 翻页取满到 PROPFIND_MAX（fs.list 单页会被 max_page_size clamp 到 2000）。
    const listed = await listDirForPropfind(fs, uri, PROPFIND_MAX);
    if (!listed) {
      console.error(`webdav PROPFIND too large: > ${PROPFIND_MAX} entries at ${uri.path}`);
      return c.body(null, 507, {
        'X-Dav-Error': 'directory too large to enumerate in one request',
      });
    }
    const list = { files: listed.files };
    for (const item of list.files) {
      const childUri = uri.child(item.name);
      const childIsDir = item.type === FileType.Folder;
      responses.push(
        davResponseXml({
          // ⚠️ 不能用 childUri.path：它已经被 encode 过一次，再编码就是双重编码
          // （中文/空格名字的 href 会变成 %25E7%2585… → 客户端 404）
          // 且必须相对账号根：/docs 下的子项 href 是 /dav/<name> 而非 /dav/docs/<name>。
          href: davChildHref(davRelPath(decodedPath(uri), basePath), item.name, childIsDir),
          displayName: item.name,
          isCollection: childIsDir,
          size: Number(item.size ?? 0),
          modifiedAt: new Date(item.updated_at ?? Date.now()),
          ...(item.primary_entity ? { etagSeed: String(item.primary_entity) } : {}),
          lockDiscovery: lockDiscoveryFor(decodedPath(childUri)),
          query,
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
      for (const item of list.files) {
        if (item.type !== FileType.Folder) continue;
        queue.push({
          uri: uri.child(item.name),
          // decoded 全程保持「相对账号根」的路径（href 用），锁仍然查绝对 path。
          decoded: joinDecoded(davRelPath(decodedPath(uri), basePath), item.name),
        });
      }
      let aborted = false;
      // BFS 而不是递归：目录树可能很深，递归会把 Worker 调用栈打爆。
      //
      // P2-3：每个目录仍要 1 次（翻页可能多次）fs.list，无法避免逐目录查询；
      // 但按层内小并发（4 个一起）把 N 次串行往返压成 N/4 轮，边缘在港、
      // 库在新加坡时一棵 40 目录的树从 12s+ 降到 ~3s，远离 Worker 执行时限。
      // 超 20000 条仍回 403 明确拒绝（见 PROPFIND_INFINITY_MAX）。
      while (queue.length > 0 && !aborted) {
        const batch = queue.splice(0, 4);
        const results = await Promise.all(
          batch.map(async (dir) => {
            try {
              // 同样翻页拉满（不能只用一页 2000 条 —— 大子目录会静默漏项）
              const sub = await listDirForPropfind(fs, dir.uri, PROPFIND_MAX);
              return { dir, sub, failed: false as const };
            } catch {
              // 某个子目录读不了（权限/已删）不该让整次 PROPFIND 失败
              return { dir, sub: null, failed: true as const };
            }
          }),
        );
        for (const r of results) {
          if (r.failed) continue;
          const sub = r.sub;
          if (!sub) {
            aborted = true;
            break;
          }
          const dir = r.dir;
          for (const item of sub.files) {
            const itemIsDir = item.type === FileType.Folder;
            responses.push(
              davResponseXml({
                href: davChildHref(dir.decoded, item.name, itemIsDir),
                displayName: item.name,
                isCollection: itemIsDir,
                size: Number(item.size ?? 0),
                modifiedAt: new Date(item.updated_at ?? Date.now()),
                ...(item.primary_entity ? { etagSeed: String(item.primary_entity) } : {}),
                lockDiscovery: lockDiscoveryFor(joinDecoded(dir.decoded, item.name)),
                query,
              }),
            );
            if (itemIsDir) {
              queue.push({
                uri: dir.uri.child(item.name),
                decoded: joinDecoded(dir.decoded, item.name),
              });
            }
            if (responses.length > PROPFIND_INFINITY_MAX) {
              aborted = true;
              break;
            }
          }
          if (aborted) break;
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

  const xml = multistatus(responses);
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

  const content = await openEntityStream(ctx, file, c.req.header('Range') ?? null, c.req.method === 'HEAD');
  if (!content) return c.body(null, 404);

  // 存储侧的 Content-Type 是上传时声明的，不能直接回显：`/api/v4/file/content`
  // 早就统一走 safeContentType（HTML/JS/XML 降级成附件、SVG 加 sandbox），
  // 只有 DAV 这条分发面漏了 —— 同一个文件换个协议就能拿回可执行的类型。
  const safe = safeContentType(content.contentType ?? undefined, file.name ?? '');
  c.header('Content-Type', safe.contentType);
  for (const [hk, hv] of Object.entries(safe.extraHeaders)) c.header(hk, hv);
  if (safe.forceAttachment) c.header('Content-Disposition', attachmentDisposition(file.name ?? 'download'));
  c.header('Accept-Ranges', 'bytes');
  c.header('Last-Modified', httpDate(file.updated_at ?? new Date()));
  c.header('ETag', `"${Number(file.size ?? 0)}-${Math.floor((file.updated_at ?? new Date()).getTime() / 1000)}"`);

  if (content.contentRange && c.req.header('Range')) {
    // 上游存储按 206 语义应答（content-range 已带），这里同样回 206
    c.header('Content-Range', content.contentRange);
    if (c.req.method === 'HEAD') return c.body(null, 206);
    const rangeLen = rangeLength(content.contentRange);
    if (rangeLen !== null && rangeLen <= DAV_BUFFER_MAX) {
      const buffered = await readStreamCapped(content.body, DAV_BUFFER_MAX);
      if (buffered) {
        c.header('Content-Length', String(buffered.byteLength));
        return c.body(buffered.buffer as ArrayBuffer, 206);
      }
    }
    return c.body(content.body as ReadableStream, 206);
  }

  // HEAD 必须带实体长度，否则部分客户端（Explorer 映射、播放器）拿不到大小
  const length = Number(
    content.contentRange?.match(/\/(\d+)$/)?.[1] ?? content.size ?? file.size ?? 0,
  );
  // HEAD/GET 必须带实体长度，否则部分客户端（Explorer 映射、播放器）拿不到大小；
  // 0 字节文件也要显式 `Content-Length: 0`（否则回成 Transfer-Encoding: chunked，
  // 某些 WebDAV 客户端对空文件报错 —— P2-11）。
  if (Number.isFinite(length) && length >= 0) c.header('Content-Length', String(length));
  if (c.req.method === 'HEAD') return c.body(null, 200);
  // Windows 的 WebClient 不接受分块响应：小文件整块回，带真实 Content-Length。
  if (Number.isFinite(length) && length > 0 && length <= DAV_BUFFER_MAX) {
    const buffered = await readStreamCapped(content.body, DAV_BUFFER_MAX);
    if (buffered) {
      c.header('Content-Length', String(buffered.byteLength));
      return c.body(buffered.buffer as ArrayBuffer, 200);
    }
  }
  return c.body(content.body as ReadableStream, 200);
});

davRoutes.on('PUT', '*', async (c) => {
  const ctx = ctxOf(c);
  const uri = targetUri(c);
  if (!uri) return c.body(null, 404);
  if (!uri.elements.length) return c.body(null, 405); // 不能写根目录
  // 账号开了「阻止上传系统文件」时拒绝 `.` 开头的名称（如 `._foo` / `.DS_Store`，
  // 对应上游 pkg/webdav handlePut 的 DavAccountDisableSysFiles 检查）。
  if (
    new BooleanSet(davAccountOf(c).options).enabled(DAV_OPT_DISABLE_SYS_FILES) &&
    uri.name.startsWith('.')
  ) {
    return c.body(null, 405);
  }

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
    // 策略禁止的扩展名 / 名称（40050）：客户端要看到「被策略拒了」，不是 500
    if (code === CodePolicyNotAllowed || code === CodeFileTypeNotAllowed) return c.body(null, 403);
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
  if (
    new BooleanSet(davAccountOf(c).options).enabled(DAV_OPT_DISABLE_SYS_FILES) &&
    uri.name.startsWith('.')
  ) {
    return c.body(null, 405);
  }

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
    // 只映射确定的错误码（P2-9）：原来除权限外的**所有**错误都回 404，
    // 配额不足（507）、冲突（409）被掩盖成「不存在」，客户端不会重试。
    const code = (e as { code?: number }).code;
    if (code === CodeNoPermissionErr) return c.body(null, 403);
    if (code === CodeInsufficientCapacity) return c.body(null, 507);
    if (code === CodeObjectExist || code === CodeConflict) return c.body(null, 409);
    if (code === CodeRootProtected) return c.body(null, 403);
    if (code === CodeFileNotFound) return c.body(null, 404);
    console.error('webdav delete failed', e instanceof Error ? e.name : typeof e);
    return c.body(null, 500);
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
    // RFC 4918 §9.8.4：Overwrite: F 且目标已存在（文件**或目录**）必须 412。
    // 原来只拦了「目标是文件」，目标是目录时被当成「放进该目录」继续执行（P2-10）。
    if (dstExists && !overwrite) return c.body(null, 412);

    // 目标语义（RFC 4918 + 上游 handleCopyMove）：
    //   dst 是目录  → 目标落在 dst/<src.name>
    //   dst 是文件  → Overwrite=T 先删，再落到 dst.parent()/src.name
    //   dst 不存在 → dst.parent() 是落点，最后一段是新名字
    let targetParent: URI;
    let targetName = srcUri.name;
    // 覆盖模式下「待删除的旧目标」：先复制成功再删，见下方说明。
    let overwriteTarget: URI | null = null;
    if (dst && isFolderRow(fs, dst)) {
      targetParent = dstUri;
    } else if (dst) {
      if (!overwrite) return c.body(null, 412);
      // ⚠️ 不能在这里 skipSoftDelete 删掉目标：那是**永久删除**（释放实体、
      // 删物理对象、退配额），而紧接着的 moveOrCopy 完全可能失败（容量不足；
      // 507、存储报错、名称冲突 412）——那时用户既没得到新文件，也没了旧文件。
      // 正确顺序：先写到临时名，成功后再删目标、把临时名改成目标名。
      // 注册待删目标，复制成功后再处理。
      overwriteTarget = dstUri;
      targetParent = dstUri.parent();
      // 覆盖时落点就是 Destination 自己（不是源文件名）：把 a.txt 覆盖成 b.txt
      // 的结果必须是 b.txt，否则「另存为」会静默变成同目录多出一个 a.txt。
      targetName = dstUri.name;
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

    // `destName` 一步到位。之前是「先按原名落、再 rename 成目标名」，同目录
    // COPY 另存为新名字时前半步会撞到源文件自己（`(parent, name)` 唯一），
    // 直接 412 —— 也就是「复制一份」永远失败。
    // 覆盖模式：目标占着最终名字，先复制到临时名，成功后再换。
    const finalName = overwriteTarget ? `${targetName}.cr-overwrite-${Date.now()}` : targetName;
    await fs.moveOrCopy([srcUri], targetParent, isCopy, finalName);

    if (overwriteTarget) {
      // 复制已经成功落到临时名，现在才删除旧目标并改名 —— 顺序反了就会
      // 在复制失败时丢掉用户的文件（见上面 overwriteTarget 的说明）。
      try {
        await fs.delete([overwriteTarget], { skipSoftDelete: true });
        await fs.rename(targetParent.child(finalName), targetName);
      } catch (e) {
        // 删旧目标或改名失败：临时副本还在，别把它留成垃圾。
        // 只记错误类型与码 —— 路径来自请求，DAV 的 Destination 允许带
        // userinfo，把整个错误对象打进日志会泄漏凭据。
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
  // ⚠️ owner 会被原样写进响应里的 <D:owner>…</D:owner>，所以**绝不能**把客户端
  // 给的任意 XML 直接回写 —— 那是 XML 注入：LOOK body 里塞
  //   <D:owner><D:href>x</D:href><D:evil>…</D:evil></D:owner>
  // 就会让注入的 <D:evil> 成为 lockdiscovery 的合法子元素，劫持后续客户端解析。
  //
  // RFC 4918 §14.12 允许 owner 是任意 XML，但我们只需要「谁持有」这一个语义，
  // 取其中唯一的 <D:href> 文本即可；形状不符（多个 href、嵌套奇怪结构）就
  // 退化成整个字符串当文本节点转义。这样既保住了标准客户端的 owner 展示，
  // 又保证输出里不可能出现客户端控制的标签。
  const hrefMatch = /^<(?:(\w+):)?href\b[^>]*>([\s\S]*?)<\/(?:(\w+):)?href>$/i.exec(rawOwner);
  if (hrefMatch && (hrefMatch[1] ?? '') === (hrefMatch[3] ?? '')) {
    const prefix = hrefMatch[1] ? `${hrefMatch[1]}:` : '';
    return { scope, owner: `<${prefix}href>${escapeXml(hrefMatch[2]!.trim())}</${prefix}href>` };
  }
  return { scope, owner: escapeXml(rawOwner) };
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
function activelockXml(lock: DavLock, basePath = '/'): string {
  const remaining = Math.max(0, Math.round((lock.expiresAt - Date.now()) / 1000));
  return (
    '<D:activelock>' +
    '<D:locktype><D:write/></D:locktype>' +
    `<D:lockscope><D:${lock.scope}/></D:lockscope>` +
    `<D:depth>${lock.depth === 'infinity' ? 'infinity' : '0'}</D:depth>` +
    (lock.owner ? `<D:owner>${lock.owner}</D:owner>` : '') +
    `<D:timeout>Second-${remaining}</D:timeout>` +
    `<D:locktoken><D:href>opaquelocktoken:${lock.token}</D:href></D:locktoken>` +
    // lock.path 在库里存绝对路径（与锁覆盖判定同一坐标系）；href 必须相对
    // 账号根（见 accountBasePath），否则账号带子路径时 lockroot 对不上。
    `<D:lockroot><D:href>${escapeXml(pathHref(davRelPath(lock.path, basePath), lock.isDir))}</D:href></D:lockroot>` +
    '</D:activelock>'
  );
}

function lockDiscoveryXml(locks: DavLock[], basePath = '/'): string {
  if (locks.length === 0) return '<D:lockdiscovery/>';
  return `<D:lockdiscovery>${locks.map((l) => activelockXml(l, basePath)).join('')}</D:lockdiscovery>`;
}

function lockResponse(c: AppRequest, lock: DavLock, status: 200 | 201): Response {
  const xml =
    '<?xml version="1.0" encoding="utf-8"?><D:prop xmlns:D="DAV:">' +
    lockDiscoveryXml([lock], accountBasePath(c)) +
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
  const locks = await loadDavLocks(ctx.sql, davLockRealm(c));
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
  await rebaseDavLocks(ctx.sql, davLockRealm(c), fromPath, toPath);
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
  // LOCK 的请求体同样来自客户端：64KB 截断（合法 lockinfo 远小于此），
  // 续期请求没有 body，读出来就是空串。
  const bodyBytes = await readBytesLimited(c.req.raw, DAV_PROPFIND_BODY_MAX).catch(
    () => new Uint8Array(),
  );
  const bodyText = new TextDecoder().decode(bodyBytes);
  const info = parseLockInfo(bodyText);
  // 锁的属主统一用 DAV 账号的 owner（鉴权中间件已用它重建了 ctx，两者
  // 目前恒等；显式取同一个源，免得将来改鉴权时一处用 user.id 一处用
  // owner_id 把锁写成孤儿）。
  const principal = davAccountOf(c).owner_id;
  const realm = davLockRealm(c);
  // 同一资源域上的所有锁（含其他用户挂同一分享时下的锁，P2-5）；
  // 每账号上限只数自己名下 / 续期也只认自己的锁。

  return withLockQueue(principal, async () => {
    // —— 续期：无实体，token 在 If 头里 ——
    if (!info) {      const lists = parseIfHeader(c.req.header('If'));
      const tokens = new Set<string>();
      for (const list of lists) {
        for (const cond of list.conditions) if (!cond.not && cond.token) tokens.add(cond.token);
      }
      const hit = (await loadDavLocks(ctx.sql, realm)).find(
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
    if (
      (await loadDavLocks(ctx.sql, realm)).filter((l) => l.principal === principal).length >=
      DAV_LOCK_MAX_PER_PRINCIPAL
    ) {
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
        // P2-4：LOCK 按 RFC 4918 §7.3 创建的空占位文件，若客户端异常退出永远
        // 没有内容。打上内部标记，UNLOCK / 过期 / cron 只在「仍为 0 字节且
        // 无主实体」时回收它（PUT 写入内容后 primary_entity 非空不受影响）。
        try {
          await ctx.files.patchProps(file.id, {
            ...((file.props as Record<string, unknown> | null) ?? {}),
            _davPlaceholder: true,
          });
        } catch {
          /* 打不上标记就靠过期兜底，不能让 LOCK 失败 */
        }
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
      realm,
      ...(created ? { createdFileId: file.id } : {}),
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
    // P2-4：锁释放后回收它创建的空占位文件（仍 0 字节且没有任何内容实体时）
    if (lock.createdFileId) {
      const placeholder = await ctx.files.byId(lock.createdFileId).catch(() => null);
      if (placeholder && placeholder.size === 0 && placeholder.primary_entity === null) {
        await new FileSystemService(ctx).purgeByIds([placeholder.id]).catch(() => undefined);
      }
    }
    return c.body(null, 204);
  });
});
