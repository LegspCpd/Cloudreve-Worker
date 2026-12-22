/**
 * 用户路由。对应 Cloudreve v4 `routers/router.go` 的 user 分组。
 *
 *   POST   /api/v4/user                  注册
 *   GET    /api/v4/user/me               当前用户
 *   GET    /api/v4/user/info/:id         指定用户（脱敏）
 *   GET    /api/v4/user/capacity         容量
 *   GET    /api/v4/user/avatar/:id       头像
 *   GET    /api/v4/user/setting          用户设置
 *   GET    /api/v4/user/setting/policies 当前用户组可挂载的存储策略（桌面端用）
 *   PATCH  /api/v4/user/setting          修改设置
 *   GET    /api/v4/user/setting/2fa      初始化两步验证
 *   PUT    /api/v4/user/setting/avatar   上传头像
 *   GET    /api/v4/user/search           搜索用户
 *   GET    /api/v4/user/shares/:id       某用户的公开分享
 *   POST   /api/v4/user/reset            发送密码重置邮件
 *   PATCH  /api/v4/user/reset/:id        用令牌重置密码
 *   GET    /api/v4/user/activate/:id     邮件激活（需路径签名）
 *
 * WebDAV 账号管理已迁至 `routes/devices.ts`（上游 devices 是独立分组）。
 */
import { Hono } from 'hono';
import type { AppBindings } from '../middleware/app';
import { ctxOf } from '../middleware/app';
import { fail, ok } from '../lib/response';
import { UserService } from '../services/user';
import { PasskeyService } from '../services/passkey';
import { OAuthService } from '../services/oauth';
import { ShareService } from '../services/share';
import { FileSystemService } from '../services/fs';
import { AppError, CodeEmailSent, CodeNotFullySuccess, CodeRateLimited, Err } from '../lib/errors';
import { RATE_LIMITS, clientIp, clientIpTrusted, hitRateLimit } from '../lib/rateLimit';
import { readBytesLimited, readJsonLimited } from '../lib/bodyLimit';
import { avatarInitial, defaultAvatarSvg } from '../lib/defaultAvatar';
import { avatarContentType } from '../lib/avatarType';

// 注册/找回密码这些匿名端点的限速排在读 body 之后，必须先在受限字节上解析；
// 头像单独设上限，避免把 100MB 请求体读进 128MB 的 isolate。
const USER_BODY_LIMIT = 64 * 1024;
const AVATAR_BODY_LIMIT = 1024 * 1024;
import { verifyCaptcha } from './site';

export const userRoutes = new Hono<AppBindings>();

/** 注册 */
userRoutes.post('/', async (c) => {
  const ctx = ctxOf(c);
  const body = (await readJsonLimited(c.req.raw, USER_BODY_LIMIT)) as {
    email?: string;
    password?: string;
    language?: string;
    captcha?: string;
    ticket?: string;
  };

  // 注册默认关闭（fail-closed）：仅在「显式开启」或「站点尚未初始化（首个管理员自注册）」时放行。
  // 这样 CF/EO/ESA 三套独立库，只要库里已有用户，未单独配置的部署也不会敞开注册。
  const regOpen =
    ctx.settings.registerEnabled || (await ctx.users.isEmpty().catch(() => false));
  if (!regOpen) {
    return fail(c, new AppError(40019, 'Registration is not enabled'));
  }
  if (!body.email || !body.password) {
    return fail(c, Err.param('Email and password are required'));
  }
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(body.email)) {
    return fail(c, Err.param('Invalid email address'));
  }
  if (body.password.length < 6 || body.password.length > 128) {
    return fail(c, Err.param('Password length must be between 6 and 128'));
  }
  if (ctx.settings.regCaptcha) {
    const passed = await verifyCaptcha(ctx, body.ticket, body.captcha);
    if (!passed) {
      return fail(c, new AppError(40026, 'CAPTCHA verification failed'));
    }
  }

  // 批量注册防护（注册一成功还能顺手抢「首个管理员」名额，必须拦住刷号）
  const regGate = await hitRateLimit(c.env, { ...RATE_LIMITS.registerByIp, id: clientIp(c, c.env), ipTrusted: clientIpTrusted(c, c.env) });
  if (!regGate.ok) {
    c.header('Retry-After', String(regGate.retryAfter));
    return fail(c, new AppError(CodeRateLimited, `Too many sign-ups, retry in ${regGate.retryAfter}s`));
  }

  try {
    const result = await new UserService(ctx).register(body.email, body.password, body.language);
    const { okWithCode } = await import('../lib/response');
    switch (result.kind) {
      case 'needActivation':
        // 需要邮件激活 → 203（原版 CodeNotFullySuccess）
        return okWithCode(c, CodeNotFullySuccess);
      case 'resent':
        // 邮箱已存在但未激活，激活邮件已重发 → 40033（原版 CodeEmailSent）
        return fail(c, new AppError(CodeEmailSent, result.msg));
      default:
        return ok(c, result.user);
    }
  } catch (e) {
    return fail(c, e);
  }
});

