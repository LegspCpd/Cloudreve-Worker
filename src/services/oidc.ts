/**
 * OIDC 第三方登录（Cloudreve 作为 RP / 依赖方）。
 *
 * 官方开源版把「第三方登录」做成纯 Pro 装饰位：前端三个 checkbox 全部
 * `checked={false}` 且无 `onChange`，后端也只有「Cloudreve 作为 OAuth 提供方」
 * 的能力，没有消费端流程。边缘版补齐了通用 OIDC 授权码登录，支持任意符合
 * OIDC 规范的身份提供方（Logto / Keycloak / Auth0 / Authentik / QQ 互联的
 * OIDC 模式等）。
 *
 * 流程（标准 authorization code flow）：
 *   1. GET  /session/oidc/login    → 生成 state + nonce + PKCE，存 KV，
 *                                    302 跳转到 IdP 的 authorization_endpoint
 *   2. IdP 认证后回调 GET /session/oidc/callback?code&state
 *   3. 校验 state → 用 code + PKCE verifier 换 IdP token → 校验 id_token nonce
 *      → 取 userinfo → 按 (issuer, sub) 查找绑定 → 命中则登录；
 *      未命中且允许自动注册则建号并绑定；否则报 CodeOpenIDNotLinked
 *
 * 安全边界：
 *   - state / code_verifier 存 KV，用一次即删；PKCE 走 S256；
 *   - id_token 由 src/lib/oidcVerify.ts 用 JWKS 验签，并校验 iss / aud / exp /
 *     iat / nonce（允许管理员显式关闭验签仅用于本地开发，生产不要开）；
 *   - 发现文档的 issuer 必须与配置值精确一致；端点仅允许 https，敏感请求
 *     （token / userinfo）不跟随重定向，响应有 10s 超时与 256KiB 上限；
 *   - userinfo 提供 sub / email，id_token 的 sub 必须与之匹配。
 */
import { getSql } from '../db';
import { oidcFetchJson } from '../lib/oidcHttp';
import { AppError, CodeOpenIDNotLinked, CodeParamErr, CodeUserBaned } from '../lib/errors';
import { randomString, timingSafeEqual } from '../lib/crypto';
import { verifyIdToken } from '../lib/oidcVerify';
import { logAudit } from './audit';
import { AppContext } from './context';
import type { UserRow } from '../db/types';
import { kvFor } from '../lib/kvRouter';

/** KV 中一次登录会话（state → 上下文）的 TTL（秒）。 */
const LOGIN_STATE_TTL = 600;
const STATE_PREFIX = 'oidc_state_';

/** IdP 发现文档缓存 TTL（秒）。 */
const DISCOVERY_CACHE_TTL = 3600;

/** OIDC 发现文档（只取用得到的字段）。 */
interface OidcDiscovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  userinfo_endpoint?: string;
  jwks_uri?: string;
}

/** KV 里保存的登录态上下文。 */
interface LoginState {
  nonce: string;
  code_verifier: string;
  redirect_uri: string;
  /** 登录成功后要跳回的前端路径（相对路径）。 */
  return_to: string;
}

export interface OidcConfig {
  enabled: boolean;
  name: string;
  issuer: string;
  clientId: string;
  clientSecret: string;
  scopes: string;
  autoRegister: boolean;
}

/** 构造本站 OIDC 回调地址。 */
export function oidcRedirectUri(ctx: AppContext): string {
  const base = ctx.settings.siteUrl.replace(/\/+$/, '');
  // 没配站点地址时拼出的是相对路径，IdP 侧会判 redirect_uri 非法
  if (!base) {
    throw new AppError(CodeParamErr, 'Site URL is not configured (admin → 站点信息 → 站点地址)');
  }
  return `${base}/api/v4/session/oidc/callback`;
}

/**
 * 授权码登录：发起跳转。
 *
 * 返回要 302 过去的 IdP authorize URL。
 */
