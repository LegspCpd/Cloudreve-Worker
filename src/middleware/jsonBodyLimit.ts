/**
 * JSON 正文的全局大小上限。
 *
 * `lib/bodyLimit.ts` 里的 `readJsonLimited` 只保护显式改用它的一小批端点
 * （登录/注册/支付/DAV）；其余几十个 `await c.req.json()` 的登录态端点
 * 没有任何上限。平台层最多允许 100MB 请求体，而 isolate 只有 128MB ——
 * 一个 1 亿字节的 JSON POST 会让 `JSON.parse` 把整池打爆，同 isolate 上
 * 并发的其它请求一起 1102。注册开放的站点上这等价于匿名 DoS。
 *
 * 做法：在路由之前把 JSON 正文**读到有上限的缓冲区**，超限直接 413；
 * 读数在限内则用缓冲区重建 Request，下游 `c.req.json()` 行为不变。
 * 只读一次、只在限内多占一份内存（≤ 上限），比让 `JSON.parse` 吃满整个
 * isolate 便宜得多，也不依赖各路由记得自己限制。
 *
 * 非 JSON（二进制上传、DAV PUT、表单）原样放行 —— 它们各自已有流式限制。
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
    if (!BODY_METHODS.has(c.req.method)) return next();
    const contentType = (c.req.header('content-type') ?? '').toLowerCase();
    if (!contentType.includes('json')) return next();
    if (!c.req.raw.body) return next();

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
