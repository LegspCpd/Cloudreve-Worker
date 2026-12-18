/**
 * 设置值解析 + 只读令牌脱敏的共用实现。
 *
 * 之前这些逻辑分散在 AppContext.groupSettingBool / admin.ts 的
 * maskPolicySecrets / admin-content.ts 的 maskSlaveKey 里，行为不一致：
 *   - 目录直链创建用宽松布尔解析（'true' / 1 / 'yes'），浏览却要求严格 === true；
 *   - 只读令牌脱敏只清了 access_key / secret_key，策略 settings 里的
 *     token / proxy_server(含 user:pass@host) 仍原样回传。
 * 统一到这里，并有行为契约测试（test/post-merge-hardening.mjs）。
 */

/**
 * 组级 / 策略级布尔设置解析。键不存在、空值、不可识别的字符串都走 fallback。
 * 与上游前端 `?? true` / `?? false` 的默认值配合时，调用方必须显式传默认值。
 */
export function parseSettingBool(raw: unknown, fallback = false): boolean {
  if (raw === undefined || raw === null || raw === '') return fallback;
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') return raw !== 0;
  if (typeof raw === 'string') {
    const v = raw.trim().toLowerCase();
    if (v === '1' || v === 'true' || v === 'yes' || v === 'on') return true;
    if (v === '0' || v === 'false' || v === 'no' || v === 'off') return false;
    // 不可识别的字符串不能当真（尤其像 'false-ish' 这种），走 fallback
    return fallback;
  }
  return Boolean(raw);
}

/** 敏感键名（策略 settings / 节点 settings 都可能带）。 */
const SENSITIVE_SETTING_KEY = /(^|_)(token|secret|password|passwd|credential|api_?key|access_?key|secret_?key)(_|$)|^(token|secret|password|pass|ak|sk)$/i;

/** 去掉 URL 里内嵌的 user:pass@ —— 反代 / 端点配置经常这么写。 */
export function redactUrlCredentials(value: unknown): unknown {
  if (typeof value !== 'string' || !value.includes('@')) return value;
  // 只处理形如 scheme://user[:pass]@host 的字符串，避免误伤正则/路径里的 @
  const m = /^([a-z][a-z0-9+.-]*:\/\/)([^/@\s]+)@/i.exec(value);
  if (!m) return value;
  return `${m[1]}${m[2].split(':')[0]}:***@${value.slice(m[0].length)}`;
}

/**
 * 给 Admin.Read-only scope 令牌脱敏策略响应。
 * 顶层凭据、settings 里的敏感键、以及 URL 内嵌凭据全部处理；
 * 非只读调用（内置会话 / Admin.Write）原样返回。
 */
export function maskPolicySecrets<T extends Record<string, unknown>>(resp: T, mask: boolean): T {
  if (!mask) return resp;
  const settings = resp.settings;
  const maskedSettings =
    settings && typeof settings === 'object' && !Array.isArray(settings)
      ? Object.fromEntries(
          Object.entries(settings as Record<string, unknown>).map(([k, v]) => [
            k,
            SENSITIVE_SETTING_KEY.test(k) ? '' : redactUrlCredentials(v),
          ]),
        )
      : settings;
  return {
    ...resp,
    access_key: '',
    secret_key: '',
    server: redactUrlCredentials(resp.server),
    settings: maskedSettings,
  } as T;
}