/** 当前用户 */
userRoutes.get('/me', async (c) => {
  const ctx = ctxOf(c);
  if (!ctx.user) return fail(c, Err.loginRequired());
  // ctx.user 由中间件经 byIdWithGroup/缓存解析而来，组行已在手 —— 直接传入，
  // 不再让 buildUserResponse 重复查一次 groups（/me 是首屏必调的热端点）。
  return ok(c, await new UserService(ctx).buildUserResponse(ctx.user, true, ctx.user.group));
});

/** 指定用户（脱敏） */
userRoutes.get('/info/:id', async (c) => {
  const ctx = ctxOf(c);
  const uid = ctx.codec.decodeUserID(c.req.param('id'));
  if (uid === null) return fail(c, Err.userNotFound());
  const user = await ctx.users.byId(uid);
  if (!user) return fail(c, Err.userNotFound());

  const self = ctx.user?.id === uid;
  const service = new UserService(ctx);
  const res = await service.buildUserResponse(user, self);
  if (!self) res.avatar = await service.buildAvatarUrl(user);
  return ok(c, res);
});

/** 容量 */
userRoutes.get('/capacity', async (c) => {
  const ctx = ctxOf(c);
  if (!ctx.user) return fail(c, Err.loginRequired());
  const capacity = await new UserService(ctx).capacity();
  return ok(c, {
      total: capacity.total,
      used: capacity.used,
    });
});

/** 头像 */
/**
 * 头像响应统一带的安全头。
 *
 * `nosniff`：别让浏览器把响应嗅探成别的类型（历史上头像可能是任意 `image/*`）。
 * `CSP: sandbox`：万一响应是 svg（内置默认头像就是），直接导航打开时脚本也
 * 拿不到本站上下文。302 分支上的 CSP 不会作用于跳转目标（真正兜住 svg 的是
 * 文件端点的 `safeContentType`），放在这里只是让四个分支的头一致。
 */
const AVATAR_SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "sandbox; default-src 'none'",
} as const;

userRoutes.get('/avatar/:id', async (c) => {
  const ctx = ctxOf(c);
  const avatar = await new UserService(ctx).getAvatar(c.req.param('id'));

  // 缓存策略分两档：
  //   - URL 带版本参数（服务端下发的 `?v=`，或官方前端换头像后追加的
  //     `?nocache=1&key=<代数>`）→ 地址本身随头像变化，可以放心长缓存；
  //   - 没有版本参数（官方前端 `UserAvatar` 就是直接请求 `/user/avatar/:id`）→
  //     地址在换头像后不变，长缓存会让用户看到旧图，收到 60 秒。
  // 用 public 而不是 private：这个接口匿名可访问（头像本来就是公开的），
  // 允许 CDN 缓存能省掉「每张头像一次数据库往返」。
  const params = new URL(c.req.url).searchParams;
  const cacheControl = params.has('v') || params.has('key') || params.has('nocache')
    ? 'public, max-age=86400'
    : 'public, max-age=60';

  if (avatar?.kind === 'redirect') {
    // 第三方登录写入的外链头像（QQ / GitHub / Google…）。官方前端永远请求
    // 这个接口，所以这里必须把请求转过去，否则这些用户的头像永远不显示。
    return new Response(null, {
      status: 302,
      headers: { Location: avatar.url, 'Cache-Control': cacheControl, ...AVATAR_SECURITY_HEADERS },
    });
  }

  if (avatar) {
    return new Response(avatar.body, {
      headers: {
        'Content-Type': avatar.contentType,
        'Cache-Control': cacheControl,
        ...AVATAR_SECURITY_HEADERS,
        // 出图用的是哪个后端（r2 / policy:<id> / 兜底恢复后的那个）。排查
        // 「头像突然读不出来」时不用登录后台就能看出来源。
        ...(avatar.source ? { 'X-Avatar-Source': avatar.source } : {}),
      },
    });
  }

  // 没有头像 / 本地对象读不到 / 外链不在白名单：**画一个内置头像**，
  // 不再 302 到 gravatar。gravatar 在大陆基本连不上，拿它兜底等于让
  // 「所有没传头像的用户」都变成破图（这就是「很多头像加载不出来」的主因）。
  const uid = ctx.codec.decodeUserID(c.req.param('id'));
  const user = uid !== null ? await ctx.users.byId(uid) : null;
  if (!user) return fail(c, Err.userNotFound());
  const service = new UserService(ctx);
  if (service.gravatarEnabled()) {
    // 管理员显式打开了 gravatar 兜底（见 settings/avatar_gravatar_enabled）。
    return new Response(null, {
      status: 302,
      headers: {
        Location: await service.buildGravatarUrl(user),
        'Cache-Control': cacheControl,
        ...AVATAR_SECURITY_HEADERS,
      },
    });
  }
  return new Response(defaultAvatarSvg(String(user.id), avatarInitial(user.nick, user.email)), {
    headers: {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': cacheControl,
      ...AVATAR_SECURITY_HEADERS,
    },
  });
});