export async function buildAuthorizeUrl(ctx: AppContext, returnTo: string): Promise<string> {
  const cfg = readOidcConfig(ctx);
  if (!cfg.enabled || !cfg.issuer || !cfg.clientId) {
    throw new AppError(CodeParamErr, 'OIDC login is not configured');
  }
  const discovery = await loadDiscovery(ctx, cfg.issuer);
  const redirectUri = oidcRedirectUri(ctx);

  const state = randomString(48);
  const nonce = randomString(32);
  const codeVerifier = randomString(64);
  const challenge = await pkceChallenge(codeVerifier);

  const loginState: LoginState = { nonce, code_verifier: codeVerifier, redirect_uri: redirectUri, return_to: returnTo };
  await kvFor(ctx.env, 'session').put(`${STATE_PREFIX}${state}`, JSON.stringify(loginState), {
    expirationTtl: LOGIN_STATE_TTL,
  });

  const url = new URL(discovery.authorization_endpoint);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', cfg.clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('scope', cfg.scopes || 'openid profile email');
  url.searchParams.set('state', state);
  url.searchParams.set('nonce', nonce);
  url.searchParams.set('code_challenge', challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}

/**
 * 授权码回调：用 code 换 token，取 userinfo，匹配或创建本地账号。
 *
 * 返回 `{ user, returnTo }`，调用方负责签发本站 token 并渲染一个把 token
 * 写进 localStorage 的落地页（见 routes/session.ts 的 callbacks 处理）。
 */
export async function handleCallback(
  ctx: AppContext,
  code: string,
  state: string,
): Promise<{ user: UserRow; returnTo: string; isNew: boolean }> {
  const cfg = readOidcConfig(ctx);
  if (!cfg.enabled) throw new AppError(CodeParamErr, 'OIDC login is not enabled');

  const raw = await kvFor(ctx.env, 'session').get(`${STATE_PREFIX}${state}`);
  if (!raw) throw new AppError(CodeParamErr, 'Invalid or expired OIDC state');
  await kvFor(ctx.env, 'session').delete(`${STATE_PREFIX}${state}`); // 一次性
  let loginState: LoginState;
  try {
    loginState = JSON.parse(raw) as LoginState;
  } catch {
    throw new AppError(CodeParamErr, 'Invalid or expired OIDC state');
  }
  if (!loginState?.redirect_uri || !loginState.code_verifier || !loginState.nonce) {
    throw new AppError(CodeParamErr, 'Invalid or expired OIDC state');
  }

  const discovery = await loadDiscovery(ctx, cfg.issuer);

  // --- 1. code 换 token ---
  const tokenBody = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: loginState.redirect_uri,
    client_id: cfg.clientId,
    code_verifier: loginState.code_verifier,
  });
  if (cfg.clientSecret) tokenBody.set('client_secret', cfg.clientSecret);

  let tokenJson: { access_token?: string; id_token?: string };
  try {
    tokenJson = await oidcFetchJson<{ access_token?: string; id_token?: string }>(
      discovery.token_endpoint,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: tokenBody.toString(),
      },
      { sensitive: true },
    );
  } catch (e) {
    throw new AppError(CodeParamErr, `OIDC token exchange failed: ${e instanceof Error ? e.message : e}`);
  }
  const accessToken = tokenJson.access_token;
  if (!accessToken) throw new AppError(CodeParamErr, 'OIDC token response missing access_token');

  // --- 2. 用 JWKS 验签 id_token，并校验 iss/aud/exp/iat/nonce ---
  // 原来只解 payload 看 nonce，userinfo 里一个 email_verified:true 就能
  // 接管任意本地账号（含管理员）。信任锚必须是 IdP 私钥签过的 id_token。
  // 双闸门：运行时开关 + 部署级 env。后台把开关打开还不够，必须部署时显式
  // 配 ALLOW_INSECURE_OIDC=1 才生效 —— 否则一个被盗的管理员会话就能把
  // 「谁都能声称自己是任意 sub」这件事在线打开。
  const allowUnsigned =
    ctx.settings.getBool('oidc_allow_unsigned_id_token', false) &&
    (ctx.env.ALLOW_INSECURE_OIDC ?? '').trim() === '1';
  // 未验签模式：只在「本地开发 / 自签 IdP」有用，绝不能用来登录既有账号。
  // 一旦进入这个模式，下面会硬性禁止绑定登录、管理员账号与邮箱自动关联。
  let unsignedMode = false;
  if (!tokenJson.id_token) {
    if (!allowUnsigned) throw new AppError(CodeParamErr, 'OIDC token response missing id_token');
    unsignedMode = true;
  }
  let signedClaims: Record<string, unknown> | null = null;
  if (tokenJson.id_token) {
    try {
      signedClaims = await verifyIdToken({
        env: ctx.env,
        idToken: tokenJson.id_token,
        issuer: discovery.issuer,
        jwksUri: discovery.jwks_uri,
        clientId: cfg.clientId,
        expectedNonce: loginState.nonce,
      });
    } catch (e) {
      if (!allowUnsigned) {
        throw new AppError(
          CodeParamErr,
          `OIDC id_token verification failed: ${(e as Error).message}`,
        );
      }
      // 显式降级：仍校验 nonce，但不再把 userinfo 的任何字段当成已验证事实。
      unsignedMode = true;
      console.warn(
        `[oidc] id_token signature verification skipped (oidc_allow_unsigned_id_token=1): ${(e as Error).message}`,
      );
      // 降级的是签名验证，不是 nonce：缺 nonce 的旧 token 仍能重放，
      // 所以这里与 oidcVerify.ts 保持一致——nonce 必须存在且相等。
      const claims = decodeJwtPayload(tokenJson.id_token);
      if (!claims || typeof claims.nonce !== 'string' ||
          !timingSafeEqual(claims.nonce, loginState.nonce)) {
        throw new AppError(CodeParamErr, 'OIDC nonce mismatch');
      }
    }
  }

  // --- 3. 取 userinfo ---
  const userinfo = await loadUserinfo(ctx, discovery, accessToken);
  const subject = String(userinfo.sub ?? '');
  if (!subject) throw new AppError(CodeParamErr, 'OIDC userinfo missing sub');
  const issuer = discovery.issuer;

  // userinfo 是未签名的 JSON：sub / email 必须与已验签的 id_token 一致，
  // 否则 IdP 侧任意改字段就能冒充别人。
  if (signedClaims) {
    if (String(signedClaims.sub ?? '') !== subject) {
      throw new AppError(CodeParamErr, 'OIDC userinfo subject does not match id_token');
    }
    const claimEmail = typeof signedClaims.email === 'string'
      ? signedClaims.email.trim().toLowerCase() : '';
    const infoEmail = typeof userinfo.email === 'string'
      ? userinfo.email.trim().toLowerCase() : '';
    if (claimEmail && infoEmail && claimEmail !== infoEmail) {
      throw new AppError(CodeParamErr, 'OIDC userinfo email does not match id_token');
    }
  }

  const email =
    typeof userinfo.email === 'string' && userinfo.email ? userinfo.email.trim().toLowerCase() : '';
  const nick =
    (typeof userinfo.preferred_username === 'string' && userinfo.preferred_username) ||
    (typeof userinfo.name === 'string' && userinfo.name) ||
    (email ? email.split('@')[0] : '') ||
    `oidc_${subject.slice(0, 8)}`;

  // --- 4. 查绑定 ---
  if (unsignedMode) {
    // 留痕：这个开关意味着「任何能伪造 token 的人都能声称是 issuer 里的这个
    // sub」。只靠一行 console.warn，日志一滚就没人记得生产上还开着它。
    logAudit(ctx, 'oidc_unsigned_mode', 0, { issuer, subject });
    // 这条是硬约束，不是提示：跳过验签就等于「谁都能声称自己是这个 sub」，
    // 拿它登录既有绑定 = 把账号交给任何能伪造 token 的人（含管理员）。
    const boundProbe = await findBinding(ctx, issuer, subject);
    if (boundProbe) {
      throw new AppError(
        CodeParamErr,
        'OIDC unverified id_token (oidc_allow_unsigned_id_token) cannot be used to sign in to an existing linked account. Turn the switch off.',
      );
    }
  }

  const bound = await findBinding(ctx, issuer, subject);
  if (bound) {
    const user = await ctx.users.byId(bound.user_id);
    if (!user) throw new AppError(CodeOpenIDNotLinked, 'Bound user not found');
    if (user.status !== 'active') throw new AppError(CodeUserBaned, 'Account is not active');
    await touchBinding(ctx, issuer, subject);
    await ctx.files.ensureRoot(user.id);
    logOidcLogin(ctx, user.id, issuer, subject);
    return { user, returnTo: loginState.return_to, isNew: false };
  }

  // --- 5. 未绑定：按邮箱找已有账号 ---
  // ⚠️ 仅当 IdP 明确标记邮箱已验证时才允许按邮箱关联，避免未验证的邮箱字段
  // 被冒用、把攻击者的 OIDC 身份绑定到任意已存在（含管理员）账号。
  // email_verified 只认已验签的 id_token。且默认**禁止**凭邮箱自动关联
  // 已有账号（含管理员）：管理员要显式打开 oidc_auto_link_by_email。
  // 全新用户自动注册走第 6 步，未验签模式下会被直接拒绝。
  const emailVerified =
    !!email && !!signedClaims && !unsignedMode && signedClaims.email_verified === true;
  const autoLinkByEmail = ctx.settings.getBool('oidc_auto_link_by_email', false);
  if (email && emailVerified && autoLinkByEmail) {
    const existing = await ctx.users.byEmail(email);
    if (existing) {
      if (existing.status !== 'active') throw new AppError(CodeUserBaned, 'Account is not active');
      // 邮箱已存在 → 视为同一人，直接绑定（避免重复建号）
      await insertBinding(ctx, existing.id, issuer, subject, email);
      await ctx.files.ensureRoot(existing.id);
      logOidcLogin(ctx, existing.id, issuer, subject);
      return { user: existing, returnTo: loginState.return_to, isNew: false };
    }
  }

  // --- 6. 全新用户 ---
  // 未验签模式连自动注册一起关掉：跳过验签等于「谁都能声称自己是这个 sub」，
  // 允许它建号就是一个不需要任何验证的注册通道（还绕过了邮箱可信校验）。
  // 这个开关只应该是「迁移期临时打开、给已有绑定用」。
  if (unsignedMode) {
    throw new AppError(
      CodeParamErr,
      'OIDC unverified id_token (oidc_allow_unsigned_id_token) cannot create accounts. Turn the switch off.',
    );
  }
  if (!cfg.autoRegister) {
    throw new AppError(CodeOpenIDNotLinked, 'No local account is linked to this OIDC identity');
  }
  if (!email) {
    // 自动注册必须有邮箱（本地账号以邮箱为主键）
    throw new AppError(CodeParamErr, 'OIDC provider did not return an email address');
  }

  // 邮箱策略（与密码注册一致）
  assertOidcEmailPolicy(ctx, email);

  // 首管理员名额必须走原子栅栏；只判 isEmpty() 时并发回调会同时看到空站点，
  // 结果多个第三方账号直接进 Admin 组（密码注册路径早就修过，这里漏了）。
  // 未验签模式在第 6 步就已经抛错，所以这里不必再判 unsignedMode（CodeQL
  // js/trivial-conditional 报的正是那个恒真条件）。
  const groupId = (await ctx.users.claimFirstAdmin(email).catch(() => false))
    ? 1
    : ctx.settings.defaultGroupId;
  let user: UserRow;
  try {
    user = await ctx.users.create({
      email,
      nick,
      passwordDigest: null, // OIDC 用户无本地密码
      groupId,
      status: 'active',
    });
  } catch (e) {
    // 并发回调 / 邮箱唯一约束：另一个请求已把账号建出来了。
    // 只有 IdP 验过这个邮箱才允许复用（否则等于凭未验证邮箱接管账号）。
    const again = emailVerified ? await ctx.users.byEmail(email).catch(() => null) : null;
    if (!again) throw e;
    // ⚠️ 复用前必须查状态。`byEmail` 只按 email + deleted_at 过滤，**不看
    // status** —— 不判的话，一个被封禁（manual_banned / sys_banned / inactive）
    // 的账号只要走 OIDC 自动注册撞上唯一约束，就会被当成「已存在的账号」
    // 直接登录并签发 token，等于绕过封禁。本函数其它复用路径（已绑定账号、
    // 按邮箱自动关联）都判了 status，这里不能漏。
    if (again.status !== 'active') {
      logAudit(ctx, 'user_login_failed', again.id, {
        reason: 'oidc_register_conflict_inactive',
        issuer,
        subject,
      });
      throw new AppError(CodeUserBaned, 'Account is not active');
    }
    user = again;
  }
  await ctx.files.ensureRoot(user.id);
  await insertBinding(ctx, user.id, issuer, subject, email);
  logOidcLogin(ctx, user.id, issuer, subject);
  return { user, returnTo: loginState.return_to, isNew: true };
}

