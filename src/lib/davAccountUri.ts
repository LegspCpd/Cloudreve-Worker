/**
 * WebDAV 账号 URI 与分享密码的拆分/还原（第五节 #2）。
 *
 * 挂带密码的分享时，账号 URI 形如 `cloudreve://<shareHash>:<sharePwd>@share/`。
 * 原来整串原文存库（`dav_accounts.uri`），库泄露就等于分享密码泄露——DAV
 * 账号自身的 Basic 密码加密了，分享密码却明文在旁边。现在入库前把 userinfo
 * 里的 password 拆出来，用 `uri_secret` 列加密封存；`uri` 只留无密码形态。
 *
 * 旧行（uri 里仍带密码直接可用）保持兼容：split 拿不到密码就原样返回；
 * join 遇到 uri 已带密码时不覆盖。
 */
import { URI } from '../services/uri';

/** 把 URI 里的 share 密码拆出来（没有则 password 为空串）。解析失败原样保留。 */
export function splitDavAccountUri(raw: string): { uri: string; password: string } {
  try {
    const parsed = URI.parse(raw);
    if (parsed.fsType === 'share' && parsed.password) {
      const clean = new URI(parsed.fsType, parsed.id, '', parsed.path, parsed.query).toString();
      return { uri: clean, password: parsed.password };
    }
  } catch {
    // 非法 URI 交给上层 validateDavUri 报错，这里不抛
  }
  return { uri: raw, password: '' };
}

/** 把解密后的分享密码拼回 URI（用于内部 resolve 与属主连接信息展示）。 */
export function joinDavAccountUri(uri: string, password: string): string {
  if (!password) return uri;
  const parsed = URI.tryParse(uri);
  if (!parsed || parsed.fsType !== 'share') return uri;
  // 存量行把密码写在 uri 里（无 uri_secret）：保持原样，不重复拼
  if (parsed.password) return uri;
  return new URI(parsed.fsType, parsed.id, password, parsed.path, parsed.query).toString();
}
