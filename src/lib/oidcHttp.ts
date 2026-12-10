/**
 * OIDC 外部请求的统一护栏（安全修复）。
 *
 * 发现文档、token 交换、userinfo、JWKS 都是管理员配置的外部端点。此前直接
 * `fetch(url)`：没有超时、没有体积上限、带 client_secret / access_token 的
 * 请求会跟随任意重定向，issuer 不一致的发现文档也会被接受。这里统一：
 *   - 仅 https（本地开发 localhost 例外）
 *   - 10 秒超时、256KiB 响应上限
 *   - 敏感请求（token / userinfo）禁止重定向
 */
const MAX_BYTES = 256 * 1024;

export async function oidcFetchJson<T>(
  url: string,
  init: RequestInit = {},
  opts: { sensitive?: boolean } = {},
): Promise<T> {
  const u = new URL(url);
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '::1';
  if (u.protocol !== 'https:' && !local) {
    throw new Error('OIDC endpoints must use https');
  }
  const res = await fetch(u.toString(), {
    ...init,
    redirect: opts.sensitive ? 'manual' : 'follow',
    signal: AbortSignal.timeout(10_000),
  });
  if (opts.sensitive && res.status >= 300 && res.status < 400) {
    throw new Error('OIDC endpoint redirected with credentials; refusing to follow');
  }
  if (!res.ok) throw new Error(`OIDC endpoint returned HTTP ${res.status}`);
  const text = await res.text();
  if (text.length > MAX_BYTES) throw new Error('OIDC response exceeds 256 KiB');
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error('OIDC endpoint returned invalid JSON');
  }
}
