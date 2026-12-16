/**
 * WebDAV 的路径与 href 换算。纯函数（只依赖 `services/uri`，无 IO），
 * 刻意从 `routes/dav.ts` 拆出来是为了能单测 —— 这块是 WebDAV 能不能连上的
 * 关键，也是越权访问的边界（`..` 穿越）。
 *
 * 对应上游 `pkg/webdav`（`golang.org/x/net/webdav`）+ Cloudreve 的
 * `WebDAVRequest` 包装：客户端把 `<D:href>` 与请求 URL 逐字节比对，路径差一个
 * 字符就是「找不到网络路径 / 连接失败」，所以这两件事必须可测。
 */
import { URI } from '../services/uri';

/** WebDAV 挂载前缀（`app.route('/dav', davRoutes)`）。 */
export const DAV_PREFIX = '/dav';

/**
 * `decodeURIComponent` 遇到非法百分号序列（`/dav/%zz`、`/dav/a%`）会抛 URIError。
 * 扫描器随手打一个畸形路径不该变成 500 —— 统一按「无效路径」处理。
 */
export function safeDecode(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/**
 * 请求 URL 的 pathname + WebDAV 账号根 → 目标 URI。
 *
 * 返回 null 表示「不属于这个账号的合法路径」，调用方一律回 404/403：
 *   - 不以 `/dav` 开头；
 *   - 百分号编码畸形；
 *   - 账号 URI 不是 `my://` / `share://`（trash、shared_with_me 没有稳定树）；
 *   - 解析 `..` 之后跑出了账号根目录（越权，CVE-2026-54563 同类）。
 *
 * `share://` 账号与上游一致：账号 URI 形如
 * `cloudreve://<shareHashid>:<password>@share/<sub>`，密码存在 userinfo 里随
 * `withPath` 一路传下去，`FileSystemService.resolveShare` 拿它过密码闸门。
 */
export function resolveDavTarget(accountUri: string, pathname: string): URI | null {
  const base = URI.tryParse(accountUri);
  if (!base) return null;
  if (base.fsType !== 'my' && base.fsType !== 'share') return null;
  const target = resolveDavPath(base, pathname);
  return typeof target === 'number' ? null : target;
}

/** Request and Destination use the same normalization and mount boundary.
 * Destination needs to distinguish malformed, out-of-scope and non-DAV paths. */
export function resolveDavPath(base: URI, pathname: string): URI | 400 | 403 | 502 {
  if (pathname !== DAV_PREFIX && !pathname.startsWith(DAV_PREFIX + '/')) return 502;
  const rel = safeDecode(pathname.slice(DAV_PREFIX.length));
  if (rel === null || rel.includes('\0')) return 400;

  // URI.elements decodes each stored segment. Preserve literal percent signs
  // and fragment delimiters, while still normalizing decoded slashes and dots.
  const target = base.withPath(base.path + '/' + encodeDavPath(rel));

  // 账号根即 `my://` 时已在最顶层，无需限制。
  if (base.path !== '/' && target.path !== base.path && !target.path.startsWith(base.path + '/')) {
    return 403;
  }
  return target;
}

/**
 * 路径逐段百分号编码。
 *
 * 直接把中文/空格写进 XML 会让 Windows MrxDAV 与请求 URL 对不上号；
 * `encodeURIComponent` 保留 `-_.!~*'()` 原样，与 Go 的 `url.URL.EscapedPath()`
 * 在常见文件名上一致。
 */
export function encodeDavPath(path: string): string {
  return path
    .split('/')
    .map((seg) => (seg === '' ? '' : encodeURIComponent(seg)))
    .join('/');
}

/**
 * `<D:href>`：站内绝对路径（`/dav/...`），目录以 `/` 结尾。
 *
 * 两条硬要求都来自真客户端：Windows WebClient 拿 href 与请求 URL 逐字节比对；
 * 集合资源不带尾斜杠时 Windows 报「找不到网络路径」，Alist / MT管理器 直接
 * 判定连接失败。根目录回 `/dav/` 而不是 `/dav`。
 */
/**
 * 子项 href：由**已解码的父路径** + 原始子名字拼出来。
 *
 * 不能直接用 `URI.child(name).path` —— `join()` 会先 `encodeURIComponent`
 * 一次，这里再编码就等于双重编码：中文目录名变成 `%25E7%2585…`，客户端
 * 点进去是 404（ASCII 名字看不出问题，所以特别容易漏）。
 */
export function davChildHref(parentPath: string, name: string, isDir: boolean): string {
  const base = parentPath === '/' ? '' : parentPath.replace(/\/+$/, '');
  return davHref(`${base}/${name}`, isDir);
}

export function davHref(path: string, isDir: boolean): string {
  const encoded = encodeDavPath(path);
  const withSlash = isDir && !encoded.endsWith('/') ? `${encoded}/` : encoded;
  const full = `${DAV_PREFIX}${withSlash}`;
  return full === DAV_PREFIX ? `${DAV_PREFIX}/` : full;
}
