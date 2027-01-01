/**
 * 用户与认证服务。对应 Cloudreve v4 的 `service/user/` 目录。
 *
 * 认证契约（回源码核对）：
 *   - 登录响应 `{ user, token }`，token 是 `auth.Token`：
 *     `access_token` / `refresh_token` / `access_expires` / `refresh_expires`
 *     （注意**没有** expires_in，过期时间是 RFC3339 字符串）；
 *   - JWT 为 HS256，claims 里 `sub` 是 hashid 用户 ID；
 *   - 注销把 refresh token 的 `root_token_id` 写进 KV 吊销名单（前缀 `jwt_revoke_`）。
 */
import { AppContext } from './context';
import { logAudit } from './audit';
import { warmUserCache } from './userCache';
import { FileSystemService } from './fs';
import { URI } from './uri';
import { MetadataSharedOwner, MetadataSharedRedirect } from '../lib/sysmeta';
import { avatarContentType, avatarExtension, storedAvatarContentType } from '../lib/avatarType';
import type { GroupRow, StoragePolicyRow, UserRow, UserWithGroup } from '../db/types';
import { toBytes } from '../db';
import { BooleanSet, FileType, GroupPermission } from '../lib/boolset';
import {
  AppError,
  Code2FACodeErr,
  CodeConflict,
  CodeEmailExisted,
  CodeFeatureNotEnabled,
  CodeIncorrectPassword,
  CodeInternalSetting,
  CodeInvalidPassword,
  CodeInvalidSign,
  CodeNotFound,
  CodeNotFullySuccess,
  CodeNotSet,
  CodeParamErr,
  CodeTempLinkExpired,
  CodeUserBaned,
  CodeUserCannotActivate,
  CodeUserNotActivated,
  Err,
  describeError,
} from '../lib/errors';
import { checkPassword, digestPassword, sha256Hex, timingSafeEqual } from '../lib/crypto';
import { md5 } from '../lib/md5';
import { hashUserState, isSessionActive, RevokeTokenPrefix, UsedRefreshPrefix, type Claims } from '../lib/jwt';
import { readAuthState, sessionVersionKey, writeAuthState } from '../lib/sessionState';
import { randomString } from '../lib/crypto';
import { generateTotpSecret, validateTotp } from '../lib/totp';
import { MailService } from './mail';
import { kvFor } from '../lib/kvRouter';
import { ensureAuditTables, isUndefinedTableError } from '../db/auditTables';

/** 解析「指向本站」的绝对地址；同源才返回 URL，其余一律 null。 */function parseSameOriginUrl(value: string, siteUrl: string): URL | null {
  if (!siteUrl) return null;
  let target: URL;
  let base: URL;
  try {
    target = new URL(value);
    base = new URL(siteUrl);
  } catch {
    return null;
  }
  if (target.protocol !== 'https:' && target.protocol !== 'http:') return null;
  return target.origin === base.origin ? target : null;
}

/** 头像对象键前缀：所有本地头像都落在 `avatar/<uid>/<时间戳>.<ext>`。 */
const AVATAR_R2_PREFIX = 'r2://';
const AVATAR_POLICY_PREFIX = 'policy://';
/**
 * 「这个用户主动选了 Gravatar」的标记。
 *
 * 官方前端的「使用 Gravatar」按钮发的是**空 body** 的 PUT（`sendUploadAvatar()`），
 * 上游的语义就是「清掉自传头像、改用 gravatar」。这里用一个显式标记表示
 * 这个选择，而不是把 avatar 置空 —— 置空会掉到站点的全局默认策略上，
 * 用户明明点了 Gravatar 却拿到内置首字母头像。
 */
const AVATAR_GRAVATAR_REF = 'gravatar://';

/** `getAvatar` 的三种结果，见方法注释。 */
export type AvatarResource =
  | { kind: 'stream'; body: ReadableStream; contentType: string; source?: string }
  | { kind: 'redirect'; url: string };

/**
 * 一段时间内不再尝试兜底扫描的「用户 + 引用」。彻底读不到的头像（对象真的
 * 没了 / R2 没绑）不能每张图都去扫一遍所有策略，否则首屏几十个头像就是
 * 几十次存储往返。
 */
const avatarMissUntil = new Map<string, number>();

/**
 * 头像是否由本站存储托管。`r2://` 是旧格式（内置 R2），`policy://` 是
 * 任意存储策略上的对象。外链（QQ / OIDC 头像）不算。
 */
function isLocalAvatarRef(avatar: string): boolean {
  return avatar.startsWith(AVATAR_R2_PREFIX) || avatar.startsWith(AVATAR_POLICY_PREFIX);
}

/** 头像引用 → 8 位十六进制版本号（只用于给 URL 打角标，不是安全用途）。 */
function avatarVersion(ref: string): string {
  let h = 5381;
  for (let i = 0; i < ref.length; i++) h = ((h << 5) + h + ref.charCodeAt(i)) >>> 0;
  return h.toString(16).padStart(8, '0');
}

/** 已告警过的外链头像域名 / 取不到的头像引用（每个进程每个值只吵一次）。 */
const warnedAvatarKeys = new Set<string>();

/** 限量的去重告警：头像接口是每页都调的，同一个原因不能刷满日志。 */
function warnAvatarOnce(key: string, message: string): void {
  if (warnedAvatarKeys.has(key) || warnedAvatarKeys.size > 100) return;
  warnedAvatarKeys.add(key);
  console.warn(message);
}

/**
 * 把一个流读成完整字节，超过 `cap` 就放弃（返回 null）。
 *
 * 头像迁移要先把对象读进内存（最多 `avatar_size`，默认 4MB），读之前拿不到
 * 大小也没法再流一次 —— 上限卡在这里，避免被超大对象撑爆 isolate。
 */
async function readStreamCapped(body: ReadableStream, cap: number): Promise<Blob | null> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > cap) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* 已经 cancel 过 */
    }
  }
  // Blob 既是合法的 Response body，也能直接喂给驱动的 put（带 size）。
  return new Blob(chunks as BlobPart[]);
}

/**
 * 默认可信的头像外链域名。设置项 `avatar_external_hosts` 可覆盖。
 *
 * 这里只放「本来就是给人当头像用」的域名：
 *   - qlogo.cn / qq.com / gtimg.cn：QQ 互联
 *   - avatars.githubusercontent.com：GitHub / OIDC（GitHub）登录
 *   - googleusercontent.com：Google 账号（lh3.googleusercontent.com）
 *   - gravatar.com：gravatar 自家 CDN（secure./s. 子域）
 *   - cdn.discordapp.com / pbs.twimg.com：Discord / X 登录
 *
 * 漏掉某个 IdP 的域名时，该 IdP 的用户会「头像变默认图」，而管理员很难从
 * 表面看出是白名单拦的 —— 所以命中失败时 buildAvatarUrl 会打一条 warn。
 */
const DEFAULT_AVATAR_HOSTS =
  'qlogo.cn,qq.com,gtimg.cn,avatars.githubusercontent.com,googleusercontent.com,gravatar.com,cdn.discordapp.com,pbs.twimg.com';

/**
 * 外链头像是否来自可信域名。
 *
 * 只认 https + 域名白名单：数据库里的 avatar 可以被写库途径改成任意地址，
 * 原样回给前端等于开放一个「人人可见的任意 URL」入口。子域名按后缀匹配
 * （`thirdqq.qlogo.cn` 命中 `qlogo.cn`），但不能匹配 `evilqlogo.cn`。
 */
function isTrustedExternalAvatar(url: string, hostsSpec: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  const host = parsed.hostname.toLowerCase();
  return hostsSpec
    .split(',')
    .map((s) => s.trim().toLowerCase().replace(/^\.+/, ''))
    .filter(Boolean)
    .some((domain) => host === domain || host.endsWith(`.${domain}`));
}

/** 解析 `policy://<id>/<key>`；id 非正整数、key 含 `..`/空段/反斜杠都算非法。 */
function parseAvatarRef(ref: string): { policyId: number; key: string } | null {
  const rest = ref.slice(AVATAR_POLICY_PREFIX.length);
  const slash = rest.indexOf('/');
  if (slash <= 0) return null;
  const policyId = Number(rest.slice(0, slash));
  const key = rest.slice(slash + 1);
  if (!Number.isSafeInteger(policyId) || policyId <= 0) return null;
  if (!key || key.includes('\\') || key.includes('..')) return null;
  if (key.split('/').some((seg) => !seg || seg === '.')) return null;
  return { policyId, key };
}

/** 头像对象键必须属于该用户：`avatar/<uid>/<...>`。 */
function isAvatarKeyForUser(key: string, uid: number): boolean {
  const prefix = `avatar/${uid}/`;
  return key.startsWith(prefix) && key.length > prefix.length;
}

/**
 * 读路径的头像类型：只发白名单里的位图，其余统一按 jpeg。
 *
 * 以前这里是 `startsWith('image/')`，于是 `image/svg+xml` 会被原样发回浏览器 ——
 * 头像接口匿名可访问，SVG 里的脚本在站点源里执行。见 lib/avatarType.ts。
 */
function imageContentType(ct: string | null | undefined): string {
  return storedAvatarContentType(ct);
}

/**
 * 两步验证会话的有效期（秒）。
 *
 * 两处都取自上游：`service/user/login.go:148` 与 `service/user/setting.go:46`
 * 都是 600 秒，改其中一个不改另一个会让「登录到一半过期」变得难以解释。
 */
const TWO_FA_SESSION_TTL = 600;

export interface UserResponse {
  id: string;
  email?: string;
  nickname: string;
  status?: string;
  avatar?: string;
  created_at: string;
  preferred_theme?: string;
  anonymous?: boolean;
  group?: {
    id: string;
    name: string;
    permission?: string;
    direct_link_batch_size?: number;
    trash_retention?: number;
  };
  pined?: { uri: string; name?: string }[];
  language?: string;
  disable_view_sync?: boolean;
  share_links_in_profile?: string;
}

export interface LoginResult {
  user: UserResponse;
  token: {
    access_token: string;
    refresh_token: string;
    access_expires: string;
    refresh_expires: string;
  };
}

/**
 * 登录结果。
 *
 * 开了两步验证的账号，密码校验通过后**不发 token**，而是回一个 2FA 会话 ID
 * （上游 `service/user/login.go:146-150`），客户端再拿 TOTP 验证码 + 这个
 * session_id 调 `POST /session/token/2fa` 换 token。
 */
export type LoginOutcome = LoginResult | { two_fa_session_id: string };

/**
 * 注册结果。三种终态对应上游 `service/user/register.go:33-89` 的三个分支：
 *   - `ok`              → 200 + 用户对象
 *   - `needActivation`  → 203（`CodeNotFullySuccess`），激活邮件已发出
 *   - `resent`          → 400（`CodeEmailSent`），邮箱已存在但未激活，重发了激活邮件
 */
export type RegisterOutcome =
  | { kind: 'ok'; user: UserResponse }
  | { kind: 'needActivation' }
  | { kind: 'resent'; msg: string };

/** 密码重置会话在 KV 里的键前缀。取自上游 `service/user/login.go:79`。 */
export const UserResetPrefix = 'user_reset_';

/** 激活链接有效期 24 小时（上游 `register.go:94`）。 */
const ACTIVATION_TTL_SECONDS = 86400;

/**
 * 激活链接签名正文（上游 0d0a54b1 activationSignContent）。
 *
 * 必须绑定邮箱和密码摘要：摘要是「这次注册的版本号」，且永远不出服务端。
 * 只签 API 路径的话，用户重注册（换个密码）后旧链接仍能把账号激活，
 * 攻击者拿旧邮件就能抢先激活一个自己已不掌握密码的账号。
 */
