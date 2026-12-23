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

/** 默认上限 1 MiB：比现有最宽的端点（头像 1 MiB）不更严，批量接口也够用。 */
export const MAX_JSON_BODY_BYTES = 1024 * 1024;

const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function jsonBodyLimit(maxBytes: number = MAX_JSON_BODY_BYTES): MiddlewareHandler {
  return async (c, next) => {
    if (!BODY_METHODS.has(c.req.method)) return next();
    const contentType = (c.req.header('content-type') ?? '').toLowerCase();
    if (!contentType.includes('json')) return next();
    if (!c.req.raw.body) return next();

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
