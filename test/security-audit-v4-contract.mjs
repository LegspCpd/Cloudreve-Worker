// 第三方安全审计（v4，S1–S40 + DAV P0/P1）修复的契约测试。
//
// 钉住本轮已修的项，防止回退：
//   S1  可写分享 create() 的父目录锚点（分享相对路径不再落到属主根）
//   S2  skip_soft_delete / unlink 统一要求 AdvanceDelete
//   S3  archiveDownload 复用 disable_download 闸门
//   S9  /thumbimg 走 safeContentType（存储型 XSS）
//   S10 S3 预签名 upload URL 用相对 TTL（不再恒 7 天）
//   S12 finishUpload 对象不存在 fail-closed + 1MB 容差仅 OneDrive
//   S13 /videocover 只认图片 MIME
//   S21 OIDC/QQ/Passkey 的 2FA 判定下沉到 completeLogin
//   S22 admin-content 封禁/删除用户失效用户缓存
//   S23 rebuildFtsIndex 需管理员
//   S24 仅 Admin.Read 的 OAuth token 读不到支付/SMTP 密钥
//   S25/S26 Devices/File/Share 读路径 scope 校验
//   S29 ArchiveTask / RemoteDownload 组权限
//   S31 envAdmin marker 稳定（不再每次冷启动重置密码）
//   S32 prodCheck get_bit 7（Postgres MSB-first）
//   S33 分享密码限速按 分享+IP 分桶
//   S36 改密码后旧重置令牌失效
//   S38 礼品卡删除 POST 的非整数 id 守卫
//   S39 卡单告警 SQL 直接筛管理员
//   S40 重置令牌 / 分享密码恒时比较
//   P0-1/P0-2/P0-3/P1-1/P1-3 DAV（详见 test/dav-href-subpath.mjs 等）
// 跑法：node test/security-audit-v4-contract.mjs
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

let pass = 0;
let fail = 0;
function check(name, ok, detail = '') {
  if (ok) { pass += 1; console.log('ok   ' + name); }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ` — ${detail}` : '')); }
}

const fsSrc = read('src/services/fs.ts');
const shareSrc = read('src/services/share.ts');
const dlSrc = read('src/services/download.ts');
const uploadSrc = read('src/services/upload.ts');
const userSrc = read('src/services/user.ts');
const davSrc = read('src/routes/dav.ts');

// --- S1 分享 create() 锚点 ---
check('S1 分享 create 用分享导航器解析 existing/parent（非 owner root resolvePath）',
  fsSrc.includes('let shareMode = false') &&
  fsSrc.includes('shareParent = await this.resolve(uri.parent())') &&
  fsSrc.includes('const existing = shareMode') &&
  /shareMode\s*\n?\s*\?\s*await this\.resolve\(uri\)/.test(fsSrc.replace(/\s+/g, ' ')) &&
  fsSrc.includes('const parent = shareMode\n      ? shareParent\n      : await this.ctx.files.resolvePath(ownerId, uri.parent().elements);'));
check('S1 share 分支不再用 resolvePath(ownerId, uri.elements) 查 existing',
  !/const existing = await this\.ctx\.files\.resolvePath\(ownerId, uri\.elements\)/.test(fsSrc));

// --- S2 AdvanceDelete gate ---
check('S2 skipSoftDelete/unlink 统一要求 AdvanceDelete（去 anyShare 豁免）',
  fsSrc.includes('if (options.unlinkOnly || options.skipSoftDelete) {') &&
  fsSrc.includes('requireGroupPermission(GroupPermission.AdvanceDelete') &&
  !fsSrc.includes('if (options.unlinkOnly && !anyShare) {'));

// --- S3 archiveDownload disable_download ---
check('S3 archiveDownload 复用 disable_download 检查',
  dlSrc.includes('async archiveDownload(') &&
  /archiveDownload[\s\S]{0,900}disable_download === true/.test(dlSrc));

// --- S9 thumbimg safeContentType ---
check('S9 /thumbimg 用 safeContentType 收敛 Content-Type',
  /thumbimg[\s\S]{0,2400}const safe = safeContentType\(ct \?\? undefined, srcPath\)/.test(read('src/routes/file.ts')) &&
  /safe\.forceAttachment[\s\S]{0,160}Err\.fileNotFound\(\)/.test(read('src/routes/file.ts')));