/** 用户设置 */
userRoutes.get('/setting', async (c) => {
  const ctx = ctxOf(c);
  if (!ctx.user) return fail(c, Err.loginRequired());
  // 上游 routers/router.go:1279-1286：setting 组整体要 UserInfo.Read
  if (!ctx.hasScopes(['UserInfo.Read'])) return fail(c, Err.scopeInsufficient('UserInfo.Read'));
  const settings = ctx.user.settings ?? {};
  return ok(c, {
      version_retention_enabled: settings.version_retention === true,
      version_retention_ext: settings.version_retention_ext ?? [],
      version_retention_max: settings.version_retention_max ?? 0,
      // 上游 Go 结构体字段写作 `Paswordless`（少一个 s），但 JSON tag 是完整的
      // `passwordless`（service/user/response.go:30），前端也按 `passwordless` 读。
      passwordless: !ctx.user.password,
      two_fa_enabled: Boolean(ctx.user.two_factor_secret),
      // edge 扩展：改密码是否需要两步验证码（reauth_2fa 站点开关），
      // SecuritySetting 补丁据此显示验证码输入框。
      reauth_2fa: ctx.settings.getBool('reauth_2fa', false),
      passkeys: await new PasskeyService(ctx, c.env, ctx.codec).list(ctx.user),
      disable_view_sync: settings.disable_view_sync === true,
      share_links_in_profile: settings.share_links_in_profile ?? '',
      // settings.upload_policy_id 来自用户设置的 JSONB，历史数据/lib 版本可能存成
      // 非数字。`encodePolicyID` 现在对非安全整数会抛错（那是刻意的：静默产出空串
      // 更难查），但这里不该因为一条脏设置就把整个 /user/setting 打 500 —— 校验
      // 不通过时按「未设置」处理。
      upload_policy_id: (() => {
        const raw = Number(settings.upload_policy_id);
        return settings.upload_policy_id != null && Number.isSafeInteger(raw) && raw >= 0
          ? ctx.codec.encodePolicyID(raw)
          : '';
      })(),
      oauth_grants: await new OAuthService(ctx, c.env).listGrants(ctx.user.id),
    });
});

// 官方桌面端（cloudreve/desktop）调用 GET /user/setting/policies 拿「当前用户可挂载的
// 存储策略」列表（用于挂载外部存储策略）。这是 Cloudreve Pro 的端点，开源 v4 没有；
// 客户端对它 404 只是 warn 不致命，但补上能让「挂载存储策略」功能可用。
// 返回当前用户组关联的全部策略，映射到客户端 StoragePolicy 结构。
userRoutes.get('/setting/policies', async (c) => {
  const ctx = ctxOf(c);
  if (!ctx.user) return fail(c, Err.loginRequired());
  try {
    const rows = await ctx.groupPolicies(ctx.user);
    const fs = new FileSystemService(ctx);
    return ok(c, rows.map((p) => fs.buildPolicyInfo(p)));
  } catch (e) {
    return fail(c, e);
  }
});