function activationSignContent(user: Pick<UserRow, 'id' | 'email' | 'password'>): string {
  return `user-activation-v2:${user.id}:${JSON.stringify(user.email)}:${JSON.stringify(user.password)}`;
}

/** 上游给「链接失效」用的统一文案，前端不解析，但照抄保持一致。 */
const ACTIVATION_INVALID_MESSAGE =
  'Activation link is invalid or expired, please register again to request a new link';

/** 重置链接有效期 1 小时（上游 `login.go:100`）。 */
const RESET_TTL_SECONDS = 3600;

/**
 * refresh token 轮换的幂等宽限期（秒）。
 *
 * 官方前端没有把刷新做成单飞：access token 临近过期时，首屏并发的多个请求
 * 会各自带着同一条 refresh token 调 /session/token/refresh；多标签页也会
 * 出现同样的并发/滞后刷新。旧实现把第二个请求当成盗用并吊销整个会话，
 * 正常用户因此被踢出登录。宽限期内重复出示同一条 token 直接返回首次轮换
 * 产出的同一对 token（幂等）；超过宽限期才判定为重放并吊销。
 */
const REFRESH_ROTATION_GRACE_SECONDS = 120;
/** 并发刷新时等待首个请求写回结果的最长时间（毫秒）。 */
const REFRESH_ROTATION_WAIT_MS = 2500;

function parseStoredRefreshToken(raw: unknown): LoginResult['token'] | null {
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== 'object') return null;
  const token = value as Partial<LoginResult['token']>;
  if (
    typeof token.access_token !== 'string' ||
    typeof token.refresh_token !== 'string' ||
    typeof token.access_expires !== 'string' ||
    typeof token.refresh_expires !== 'string'
  ) {
    return null;
  }
  return token as LoginResult['token'];
}

export class UserService {
  constructor(private readonly ctx: AppContext) {}

  // -------------------------------------------------------------------------
  // 响应构造
  // -------------------------------------------------------------------------

  /**
   * 构造用户响应。
   * @param self 是否本人视角（本人可见 email 与私有设置）
   * @param group 调用方手里已有的组行（ctx.user / byEmailWithGroup / 刚查过）
   *              —— 传入可免掉这次 groups 查询；/me、/config、登录响应都是
   *              每请求必走的热路径，这一下省的是 ~200-500ms 的串行往返。
   * @param opts.exposeEmail 非本人视角下是否暴露 email —— 只对已登录查看者生效，
   *              且受站点设置 `expose_user_email` 控制（上游 4.17 新增的开关）。
   */
  async buildUserResponse(
    user: UserRow,
    self: boolean,
    group?: GroupRow | null,
    opts: { exposeEmail?: boolean } = {},
  ): Promise<UserResponse> {
    const g = group !== undefined ? group : await this.ctx.groups.byId(user.group_users);
    const settings = user.settings ?? {};

    const res: UserResponse = {
      id: this.ctx.codec.encodeUserID(user.id),
      nickname: user.nick,
      created_at: user.created_at.toISOString(),
    };

    if (self) {
      res.email = user.email;
      res.status = user.status;
      res.preferred_theme = settings.preferred_theme;
      // Pro 组级设置 default_pinned：用户组默认固定分享（数字 ID 列表）。
      // 与用户自己固定的分享合并去重；默认项不写入用户 settings，因此用户无法取消。
      const pinned = [...((settings.pined as { uri: string; name?: string }[] | undefined) ?? [])];
      const defaultPinned = Array.isArray(g?.settings?.default_pinned) ? g!.settings!.default_pinned! : [];
      for (const rawId of defaultPinned) {
        const sid = Number(rawId);
        if (!Number.isInteger(sid) || sid <= 0) continue;
        const share = await this.ctx.shares.byId(sid);
        if (!share) continue;
        const uri = `cloudreve://${this.ctx.codec.encodeShareID(share.id)}@share`;
        if (pinned.some((p) => p.uri === uri)) continue;
        const file = share.file_shares != null ? await this.ctx.files.byId(share.file_shares) : null;
        pinned.push({ uri, ...(file?.name ? { name: file.name } : {}) });
      }
      res.pined = pinned.length ? pinned : undefined;
      res.language = settings.email_language;
      res.disable_view_sync = settings.disable_view_sync;
      res.share_links_in_profile = settings.share_links_in_profile;
    } else if (opts.exposeEmail) {
      res.email = user.email;
    }

    // 头像统一输出**可直接加载的地址**，不要吐内部引用（r2:// 或 policy://）。
    // 官方前端拿到非 http 开头的值只会拼站内兜底路径，遇到 policy:// 这种新格式
    // 就会拼出坏 URL；这里直接给出站内地址或外链，两端都省事。
    const avatarUrl = user.avatar ? await this.buildAvatarUrl(user) : '';
    if (avatarUrl) {
      res.avatar = avatarUrl;
    }

    if (g) {
      const perms = new BooleanSet(toBytes(g.permissions));
      res.group = {
        id: this.ctx.codec.encodeGroupID(g.id),
        name: g.name,
        permission: perms.toBase64(),
        // 对应原版 BuildGroup：DirectLinkBatchSize 取 group.Settings.SourceBatchSize，
        // TrashRetention 取 group.Settings.TrashRetention（都是组级配置，不是站点设置）
        direct_link_batch_size: g.settings?.source_batch,
        trash_retention: g.settings?.trash_retention,
      };
    }

    return res;
  }

  /** 匿名用户（未登录访问站点配置时用）。 */
  anonymousUserResponse(): UserResponse {
    return {
      id: '',
      nickname: '',
      created_at: new Date().toISOString(),
      anonymous: true,
    };
  }

  // -------------------------------------------------------------------------
  // 登录
  // -------------------------------------------------------------------------

  async login(email: string, password: string): Promise<LoginOutcome> {
    const user = await this.ctx.users.byEmailWithGroup(email);
    if (!user) {
      logAudit(this.ctx, 'user_login_failed', null, { email });
      throw new AppError(CodeInvalidPassword, 'Incorrect password or email address');
    }
    const pwCheck = await checkPassword(user.password, password);
    if (!pwCheck.ok) {
      logAudit(this.ctx, 'user_login_failed', user.id, { email });
      throw new AppError(CodeInvalidPassword, 'Incorrect password or email address');
    }
    // v2 老密码惰性升级为 v4 安全格式（仅当命中 md5 老格式时附带）。
    // 内存行必须同步新摘要：issueToken 的 state_hash 与下面写入缓存的行都
    // 依赖它，否则「刚升级完就签发的 refresh token」在刷新时会因 state
    // 不匹配而被误判失效。
    if (pwCheck.upgradeToV4) {
      const version = await this.ctx.users.updatePassword(user.id, pwCheck.upgradeToV4);
      user.password = pwCheck.upgradeToV4;
      user.settings = { ...(user.settings ?? {}), session_version: version };
    }
    if (user.status === 'manual_banned' || user.status === 'sys_banned') {
      throw new AppError(CodeUserBaned, 'This account has been blocked');
    }
    if (user.status === 'inactive') {
      throw new AppError(CodeUserNotActivated, 'This account is not activated');
    }

    // 两步验证：密码对了还不算登录成功，先发一个一次性会话，等 TOTP 验证码。
    // 对应上游 `service/user/login.go:146-150`：KV `user_2fa_{uuid}` -> 用户 ID。
    if (user.two_factor_secret) {
      return this.startTwoFactorSession(user.id);
    }

    // 确保根目录存在；登录成功即预热 KV 用户缓存 —— 手里已有完整
    // UserWithGroup，只多花一次 KV 写（0 次 DB 查询），用户登录后的首批
    // 请求（/user/me、/file/list…）直接命中缓存，不再回源。两个操作互不
    // 依赖，并行发出。
    await Promise.all([
      this.ctx.files.ensureRoot(user.id),
      warmUserCache(this.ctx.env, user),
    ]);

    logAudit(this.ctx, 'user_login', user.id);
    const token = await this.issueToken(user);
    return {
      user: await this.buildUserResponse(user, true, user.group),
      token,
    };
  }

  // -------------------------------------------------------------------------
  // 两步验证（TOTP，RFC 6238）
  // -------------------------------------------------------------------------

  /**
   * 初始化两步验证：生成 TOTP 密钥并暂存，等用户拿验证码确认后才写进账号。
   *
   * 对应上游 `service/user/setting.go:33-51`：密钥存 KV `2fa_init_{uid}`、
   * TTL 600 秒，返回 `key.Secret()`（base32 无填充）—— 前端直接把它拼进
   * `otpauth://` 生成二维码，所以这里返回的就是密钥原文，不做任何加工。
   */
  async init2FA(): Promise<string> {
    const user = this.ctx.requireUser();
    const secret = generateTotpSecret();
    await kvFor(this.ctx.env, 'session').put(`2fa_init_${user.id}`, secret, {
      expirationTtl: TWO_FA_SESSION_TTL,
    });
    return secret;
  }

  /**
   * 用 TOTP 验证码完成登录。对应上游 `service/user/login.go:219-244`。
   *
   * 上游在校验通过后立刻删掉会话（`login.go:242`），一个 session 只能换一次 token，
   * 验证码输错不消耗会话（会话还在，可以重试）。
   */
  async login2FA(otp: string, sessionId: string): Promise<LoginResult> {
    const raw = await kvFor(this.ctx.env, 'session').get(`user_2fa_${sessionId}`);
    if (!raw) throw new AppError(CodeNotFound, 'Session not found');

    const uid = Number(raw);
    if (!Number.isFinite(uid)) throw new AppError(CodeNotFound, 'Session not found');

    const user = await this.ctx.users.byId(uid);
    if (!user) throw new AppError(CodeNotFound, 'User not found');

    // 这个会话是「密码已通过、还差第二步」的凭据，所以**必须**真的校验 OTP。
    // 原来的写法是 `if (user.two_factor_secret && !validate)` —— 一旦用户在这期间
    // 关掉 2FA（本人操作，或管理员在后台强制清除，见 admin-content 的
    // setTwoFactorSecret(id, null)），条件短路成 false，任何持有 session_id 的人
    // 都能不填验证码直接登录。2FA 的语义是「拿到第二步凭据之前不算登录成功」，
    // 不能因为开关被关掉就降级成免验证。
    if (!user.two_factor_secret) {
      // 会话已失效（2FA 被关闭）：清掉这条一次性凭据并要求重新走完整登录，
      // 让用户用当前（无 2FA）的状态重新输密码，而不是在这里空手套 token。
      await kvFor(this.ctx.env, 'session').delete(`user_2fa_${sessionId}`);
      logAudit(this.ctx, 'user_login_failed', uid, { reason: '2fa_disabled_midway' });
      throw new AppError(CodeNotFound, 'Session not found');
    }
    if (!(await validateTotp(otp, user.two_factor_secret))) {
      logAudit(this.ctx, 'user_login_failed', uid, { reason: '2fa' });
      throw new AppError(Code2FACodeErr, 'Incorrect 2FA code');
    }

    await kvFor(this.ctx.env, 'session').delete(`user_2fa_${sessionId}`);

    return (await this.completeLogin(user, true, undefined, { twoFactorVerified: true })) as LoginResult;
  }

  /** 两步验证已通过（or 未开）：发一次性 2FA 会话，等 TOTP 验证码。 */
  private async startTwoFactorSession(userId: number): Promise<{ two_fa_session_id: string }> {
    const sessionId = crypto.randomUUID();
    await kvFor(this.ctx.env, 'session').put(`user_2fa_${sessionId}`, String(userId), {
      expirationTtl: TWO_FA_SESSION_TTL,
    });
    return { two_fa_session_id: sessionId };
  }

