/**
 * URL / 请求签名。对应 Cloudreve v4 的 `pkg/auth/hmac.go`。
 *
 * 签名值格式：`base64url(HMAC-SHA256(body + ":" + expires)) + ":" + expires`
 *   - `body` 对 URL 签名而言就是**路径**（不含 query，见 `getUrlSignContent`）；
 *   - base64url **带 `=` 填充**，与上游 Go 的 `base64.URLEncoding` 一致；
 *   - `expires` 为 0 的签名不再被 check 接受（签发即无法撤销）；
 *   - 校验时从签名串尾部解析有效期，先判过期再比对摘要。
 *
 * 签名以 `?sign=` 查询参数附加到 URL 上（原版 `SignURI`）。
 *
 * ## v2：把 query 也签进去
 *
 * 上游（以及本文件最初的对齐实现）只签 **pathname**，query 完全不参与 ——
 * 于是同一个签名可以配任意 query 使用。现在的被签 URL 里 query 只承载
 * `download=true`、缩略图的 `w` / `h` 这类「展示参数」，看起来人畜无害，
 * 但 `w`/`h` 直接决定边缘缓存键与 resize 成本：一个签名缩略图 URL 能被改写成
 * 任意多个尺寸，就是一张签名派生无限缓存条目。任何人下次往 query 里塞一个
 * 「选哪个资源 / 哪个用户」的参数，这套签名立刻变成可篡改的授权凭证。
 *
 * 所以新签发的 URL 用 `v2.` 前缀，签名正文是 `pathname?归一化query`（不含
 * `sign` 本身）；校验端按前缀分流，**旧的无前缀签名继续有效到过期为止**，
 * 不会让已经发出去的链接（前端图片、从机下载）突然 403。
 */
import { base64UrlToString, bytesToBase64UrlPadded } from './crypto';
import { AppError, CodeInvalidSign, CodeSignExpired } from './errors';

export class Signer {
  private keyPromise: Promise<CryptoKey> | null = null;

  constructor(private readonly secret: string) {}

  private key(): Promise<CryptoKey> {
    if (!this.keyPromise) {
      this.keyPromise = crypto.subtle.importKey(
        'raw',
        new TextEncoder().encode(this.secret),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign', 'verify'],
      );
    }
    return this.keyPromise;
  }

  async sign(body: string, expires = 0): Promise<string> {
    const payload = `${body}:${expires}`;
    const mac = await crypto.subtle.sign('HMAC', await this.key(), new TextEncoder().encode(payload));
    // 带填充，与上游 Go 的 base64.URLEncoding 对齐（不是 JWT 的无填充写法）
    return `${bytesToBase64UrlPadded(new Uint8Array(mac))}:${expires}`;
  }

  async check(body: string, sign: string): Promise<void> {
    // v2 前缀只出现在签发的字符串上，签名正文里没有它
    const raw = sign.startsWith(V2_PREFIX) ? sign.slice(V2_PREFIX.length) : sign;
    const parts = raw.split(':');
    const expiresRaw = parts[parts.length - 1];
    if (expiresRaw === '') {
      throw new AppError(403, 'expire timestamp is missing');
    }
    const expires = Number.parseInt(expiresRaw ?? '', 10);
    if (!Number.isFinite(expires)) {
      throw new AppError(CodeInvalidSign, 'sign expired');
    }
    // 0 = 永不过期。签名 URL 一经签发无法撤销（属主删分享、封禁都管不到），
    // 绝不能签发无过期凭证；历史上 thumb() 漏传 expires 导致永久可重放。
    if (expires === 0) {
      throw new AppError(CodeSignExpired, 'signature has no expiry');
    }
    if (expires < Math.floor(Date.now() / 1000)) {
      throw new AppError(CodeSignExpired, 'signature expired');
    }
    const expected = await this.sign(body, expires);
    // 恒时比较：`!==` 提前返回的字符串比较可被逐字节计时侧信道利用
    if (!timingSafeEqualStr(expected, raw)) {
      throw new AppError(CodeInvalidSign, 'invalid sign');
    }
  }

  /** 给 URL 附加 `sign` 查询参数（v2：query 参与签名）。 */
  async signUrl(url: string, expires = Math.floor(Date.now() / 1000) + 3600): Promise<string> {
    const parsed = new URL(url);
    const sign = await this.sign(signedUrlBody(parsed), expires);
    parsed.searchParams.set('sign', `${V2_PREFIX}${sign}`);
    return parsed.toString();
  }

  /**
   * 校验「URL + 它的 sign」。`checkUrl` 读 query 里的 `sign`，这是给手里已经
   * 拆好 sign（可能在 Authorization 头里）的调用方用的版本。
   *
   * v2 签名校验 `pathname?query`，旧签名仍按 pathname 校验 —— 按前缀分流，
   * 不会因为“两种正文都试一遍”而让旧签名绕过 query 绑定。
   */
  async checkUrlWith(url: URL, sign: string): Promise<void> {
    await this.check(sign.startsWith(V2_PREFIX) ? signedUrlBody(url) : pathOf(url), sign);
  }

  /** 校验带 `sign` 查询参数的 URL。 */
  async checkUrl(url: string): Promise<void> {
    const parsed = new URL(url);
    const sign = parsed.searchParams.get('sign');
    if (!sign) throw new AppError(403, 'authorization header is missing');
    parsed.searchParams.delete('sign');
    await this.checkUrlWith(parsed, sign);
  }
}

/** 参与签名的正文：路径，空则视作 `/`（与原版 getUrlSignContent 一致）。 */
function pathOf(url: URL): string {
  return url.pathname === '' ? '/' : url.pathname;
}

/** v2 签名前缀。旧签名字符串没有它，校验端据此分流。 */
const V2_PREFIX = 'v2.';

/**
 * v2 签名正文：`pathname?归一化query`，`sign` 参数本身不参与。
 *
 * 归一化 = 按键、值排序后重新序列化。这样同一个 URL 换个参数顺序签名照样成立
 * （浏览器 / CDN / 代理重排 query 不至于把链接打坏），而**多一个、少一个、改一个**
 * 参数必然验签失败 —— 签名的意义就在这里。序列化用 `URLSearchParams.toString()`，
 * 签发端与校验端是同一份实现，不会出现编码差异。
 */
export function signedUrlBody(url: URL): string {
  const entries = [...url.searchParams.entries()].filter(([key]) => key !== 'sign');
  entries.sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1));
  const query = new URLSearchParams();
  for (const [key, value] of entries) query.append(key, value);
  const serialized = query.toString();
  return serialized ? `${pathOf(url)}?${serialized}` : pathOf(url);
}

export { base64UrlToString };

/** 恒时字符串比较（长度不同立即失败不泄漏内容差异，长度相同逐位累计）。 */
function timingSafeEqualStr(a: string, b: string): boolean {
  const ab = new TextEncoder().encode(a);
  const bb = new TextEncoder().encode(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) diff |= ab[i]! ^ bb[i]!;
  return diff === 0;
}
