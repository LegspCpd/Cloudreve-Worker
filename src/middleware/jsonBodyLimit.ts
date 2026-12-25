/**
 * 请求正文的全局大小上限。
 *
 * 为什么需要：`lib/bodyLimit.ts` 里的 `readJsonLimited` 只保护显式改用它的一小批
 * 端点（登录/注册/支付/DAV）；其余几十个 `await c.req.json()` 的端点没有上限。
 * 平台层允许 100MB 请求体，而 isolate 只有 128MB —— 一个 1 亿字节的正文会让
 * `JSON.parse` 把整池打爆，同 isolate 上并发的其它请求一起 1102。
 *
 * ⚠️ 判定**不能看 Content-Type**。之前这里是
 * `if (!contentType.includes('json')) return next();` —— 而路由里的
 * `c.req.json()` 并不检查声明类型（Hono 的 `json()` 就是
 * `JSON.parse(await this.text())`），所以 `Content-Type: text/plain` 配一个
 * 100MB 的 JSON 正文照样进 `JSON.parse`，上限形同虚设。
 *
 * 现在的判据是「方法 + 路径」：
 *   - 除了 `STREAMING_BODY_ROUTES` 里列出的**文件字节流**端点，其余
 *     POST/PUT/PATCH/DELETE 一律按上限读进缓冲区，声明什么类型都一样；
 *   - 字节流端点原样放行，它们各有自己的上限（`avatar_size`、分片大小、
 *     驱动的流式写入），在这里缓冲等于把它们一起打死。
 *
 * 这个白名单必须「方法 + 精确路径」匹配。用「像不像上传路径」或
 * 「Content-Type 是不是二进制」来猜，就又回到了见 Content-Type 就信的老问题。
 */
import type { MiddlewareHandler } from 'hono';
import { readBytesLimited } from '../lib/bodyLimit';
import { AppError } from '../lib/errors';
import { fail } from '../lib/response';

/** 兜底上限 1 MiB：站点没配（或解析不出设置）时用它。 */
export const MAX_JSON_BODY_BYTES = 1024 * 1024;

/** 硬顶 8 MiB。再往上就回到「一个请求能吃掉 isolate 十分之一内存」的老问题。 */
export const HARD_MAX_JSON_BODY_BYTES = 8 * 1024 * 1024;

/** 每条 URI 预留的字节数（`cloudreve://my/a/b/c.txt` 实测 30~120 字节）。 */
const BYTES_PER_URI = 256;

/**
 * 正文是**文件字节流**的端点，原样放行（不在这里读进内存）。
 *
 * - `PUT  /file/content`            覆盖文件内容（原始字节流交给驱动）
 * - `POST /file/upload/:sid/:index` 分片上传
 * - `PUT  /user/setting/avatar`     头像（路由自己的上限是 `avatar_size`）
 * - `POST /file/wopi/:id/contents`  WOPI PutFile
 *
 * 都允许尾斜杠：Hono 不匹配带尾斜杠的请求（会 404），但上限判定不该因为多一个
 * 斜杠就变成「缓冲一个几十 MB 的上传」。
 */
export const STREAMING_BODY_ROUTES: ReadonlyArray<{ method: string; re: RegExp }> = [
  { method: 'PUT', re: /^\/api\/v4\/file\/content\/?$/ },
  { method: 'POST', re: /^\/api\/v4\/file\/upload\/[^/]+\/[^/]+\/?$/ },
  { method: 'PUT', re: /^\/api\/v4\/user\/setting\/avatar\/?$/ },
  { method: 'POST', re: /^\/api\/v4\/file\/wopi\/[^/]+\/contents\/?$/ },
];

/** 该请求的正文是不是「文件字节流」（不能在这里缓冲）。 */
export function isStreamingBodyRoute(method: string, path: string): boolean {
  const m = method.toUpperCase();
  return STREAMING_BODY_ROUTES.some((r) => r.method === m && r.re.test(path));
}

/**
 * 按站点的批量上限推算本请求的正文上限。
 *
 * 固定 1 MiB 会误伤「管理员把 `max_batched_file` 调大」的站点：3000 条 URI
 * 约 200 KB，但调到 20000 就是 1.2 MB，正常请求会被 413。这里按每条 URI
 * 256 字节换算，并夹在 [1 MiB, 8 MiB] 区间里 —— 既不会误杀批量接口，
 * 也不会让上限跟着设置无界放大。
 */
export function jsonBodyCapFor(maxBatchedFile: number): number {
  const batch = Number.isFinite(maxBatchedFile) && maxBatchedFile > 0 ? maxBatchedFile : 0;
  return Math.min(HARD_MAX_JSON_BODY_BYTES, Math.max(MAX_JSON_BODY_BYTES, batch * BYTES_PER_URI));
}

const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function jsonBodyLimit(
  limit: number | ((c: Parameters<MiddlewareHandler>[0]) => number) = MAX_JSON_BODY_BYTES,
): MiddlewareHandler {
  return async (c, next) => {
    const method = c.req.method.toUpperCase();
    if (!BODY_METHODS.has(method)) return next();
    if (!c.req.raw.body) return next();
    // 字节流端点自己限制；其余一律按上限读 —— 不声明 Content-Type 也读。
    if (isStreamingBodyRoute(method, c.req.path)) return next();

    const maxBytes = typeof limit === 'function' ? limit(c) : limit;
    let bytes: Uint8Array;
    try {
      bytes = await readBytesLimited(c.req.raw, maxBytes);
    } catch (e) {
      // 不能把「读到一半的流」留给路由：c.req.json() 会在业务代码里抛，
      // 各处 `.catch(() => ({}))` 会把它当成空正文，最终报成参数错误。
      return fail(
        c,
        e instanceof AppError ? e : new AppError(413, `Request body exceeds ${maxBytes} bytes`),
        413,
      );
    }

    const raw = c.req.raw;
    c.req.raw = new Request(raw.url, {
      method: raw.method,
      headers: raw.headers,
      body: bytes.byteLength ? (bytes as unknown as ArrayBuffer) : null,
    });
    return next();
  };
}