  /**
   * 完成登录：确保根目录存在、写审计、签发 token 并构造用户响应。
   *
   * 供 2FA 与 OIDC 登录复用。注意：OIDC 路径已在 `services/oidc.ts` 里写过
   * 一次 user_login 审计，这里的重复写入会造成两条记录，因此由调用方按需
   * 传 `logAudit: false`（OIDC 路径如此处理）。
   *
   * ⚠️ 2FA 判定必须在**这里**，不能只在密码登录里：OIDC / QQ / Passkey 三条
   * 入口都走这个方法，以前它们直接发 token → 绑了 IdP 的 2FA 账号只要 IdP
   * 一个因素就拿到完整 token（2FA 被绕过）。开了 2FA 且还没验证时返回
   * `{ two_fa_session_id }`，调用方应回 203 让客户端走 TOTP 输入。
   * `login2FA` 自己再调 `completeLogin` 时传 `twoFactorVerified: true`，
   * 否则会再次生成 2FA 会话死循环。
   */
  async completeLogin(
    user: UserRow,
    logAuditEvent = true,
    /** 调用方手里已有的组行（如 login 走 byEmailWithGroup）——传入可省一次查询。 */
    preloadedGroup?: GroupRow | null,
    opts: { twoFactorVerified?: boolean } = {},
  ): Promise<LoginOutcome> {
    if (user.two_factor_secret && !opts.twoFactorVerified) {
      return this.startTwoFactorSession(user.id);
    }
    // 组查询与 ensureRoot 互不依赖 —— 一次并行拿完（省 1 次串行往返）；
    // 拿到组行顺手预热 KV 用户缓存（登录后首屏直接命中，见 login 内注释）。
    const [group] = await Promise.all([
      preloadedGroup !== undefined
        ? Promise.resolve(preloadedGroup)
        : this.ctx.groups.byId(user.group_users),
      this.ctx.files.ensureRoot(user.id),
    ]);
    if (group) await warmUserCache(this.ctx.env, { ...user, group });
    if (logAuditEvent) logAudit(this.ctx, 'user_login', user.id);
    const token = await this.issueToken(user);
    return { user: await this.buildUserResponse(user, true, group), token };
  }

  /** 写入 / 清除 TOTP 密钥。传 null 表示关闭两步验证。 */
  async setTwoFactorSecret(secret: string | null): Promise<void> {
    const user = this.ctx.requireUser();
    await this.ctx.users.setTwoFactorSecret(user.id, secret);
    logAudit(this.ctx, secret ? 'enable_2fa' : 'disable_2fa', user.id);
  }

  /**
   * 签发 token 对。OAuth 客户端的 token 必须透传 scopes/clientId：
   * `checkScope` 对无 scopes 的 claims 全量放行，刷新时丢掉这两个字段
   * 等于把只读授权升级成完整权限。
   */
  async issueToken(
    user: UserRow,
    rootTokenId?: string,
    oauth?: { scopes: string[]; clientId: string; refreshTTLSeconds?: number | null },
  ): Promise<LoginResult['token']> {
    const subject = this.ctx.codec.encodeUserID(user.id);
    const stateHash = await hashUserState(user.email, user.password ?? '', this.ctx.settings.siteId);
    return this.ctx.jwt.issue({
      subject,
      stateHash,
      accessTTLSeconds: this.ctx.settings.accessTokenTTL,
      refreshTTLSeconds: oauth?.refreshTTLSeconds ?? this.ctx.settings.refreshTokenTTL,
      rootTokenId,
      sessionVersion: String(user.settings?.session_version ?? '0'),
      ...(oauth ? { scopes: oauth.scopes, clientId: oauth.clientId } : {}),
    });
  }

  // -------------------------------------------------------------------------
  // 刷新 / 注销
  // -------------------------------------------------------------------------

  async refresh(refreshToken: string): Promise<LoginResult['token']> {
    const claims = await this.ctx.jwt.verify(refreshToken);
    if (!claims || claims.token_type !== 'refresh') {
      throw new AppError(40020, 'Invalid refresh token');
    }
    const uid = this.ctx.codec.decodeUserID(claims.sub);
    if (uid === null) throw Err.userNotFound();

    const user = await this.ctx.users.byId(uid);
    if (!user || user.status !== 'active') throw Err.userNotFound();

    // 密码变更后旧 refresh token 失效
    const expected = await hashUserState(user.email, user.password ?? '', this.ctx.settings.siteId);
    if (!claims.state_hash) throw new AppError(40020, 'Invalid refresh token');
    const { stateHashEquals } = await import('../lib/jwt');
    if (!stateHashEquals(claims, expected)) {
      throw new AppError(40020, 'Invalid refresh token');
    }

    // 会话被吊销或密码已变更（与 access 共用 isSessionActive，口径一致）
    if (!claims.root_token_id) throw new AppError(40020, 'Invalid refresh token');
    const sessionKv = kvFor(this.ctx.env, 'session');
    const rootTokenId = claims.root_token_id;
    const revokeKey = `${RevokeTokenPrefix}${rootTokenId}`;
    const verKey = sessionVersionKey(uid);
    const state = await readAuthState(this.ctx.env, [revokeKey, verKey]);
    if (!isSessionActive(claims, state[verKey] ?? user.settings?.session_version, Boolean(state[revokeKey]))) {
      throw new AppError(40020, 'Invalid refresh token');
    }

    // OAuth 客户端的 refresh token：grant 必须仍然有效（用户/管理员撤销后
    // 不能再刷新），且新 token 带上库里的 scopes 与 client_id —— checkScope
    // 对无 scopes 的 claims 全量放行，沿用原实现会在刷新时把只读授权放大
    // 成完整权限。scopes 取库值，撤销/收窄都即时生效；grant 正常但 scopes
    // 异常为空时回退旧 claims，两者都为空则 fail-closed 拒绝刷新。
    let oauth: { scopes: string[]; clientId: string; refreshTTLSeconds?: number | null } | undefined;
    if (claims.client_id) {
      const { OAuthService } = await import('./oauth');
      const grant = await new OAuthService(this.ctx, this.ctx.env).activeRefreshGrant(
        claims.client_id,
        uid,
      );
      if (!grant) throw new AppError(40020, 'Invalid refresh token');
      const scopes = grant.scopes.length ? grant.scopes : (claims.scopes ?? []);
      if (scopes.length === 0) throw new AppError(40020, 'Invalid refresh token');
      oauth = {
        scopes,
        clientId: claims.client_id,
        refreshTTLSeconds: grant.refreshTTLSeconds,
      };
    }

    // 轮换与复用检测（S27）。旧 token（无 jti 的存量签发）直接跳过，渐进迁移。
    // 复用一条已轮换的 refresh token 是**被盗**的标准特征；但正常的并发刷新
    // （同一页面并行请求 / 多标签同时刷新）也会出现同一 token 同时到达，所以：
    //   - 首个请求原子占用 jti（INSERT ... ON CONFLICT DO NOTHING），签发新
    //     token 后把结果写进同一行的 result；
    //   - 宽限期（REFRESH_ROTATION_GRACE_SECONDS）内重复出示同一条 token 的
    //     请求直接返回同一份 result（幂等），不再吊销整个会话；
    //   - 超过宽限期再次使用，或遇到旧版本遗留的已用记录，仍按重放处理，
    //     把 root_token_id 写进吊销名单并审计。
    if (claims.jti) {
      const jti = claims.jti;
      const nowSec = Math.floor(Date.now() / 1000);
      const ttl = Math.max(60, (claims.exp ?? nowSec + 3600) - nowSec);
      const expiresAt = new Date((nowSec + ttl) * 1000).toISOString();
      // 滚动发布兼容：旧版本只写 KV 已用标记（没有 DB 行）。
      const legacyReuse = await sessionKv
        .get(`${UsedRefreshPrefix}${jti}`)
        .catch(() => null);

      const deletePendingClaim = async (): Promise<void> => {
        await this.ctx.sql`
          DELETE FROM used_refresh_tokens WHERE jti = ${jti} AND result IS NULL
        `.catch(() => undefined);
      };

      const rotate = async (): Promise<LoginResult['token']> => {
        let token: LoginResult['token'];
        try {
          token = await this.issueToken(user, rootTokenId, oauth);
          await this.ctx.sql`
            UPDATE used_refresh_tokens
               SET result = ${JSON.stringify(token)}::jsonb,
                   rotated_at = COALESCE(rotated_at, now())
             WHERE jti = ${jti} AND result IS NULL
          `;
        } catch (e) {
          // 没写回结果就让出占用，允许客户端重试；否则该 jti 永远只有占用
          // 没有结果，后续重试会被误判成重放。
          await deletePendingClaim();
          throw e;
        }
        await sessionKv
          .put(`${UsedRefreshPrefix}${jti}`, '1', { expirationTtl: ttl })
          .catch(() => undefined);
        return token;
      };

      type RotationRow = { result: unknown; rotated_at: unknown; age: number | string | null };
      const readRow = async (): Promise<RotationRow | null> => {
        const rows = (await this.ctx.sql`
          SELECT result, rotated_at, EXTRACT(EPOCH FROM now() - rotated_at)::float8 AS age
          FROM used_refresh_tokens
          WHERE jti = ${jti}
        `) as RotationRow[];
        return rows[0] ?? null;
      };

      let definiteReuse = false;
      for (let attempt = 0; attempt < 2; attempt++) {
        let claimed = false;
        try {
          // R2：跳过迁移的部署形态（SKIP_BOOTSTRAP / 手工建库 / 备库切换）
          // 在这里会缺表/缺列。建表 + 补列幂等且按 isolate 记忆，成功后零开销；
          // 真·DB 不可用仍走下面的 fail-closed。
          await ensureAuditTables(this.ctx.sql);
          const inserted = (await this.ctx.sql`
            INSERT INTO used_refresh_tokens (jti, expires_at, rotated_at)
            VALUES (${jti}, ${expiresAt}::timestamptz, now())
            ON CONFLICT (jti) DO NOTHING
            RETURNING jti
          `) as Array<{ jti: string }>;
          claimed = inserted.length > 0;
        } catch (e) {
          // 判定不可用不能放行：刷新 token 重放等于把它变成长期有效凭证。
          // 表缺失（兜底建表也失败）与 DB 不可用分开报，便于排查。
          const detail = isUndefinedTableError(e)
            ? 'replay table missing and runtime fallback failed'
            : 'replay table unavailable';
          throw new AppError(50005, `Could not validate refresh token replay state (${detail})`, e);
        }

        if (claimed) {
          if (legacyReuse) {
            // 旧版本（仅 KV 已用标记）已经轮换过的 token：不能当首次使用放行。
            await deletePendingClaim();
            definiteReuse = true;
            break;
          }
          return await rotate();
        }

        // 重复出示：等待并读取首次轮换写入的结果（并发的首个请求可能正在签发）。
        let row = await readRow();
        const deadline = Date.now() + REFRESH_ROTATION_WAIT_MS;
        while (row && row.result == null && row.rotated_at != null && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 100));
          row = await readRow();
        }
        if (!row) continue; // 占用行已被失败的持有者清理：重试一次占用
        if (row.result != null) {
          const parsed = parseStoredRefreshToken(row.result);
          const age = Number(row.age ?? Number.POSITIVE_INFINITY);
          if (
            parsed &&
            row.rotated_at != null &&
            Number.isFinite(age) &&
            age >= 0 &&
            age <= REFRESH_ROTATION_GRACE_SECONDS
          ) {
            return parsed;
          }
          definiteReuse = true;
          break;
        }
        if (row.rotated_at == null) {
          // 0026 时代留下的已用记录（无宽限期字段）：按重放处理。
          definiteReuse = true;
          break;
        }
        const age = Number(row.age ?? 0);
        if (!Number.isFinite(age) || age < 30) {
          // 另一个请求仍在轮换中（持有者尚未写回结果）：返回可重试错误，
          // 不能返回 40020 —— 前端会把它当作登录失效并自动登出。
          throw new AppError(50005, 'Refresh token rotation is still in progress, please retry');
        }
        definiteReuse = true;
        break;
      }