userRoutes.patch('/setting', async (c) => {
  const ctx = ctxOf(c);
  if (!ctx.user) return fail(c, Err.loginRequired());
  // 上游 routers/router.go:1286：改用户设置（含改密码/2FA）要 UserInfo.Write
  if (!ctx.hasScopes(['UserInfo.Write'])) return fail(c, Err.scopeInsufficient('UserInfo.Write'));
  const body = (await readJsonLimited(c.req.raw, USER_BODY_LIMIT)) as Record<string, unknown>;
  try {
    const res = await new UserService(ctx).updateSettings({
      nick: body.nick as string | undefined,
      language: body.language as string | undefined,
      preferred_theme: body.preferred_theme as string | undefined,
      version_retention: body.version_retention_enabled as boolean | undefined,
      version_retention_ext: body.version_retention_ext as string[] | undefined,
      version_retention_max: body.version_retention_max as number | undefined,
      current_password: body.current_password as string | undefined,
      new_password: body.new_password as string | undefined,
      disable_view_sync: body.disable_view_sync as boolean | undefined,
      share_links_in_profile: body.share_links_in_profile as string | undefined,
      upload_policy_id: body.upload_policy_id as string | number | undefined,
      two_fa_enabled: body.two_fa_enabled as boolean | undefined,
      two_fa_code: body.two_fa_code as string | undefined,
    });
    return ok(c, res);
  } catch (e) {
    return fail(c, e);
  }
});

/**
 * 初始化两步验证：返回 TOTP 密钥原文（base32，无填充）。
 *
 * 前端 `get2FAInitSecret()` 直接拿这个串拼 `otpauth://totp/...` 生成二维码，
 * 所以响应体就是密钥本身，不套对象。密钥同时暂存进 KV（`2fa_init_{uid}`，
 * TTL 600 秒），等 `PATCH /user/setting` 带上 `two_fa_code` 确认后才写进账号。
 */
userRoutes.get('/setting/2fa', async (c) => {
  const ctx = ctxOf(c);
  if (!ctx.user) return fail(c, Err.loginRequired());
  try {
    return ok(c, await new UserService(ctx).init2FA());
  } catch (e) {
    return fail(c, e);
  }
});

/**
 * Passkey 管理。对应上游 `user.Group("authn")`（router.go:1255-1267），
 * 受站点设置 `authn_enabled` 门控。
 *
 *   PUT    生成创建选项（挑战暂存 KV）
 *   POST   验证 attestation 并落库
 *   DELETE ?id=<credentialID> 删除
 */
userRoutes.put('/authn', async (c) => {
  const ctx = ctxOf(c);
  if (!ctx.user) return fail(c, Err.loginRequired());
  // 上游 routers/router.go:1261：WebAuthn 注册/删除要 UserSecurityInfo.Write
  if (!ctx.hasScopes(['UserSecurityInfo.Write'])) {
    return fail(c, Err.scopeInsufficient('UserSecurityInfo.Write'));
  }
  const service = new PasskeyService(ctx, c.env, ctx.codec);
  try {
    return ok(c, await service.prepareRegister(ctx.user));
  } catch (e) {
    return fail(c, e);
  }
});

userRoutes.post('/authn', async (c) => {
  const ctx = ctxOf(c);
  if (!ctx.user) return fail(c, Err.loginRequired());
  // 上游 routers/router.go:1261：WebAuthn 注册/删除要 UserSecurityInfo.Write
  if (!ctx.hasScopes(['UserSecurityInfo.Write'])) {
    return fail(c, Err.scopeInsufficient('UserSecurityInfo.Write'));
  }
  const body = (await readJsonLimited(c.req.raw, USER_BODY_LIMIT)) as { response?: string; name?: string };
  if (!body.response || !body.name) {
    return fail(c, Err.param('response and name are required'));
  }
  const service = new PasskeyService(ctx, c.env, ctx.codec);
  try {
    return ok(c, await service.finishRegister(ctx.user, { response: body.response, name: body.name }));
  } catch (e) {
    return fail(c, e);
  }
});