// ---------------------------------------------------------------------------
// 配置读取
// ---------------------------------------------------------------------------

/**
 * 归一化 scope（上游 #3657）：RFC 6749 §3.3 的 scope 是空格分隔的 token 列表，
 * 首尾空白（`openid profile email ` 尾部多一个空格）或多重空格会让严格校验
 * 的 IdP 直接拒绝授权。空值回退默认 scope，与前端设置页的默认值一致。
 */
function normalizeOidcScopes(raw: string): string {
  const normalized = raw.trim().split(/\s+/).filter(Boolean).join(' ');
  return normalized || 'openid profile email';
}

export function readOidcConfig(ctx: AppContext): OidcConfig {
  const s = ctx.settings;
  return {
    enabled: s.getBool('oidc_enabled', false),
    name: s.get('oidc_name', '') || 'OpenID Connect',
    issuer: s.get('oidc_issuer', '').trim().replace(/\/+$/, ''),
    clientId: s.get('oidc_client_id', '').trim(),
    clientSecret: s.get('oidc_client_secret', '').trim(),
    scopes: normalizeOidcScopes(s.get('oidc_scopes', 'openid profile email')),
    autoRegister: s.getBool('oidc_auto_register', true),
  };
}

/** 对外暴露给站点配置的公开信息（仅开关与名称，不含 secret）。 */
export function publicOidcInfo(ctx: AppContext): { enabled: boolean; name: string } {
  const cfg = readOidcConfig(ctx);
  const ok = cfg.enabled && !!cfg.issuer && !!cfg.clientId;
  return { enabled: ok, name: cfg.name };
}