      if (definiteReuse) {
        await writeAuthState(this.ctx.env, [
          { key: `${RevokeTokenPrefix}${rootTokenId}`, value: '1', ttlSec: ttl },
        ]);
        logAudit(this.ctx, 'refresh_token_reuse_detected', uid, {
          root_token_id: rootTokenId,
        });
        throw new AppError(40020, 'Invalid refresh token');
      }
      // 两次占用都没拿到行（极少见的并发清理竞态）：不误杀会话，让客户端重试。
      throw new AppError(50005, 'Could not claim refresh token rotation, please retry');
    }

    return this.issueToken(user, claims.root_token_id, oauth);
  }

  /** 注销：把 root token 加入吊销名单。 */
  async logout(refreshToken: string): Promise<void> {
    const claims: Claims | null = await this.ctx.jwt.verify(refreshToken);
    if (!claims?.root_token_id) return;

    // TTL 覆盖 refresh token 的剩余有效期即可
    const now = Math.floor(Date.now() / 1000);
    const ttl = Math.max(60, (claims.exp ?? now + 3600) - now);
    await writeAuthState(this.ctx.env, [
      { key: `${RevokeTokenPrefix}${claims.root_token_id}`, value: '1', ttlSec: ttl },
    ]);
  }

  // -------------------------------------------------------------------------
  // 注册
  // -------------------------------------------------------------------------

  /** 邮件服务。 */
  get mail(): MailService {
    return new MailService(this.ctx);
  }

  /**
   * 注册邮箱策略校验（官方 Pro 功能，边缘版补齐）。
   *
   * - `disable_sub_address_email`：开启后拒绝含 `+` 的子地址邮箱，
   *   避免 `a@x.com` 与 `a+1@x.com` 被当成两个账号刷注册。
   * - `filter_email_provider`：0=不启用；1=白名单（仅允许列表内域名）；
   *   2=黑名单（拒绝列表内域名）。规则为逗号分隔的域名，忽略大小写。
   */
  private assertEmailPolicy(email: string): void {
    const s = this.ctx.settings;
    if (s.getBool('disable_sub_address_email', false)) {
      const local = email.split('@')[0] ?? '';
      if (local.includes('+')) {
        throw new AppError(CodeParamErr, 'Sub-address email is not allowed');
      }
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
    if (mode === 1 && !matched) {
      throw new AppError(CodeParamErr, 'Email provider is not allowed');
    }
    if (mode === 2 && matched) {
      throw new AppError(CodeParamErr, 'Email provider is not allowed');
    }
  }

  /**
   * 注册。对应上游 `service/user/register.go:33 Register`。
   *
   * 上游把「邮箱已存在」拆成两种情况（`inventory/user.go:367-374`）：
   *   - 已存在的账号**处于未激活状态** → `ErrInactiveUserExisted`，重发激活邮件，
   *     返回 `CodeEmailSent`（40033）。用户没收到第一封邮件时只能靠这条路自救，
   *     所以不能简单当成「邮箱已被占用」拒掉。
   *   - 其余 → `CodeEmailExisted`（40032）。
   */
  async register(email: string, password: string, language?: string): Promise<RegisterOutcome> {
    // 见 routes/user.ts：注册默认关闭，空库放行首个管理员自注册
    const regOpen =
      this.ctx.settings.registerEnabled || (await this.ctx.users.isEmpty().catch(() => false));
    if (!regOpen) {
      throw new AppError(40019, 'Registration is not enabled');
    }

    // 上游 `register.go:39` 把邮箱统一转小写后再落库
    const normalized = email.trim().toLowerCase();

    // 注册邮箱策略（官方 Pro 功能，边缘版补齐）：
    //   1) 禁用子地址邮箱：拒绝 `user+tag@example.com` 形态，防同一邮箱无限注册。
    //   2) 邮箱域过滤：按白名单 / 黑名单校验域名。
    this.assertEmailPolicy(normalized);

    const needActivation = this.ctx.settings.emailActive;

    // 「邮箱已占用」与「站点是否还没有用户」两条只读查询互不依赖 ——
    // 并行发出（注册新号时两条都会用到；撞已有邮箱时后者浪费一次，可接受）。
    const [existing, siteEmpty] = await Promise.all([
      this.ctx.users.byEmail(normalized),
      this.ctx.users.isEmpty(),
    ]);
    if (existing) {
      if (existing.status === 'inactive') {
        // 上游 0d0a54b1：重注册不只是重发邮件，还要把密码换成这次提交的。
        // 不换的话攻击者拿旧的激活邮件仍能激活账号，而实际密码是重注册时
        // 设的那个 —— 密码摘要是激活链接的「注册版本号」，必须跟着变。
        const newDigest = await digestPassword(password);
        const changed = await this.ctx.users.updateInactivePassword(
          existing.id,
          existing.email,
          existing.password ?? '',
          newDigest,
        );
        // CAS 失败说明凭证在并发中已变，不能拿旧邮件继续发（会误导用户）。
        if (!changed) {
          throw new AppError(CodeConflict, 'Registration has changed, please try again');
        }
        const renewed = { ...existing, password: newDigest };
        await this.sendActivationEmail(renewed);
        return { kind: 'resent', msg: 'User is not activated, activation email has been resent' };
      }
      throw new AppError(CodeEmailExisted, 'This email has already been used');
    }

    const digest = await digestPassword(password);

    // 第一个注册的用户进管理员组。原版靠 CLI seed 建管理员账号；边缘版的
    // 部署路径是「云端一键部署、不碰本机」，没有机会预设密码，所以采用
    // 「先到先得」。
    //
    // ⚠️ 不能直接 `groupId = siteEmpty ? 1 : default`：`isEmpty()` 与 `create()`
    // 之间没有原子性，两个并发注册都会看到「站点为空」，结果**产生两个管理员**
    // （越权面的直接来源）。改成：一律按默认组建号，然后用 site_state 的主键
    // 做栅栏原子抢占名额，抢到再提升。抢不到就永远是普通用户。
    // Admin 组 id = 1（seed 与上游 application/migrator 的约定一致）。
    const groupId = this.ctx.settings.defaultGroupId;

    const user = await this.ctx.users.create({
      email: normalized,
      nick: normalized.split('@')[0] ?? normalized,
      passwordDigest: digest,
      groupId,
      status: needActivation ? 'inactive' : 'active',
      language,
    });

    // 站点为空只是快路径：非空时连这条 INSERT 都不发。抢到名额才提升为管理员。
    let effectiveGroupId = groupId;
    if (siteEmpty) {
      let claimed = false;
      try {
        claimed = await this.ctx.users.claimFirstAdmin(normalized);
      } catch (e) {
        // 栅栏表没建出来 / DB 抖动时不能 fail-open：那等于空站点上任何
        // 注册都能拿管理员组，并发下还能出多个管理员。注册照常成功，
        // 只是不给管理员，等修好表后由管理员手工提升。
        console.error('claimFirstAdmin failed, registering as normal user', e);
        claimed = false;
      }
      if (claimed) {
        await this.ctx.users.updateGroup(user.id, 1);
        user.group_users = 1;
        effectiveGroupId = 1;
      }
    }

    // 根目录与组行互不依赖 —— 并行一次往返拿完。组行用于构造响应，也用于
    // 把新用户的完整数据预热进 KV：注册一完成，用户登录后的首批请求
    // （/user/me、容量、文件列表）就直接命中缓存，不必回源 users JOIN groups。
    const [, group] = await Promise.all([
      this.ctx.files.ensureRoot(user.id),
      this.ctx.groups.byId(effectiveGroupId),
    ]);

    // 新用户初始文件夹（官方 Pro「新用户初始文件」的文件夹部分）：注册后在
    // 根目录建一批默认文件夹。失败不阻断注册 —— 最坏情况是新用户少了默认文件夹。
    await this.seedInitialFolders(user.id);
    // 默认分享（官方 Pro「Default Shares」）：把站点配置的分享挂到新用户的
    // 「分享给我」，注册完就能看到站方推荐的资源。失败不阻断注册。
    await this.seedDefaultShares(user.id);
    // 默认分享快捷方式（官方 Pro「初始分享快捷方式」default_symbolics）：
    // 在用户根目录创建指向站点配置分享的符号链接条目。
    await this.seedDefaultSymbolics(user, group);

    logAudit(this.ctx, 'user_signup', user.id, { email: normalized });
    if (needActivation) {
      // 上游 `register.go:82-85`：发信失败时返回 `CodeNotSet` + 空 msg
      // （用户行已经落库了，所以再注册一次会走到上面的「重发」分支）
      await this.sendActivationEmail(user);
      return { kind: 'needActivation' };
    }
    if (group) await warmUserCache(this.ctx.env, { ...user, group });
    return { kind: 'ok', user: await this.buildUserResponse(user, true, group) };
  }

  /**
   * 新用户初始文件夹（官方 Pro「新用户初始文件」的文件夹部分）。
   *
   * 注册成功后，在用户根目录创建 `initial_files` 配置里的默认文件夹
   * （JSON 字符串数组，元素为文件夹名）。重名自动跳过；任一创建失败只记日志、
   * 不抛出，避免影响注册主流程。
   */
  /**
   * 给新用户铺「初始文件夹」（对标 Pro 的「新用户初始文件」）。
   *
   * 设置项是 JSON 字符串数组，元素为根目录下的文件夹名。一条
   * `INSERT ... SELECT unnest` 完成，不会为每个目录各打一次数据库。
   */
  private async seedInitialFolders(userId: number): Promise<void> {
    const names = this.ctx.settings.getJson<string[]>('initial_files', []);
    if (!Array.isArray(names) || names.length === 0) return;
    const cleaned: string[] = [];
    for (const raw of names) {
      const name = String(raw ?? '').trim();
      // 与前端新建文件夹同口径：不允许空名与路径分隔符
      if (!name || name.includes('/') || name.includes('\\')) continue;
      if (cleaned.includes(name)) continue;
      cleaned.push(name.slice(0, 255));
    }
    if (cleaned.length === 0) return;
    try {
      const root = await this.ctx.files.ensureRoot(userId);
      await this.ctx.files.createFoldersIfAbsent(root.id, userId, cleaned);
    } catch (e) {
      // 初始文件夹失败不该让注册整体失败（用户已经建好了）
      console.error('seedInitialFolders failed', e);
    }
  }

  /**
   * 给新用户挂「默认分享」（对标官方 Pro Default Shares）。
   *
   * 站点设置 `default_share_ids` 是一组分享 hashid。每个新用户注册后复制一份
   * 独立的 shares 行（`user_shares = 新用户`），这样原分享被删/改不影响已经
   * 注册的人，用户也能自己删掉不要的。
   *
   * 复制时强制清掉密码、过期时间与售价：默认分享是给所有新用户看的，
   * 带密码等于谁都打不开，带过期/收费也会立刻失效。
   */
  private async seedDefaultShares(userId: number): Promise<void> {
    const raw = this.ctx.settings.getJson<string[]>('default_share_ids', []);
    if (!Array.isArray(raw) || raw.length === 0) return;
    const ids: number[] = [];
    for (const h of raw) {
      const id = this.ctx.codec.decodeShareID(String(h ?? '').trim());
      if (id !== null && !ids.includes(id)) ids.push(id);
    }
    if (ids.length === 0) return;
    try {
      for (const id of ids) {
        const src = await this.ctx.shares.byId(id);
        // 源分享已删/已失效、或本来就是给某个具体用户的，跳过
        if (!src || !src.file_shares || src.user_shares) continue;
        await this.ctx.shares.create({
          fileId: src.file_shares,
          userId,
          password: null,
          expires: null,
          remainDownloads: null,
          score: 0,
          props: (src.props ?? {}) as Record<string, unknown>,
        });
      }
    } catch (e) {
      // 与初始文件夹同理：挂载失败不该让注册回滚
      console.error('seedDefaultShares failed', e);
    }
  }

  /**
   * 给新用户创建「默认分享快捷方式」（对标官方 Pro `default_symbolics`）。
   *
   * 站点设置 `default_symbolics` 是一组分享数字 ID（或 hashid）。在用户根目录
   * 为每个分享创建一个符号链接条目：`sys:shared_redirect` 指向分享 URI，
   * `sys:shared_owner` 记录分享属主 hashid —— 与官方前端「创建快捷方式」
   * 写入的元数据形状完全一致。重名/已存在跳过，失败不影响注册。
   */
  private async seedDefaultSymbolics(user: UserRow, group: GroupRow | null): Promise<void> {
    const raw = this.ctx.settings.getJson<unknown[]>('default_symbolics', []);
    if (!Array.isArray(raw) || raw.length === 0 || !group) return;
    const ids: number[] = [];
    for (const v of raw) {
      let id: number | null = null;
      if (typeof v === 'number') id = Number.isInteger(v) ? v : null;
      else if (typeof v === 'string') {
        const t = v.trim();
        if (/^\d+$/.test(t)) id = Number(t);
        else id = this.ctx.codec.decodeShareID(t);
      }
      if (id && id > 0 && !ids.includes(id)) ids.push(id);
    }
    if (ids.length === 0) return;
    try {
      const userCtx = this.ctx.withUser({ ...user, group } as UserWithGroup);
      const fsc = new FileSystemService(userCtx);
      const now = Date.now();
      for (const id of ids) {
        const share = await this.ctx.shares.byId(id);
        if (!share || !share.file_shares || !share.user_shares) continue;
        // 只给「所有用户都能直接打开」的分享建快捷方式：带密码 / 付费 / 已过期 /
        // 次数耗尽 / 属主停用的分享不种到别人根目录，否则元数据里的 hashid
        // 会把本来不可见的分享暴露出去（符号目录本身不可遍历，但存在性会泄漏）。
        if (share.password || share.score > 0) continue;
        if (share.expires && share.expires.getTime() <= now) continue;
        if (share.remain_downloads !== null && share.remain_downloads <= 0) continue;
        const file = await this.ctx.files.byId(share.file_shares);
        if (!file || !file.name || file.is_symbolic) continue;
        const owner = await this.ctx.users.byId(share.user_shares);
        if (!owner || owner.status !== 'active') continue;
        const uri = URI.my('/').child(file.name);
        try {
          await fsc.create(uri, file.type === FileType.Folder ? 'folder' : 'file', {
            metadata: {
              [MetadataSharedRedirect]: `cloudreve://${this.ctx.codec.encodeShareID(share.id)}@share`,
              [MetadataSharedOwner]: this.ctx.codec.encodeUserID(owner.id),
            },
            errOnConflict: true,
          });
        } catch {
          // 同名/已存在：跳过这一条
        }
      }
    } catch (e) {
      console.error('seedDefaultSymbolics failed', e);
    }
  }

  // -------------------------------------------------------------------------
  // 激活
  // -------------------------------------------------------------------------

  /**
   * 构造前端的激活地址。
   *
   * 上游分两步（`register.go:91-108`）：先对着**API 路径**签名，
   * 再把 id / sign 拼到前端路由 `/session/activate` 上。签名正文只有路径
   * （见 `pkg/auth/auth.go:212 getUrlSignContent`），所以前端页面地址和签名
   * 路径可以不同 —— 校验时仍是拿 API 请求的路径去比对。
   */
  async buildActivationUrl(user: UserRow): Promise<string> {
    const uid = this.ctx.codec.encodeUserID(user.id);
    // 不再签 API 路径 —— 签正文绑定 email + 密码摘要，重注册后旧链接自然失效。
    const expires = Math.floor(Date.now() / 1000) + ACTIVATION_TTL_SECONDS;
    const sign = await this.ctx.signer.sign(activationSignContent(user), expires);
    return this.frontendLink('/session/activate', { id: uid, sign });
  }

  /** 发送激活邮件。 */
  async sendActivationEmail(user: UserRow): Promise<void> {
    const url = await this.buildActivationUrl(user);
    try {
      await this.mail.sendActivationEmail(user, url);
    } catch (e) {
      // 上游把发信失败包成 CodeNotSet + 空 msg（`register.go:68 / 83`）
      throw new AppError(CodeNotSet, '', e);
    }
  }

  /**
   * 激活账号。对应上游 `service/user/register.go:124 ActivateUser`。
   *
   * 注意错误码与文案都是照抄的，包括上游那句拼错的 "User not fount" ——
   * 前端不解析它，但「逐字一致」是硬要求（见项目约定）。
   */
  async activate(userHashId: string, sign: string, _path: string): Promise<UserResponse> {
    const uid = this.ctx.codec.decodeUserID(userHashId);
    if (uid === null) throw new AppError(40021, 'User not fount');

    const inactiveUser = await this.ctx.users.byId(uid);
    if (!inactiveUser) throw new AppError(40021, 'User not fount');

    // 上游 0d0a54b1：签名正文用**库里的当前凭证**重建再校验，不再用请求路径。
    // 密码摘要是注册版本号；重注册改过密码后，旧邮件的签名对不上新摘要 -> 失效。
    try {
      await this.ctx.signer.check(activationSignContent(inactiveUser), sign);
    } catch (e) {
      throw new AppError(CodeInvalidSign, ACTIVATION_INVALID_MESSAGE, e);
    }

    if (inactiveUser.status !== 'inactive') {
      throw new AppError(CodeUserCannotActivate, 'This user cannot be activated');
    }

    // 条件激活：签名校验与 UPDATE 之间若有并发重注册改了密码，这里会失败，
    // 不能无条件把账号激活。返回 false 一律当链接失效。
    const activated = await this.ctx.users.activateIfCredentialMatches(
      uid,
      inactiveUser.email,
      inactiveUser.password ?? '',
    );
    if (!activated) throw new AppError(CodeInvalidSign, ACTIVATION_INVALID_MESSAGE);

    await this.ctx.files.ensureRoot(uid);
    logAudit(this.ctx, 'user_activated', uid);
    // withGroup：拿到组行就能预热缓存（激活是注册-激活流程的收尾，与
    // register 同一套预热），也不再让 buildUserResponse 重复查一次组。
    const activeUser = await this.ctx.users.byIdWithGroup(uid);
    if (activeUser) {
      await warmUserCache(this.ctx.env, activeUser);
      return this.buildUserResponse(activeUser, true, activeUser.group);
    }
    return this.buildUserResponse(inactiveUser, true);
  }

  // -------------------------------------------------------------------------
  // 密码重置
  // -------------------------------------------------------------------------

  /** 构造前端的重置地址（`/session/reset?id=&secret=`）。 */
  buildResetUrl(user: UserRow, secret: string): string {
    const uid = this.ctx.codec.encodeUserID(user.id);
    return this.frontendLink('/session/reset', { id: uid, secret });
  }

  /**
   * 发送密码重置邮件。对应上游 `service/user/login.go:82 UserResetEmailService.Reset`。
   *
   * 三种拒绝理由各自有独立的错误码，别合并成一句「用户不存在」：
   * 被封禁的账号来重置密码，前端要能区分出来。
   */
  async sendResetEmail(email: string): Promise<void> {
    const user = await this.ctx.users.byEmail(email.trim().toLowerCase());
    // Account-enumeration guard: an unknown email answers exactly like a known
    // one (the route returns ok either way) and simply sends nothing. Banned /
    // inactive keep their distinct codes - the frontend must tell those apart,
    // and they only reveal "this email is registered", which is already
    // implied by any successful password reset mail.
    if (!user) return;

    if (user.status === 'manual_banned' || user.status === 'sys_banned') {
      throw new AppError(CodeUserBaned, 'This user is banned');
    }
    if (user.status === 'inactive') {
      throw new AppError(CodeUserNotActivated, 'This user is not activated');
    }

    const secret = randomString(32);
    await kvFor(this.ctx.env, 'session').put(`${UserResetPrefix}${user.id}`, secret, {
      expirationTtl: RESET_TTL_SECONDS,
    });

    await this.mail.sendResetEmail(user, this.buildResetUrl(user, secret));
  }

  /**
   * 用令牌重置密码。对应上游 `service/user/login.go:41 UserResetService.Reset`。
   *
   * 判定顺序照抄上游：**先比令牌再看用户**。所以令牌不对时不管 id 是否存在，
   * 一律是「链接失效」—— 这样也顺带避免了用这个接口探测用户是否存在。
   */
  async resetPassword(userHashId: string, secret: string, newPassword: string): Promise<UserResponse> {
    const uid = this.ctx.codec.decodeUserID(userHashId);
    if (uid === null) throw new AppError(CodeTempLinkExpired, 'Link is expired');

    const stored = await kvFor(this.ctx.env, 'session').get(`${UserResetPrefix}${uid}`);
    if (!stored || !timingSafeEqual(stored, secret)) {
      throw new AppError(CodeTempLinkExpired, 'Link is expired');
    }

    // 一次性令牌：校验通过立刻销毁，重放无效
    await kvFor(this.ctx.env, 'session').delete(`${UserResetPrefix}${uid}`);

    // 对应上游 `GetActiveByID`：只有正常状态的账号能重置
    const user = await this.ctx.users.byId(uid);
    if (!user || user.status !== 'active') throw new AppError(40021, 'User not found');

    if (newPassword.length < 6 || newPassword.length > 128) {
      throw new AppError(CodeParamErr, 'Password must be between 6 and 128 characters');
    }
    await this.ctx.users.updatePassword(uid, await digestPassword(newPassword));
    logAudit(this.ctx, 'change_password', uid, { via: 'reset' });

    const updated = await this.ctx.users.byId(uid);
    return this.buildUserResponse(updated!, true);
  }

  /**
   * 手工生成一条重置链接。
   *
   * 上游没有这个入口 —— 它是边缘版的兜底：没配邮件服务（或 SMTP/Resend 挂了）
   * 时，管理员仍能把链接直接交给用户。用的是同一个 KV 键，所以和邮件那条路
   * 完全等价，不会出现「两套令牌互不认识」。
   */
  async createResetUrl(email: string): Promise<{ url: string; expiresIn: number }> {
    const user = await this.ctx.users.byEmail(email.trim().toLowerCase());
    if (!user) throw Err.userNotFound();
    const secret = randomString(32);
    await kvFor(this.ctx.env, 'session').put(`${UserResetPrefix}${user.id}`, secret, {
      expirationTtl: RESET_TTL_SECONDS,
    });
    return { url: this.buildResetUrl(user, secret), expiresIn: RESET_TTL_SECONDS };
  }

  /** 站点地址 + 前端路由 + 查询参数。站点地址没配时退化成相对路径。 */
  private frontendLink(path: string, query: Record<string, string>): string {
    const base = this.ctx.settings.siteUrl.replace(/\/+$/, '');
    const qs = new URLSearchParams(query).toString();
    return `${base}${path}?${qs}`;
  }

  // -------------------------------------------------------------------------
  // 个人资料
  // -------------------------------------------------------------------------

  async capacity(): Promise<{ total: number; used: number }> {
    const user = this.ctx.requireUser();
    const max = this.ctx.maxStorage;
    return {
      // 不限量时原版返回一个很大的数；这里沿用该约定
      total: max === null || max <= 0 ? Number.MAX_SAFE_INTEGER : max,
      used: Number(user.storage),
    };
  }

  /**
   * 敏感操作二次验证。
   *
   * 站点设置 `reauth_2fa` 打开时生效：开了两步验证的账号，改密码 / 删通行密钥
   * 这类操作必须带当前 TOTP 验证码。没开两步验证的账号不额外要求 —— 密码本身
   * 就是那第二因素，再要一次没意义。
   *
   * 默认关闭是因为官方前端这些表单没有验证码输入框，开了会让操作直接失败；
   * 客户端能带上 `two_fa_code` 时再打开。
   */
  async assertReauth(code: string | undefined): Promise<void> {
    if (!this.ctx.settings.getBool('reauth_2fa', false)) return;
    const user = this.ctx.requireUser();
    if (!user.two_factor_secret) return;
    if (!code || !(await validateTotp(code, user.two_factor_secret))) {
      throw new AppError(Code2FACodeErr, '2FA code required for this operation');
    }
  }

  async updateSettings(patch: {
    nick?: string;
    language?: string;
    preferred_theme?: string;
    version_retention?: boolean;
    version_retention_ext?: string[];
    version_retention_max?: number;
    current_password?: string;
    new_password?: string;
    disable_view_sync?: boolean;
    share_links_in_profile?: string;
    upload_policy_id?: number | string;
    two_fa_enabled?: boolean;
    two_fa_code?: string;
  }): Promise<UserResponse> {
    const user = this.ctx.requireUser();

    // 两步验证的开关走独立分支：开启要用「待确认密钥」验码，关闭要用「已存密钥」验码。
    // 对应上游 `service/user/setting.go:298-328`。
    if (patch.two_fa_enabled !== undefined) {
      const code = patch.two_fa_code ?? '';
      if (patch.two_fa_enabled) {
        // 开启 2FA 必须证明是账号本人（S34）：只凭现有会话就能拿到待确认密钥并
        // 用它生成验证码完成开启 —— 令牌被盗的一方可以绑一个自己知道密钥的 TOTP，
        // 随后把真属主锁在外面。验证码证明的是「发起者能解出这个密钥」，对刚由
        // GET /setting/2fa 拿到的密钥没有意义，所以这里要求当前密码。
        const pwCheck = await checkPassword(user.password, patch.current_password ?? '');
        if (!pwCheck.ok) throw new AppError(CodeIncorrectPassword, 'Incorrect password');
        if (pwCheck.upgradeToV4) {
          const version = await this.ctx.users.updatePassword(user.id, pwCheck.upgradeToV4);
          user.settings = { ...(user.settings ?? {}), session_version: version };
        }
        const pending = await kvFor(this.ctx.env, 'session').get(`2fa_init_${user.id}`);
        if (!pending) {
          throw new AppError(CodeInternalSetting, 'You have not initiated 2FA session');
        }
        if (!(await validateTotp(code, pending))) {
          throw new AppError(Code2FACodeErr, 'Incorrect 2FA code');
        }
        await this.ctx.users.setTwoFactorSecret(user.id, pending);
        await kvFor(this.ctx.env, 'session').delete(`2fa_init_${user.id}`);
        logAudit(this.ctx, 'enable_2fa', user.id);
      } else {
        if (!user.two_factor_secret || !(await validateTotp(code, user.two_factor_secret))) {
          throw new AppError(Code2FACodeErr, 'Incorrect 2FA code');
        }
        await this.ctx.users.setTwoFactorSecret(user.id, null);
        logAudit(this.ctx, 'disable_2fa', user.id);
      }
    }

    if (patch.new_password) {
      // 站点开了「敏感操作二次验证」时，改密码除了当前密码还要 TOTP 验证码：
      // 会话被偷 + 密码被偷（共用密码、浏览器存的密码）时还有一道坎。
      await this.assertReauth(patch.two_fa_code);
      if (patch.new_password.length < 6 || patch.new_password.length > 128) {
        throw new AppError(CodeParamErr, 'Password must be between 6 and 128 characters');
      }
      const pwCheck = await checkPassword(user.password, patch.current_password ?? '');
      if (!pwCheck.ok) throw new AppError(CodeIncorrectPassword, 'Incorrect password');
      if (pwCheck.upgradeToV4) {
        const version = await this.ctx.users.updatePassword(user.id, pwCheck.upgradeToV4);
        user.settings = { ...(user.settings ?? {}), session_version: version };
      }
      const digest = await digestPassword(patch.new_password);
      await this.ctx.users.updatePassword(user.id, digest);
      // 改密码后旧的重置链接立即失效（S36）：原实现只在「成功使用」时删令牌，
      // 攻击者先发的重置链接在剩余 1h 有效期内还能再改一次密码。
      await kvFor(this.ctx.env, 'session')
        .delete(`${UserResetPrefix}${user.id}`)
        .catch(() => undefined);
      logAudit(this.ctx, 'change_password', user.id);
    }

    if (patch.nick !== undefined) {
      await this.ctx.users.updateProfile(user.id, { nick: patch.nick });
      logAudit(this.ctx, 'change_nick', user.id, { nick: patch.nick });
    }

    // 只把改动的键合并进去，不整行覆盖 settings —— 后者会把并发写入的
    // quota_packs（容量包）/ credit（积分）/ group_pack（购买组）一起抹掉。
    const patch2: Record<string, unknown> = {};
    const deleteKeys: string[] = [];
    if (patch.language !== undefined) patch2.email_language = patch.language;
    if (patch.preferred_theme !== undefined) patch2.preferred_theme = patch.preferred_theme;
    if (patch.version_retention !== undefined) patch2.version_retention = patch.version_retention;
    if (patch.version_retention_ext !== undefined) patch2.version_retention_ext = patch.version_retention_ext;
    if (patch.version_retention_max !== undefined) patch2.version_retention_max = patch.version_retention_max;
    if (patch.disable_view_sync !== undefined) patch2.disable_view_sync = patch.disable_view_sync;
    if (patch.share_links_in_profile !== undefined) {
      patch2.share_links_in_profile = patch.share_links_in_profile;
    }
    // 上传策略偏好（自建多策略功能）：hashid 字符串（前端 PolicySwitcher）或
    // 数字均可；空串 = 清除偏好回落组默认（要真的删键，不是设 null）。
    // 非法 hashid 显式报 40001（不再静默吞掉），越权/不存在的策略由
    // assertPolicyAllowed 抛 40035。
    if (patch.upload_policy_id !== undefined) {
      const raw = patch.upload_policy_id;
      if (raw === null || raw === '') {
        deleteKeys.push('upload_policy_id');
      } else {
        const pid =
          typeof raw === 'number' && Number.isFinite(raw)
            ? raw
            : this.ctx.codec.decodePolicyID(String(raw));
        if (pid === null || !Number.isFinite(Number(pid))) {
          throw Err.param('Invalid upload_policy_id');
        }
        await this.ctx.assertPolicyAllowed(Number(pid));
        patch2.upload_policy_id = Number(pid);
      }
    }
    await this.ctx.users.patchSettings(user.id, patch2, deleteKeys);

    const updated = await this.ctx.users.byId(user.id);
    // 组行不受本次资料修改影响，直接复用请求里已解析的行，省一次查询
    return this.buildUserResponse(updated!, true, user.group);
  }

  /** 固定 / 取消固定侧栏文件。 */
  async pin(uri: string, name: string | undefined, pinned: boolean): Promise<void> {
    const user = this.ctx.requireUser();
    const list = [...((user.settings?.pined as { uri: string; name?: string }[] | undefined) ?? [])];

    if (pinned) {
      if (list.some((p) => p.uri === uri)) return;
      list.push({ uri, name });
    } else {
      // 只合并 pined 这一个键，不整行覆盖 settings
      await this.ctx.users.mergeSettings(user.id, {
        pined: list.filter((p) => p.uri !== uri),
      });
      return;
    }
    await this.ctx.users.mergeSettings(user.id, { pined: list });
  }

  /**
   * 头像地址。四种来源必须分开处理，混在一起会死循环：
   *   - `r2://...` 内置 R2 → 站内 `/user/avatar/:id`
   *   - `policy://<id>/<key>` 任意存储策略 → 站内 `/user/avatar/:id`
   *   - `https://...` 第三方登录带来的外链（QQ / OIDC）→ **原样返回**
   *   - 其它/空 → gravatar 默认图
   *
   * 原来的实现只要 `avatar` 非空就返回站内地址。而 `/user/avatar/:id` 只认
   * 本地引用，读不到又会回调本函数重新拼出同一个站内地址 —— 302 指向自己，
   * 浏览器跟到底也只能显示默认头像。QQ 登录写入的外链头像正好踩中这条。
   */
  async buildAvatarUrl(user: UserRow): Promise<string> {
    const avatar = user.avatar ?? '';
    if (avatar === AVATAR_GRAVATAR_REF) return this.buildGravatarUrl(user);
    if (isLocalAvatarRef(avatar)) {
      // siteURL 为空时 provider 会回落到本次请求的来源（见 SettingsProvider.requestOrigin）；
      // 极端情况下两者都拿不到，才退化成相对路径 —— 同源前端仍能用。
      const base = this.ctx.settings.siteUrl.replace(/\/+$/, '');
      // 带版本参数：头像接口的地址固定是 /user/avatar/:id，换头像后 URL 不变，
      // 浏览器/CND 会继续用旧图。版本取自 avatar 引用（新上传的 key 带时间戳），
      // 换一次就换一个 URL，缓存问题自然消失。
      return `${base}/api/v4/user/avatar/${this.ctx.codec.encodeUserID(user.id)}?v=${avatarVersion(avatar)}`;
    }
    if (!avatar) return this.defaultAvatarUrl(user);
    const hosts = this.ctx.settings.get('avatar_external_hosts', DEFAULT_AVATAR_HOSTS);
    // 第三方外链只认可信头像域名。数据库里的 avatar 可以被写库途径改成任意
    // 地址，直接原样回给前端等于给了一个「人人可见的任意 URL 跳板」（追踪像素、
    // 或者一个返回慢/坏响应的页面）。不在白名单的一律退默认图。
    if (isTrustedExternalAvatar(avatar, hosts)) {
      return avatar;
    }
    // 被白名单拦下来时留一条日志：否则表现形式只有「头像变成默认图」，
    // 管理员无从判断是存储坏了、外链挂了，还是白名单没放行这个域名。
    try {
      const host = new URL(avatar).hostname;
      warnAvatarOnce(
        `host:${host}`,
        `[avatar] external host "${host}" is not in avatar_external_hosts; falling back to the built-in avatar`,
      );
    } catch {
      /* 非法 URL：同样只回默认图 */
    }
    return this.defaultAvatarUrl(user);
  }

  /**
   * 默认头像地址。
   *
   * 默认走**本站内置的 SVG 默认头像**（`/user/avatar/:id` 直接画一个），
   * 只有管理员显式打开 `avatar_gravatar_enabled` 才回落到 gravatar：
   * gravatar 在中国大陆基本连不上，拿它当默认值等于「没传头像的用户全是破图」。
   */
  async defaultAvatarUrl(user: UserRow): Promise<string> {
    if (this.gravatarEnabled()) return this.buildGravatarUrl(user);
    const base = this.ctx.settings.siteUrl.replace(/\/+$/, '');
    return `${base}/api/v4/user/avatar/${this.ctx.codec.encodeUserID(user.id)}`;
  }

  /** 是否启用 gravatar 兜底（默认关，见 settings/defaults.ts）。 */
  gravatarEnabled(): boolean {
    if (!this.ctx.settings.getBool('avatar_gravatar_enabled', false)) return false;
    return !!this.ctx.settings.get('gravatar_server', 'https://www.gravatar.com/').trim();
  }

  /**
   * gravatar / cravatar 头像地址。
   *
   * 邮箱摘要默认用 **SHA-256**：gravatar 官方与国内镜像（cravatar.com）
   * 现在给出的头像地址都是 64 位十六进制的 sha256，用 md5 会查不到用户已经
   * 上传的那张图（服务端只会回 `d=mp` 的默认图）。想回到旧行为可以把
   * `avatar_gravatar_hash` 设成 `md5`。
   *
   * 摘要算的是「规范化后的邮箱」（去空白 + 小写），这是两家服务的共同要求；
   * 原来直接把邮箱拼进 URL，而 /user/info/:id 是公开接口 —— 匿名就能批量
   * 拿到全站（含管理员）邮箱。
   */
  async buildGravatarUrl(user: UserRow): Promise<string> {
    const server = this.ctx.settings.get('gravatar_server', 'https://www.gravatar.com/').replace(/\/+$/, '');
    const email = user.email.trim().toLowerCase();
    const algo = this.ctx.settings.get('avatar_gravatar_hash', 'sha256').trim().toLowerCase();
    const digest = algo === 'md5' ? md5(email) : await sha256Hex(email);
    // s= 让服务端直接按站点配置的头像尺寸出图（默认 200），少传几 KB。
    const size = this.ctx.settings.getInt('avatar_size_l', 200);
    const q = size > 0 ? `?d=mp&s=${size}` : '?d=mp';
    return `${server}/avatar/${digest}${q}`;
  }

  /**
   * 上传头像。
   *
   * 落盘位置**不写死 R2**：有可用存储策略（用户选的那条，否则组的第一条）就
   * 存进策略，没策略时才回落内置 R2。只绑了 COS/OBS/S3 的部署原来根本传不了
   * 头像（直接 400xx），这条是用户明确提的。
   */
  async uploadAvatar(body: ArrayBuffer, contentType: string): Promise<string> {
    const user = this.ctx.requireUser();
    const maxSize = this.ctx.settings.getInt('avatar_size', 4194304);
    if (body.byteLength > maxSize) {
      throw new AppError(40049, `Avatar size exceeds ${maxSize} bytes`);
    }
    const normalizedType = avatarContentType(contentType);
    if (!normalizedType) {
      throw new AppError(40049, 'Avatar must be a JPEG, PNG, WebP or GIF image');
    }

    // 版本化 key：老实现固定写 `avatar/<id>` 且响应带 `max-age=86400`，
    // 换头像后浏览器/CDN 还会拿旧图好几天，用户看到的就是「上传了但还是默认头像」。
    // key 带时间戳之后 URL 变了，长缓存不再是问题，旧对象顺手删掉。
    const ext = avatarExtension(normalizedType);
    const key = `avatar/${user.id}/${Date.now()}${ext}`;

    let policy: StoragePolicyRow | null = null;
    try {
      const preferred = await this.ctx.preferredPolicy(user);
      // 偏好来自组策略缓存（300s）或用户 settings 里的 upload_policy_id，
      // 两者都可能比「当前组实际可用的策略集」旧。写头像前按当前集合再校验
      // 一次，避免把对象丢进用户已经无权使用的策略里（那种对象之后谁都取不到）。
      policy = await this.ctx.assertPolicyAllowed(preferred.id);
    } catch {
      // 没有可用策略：退回内置 R2（如果绑了）
      policy = null;
    }

    let ref: string;
    if (policy) {
      const driver = this.ctx.driverFor(policy);
      await driver.put(
        {
          savePath: key,
          fileName: key.slice(key.lastIndexOf('/') + 1),
          size: body.byteLength,
          mimeType: normalizedType,
          overwrite: false,
        },
        new Response(body).body!,
        body.byteLength,
      );
      ref = `${AVATAR_POLICY_PREFIX}${policy.id}/${key}`;
    } else if (this.ctx.env.R2) {
      await this.ctx.env.R2.put(key, body, { httpMetadata: { contentType: normalizedType } });
      ref = `${AVATAR_R2_PREFIX}${key}`;
    } else {
      // 只配了数据库、既没绑 R2 也没有任何可用策略的新站：注册、登录都正常，
      // 只有传头像挂 —— 不写清「该配什么」，用户只会认为头像功能坏了。
      throw new AppError(
        CodeFeatureNotEnabled,
        'Cannot store the avatar: this deployment has no storage policy available and R2 is not bound. ' +
          'Create a storage policy in the admin panel (or bind an R2 bucket) first',
      );
    }

    const previous = user.avatar;
    await this.ctx.users.updateProfile(user.id, { avatar: ref });
    if (previous && previous !== ref) {
      await this.deleteAvatarObject(previous, user.id).catch(() => undefined);
    }
    logAudit(this.ctx, 'change_avatar', user.id);
    // 把新地址直接回给前端：不返回的话前端只能等下一次 /user/me，中间那几秒
    // 看到的还是旧图（旧地址的缓存还没过期）。
    return await this.buildAvatarUrl({ ...user, avatar: ref });
  }

  /**
   * 「使用 Gravatar」。
   *
   * 官方前端这个按钮发的是空 body 的 PUT（不是清空头像），上游语义是
   * 「删掉自传头像、改用 gravatar 服务」。这里记一个显式标记，这样：
   *   - 用户点了就真的走 gravatar，不受站点全局兜底开关影响；
   *   - 没点过的用户仍然用内置首字母头像（大陆连不上 gravatar）。
   */
  async setGravatar(): Promise<string> {
    const user = this.ctx.requireUser();
    const previous = user.avatar;
    await this.ctx.users.updateProfile(user.id, { avatar: AVATAR_GRAVATAR_REF });
    if (previous && previous !== AVATAR_GRAVATAR_REF) {
      await this.deleteAvatarObject(previous, user.id).catch(() => undefined);
    }
    logAudit(this.ctx, 'change_avatar', user.id, { gravatar: true });
    return await this.buildGravatarUrl(user);
  }

  /** 删除一份本地头像对象（换头像后清旧的；外链头像不动）。 */
  private async deleteAvatarObject(ref: string, uid: number): Promise<void> {
    if (ref.startsWith(AVATAR_R2_PREFIX)) {
      const key = ref.slice(AVATAR_R2_PREFIX.length);
      // 只删当前用户头像目录下的键：脏数据里的 `../` 或别人的键绝不能删。
      if (!isAvatarKeyForUser(key, uid)) return;
      if (this.ctx.env.R2) await this.ctx.env.R2.delete(key);
      return;
    }
    if (!ref.startsWith(AVATAR_POLICY_PREFIX)) return;
    const parsed = parseAvatarRef(ref);
    if (!parsed || !isAvatarKeyForUser(parsed.key, uid)) return;
    const policy = await this.ctx.policies.byId(parsed.policyId).catch(() => null);
    if (!policy) return;
    await this.ctx.driverFor(policy).delete([parsed.key]);
  }

  /**
   * 读头像。三种结果：
   *   - `stream`   本地引用（R2 / 存储策略）读到了对象；
   *   - `redirect` 可信外链（第三方登录写入的 https 头像）→ 让浏览器直接去取；
   *   - `null`     没有头像 / 引用不可读 / 外链不在白名单，由路由画内置默认头像。
   *
   * **外链一定要走 redirect**：官方前端的 `UserAvatar` 永远请求
   * `/user/avatar/:id`，根本不看 `user.avatar` 字段。以前这里对外链一律返回
   * null，于是 QQ / OIDC 用户的头像被 302 到 gravatar —— 大陆地区直接破图，
   * 表现就是「很多头像加载不出来」。
   */
  async getAvatar(userHashId: string): Promise<AvatarResource | null> {
    const uid = this.ctx.codec.decodeUserID(userHashId);
    if (uid === null) return null;
    const user = await this.ctx.users.byId(uid);
    if (!user?.avatar) return null;

    // 用户主动选了 Gravatar：直接转过去（这个选择优先于全局开关）。
    if (user.avatar === AVATAR_GRAVATAR_REF) {
      return { kind: 'redirect', url: await this.buildGravatarUrl(user) };
    }

    // 「头像上传成功、之后读不出来」是最难自己诊断的一类故障（用户只看到
    // 默认图）。所有「引用在、对象取不到」的分支都留一条去重的 warn，带上
    // 具体原因和引用，至少让管理员能从日志里看出是绑定的 R2 解绑了、策略被
    // 删了，还是对象被清理了。
    const unreadable = (reason: string): null => {
      warnAvatarOnce(`get:${reason}:${user.avatar}`, `[avatar] can't read ${user.avatar} for user ${uid}: ${reason}`);
      return null;
    };

    // 本地引用（r2:// / policy://）：两种后端共用一个 key 语义，见 readAvatarPrimary。
    const parsed = user.avatar.startsWith(AVATAR_POLICY_PREFIX) ? parseAvatarRef(user.avatar) : null;
    const localKey = user.avatar.startsWith(AVATAR_R2_PREFIX)
      ? user.avatar.slice(AVATAR_R2_PREFIX.length)
      : parsed?.key ?? null;

    if (localKey !== null) {
      // key 必须落在**该用户自己的头像目录**下：avatar 字段可被写库途径改动，
      // 只按前缀取对象等于「拿到同策略上任意对象的读权限」。同时也挡住 `..` / 空段。
      if (!isAvatarKeyForUser(localKey, uid)) return unreadable('reference points outside the user avatar prefix');

      const primary = await this.readAvatarPrimary(user.avatar, localKey, uid, unreadable);
      if (primary) return { kind: 'stream', ...primary };

      // 主路径读不到 —— 最常见的是「策略被删了重建（id 变了）」或「对象实际在
      // 另一个后端上」。用同一个 key 把 R2 与其余策略扫一遍，能救回来的就顺手
      // 把 users.avatar 改成可读的那个引用（自愈，下一次不用再扫）。
      // 60 秒内同一个引用只扫一次：彻底读不到时不能每张头像都打一遍所有策略。
      const missKey = `${uid}:${user.avatar}`;
      if ((avatarMissUntil.get(missKey) ?? 0) > Date.now()) return null;
      const recovered = await this.readAvatarKeyEverywhere(localKey, parsed?.policyId);
      if (!recovered) {
        if (avatarMissUntil.size < 500) avatarMissUntil.set(missKey, Date.now() + 60_000);
        return null;
      }
      warnAvatarOnce(
        `recovered:${missKey}`,
        `[avatar] recovered user ${uid} avatar from ${recovered.source} (was ${user.avatar})`,
      );
      // 找到对象之后**尽量搬一次**：把字节复制到用户当前的首选策略（换了
      // 默认存储——比如 R2 → OneDrive——之后，老头像应该跟着搬过去，而不是
      // 永远挂着旧后端）。复制失败就退而求其次，把引用指向能读的那个后端。
      const maxSize = this.ctx.settings.getInt('avatar_size', 4 * 1024 * 1024);
      const bytes = await readStreamCapped(recovered.body, maxSize).catch(() => null);
      if (!bytes) {
        // 超出头像上限（或读流失败）：没法搬，但至少把引用改成能读的那个。
        await this.ctx.users.updateProfile(uid, { avatar: recovered.ref }).catch(() => undefined);
        return null;
      }
      const moved = await this.copyAvatarToPreferred(user, bytes, recovered.contentType, recovered.source).catch(
        () => null,
      );
      const finalRef = moved ?? recovered.ref;
      await this.ctx.users.updateProfile(uid, { avatar: finalRef }).catch(() => undefined);
      if (moved) {
        warnAvatarOnce(`moved:${missKey}`, `[avatar] moved user ${uid} avatar to ${moved} (was ${user.avatar})`);
      }
      return {
        kind: 'stream',
        body: new Response(bytes).body!,
        contentType: recovered.contentType,
        source: moved ? 'moved' : recovered.source,
      };
    }

    // 老数据里 avatar 可能是**本站自己的绝对地址**（官方版把上传结果存成文件
    // URL，而不是内部引用）。同源地址不构成「任意 URL 跳板」，直接转过去，
    // 别让它掉成默认图。排除本接口自身，避免 302 指自己。
    const sameOrigin = parseSameOriginUrl(user.avatar, this.ctx.settings.siteUrl);
    if (sameOrigin && !sameOrigin.pathname.startsWith('/api/v4/user/avatar/')) {
      return { kind: 'redirect', url: user.avatar };
    }

    // 外链头像（QQ / 第三方登录写入的 https 地址）：白名单内的直接让浏览器去取。
    // 不在白名单的一律当作默认头像（不回 302）—— 否则这个接口就成了任意 URL 跳板。
    if (isTrustedExternalAvatar(user.avatar, this.ctx.settings.get('avatar_external_hosts', DEFAULT_AVATAR_HOSTS))) {
      return { kind: 'redirect', url: user.avatar };
    }
    try {
      const host = new URL(user.avatar).hostname;
      // 同源地址（比如指向本接口自己的老数据）不算「外链被白名单拦下」，
      // 别用这条 warn 误导管理员去改 avatar_external_hosts。
      if (!sameOrigin) {
        warnAvatarOnce(
          `get:host:${host}`,
          `[avatar] external host "${host}" is not in avatar_external_hosts; serving the built-in avatar for user ${uid}`,
        );
      }
    } catch {
      /* 非法 URL：同样走内置默认头像 */
    }
    return null;
  }

  /** 按引用里声明的后端读一次（不做任何兜底）。失败原因写日志。 */
  private async readAvatarPrimary(
    ref: string,
    key: string,
    uid: number,
    unreadable: (reason: string) => null,
  ): Promise<{ body: ReadableStream; contentType: string; source: string } | null> {
    if (ref.startsWith(AVATAR_R2_PREFIX)) {
      if (!this.ctx.env.R2) return unreadable('R2 is no longer bound to this deployment');
      const obj = await this.ctx.env.R2.get(key).catch(() => null);
      if (!obj) return unreadable('object missing from R2');
      return { body: obj.body, contentType: imageContentType(obj.httpMetadata?.contentType), source: 'r2' };
    }
    const parsed = parseAvatarRef(ref);
    if (!parsed) return unreadable('malformed policy reference');
    const policy = await this.ctx.policies.byId(parsed.policyId).catch(() => null);
    if (!policy) return unreadable(`storage policy ${parsed.policyId} no longer exists`);
    // driverFor 自己也可能抛（策略类型不支持 / 从节点配置缺失）。它是在
    // `.get()` 之前求值的，只给 get 挂 catch 挡不住 —— 一旦抛出去就是 500，
    // 浏览器那边只看到一张加载失败的头像。
    try {
      const obj = await this.ctx.driverFor(policy).get(key, null);
      if (!obj) return unreadable('object missing from the storage policy');
      return { body: obj.body, contentType: imageContentType(obj.contentType), source: `policy:${policy.id}` };
    } catch (e) {
      return unreadable(`storage driver failed: ${describeError(e)}`);
    }
  }

  /**
   * 兜底：用同一个 key 依次尝试 R2 与其它存储策略。
   *
   * 覆盖两类真实事故：策略被删了重建（`policy://<id>` 里的 id 变了，对象还在
   * 同一个桶里）、以及对象本来就在另一个后端上。返回 `ref` 供调用方自愈。
   */
  private async readAvatarKeyEverywhere(
    key: string,
    skipPolicyId?: number,
  ): Promise<{ body: ReadableStream; contentType: string; source: string; ref: string } | null> {
    if (this.ctx.env.R2) {
      const obj = await this.ctx.env.R2.get(key).catch(() => null);
      if (obj) {
        return {
          body: obj.body,
          contentType: imageContentType(obj.httpMetadata?.contentType),
          source: 'r2',
          ref: `${AVATAR_R2_PREFIX}${key}`,
        };
      }
    }
    const policies = await this.ctx.policies.list().catch(() => []);
    // 上限 12 条：头像读取不能变成一次全站扫描（策略多的部署交给管理员排查）。
    for (const policy of policies.slice(0, 12)) {
      if (policy.id === skipPolicyId) continue;
      const obj = await this.ctx.driverFor(policy)
        .get(key, null)
        .catch(() => null);
      if (obj) {
        return {
          body: obj.body,
          contentType: imageContentType(obj.contentType),
          source: `policy:${policy.id}`,
          ref: `${AVATAR_POLICY_PREFIX}${policy.id}/${key}`,
        };
      }
    }
    return null;
  }

  /**
   * 把已读出的头像字节复制到用户**当前的首选策略**，返回新引用。
   *
   * 场景：站点默认存储从 R2 换成 OneDrive 之后，老头像的对象还在 R2 上。
   * 只把引用指回 R2 能看，但用户下次清理 R2 就又没了 —— 所以这里顺手搬一份
   * 到现在的首选策略上。搬失败返回 null，调用方退化为「引用指向源后端」。
   */
  private async copyAvatarToPreferred(
    user: UserRow,
    bytes: Blob,
    contentType: string,
    sourceLabel: string,
  ): Promise<string | null> {
    // 历史对象可能还是 svg（现在已不允许上传）。搬过去只会在新后端留一份
    // 「jpeg 元数据 + svg 内容」的对象：元数据和内容对不上，读回来仍会被当
    // svg 渲染。这种对象不搬，让调用方继续引用源后端（读路径照样降级）。
    const normalizedType = avatarContentType(contentType);
    if (!normalizedType) return null;
    let target: StoragePolicyRow | null = null;
    try {
      target = await this.ctx.preferredPolicy(user);
    } catch {
      // 组没绑策略（前端上传器也会提示 "Currently no policy selected"）：
      // 退到站点默认策略。换默认存储之后最常见的状态就是这里为空。
      target = await this.ctx.policies.defaultPolicy().catch(() => null);
    }
    if (!target) return null;
    // 源就是目标策略：不用复制，保持原引用即可。
    if (sourceLabel === `policy:${target.id}`) return null;
    const ext = avatarExtension(normalizedType);
    const key = `avatar/${user.id}/${Date.now()}${ext}`;
    try {
      await this.ctx.driverFor(target).put(
        {
          savePath: key,
          fileName: key.slice(key.lastIndexOf('/') + 1),
          size: bytes.size,
          mimeType: normalizedType,
          overwrite: false,
        },
        new Response(bytes).body!,
        bytes.size,
      );
    } catch (e) {
      warnAvatarOnce(
        `migrate:${user.id}:${target.id}`,
        `[avatar] copy avatar of user ${user.id} to policy ${target.id} failed: ${describeError(e)}`,
      );
      return null;
    }
    return `${AVATAR_POLICY_PREFIX}${target.id}/${key}`;
  }
  // -------------------------------------------------------------------------
  // 管理：用户列表
  // -------------------------------------------------------------------------

  async listUsers(params: {
    page: number;
    pageSize: number;
    orderBy?: string;
    orderDirection?: string;
    keyword?: string;
    groupId?: string;
    status?: string;
  }): Promise<{ users: UserResponse[]; pagination: { page: number; page_size: number; total_items: number } }> {
    this.ctx.requireAdmin();

    let groupId: number | undefined;
    if (params.groupId) {
      const decoded = this.ctx.codec.decodeGroupID(params.groupId);
      groupId = decoded ?? undefined;
    }

    const { users, total } = await this.ctx.users.list({
      page: params.page,
      pageSize: params.pageSize,
      orderBy: params.orderBy,
      orderDirection: params.orderDirection,
      keyword: params.keyword,
      groupId,
      status: params.status,
    });

    const out: UserResponse[] = [];
    for (const u of users) {
      out.push(await this.buildUserResponse(u, true));
    }

    return {
      users: out,
      pagination: { page: params.page, page_size: params.pageSize, total_items: total },
    };
  }

  async adminUpdateUser(
    userHashId: string,
    patch: { groupId?: string; status?: string; nick?: string; email?: string },
  ): Promise<void> {
    this.ctx.requireAdmin();
    const uid = this.ctx.codec.decodeUserID(userHashId);
    if (uid === null) throw Err.userNotFound();
    const user = await this.ctx.users.byId(uid);
    if (!user) throw Err.userNotFound();

    if (patch.groupId) {
      const gid = this.ctx.codec.decodeGroupID(patch.groupId);
      if (gid === null) throw new AppError(40039, 'Group not found');
      const group = await this.ctx.groups.byId(gid);
      if (!group) throw new AppError(40039, 'Group not found');
      await this.ctx.users.updateGroup(uid, gid);
    }
    if (patch.status) {
      if (!['active', 'inactive', 'manual_banned', 'sys_banned'].includes(patch.status)) {
        throw Err.param('Invalid status');
      }
      await this.ctx.users.updateStatus(uid, patch.status);
    }
    if (patch.nick !== undefined) {
      await this.ctx.users.updateProfile(uid, { nick: patch.nick });
    }
    if (patch.email !== undefined) {
      // 上游 UpsertUserService.validateEmail（#3563 修复）：管理员改邮箱必须
      // 过格式校验，否则存进去一个登录不了的黑户。规则与注册一致：要求
      // 域名带点（admin@test / user@localhost 这类都会被拒）。
      const normalized = patch.email.trim().toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(normalized)) {
        throw Err.param('Email format error');
      }
      const existing = await this.ctx.users.byEmail(normalized);
      if (existing && existing.id !== uid) {
        throw new AppError(CodeEmailExisted, 'This email has already been used');
      }
      if (existing?.id !== uid) {
        await this.ctx.users.updateEmail(uid, normalized);
      }
    }
    logAudit(this.ctx, 'user_changed', uid, { by: 'admin', fields: Object.keys(patch) });
  }

  async resetUserPassword(userHashId: string, newPassword: string): Promise<void> {
    this.ctx.requireAdmin();
    const uid = this.ctx.codec.decodeUserID(userHashId);
    if (uid === null) throw Err.userNotFound();
    const digest = await digestPassword(newPassword);
    await this.ctx.users.updatePassword(uid, digest);
    // 管理员重置密码同样让未用的重置链接失效（S36）。
    await kvFor(this.ctx.env, 'session').delete(`${UserResetPrefix}${uid}`).catch(() => undefined);
  }

  async deleteUser(userHashId: string): Promise<void> {
    this.ctx.requireAdmin();
    const uid = this.ctx.codec.decodeUserID(userHashId);
    if (uid === null) throw Err.userNotFound();
    // 原版把 id=1 视为初始用户，禁止操作
    if (uid === 1) throw new AppError(40043, 'Cannot perform this action on the default user');
    await this.ctx.users.updateStatus(uid, 'sys_banned');
  }

  /** 站内用户搜索（分享页展示所有者等场景）。 */
  async search(keyword: string, limit = 20): Promise<UserResponse[]> {
    const { users } = await this.ctx.users.list({ page: 0, pageSize: limit, keyword });
    // 已登录查看者才可能看到 email，且要站点开关 `expose_user_email` 打开
    const exposeEmail = this.ctx.settings.getBool('expose_user_email', true);
    const out: UserResponse[] = [];
    for (const u of users) out.push(await this.buildUserResponse(u, false, undefined, { exposeEmail }));
    return out;
  }

  /** 判断是否管理员（供路由与前端菜单使用）。 */
  isAdmin(user: UserWithGroup): boolean {
    const perms = user.group.permissions instanceof Uint8Array
      ? new BooleanSet(user.group.permissions)
      : BooleanSet.fromBase64(user.group.permissions as unknown as string);
    return perms.enabled(GroupPermission.IsAdmin);
  }
}

export { CodeNotFullySuccess };
