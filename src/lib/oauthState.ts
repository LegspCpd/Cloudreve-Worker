/**
 * 存储策略 OAuth 的 state 签名。
 *
 * 原来 OneDrive 授权把 `state` 直接写成策略 ID。微软会把 state 原样带回，
 * 而回调接口只看 state 里的 ID —— 攻击者可以先拿自己的账号跑一遍授权，
 * 再把 `code + state` 拼成回调链接发给管理员（CSRF）。管理员一点，自己
 * 的策略就绑上了攻击者的云盘，之后上传的文件全落到对方账号里。
 *
 * 这里把 state 换成「策略 ID + 时间戳 + HMAC」，密钥用站点 secret_key 派生，
 * 并且把发起授权的人（admin uid）也算进签名：换个人来提交回调也验不过。
 * 无状态，不需要额外存储。
 */
const encoder = new TextEncoder();

/** state 有效期：够走完微软登录，但过期后不能重放。 */
const STATE_TTL_MS = 15 * 60 * 1000;

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(`oauth-state:${secret}`),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** 生成 `<policyId>.<ts>.<hmac>`。 */
export async function signOauthState(
  secret: string,
  policyId: number,
  uid: number,
  now = Date.now(),
): Promise<string> {
  const ts = String(now);
  const sig = await hmacHex(secret, `${policyId}.${ts}.${uid}`);
  return `${policyId}.${ts}.${sig}`;
}

/**
 * 校验并取回策略 ID。失败一律返回 null（不区分「签名错」和「过期」，
 * 免得给探测者额外信息）。
 */
export async function verifyOauthState(
  secret: string,
  state: string,
  uid: number,
  now = Date.now(),
): Promise<number | null> {
  const parts = state.split('.');
  if (parts.length !== 3) return null;
  const [idRaw, tsRaw, sig] = parts as [string, string, string];
  const policyId = Number(idRaw);
  const ts = Number(tsRaw);
  if (!Number.isInteger(policyId) || policyId <= 0) return null;
  if (!Number.isFinite(ts) || ts <= 0) return null;
  if (Math.abs(now - ts) > STATE_TTL_MS) return null;

  const expect = await hmacHex(secret, `${policyId}.${ts}.${uid}`);
  // 定长比较，避免时序侧信道
  if (expect.length !== sig.length) return null;
  let diff = 0;
  for (let i = 0; i < expect.length; i++) diff |= expect.charCodeAt(i) ^ sig.charCodeAt(i);
  return diff === 0 ? policyId : null;
}