userRoutes.delete('/authn', async (c) => {
  const ctx = ctxOf(c);
  if (!ctx.user) return fail(c, Err.loginRequired());
  // 上游 routers/router.go:1261：WebAuthn 注册/删除要 UserSecurityInfo.Write
  if (!ctx.hasScopes(['UserSecurityInfo.Write'])) {
    return fail(c, Err.scopeInsufficient('UserSecurityInfo.Write'));
  }
  const credentialId = c.req.query('id');
  if (!credentialId) return fail(c, Err.param('id is required'));
  const service = new PasskeyService(ctx, c.env, ctx.codec);
  try {
    // 删通行密钥 = 削弱账号安全，站点开了二次验证时要验码
    await new UserService(ctx).assertReauth(c.req.query('two_fa_code'));
    await service.remove(ctx.user, credentialId);
    return ok(c);
  } catch (e) {
    return fail(c, e);
  }
});

/** 上传头像 */
userRoutes.put('/setting/avatar', async (c) => {
  const ctx = ctxOf(c);
  if (!ctx.user) return fail(c, Err.loginRequired());
  // 上游 routers/router.go:1286：改用户设置（含改密码/2FA）要 UserInfo.Write
  if (!ctx.hasScopes(['UserInfo.Write'])) return fail(c, Err.scopeInsufficient('UserInfo.Write'));
  const contentType = c.req.header('Content-Type') ?? 'application/octet-stream';
  // 与 Service 里的 avatar_size 对齐（默认 4MB）；此前路由硬编码 1MB，
  // 导致设置里允许 4MB 但 >1MB 的图片在路由层就被 413 拒绝。
  const avatarBodyLimit = Math.max(AVATAR_BODY_LIMIT, ctx.settings.getInt('avatar_size', 4194304));
  const body = await readBytesLimited(c.req.raw, avatarBodyLimit);
  // 空 body = 官方前端「使用 Gravatar」按钮（`sendUploadAvatar()` 不带图片）。
  // 以前这里按「不是图片」直接 400 "Avatar must be an image"，那个按钮根本用不了。
  if (body.buffer.byteLength === 0) {
    try {
      return ok(c, { avatar: await new UserService(ctx).setGravatar() });
    } catch (e) {
      return fail(c, e);
    }
  }
  // 只收位图：image/svg+xml 也满足 `image/` 前缀，但它是可执行文档，
  // 这个接口又是匿名可访问的（见 lib/avatarType.ts）。
  if (!avatarContentType(contentType)) {
    return fail(c, Err.param('Avatar must be a JPEG, PNG, WebP or GIF image'));
  }
  try {
    const avatar = await new UserService(ctx).uploadAvatar(body.buffer as ArrayBuffer, contentType);
    // 回传新地址（带版本参数）：前端可以立即替换 <img>，不用等 /user/me 或旧缓存过期。
    // 老客户端忽略 data 也不受影响。
    return ok(c, { avatar });
  } catch (e) {
    return fail(c, e);
  }
});

/** 某用户的公开分享 */
userRoutes.get('/shares/:id', async (c) => {
  const ctx = ctxOf(c);
  const uid = ctx.codec.decodeUserID(c.req.param('id'));
  if (uid === null) return fail(c, Err.userNotFound());
  const user = await ctx.users.byId(uid);
  if (!user) return fail(c, Err.userNotFound());

  const settings = user.settings ?? {};
  // 用户可以选择隐藏公开分享（原版 ProfileHideShare）
  if (settings.share_links_in_profile === 'hide_share') {
    return ok(c, { shares: [], pagination: { page: 0, page_size: 0, total_items: 0 } });
  }
  if (settings.profile_off) {
    return fail(c, new AppError(404, 'Profile is disabled'));
  }

  const pageSize = Math.min(Number(c.req.query('page_size') ?? 20) || 20, 100);
  const service = new ShareService(ctx, new FileSystemService(ctx));

  // 对应原版 `ListShareService.ListInUserProfile`：
  //   - `share_links_in_profile` 为 public_only（默认）时只列无密码分享；
  //   - 非本人查看 → unlocked / isOwner 都是 false，size 会被抹成 0。
  const publicOnly = (settings.share_links_in_profile ?? 'public_only') !== 'share_all';
  const res = await service.list({
    ownerId: uid,
    page: 0,
    pageSize,
    orderBy: 'created_at',
    orderDirection: 'desc',
    asOwner: ctx.user?.id === uid,
    publicOnly,
  });

  return ok(c, res);
});

