/**
 * 设备路由 —— 目前只有 WebDAV 账号管理。
 *
 * 挂载点注意：上游 `routers/router.go:1292` 的 devices 分组挂在 **v4 根**
 * （`auth := v4.Group("")`），不是 user 分组下，所以真实路径是
 * `/api/v4/devices/dav`。放错父分组前端会拿到 404。
 *
 * 对应上游 `service/setting/webdav.go` 的四个服务：
 *   GET    /api/v4/devices/dav       列出账号（游标分页）
 *   PUT    /api/v4/devices/dav       创建（密码由服务端生成，随响应返回一次）
 *   PATCH  /api/v4/devices/dav/:id   更新（不改密码）
 *   DELETE /api/v4/devices/dav/:id   删除
 */
import { Hono } from 'hono';
import type { AppBindings } from '../middleware/app';
import { ctxOf } from '../middleware/app';
import { logAudit } from '../services/audit';
import { fail, ok } from '../lib/response';
import { URI } from '../services/uri';
import { AppError, Err } from '../lib/errors';
import { BooleanSet, GroupPermission } from '../lib/boolset';
import { randomString } from '../lib/crypto';
import { revealDavPassword, sealDavPassword, type DavPasswordKey } from '../lib/davPassword';
import { joinDavAccountUri, splitDavAccountUri } from '../lib/davAccountUri';
import type { HashIDCodec } from '../lib/hashid';
import type { DavAccountRow } from '../db/repo';

export const devicesRoutes = new Hono<AppBindings>();

/**
 * DavAccount scope 校验（S25）。
 *
 * 上游 `routers/router.go:1298-1322`：devices 分组挂 `DavAccount.Read`，写端点
 * 再加 `DavAccount.Write`。本仓库的 scope 目录里两个 scope 都存在，却从未在
 * 这里校验 —— 一个只申请了 `openid profile` 的 OAuth token 能读出该用户全部
 * WebDAV 账号的**明文密码**（列表回显可用的密码给连接弹窗），等于越出授权
 * 范围拿到全盘读写。内置登录 token 没有 scopes，不受影响。
 */
devicesRoutes.use('*', async (c, next) => {
  const ctx = ctxOf(c);
  if (!ctx.hasScopes(['DavAccount.Read'])) {
    return fail(c, Err.scopeInsufficient('DavAccount.Read'));
  }
  const method = c.req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD') return next();
  if (!ctx.hasScopes(['DavAccount.Write'])) {
    return fail(c, Err.scopeInsufficient('DavAccount.Write'));
  }
  await next();
});

/** 位号与上游 `types.DavAccountReadOnly/Proxy/DisableSysFiles`（iota 顺序）一致。 */
const DAV_OPT_READONLY = 0;
const DAV_OPT_PROXY = 1;
const DAV_OPT_DISABLE_SYS_FILES = 2;

/** 把请求体的三个开关转成位集字节。proxy 需要组权限（上游同款校验）。 */
function davOptionsFrom(
  body: { readonly?: boolean; proxy?: boolean; disable_sys_files?: boolean },
  canProxy: boolean,
): Uint8Array {
  const bs = new BooleanSet();
  if (body.readonly) bs.set(DAV_OPT_READONLY, true);
  if (body.proxy && canProxy) bs.set(DAV_OPT_PROXY, true);
  if (body.disable_sys_files) bs.set(DAV_OPT_DISABLE_SYS_FILES, true);
  return bs.toBytes();
}

/**
 * 账号响应。`password` 必须是**可用的明文** —— 前端「连接信息」弹窗直接展示这个
 * 字段，用户抄进 MT管理器 / RaiDrive。只回哈希等于让人拿一串十六进制去登录，
 * 必然 401（2026-10-26 的故障之一）。
 */
async function davAccountToResponse(
  codec: HashIDCodec,
  row: DavAccountRow,
  keyMaterial: DavPasswordKey,
) {
  const bs = row.options instanceof Uint8Array ? new BooleanSet(row.options) : new BooleanSet();
  const password = await revealDavPassword(keyMaterial, row.password);
  // 第五节 #2：分享密码加密封存在 uri_secret，库里 uri 字段不含明文；
  // 展示/连接信息用还原后的完整 URI（含分享密码），与旧响应形状一致。
  const uriSecret = row.uri_secret
    ? await revealDavPassword(keyMaterial, row.uri_secret)
    : null;
  const uri = joinDavAccountUri(row.uri, uriSecret ?? '');
  return {
    id: codec.encodeDavAccountID(row.id),
    created_at: row.created_at.toISOString(),
    name: row.name,
    uri,
    ...(row.uri_secret && uriSecret === null ? { uri_secret_error: 'secret_rotated' } : {}),
    // 解密失败（secret_key 轮换过、数据损坏）时不能只回空串：用户抄一个空密码
    // 去连，客户端报「密码无效」，看不出是服务端解不开。带上标记让前端提示
    // 重新生成，同时保持 password 仍是字符串，旧客户端不受影响。
    password: password ?? '',
    ...(password === null ? { password_error: 'secret_rotated' } : {}),
    options: bs.toBase64(),
  };
}

/** 校验账号 URI：只允许 my / share 两种文件系统。对应上游 validateAndGetBs。 */
function validateDavUri(raw: string): void {
  let parsed: URI;
  try {
    parsed = URI.parse(raw);
  } catch {
    throw Err.param('Invalid URI');
  }
  if (parsed.fsType !== 'my' && parsed.fsType !== 'share') {
    throw Err.param('Invalid URI');
  }
  // share 账号必须带分享 hashid：`cloudreve://share/` 解析出来后 id 是空串，
  // 每次请求都会在 resolveShare 里以「分享不存在」告终 —— 建号时就该拒掉，
  // 而不是让用户挂载成功后每个文件都 404。
  if (parsed.fsType === 'share' && !parsed.id) {
    throw Err.param('Share URI must include the share ID, e.g. cloudreve://<shareID>@share/');
  }
}

