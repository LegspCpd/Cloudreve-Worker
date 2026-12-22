/**
 * KV / 缓存里读回来的 JSON 解析。
 *
 * 跨版本升级、手工改过 KV、写入被截断，都会留下解析不了的值。裸 `JSON.parse`
 * 抛出去就是 500 —— 用户看到的是「服务器错误」，日志里是一行 SyntaxError，
 * 而且有些路径（授权码）在解析前已经把 KV 删了，重试也没用。这些场景在语义上
 * 都是「会话/凭据已失效」，应该走业务错误码。
 *
 * 注意 CF KV 的 `get(key, 'json')` 同样会对非法 JSON 抛错，所以宁可自己
 * `get(key)` 拿字符串再走这里。
 */
export function safeJsonParse<T>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as T | null;
    return value ?? null;
  } catch {
    return null;
  }
}