// ---------------------------------------------------------------------------
// 发现文档 / userinfo
// ---------------------------------------------------------------------------

async function loadDiscovery(ctx: AppContext, issuer: string): Promise<OidcDiscovery> {
  // 若 issuer 本身就是带 /.well-known 的完整发现地址，直接用
  const wellKnown = issuer.includes('/.well-known/')
    ? issuer
    : `${issuer}/.well-known/openid-configuration`;

  const cacheKey = `oidc_discovery_${await sha256Hex(wellKnown)}`;
  const cached = await kvFor(ctx.env, 'cred').get(cacheKey);
  if (cached) {
    try {
      return JSON.parse(cached) as OidcDiscovery;
    } catch {
      /* 缓存损坏则重新拉取 */
    }
  }

  let doc: OidcDiscovery;
  try {
    doc = await oidcFetchJson<OidcDiscovery>(wellKnown, { headers: { Accept: 'application/json' } });
  } catch (e) {
    throw new AppError(CodeParamErr, `Failed to load OIDC discovery: ${e instanceof Error ? e.message : e}`);
  }
  // issuer 精确匹配是信任锚：否则一个可控的发现文档就能把登录引到任意 IdP
  const normalize = (v: string) => v.trim().replace(/\/+$/, '');
  if (!doc.issuer || normalize(doc.issuer) !== normalize(issuer)) {
    throw new AppError(CodeParamErr, 'OIDC discovery issuer mismatch');
  }
  if (!doc.authorization_endpoint || !doc.token_endpoint) {
    throw new AppError(CodeParamErr, 'OIDC discovery document is incomplete');
  }
  // 端点必须与 issuer 同源；确需跨源（某些 IdP 把端点放在 cdn）由管理员显式放开
  const allowCross = ctx.settings.getBool('oidc_allow_cross_origin_endpoints', false);
  if (!allowCross) {
    const origin = new URL(normalize(issuer)).origin;
    for (const field of ['authorization_endpoint', 'token_endpoint', 'userinfo_endpoint', 'jwks_uri'] as const) {
      const raw = doc[field];
      if (!raw) continue;
      if (new URL(raw).origin !== origin) {
        throw new AppError(CodeParamErr, `OIDC ${field} is not on the issuer origin`);
      }
    }
  }
  await kvFor(ctx.env, 'cred').put(cacheKey, JSON.stringify(doc), { expirationTtl: DISCOVERY_CACHE_TTL });
  return doc;
}