/**
 * 搜索用户（分享选择器等场景用）。
 * 对应上游 `user.GET("search")`（router.go:1248）→ `SearchActive`：
 * nick / email 模糊匹配、只搜活跃用户、上限 10 条、脱敏返回。
 */
userRoutes.get('/search', async (c) => {
  const ctx = ctxOf(c);
  if (!ctx.user) return fail(c, Err.loginRequired());
  const keyword = (c.req.query('keyword') ?? '').trim();
  if (keyword.length < 2) {
    return fail(c, Err.param('keyword must be at least 2 characters'));
  }
  try {
    const users = await ctx.users.searchActive(keyword, 10);
    const service = new UserService(ctx);
    return ok(
        c,
        await Promise.all(
          users.map(async (u) => ({
            id: ctx.codec.encodeUserID(u.id),
            nickname: u.nick,
            avatar: await service.buildAvatarUrl(u),
            created_at: u.created_at.toISOString(),
          })),
        ),
      );
  } catch (e) {
    return fail(c, e);
  }
});

/**
 * 发送密码重置邮件。对应上游 `routers/router.go:391 user.POST("reset")`。
 *
 * 原版这一步挂了 `CaptchaRequired`，决定权在看 `forget_captcha` 设置项
 * （注意不是注册用的 `reg_captcha`）。
 */
userRoutes.post('/reset', async (c) => {
  const ctx = ctxOf(c);
  const body = (await readJsonLimited(c.req.raw, USER_BODY_LIMIT)) as {
    email?: string;
    language?: string;
    captcha?: string;
    ticket?: string;
  };

  if (!body.email) {
    return fail(c, Err.param('Email is required'));
  }

  const resetGate = await hitRateLimit(c.env, { ...RATE_LIMITS.resetByIp, id: clientIp(c, c.env), ipTrusted: clientIpTrusted(c, c.env) });
  if (!resetGate.ok) {
    c.header('Retry-After', String(resetGate.retryAfter));
    return fail(c, new AppError(CodeRateLimited, `Too many requests, retry in ${resetGate.retryAfter}s`));
  }
  // 邮箱维度限速（3/5min）：IP 桶在不可信来路下退化成全站共享桶、单人
  // 可打满，挡不住针对**特定邮箱**的邮件轰炸 —— 邮箱桶才是主防线。
  const mailGate = await hitRateLimit(c.env, { ...RATE_LIMITS.resetByEmail, id: body.email.toLowerCase() });
  if (!mailGate.ok) {
    c.header('Retry-After', String(mailGate.retryAfter));
    return fail(c, new AppError(CodeRateLimited, `Too many reset emails for this address, retry in ${mailGate.retryAfter}s`));
  }
  if (ctx.settings.forgetCaptcha) {
    const passed = await verifyCaptcha(ctx, body.ticket, body.captcha);
    if (!passed) {
      return fail(c, new AppError(40026, 'CAPTCHA verification failed'));
    }
  }

  try {
    await new UserService(ctx).sendResetEmail(body.email);
    return ok(c);
  } catch (e) {
    return fail(c, e);
  }
});

/** 通过令牌重置密码 */
userRoutes.patch('/reset/:id', async (c) => {
  const ctx = ctxOf(c);
  const body = (await readJsonLimited(c.req.raw, USER_BODY_LIMIT)) as { password?: string; secret?: string };
  if (!body.password || !body.secret) {
    return fail(c, Err.param('password and secret are required'));
  }
  try {
    const res = await new UserService(ctx).resetPassword(c.req.param('id'), body.secret, body.password);
    return ok(c, res);
  } catch (e) {
    return fail(c, e);
  }
});

/**
 * 邮件激活。对应上游 `routers/router.go:399 user.GET("activate/:id")`。
 *
 * 签名校验在 UserService.activate 里做（上游 0d0a54b1 后签的是邮箱+密码
 * 摘要而非此路径）。少了这一步，任何人猜到用户 id 就能把别人的账号激活。
 */
userRoutes.get('/activate/:id', async (c) => {
  const ctx = ctxOf(c);
  const id = c.req.param('id');
  try {
    const res = await new UserService(ctx).activate(id, c.req.query('sign') ?? '', '');
    return ok(c, res);
  } catch (e) {
    return fail(c, e);
  }
});