// --- S10 S3 presign 相对 TTL ---
const s3Src = read('src/storage/s3.ts');
check('S10 presign 用相对 TTL，响应 expires 仍为绝对 Unix 秒',
  s3Src.includes('const expiresAt = Math.floor(session.expireAt / 1000);') &&
  s3Src.includes('const urlTTL = Math.max(1, Math.floor((session.expireAt - Date.now()) / 1000));') &&
  s3Src.includes('expires: expiresAt,') &&
  !/this\.presign\([\s\S]{0,160}\bexpires,\s*\n\s*new Date\(\),/.test(s3Src));

// --- S12 finishUpload fail-closed ---
check('S12 meta === null fail-closed（对象不存在不能转正）',
  uploadSrc.includes("if (meta === null) {") &&
  uploadSrc.includes('Uploaded object is missing at the storage backend'));
check('S12 1MB 容差仅 OneDrive（S3/R2 必须精确相等）',
  uploadSrc.includes("const isOneDrive = session.policy?.type === PolicyType.OneDrive;") &&
  uploadSrc.includes('if (!isOneDrive || Math.abs(meta.size - expectedStoredSize) > 1024 * 1024) {'));

// --- S13 videocover MIME 白名单 ---
check('S13 /videocover 只接受 image/* MIME',
  /const mm = \/\^data:\(image\\\/\(\?:jpeg\|png\|webp\|gif\|avif\)\);base64,/.test(read('src/routes/file.ts')));

// --- S21 2FA 下沉 ---
check('S21 completeLogin 在 2FA 未验证时返回 2FA 会话',
  userSrc.includes('if (user.two_factor_secret && !opts.twoFactorVerified) {') &&
  userSrc.includes('return this.startTwoFactorSession(user.id);'));
check('S21 login2FA 传 twoFactorVerified 避免递归',
  userSrc.includes('twoFactorVerified: true'));
check('S21 OIDC/QQ 回调与 passkey 登录处理 two_fa_session_id',
  read('src/routes/session.ts').includes("if ('two_fa_session_id' in result) {") &&
  read('src/routes/session.ts').includes('const result = await new UserService(ctx).completeLogin(user, true);'));
check('S21 前端 OIDC/QQ/Passkey 补丁处理 Code.Continue 2FA',
  read('frontend-patches/src/component/Pages/Login/Signin/OidcCallback.tsx').includes('Code.Continue') &&
  read('frontend-patches/src/component/Pages/Login/Signin/QqCallback.tsx').includes('Code.Continue') &&
  read('frontend-patches/src/component/Pages/Login/Signin/PasskeyLoginButton.tsx').includes('Code.Continue'));

// --- S22 admin-content 缓存失效 ---
const adminContent = read('src/routes/admin-content.ts');
check('S22 单用户 status 改走 ctx.users.updateStatus（清缓存）',
  adminContent.includes('await ctx.users.updateStatus(id, status);'));
check('S22 批量封禁逐个 evictUserCache',
  adminContent.includes('await evictUserCache(id).catch(() => undefined);') &&
  adminContent.includes("import { evictUserCache } from '../services/userCache';"));

// --- S23 rebuildFtsIndex 管理员门禁 ---
const wfRoutes = read('src/routes/workflow.ts');
check('S23 rebuildFtsIndex 需管理员',
  /rebuildFtsIndex[\s\S]{0,500}if \(!ctx\.isAdmin\)/.test(wfRoutes));

// --- S24 secret settings 读侧脱敏 ---
const adminRoute = read('src/routes/admin.ts');
check('S24 SECRET_SETTING_KEYS 读侧脱敏 + 写侧不误伤',
  adminRoute.includes('const SECRET_SETTING_KEYS: ReadonlySet<string> = new Set([') &&
  adminRoute.includes("'payment'") && adminRoute.includes("'smtpPass'") &&
  adminRoute.includes('const scopedReadOnly = ctx.scopes !== undefined && !ctx.hasScopes([\'Admin.Write\']);') &&
  adminRoute.includes('const hidden = (key: string): boolean =>') &&
  adminRoute.includes('SETTINGS_SECRET_KEYS.has(key) || (scopedReadOnly && SECRET_SETTING_KEYS.has(key))'));

// --- S25/S26 scope 校验 ---
const shareRoutesSrc = read('src/routes/share.ts');
check('S26 file 路由读路径也校验 Files.Read',
  /fileRoutes\.use\('\*'[\s\S]{0,500}hasScopes\(\['Files\.Read'\]\)/.test(read('src/routes/file.ts')));
check('S26 share 路由读路径校验 Shares.Read',
  /shareRoutes\.use\('\*'[\s\S]{0,900}hasScopes\(\['Shares\.Read'\]\)/.test(shareRoutesSrc));
check('S25 devices 路由校验 DavAccount.Read / Write',
  read('src/routes/devices.ts').includes("hasScopes(['DavAccount.Read'])") &&
  read('src/routes/devices.ts').includes("hasScopes(['DavAccount.Write'])"));

// --- S29 workflow group perms ---
const wfSvc = read('src/services/workflow.ts');
check('S29 createArchive/extractArchive 要求 ArchiveTask',
  (wfSvc.match(/requireGroupPermission\(GroupPermission\.ArchiveTask/g) || []).length >= 2);
check('S29 createRemoteDownload 要求 RemoteDownload',
  read('src/services/workflow.ts').includes("requireGroupPermission(GroupPermission.RemoteDownload"));

// --- S31 envAdmin stable marker ---
const envAdmin = read('src/services/envAdmin.ts');
check('S31 marker 用稳定输入（email + 明文密码摘要），落库摘要仍带盐',
  envAdmin.includes('const marker = await sha256Hex(`${email}\\n${password}`);') &&
  envAdmin.includes('const digest = await digestPassword(password);'));

// --- S32 prodCheck get_bit ---
check('S32 prodCheck 管理员计数用 get_bit(permissions, 7)（Was 0 误报）',
  adminContent.includes('get_bit(g.permissions, 7) = 1') &&
  !adminContent.includes('get_bit(g.permissions, 0) = 1'));

// --- S33 share password bucket share+IP ---
check('S33 分享密码限速键 = share.id:clientIp（三处）',
  (shareSrc.match(/id: `\$\{share\.id\}:\$\{this\.ctx\.clientIp\}`,/g) || []).length >= 2 &&
  fsSrc.includes('id: `${shareId}:${this.ctx.clientIp}`,'));

// --- S35 safeReturnTo ---
const sessSrc = read('src/routes/session.ts');
check('S35 return_to 拒绝反斜杠（防 /\\evil.com）',
  sessSrc.includes('function safeReturnTo(') &&
  sessSrc.includes('raw.includes(\'\\\\\')') &&
  (sessSrc.match(/const returnTo = safeReturnTo\(c\.req\.query\('redirect'\)\);/g) || []).length === 2);

// --- S36 改密码清重置令牌 ---
check('S36 改密码后删除 user_reset_ 令牌（用户端 + 管理员端）',
  (userSrc.match(/delete\(`\$\{UserResetPrefix\}\$\{/g) || []).length >= 3);

// --- S38 giftcode 删除守卫 ---
check('S38 礼品卡删除拒绝非整数 id',
  read('src/routes/payment.ts').includes("if (!Number.isSafeInteger(id) || id <= 0) return fail(c, Err.param('Invalid gift code ID'));"));

// --- S39 卡单告警 SQL 筛管理员 ---
const payRetry = read('src/services/paymentRetry.ts');
check('S39 卡单告警 SQL 直接按 IsAdmin 位筛管理员（不再 LIMIT 50 后 JS 过滤）',
  payRetry.includes('get_bit(g.permissions, 7) = 1') && !payRetry.includes('LIMIT 50'));

// --- S40 恒时比较 ---
check('S40 重置令牌/分享密码恒时比较',
  userSrc.includes("if (!stored || !timingSafeEqual(stored, secret)) {") &&
  shareSrc.includes('timingSafeEqual(options.password ?? \'\', share.password)') &&
  shareSrc.includes('!timingSafeEqual(password ?? \'\', share.password)') &&
  fsSrc.includes("!timingSafeEqual(uri.password || '', share.password)"));

// --- DAV P0/P1 源码锚点（行为另见 test/dav-href-subpath.mjs）---
check('DAV P0-1/P0-2 href 走账号根相对路径 + 解码路径',
  davSrc.includes('accountBasePath(') &&
  davSrc.includes('davRelPath(') &&
  davSrc.includes('href: hrefFor(uri, isDir, basePath),'));
check('DAV P0-3 /dav 未捕获异常回 5xx 纯文本（不 200 JSON）',
  read('src/index.ts').includes("c.req.path === '/dav' || c.req.path.startsWith('/dav/')") &&
  read('src/index.ts').includes("return c.text(wrapped.msg || 'Internal server error', 500);"));
check('DAV P1-1 加密实体的 DAV 读取走 DownloadService 解密',
  davSrc.includes('if (entity.enc_meta) {') && davSrc.includes('dl.serveEntity('));
check('DAV P1-3 PROPFIND 翻页拉满（不被 max_page_size 截断）',
  davSrc.includes('async function listDirForPropfind(') &&
  davSrc.includes('listDirForPropfind(fs, uri, PROPFIND_MAX)'));

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