async function loadUserinfo(
  ctx: AppContext,
  discovery: OidcDiscovery,
  accessToken: string,
): Promise<Record<string, unknown>> {
  if (discovery.userinfo_endpoint) {
    try {
      return await oidcFetchJson<Record<string, unknown>>(discovery.userinfo_endpoint, {
        headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
      }, { sensitive: true });
    } catch {
      /* 下面统一报错，不暴露 token */
    }
  }
  // 没有 userinfo_endpoint，或调用失败：退回解析 id_token 里的 claims
  throw new AppError(CodeParamErr, 'Failed to fetch OIDC userinfo');
}

// ---------------------------------------------------------------------------
// 绑定表
// ---------------------------------------------------------------------------

async function findBinding(
  ctx: AppContext,
  issuer: string,
  subject: string,
): Promise<{ user_id: number } | null> {
  const sql = getSql(ctx.env);
  const rows = (await sql`
    SELECT user_id FROM user_oidc_bindings
    WHERE issuer = ${issuer} AND subject = ${subject} LIMIT 1
  `) as Array<Record<string, unknown>>;
  return rows[0] ? { user_id: Number(rows[0].user_id) } : null;
}

async function insertBinding(
  ctx: AppContext,
  userId: number,
  issuer: string,
  subject: string,
  email: string,
): Promise<void> {
  const sql = getSql(ctx.env);
  // 唯一约束：(issuer, subject)。若并发下另一路径已建绑定，ON CONFLICT 收敛。
  await sql`
    INSERT INTO user_oidc_bindings (user_id, issuer, subject, email, last_login)
    VALUES (${userId}, ${issuer}, ${subject}, ${email}, now())
    ON CONFLICT (issuer, subject) DO UPDATE SET last_login = now(), updated_at = now()
  `;
}