devicesRoutes.get('/dav', async (c) => {
  const ctx = ctxOf(c);
  if (!ctx.user) return fail(c, Err.loginRequired());
  const pageSize = Math.max(10, Math.min(100, Number(c.req.query('page_size') ?? 20) || 20));
  const page = Math.max(0, Number(c.req.query('next_page_token') ?? 0) || 0);

  const { accounts, total } = await ctx.davAccounts.list({
    ownerId: ctx.user.id,
    page,
    pageSize,
  });
  const hasMore = (page + 1) * pageSize < total;
  return ok(c, {
      accounts: await Promise.all(
        accounts.map((a) =>
          davAccountToResponse(ctx.codec, a, ctx.settings.davPasswordKeyMaterial),
        ),
      ),
      pagination: {
        page,
        page_size: pageSize,
        total_items: total,
        next_page_token: hasMore ? String(page + 1) : undefined,
      },
    });
});

devicesRoutes.put('/dav', async (c) => {
  const ctx = ctxOf(c);
  if (!ctx.user) return fail(c, Err.loginRequired());
  const body = (await c.req.json().catch(() => ({}))) as {
    name?: string;
    uri?: string;
    readonly?: boolean;
    proxy?: boolean;
    disable_sys_files?: boolean;
  };
  if (!body.name || !body.uri) {
    return fail(c, Err.param('name and uri are required'));
  }
  try {
    // 上游 validateAndGetBs：用户组没开 WebDAV 就不能建账号
    if (!ctx.groupPermissions.enabled(GroupPermission.WebDAV)) {
      throw new AppError(40007, 'WebDAV is not enabled for this user group');
    }
    const split = splitDavAccountUri(body.uri);
    validateDavUri(split.uri);
    const keyMaterial = ctx.settings.davPasswordKeyMaterial;
    // 密码生成一次，回显给用户；库里存加密后的形态（密钥来自站点 secret_key），
    // 这样设置页的「连接信息」还能把明文显示出来给用户抄，而单拖库解不开
    const plain = randomString(32);
    const account = await ctx.davAccounts.create({
      ownerId: ctx.user.id,
      name: body.name,
      uri: split.uri,
      uriSecret: split.password
        ? await sealDavPassword(keyMaterial, split.password)
        : null,
      password: await sealDavPassword(keyMaterial, plain),
      options: davOptionsFrom(body, ctx.groupPermissions.enabled(GroupPermission.WebDAVProxy)),
    });
    logAudit(ctx, 'webdav_account_create', ctx.user.id, { name: body.name });
    return ok(c, {
      ...(await davAccountToResponse(ctx.codec, account, keyMaterial)),
      password: plain,
    });
  } catch (e) {
    return fail(c, e);
  }
});

devicesRoutes.patch('/dav/:id', async (c) => {
  const ctx = ctxOf(c);
  if (!ctx.user) return fail(c, Err.loginRequired());
  const id = ctx.codec.decodeDavAccountID(c.req.param('id'));
  if (id === null) return fail(c, Err.param('Invalid account id'));
  const body = (await c.req.json().catch(() => ({}))) as {
    name?: string;
    uri?: string;
    readonly?: boolean;
    proxy?: boolean;
    disable_sys_files?: boolean;
  };
  if (!body.name || !body.uri) {
    return fail(c, Err.param('name and uri are required'));
  }
  try {
    const existing = await ctx.davAccounts.byIdAndUser(id, ctx.user.id);
    if (!existing) throw new AppError(40004, 'Account not exist');
    const split = splitDavAccountUri(body.uri);
    validateDavUri(split.uri);
    const keyMaterial = ctx.settings.davPasswordKeyMaterial;
    // 分享密码（若有）从 URI 拆出来重新加密封存；请求没带密码但账号原本有
    // 且仍是同一个分享时沿用旧密文（前端表单拿到的 uri 已还原出密码，
    // 正常会重新带上；这里兜底旧客户端/手工调用）。
    let uriSecret: string | null = null;
    if (split.password) {
      uriSecret = await sealDavPassword(keyMaterial, split.password);
    } else if (existing.uri_secret) {
      const oldId = URI.tryParse(existing.uri)?.id;
      const newId = URI.tryParse(split.uri)?.id;
      if (oldId && oldId === newId) uriSecret = existing.uri_secret;
    }
    // 更新不改密码；proxy 开关更新时沿用创建时的权限校验
    const account = await ctx.davAccounts.update(id, {
      name: body.name,
      uri: split.uri,
      uriSecret,
      options: davOptionsFrom(body, ctx.groupPermissions.enabled(GroupPermission.WebDAVProxy)),
    });
    logAudit(ctx, 'webdav_account_update', ctx.user.id, { name: body.name });
    return ok(c, await davAccountToResponse(ctx.codec, account, keyMaterial));
  } catch (e) {
    return fail(c, e);
  }
});

devicesRoutes.delete('/dav/:id', async (c) => {
  const ctx = ctxOf(c);
  if (!ctx.user) return fail(c, Err.loginRequired());
  const id = ctx.codec.decodeDavAccountID(c.req.param('id'));
  if (id === null) return fail(c, Err.param('Invalid account id'));
  try {
    const existing = await ctx.davAccounts.byIdAndUser(id, ctx.user.id);
    if (!existing) throw new AppError(40004, 'Account not exist');
    await ctx.davAccounts.remove(id);
    logAudit(ctx, 'webdav_account_delete', ctx.user.id, { name: existing.name });
    return ok(c);
  } catch (e) {
    return fail(c, e);
  }
});