async function touchBinding(ctx: AppContext, issuer: string, subject: string): Promise<void> {
  const sql = getSql(ctx.env);
  await sql`
    UPDATE user_oidc_bindings SET last_login = now(), updated_at = now()
    WHERE issuer = ${issuer} AND subject = ${subject}
  `;
}

/** 邮箱策略校验（与 user.ts register 保持一致）。 */
function assertOidcEmailPolicy(ctx: AppContext, email: string): void {
  const s = ctx.settings;
  if (s.getBool('disable_sub_address_email', false)) {
    const local = email.split('@')[0] ?? '';
    if (local.includes('+')) throw new AppError(CodeParamErr, 'Sub-address email is not allowed');
  }
  const mode = s.getInt('filter_email_provider', 0);
  if (mode !== 1 && mode !== 2) return;
  const domains = s
    .get('filter_email_provider_rule', '')
    .split(',')
    .map((d) => d.trim().toLowerCase().replace(/^@/, ''))
    .filter(Boolean);
  if (domains.length === 0) return;
  const domain = (email.split('@')[1] ?? '').toLowerCase();
  const matched = domains.some((d) => domain === d || domain.endsWith('.' + d));
  if ((mode === 1 && !matched) || (mode === 2 && matched)) {
    throw new AppError(CodeParamErr, 'Email provider is not allowed');
  }
}

function logOidcLogin(ctx: AppContext, userId: number, issuer: string, subject: string): void {
  // 审计类型是只读枚举（与前端 AuditLogType 对齐），复用既有 user_login。
  logAudit(ctx, 'user_login', userId, { oidc: true, issuer, subject });
}

// ---------------------------------------------------------------------------
// 工具
// ---------------------------------------------------------------------------

/** PKCE S256：base64url(sha256(verifier))。 */
async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** 解出 JWT 的 payload（仅用于与 userinfo 比对 sub / nonce；验签在 oidcVerify.ts 已完成）。 */
function decodeJwtPayload(jwt: string): Record<string, unknown> | null {
  const parts = jwt.split('.');
  if (parts.length < 2) return null;
  try {
    const padded = parts[1]!.replaceAll('-', '+').replaceAll('_', '/');
    const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
    // atob 出来的是 latin1：id_token 里只要有非 ASCII（中文 name、日文 nickname），
    // 直接 JSON.parse 会解成乱码或直接抛错（我们随后就当作「没有 id_token」跳过校验）。
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    const json = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function base64Url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}
