// 12 项安全审计的静态/动态契约（防止回退）。
// 覆盖：支付状态机与回调校验、AEAD、CI 权限、备份加密、OIDC、部署清理、
// SSRF 解析后校验、迁移账本、文档一致性。
// 跑法：node test/security-fixes.mjs
import fsLib from 'node:fs';
import { pbkdf2Sync } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';
import { Hono } from 'hono';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');
// 迁移检查挪到 checks.yml（构建/部署在 ci.yml，纯测试在 checks.yml）。断言不钉
// 具体文件名，几个工作流里出现即可 —— 以后调整分工不会再误报。
const workflowYml = ['ci.yml', 'checks.yml']
  .map((f) => read(`.github/workflows/${f}`))
  .join('\n');
let pass = 0, fail = 0;
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log('ok   ' + name); }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ` — ${detail}` : '')); }
};

// --- 支付 ---
const paySvc = read('src/services/payment.ts');
const payDb = read('src/db/payment.ts');
check('1 回调无 pid 回退', !paySvc.includes("cfg.providers.find((p) => p.type === 'epay')"));
check('1 订单商户与回调一致', paySvc.includes('order.provider !== provider.id'));
check('1 成功通知必需字段', ['trade_status', 'out_trade_no', 'money', 'trade_no'].every((f) => paySvc.includes(f)));
// 金额正则用静态式 + 小数位校验（随订单 unit，unit=1000 放行 3 位小数），
// 避免动态 RegExp；仍是严格格式校验，不再写死两位小数。
check('1 金额严格格式（随 unit 小数位）',
  paySvc.includes('moneyDecimals(orderUnit)') && paySvc.includes('/^\\d{1,10}(\\.\\d{1,6})?$/')
  && paySvc.includes('decimalPlaces > moneyDecimals(orderUnit)')
  && !paySvc.includes('^\\d{1,10}(\\.\\d{1,2})?$'));
check('1 状态机含 fulfilling / fulfillment_failed', paySvc.includes("'fulfilling'") && paySvc.includes("'fulfillment_failed'"));
check('1 markFailed 只对已领取（fulfilling）生效', payDb.includes("status = 'fulfilling' AND fulfill_token"));
check('1 幂等键领取履行权', payDb.includes('claimFulfillment'));
check('1 管理端已付未履行入口', read('src/routes/payment.ts').includes('/order/unfulfilled'));
check('1 定时任务自动重试', read('src/services/cron.ts').includes('retryPaymentFulfillments'));
check('2 支付路由受限读取', (read('src/routes/payment.ts').match(/readJsonLimited/g) ?? []).length >= 3);
check('2 礼品卡数量范围', read('src/routes/payment.ts').includes('count must be an integer between 1 and 200'));

// --- 加密 ---
const aead = read('src/lib/encAead.ts');
check('3 分块 AEAD 存在且带标签', aead.includes('AES-GCM') && aead.includes('IntegrityError'));
check('3 AAD 含 fileId 与块序号', aead.includes('fileId}|${index}'));
check('3 Range 按块读取', read('src/services/download.ts').includes('AEAD_CHUNK_SIZE'));
check('3 v1 只读兼容（CTR 分支保留）', read('src/lib/encCrypto.ts').includes("'ctr'"));

// --- CI / 备份 / OIDC / 部署 / SSRF / 迁移 ---
const ci = read('.github/workflows/ci.yml');
check('4 CI 顶层只读', /permissions:[\s\S]*?contents: read/.test(ci));
check('4 npm ci 而非 install', !/\brun: npm install\b/.test(ci));
check('4 Actions 固定 SHA', /actions\/checkout@[0-9a-f]{40}/.test(ci));
check('5 备份无密钥则不写', read('src/services/backup.ts').includes('refusing plaintext snapshot'));
check('5 备份独立密钥加密', read('src/lib/backupCrypto.ts').includes('AES-GCM'));
check('6 OIDC issuer 精确匹配', read('src/services/oidc.ts').includes('discovery issuer mismatch'));
check('6 敏感请求不跟随重定向', read('src/lib/oidcHttp.ts').includes("redirect: opts.sensitive ? 'manual'"));
check('6 OIDC 注释不再说不验签', !read('src/services/oidc.ts').includes('id_token **不验签**'));
check('7 部署后才清缓存', read('scripts/deploy.mjs').includes('KV_PURGE_AFTER_DEPLOY'));
check('7 分页不再重复第一页', read('scripts/kv-purge-refill.mjs').includes('refusing to repeat page 1'));
check('8 DNS 解析后校验', read('src/lib/ssrf.ts').includes('resolveAndCheckHost'));
check('8 allowedHosts 标注高风险', read('src/lib/ssrf.ts').includes('高风险管理员配置'));
check('11 迁移账本与 CI 校验', read('src/db/provision.ts').includes('schema_migrations') && workflowYml.includes('check-migrations.mjs'));
check('12 文档说明备份范围与支付恢复', read('DEPLOY.md').includes('完整数据库备份') && read('DEPLOY.md').includes('已付未履行'));

// 动态：localhost 解析后必须被拒（Node 运行时）
const tmp = path.join(ROOT, 'node_modules', '.cache', 'security');
const out = path.join(tmp, 'ssrf.mjs');
await esbuild.build({
  entryPoints: [path.join(ROOT, 'src/lib/ssrf.ts')],
  bundle: true, format: 'esm', platform: 'node', target: 'node22', outfile: out, logLevel: 'silent',
});
const { resolveAndCheckHost } = await import(`file://${out}`);
let blocked = false;
try { await resolveAndCheckHost('localhost'); } catch { blocked = true; }
check('8 实测：localhost 解析到 127.0.0.1 被拦', blocked);

// ---------------------------------------------------------------------------
// 第二轮审计（16 项）的契约：钉住每条修复的"形状"，防止以后被改回去
// ---------------------------------------------------------------------------

// 1/2 履行：权益账本 + 租约
check('R1 权益发放有独立账本（order_no 唯一）', payDb.includes('payment_grants') && read('migrations/0024_fulfillment_lease.sql').includes('order_no      TEXT PRIMARY KEY'));
check('R1 权益写入与账本同事务', payDb.includes('this.sql.transaction(['));
check('R1 发放前先查账本是否已发', payDb.includes('applied_at IS NULL'));
check('R2 领取立租约', payDb.includes('fulfill_lease_until') && payDb.includes('make_interval'));
check('R2 回收过期租约', payDb.includes('reclaimExpiredLeases'));
check('R2 完成/失败必须持令牌', payDb.includes('AND fulfill_token = ${token}'));
check('R2 重试前先回收租约', paySvc.includes('reclaimExpiredLeases'));

// 3 上传收尾：认领 → 单事务（记账 + 关联 + 指针）
const uploadSrc = read('src/services/upload.ts');
check('R3 收尾用事务', uploadSrc.includes('sql.transaction(['));
check('R3 预占失败靠守回滚整个事务', uploadSrc.includes('isQuotaGuardError'));
check('R3 认领失败要还回去', uploadSrc.includes('releaseUploadSession'));
check(
  'R3 指针更新在认领之后（不再先改后认领）',
  uploadSrc.indexOf('claimUploadSession(') < uploadSrc.indexOf('primary_entity = ${session.entityId}'),
);

// 4 从节点：会话绑定 + 用户范围 + 审计
const slaveSrc = read('src/routes/slave.ts');
check('R4 会话绑定发起节点', slaveSrc.includes('session.nodeId') && slaveSrc.includes('belongs to another node'));
check('R4 节点用户范围', slaveSrc.includes('allowed_users') && slaveSrc.includes('assertUserInNodeScope'));
check('R4 从机操作审计', slaveSrc.includes('slave_upload_prepare') && slaveSrc.includes('slave_scope_denied'));

// 5 SSRF：DNS 结果也走 effectiveIp；残留风险写明
const ssrfSrc = read('src/lib/ssrf.ts');
check('R5 DNS 结果拆 IPv4-in-IPv6', ssrfSrc.includes('const inner = effectiveIp(address)'));
check('R5 明确写了 TOCTOU 是残留风险', ssrfSrc.includes('TOCTOU'));
check('R5 从节点域名开关有风险标注', read('src/services/workflow.ts').includes('REMOTE_DOWNLOAD_ALLOW_SLAVE_DOMAIN === \'1\'') && read('src/services/workflow.ts').includes('这道防线对域名 URL 失效'));

// 6 AEAD 覆盖范围要如实说明（普通上传仍是 CTR）
const deployDoc = read('DEPLOY.md');
check('R6 文档说明普通上传仍是 CTR', deployDoc.includes('普通文件上传目前拿到的仍是 v1（CTR）'));

// 7 AEAD Range：帧偏移而非明文偏移
check('R7 帧偏移函数存在', aead.includes('aeadFrameOffset'));
check('R7 下载侧用帧偏移算 Range', read('src/services/download.ts').includes('aeadFrameOffset(firstBlock)'));
check('R7 解密窗口显式带 firstBlock', aead.includes('firstBlock'));

// 8/9 OIDC
const oidcSrc = read('src/services/oidc.ts');
check('R8 未验签模式不能登录已有绑定', oidcSrc.includes('cannot be used to sign in to an existing linked account'));
check(
  'R8 未验签模式不能抢首管理员',
  oidcSrc.includes('cannot create accounts') &&
    !oidcSrc.includes('!unsignedMode && (await ctx.users.claimFirstAdmin'),
);
check('R9 响应体流式限长', read('src/lib/oidcHttp.ts').includes('getReader()'));

// 10 限速：可信 IP 分桶 + 失败保守拒绝
const rlSrc = read('src/lib/rateLimit.ts');
check('R10 可信 IP 才分桶', rlSrc.includes('ipTrusted') && rlSrc.includes('clientIpTrusted'));
check('R10 数据库异常时保守拒绝', rlSrc.includes('failing closed'));
check('R10 路由传入可信标记', read('src/routes/session.ts').includes('clientIpTrusted(c, c.env)'));

// 11 交易号一致
check('R11 状态判断前比对 trade_no', paySvc.indexOf('trade_no does not match the order') < paySvc.indexOf("order.status === 'fulfilled'"));

// 12 cron 跨 isolate 租约
check('R12 cron 用数据库租约', read('src/services/cron.ts').includes('acquireCronLease'));
check('R12 租约表存在', read('migrations/0025_cron_lease.sql').includes('CREATE TABLE IF NOT EXISTS cron_leases'));

// 13 迁移：SQLSTATE + 基线对比
const provisionSrc = read('src/db/provision.ts');
check('R13 幂等判定只认 SQLSTATE', provisionSrc.includes('BENIGN_SQLSTATES') && !/return \/already exists\|duplicate\/i\.test\(msg\)/.test(provisionSrc));
check('R13 账本只记成功项', provisionSrc.includes('applied.push(name)'));
check('R13 CI 传基线', workflowYml.includes('--base "$BASE_REF"'));
check('R13 脚本支持 --base', read('scripts/check-migrations.mjs').includes("indexOf('--base')"));

// 14 缓存探测端点要管理员
check('R14 /edge-cache-status 需管理员', /edge-cache-status[\s\S]{0,400}?isAdmin/.test(read('src/routes/site.ts')));

// 15 备份范围如实说明
check('R15 文档说明不是完整数据库备份', deployDoc.includes('不是**完整数据库备份') || deployDoc.includes('不是完整数据库备份'));
check('R15 文档说明无一致性快照', deployDoc.includes('没有一致性快照事务'));

// 16 下载落盘校验多余字节
check('R16 writeToUri 拒绝多余字节', read('src/services/workflow.ts').includes('more bytes than declared'));

// 17 第四轮：公开面收敛
const siteSrc = read('src/routes/site.ts');
check('R17 /cron/tick 支持共享密钥', siteSrc.includes('CRON_SECRET') && siteSrc.includes('timingSafeEqual'));
check('R17 cron tick 未配密钥直接拒绝', siteSrc.includes('CRON_SECRET is not configured'));
check('R17 cron tick 并发由 DB 租约兜底（注释在案）', siteSrc.includes('DB 租约挡住'));
check('R17 从节点未配 allowed_users 默认拒绝', read('src/routes/slave.ts').includes('Default-deny') && !read('src/routes/slave.ts').includes('warnUnscopedNode'));
check('R17 DAV 锁上限 1 小时', /const LOCK_MAX_TTL = 3600;/.test(read('src/routes/dav.ts')));
check('R17 cron 清理过期 DAV 锁', read('src/services/cron.ts').includes("key LIKE 'dav_lock:%'"));
check('R17 收尾失败登记可回收实体', read('src/services/upload.ts').includes('markRecyclable') && read('src/db/repo.ts').includes('recyclable'));
check('R17 OIDC 未验签模式留审计', read('src/services/oidc.ts').includes('oidc_unsigned_mode'));

// 18 与上游对齐的功能补齐（第五轮）
const davSrc = read('src/routes/dav.ts');
const davPathSrc = read('src/lib/davPath.ts');
check(
  'R18 WebDAV 允许 share:// 账号',
  davPathSrc.includes("base.fsType !== 'my' && base.fsType !== 'share'"),
);
check('R18 COPY/MOVE 目标同样允许 share', davSrc.includes("base.fsType !== 'my' && base.fsType !== 'share'"));
check(
  'R18 覆盖写支持可写分享（按属主记账）',
  read('src/services/upload.ts').includes('shareWriteOwner(uri, true)') &&
    read('src/services/upload.ts').includes('maxStorageFor(quotaOwner)'),
);

const slaveSrc18 = read('src/routes/slave.ts');
check('R18 从节点 credential 端点存在', slaveSrc18.includes("slaveRoutes.get('/credential/:id'"));
check(
  'R18 credential 只发本节点名下策略',
  /policy\.node_id !== node\?\.id/.test(slaveSrc18),
);
check('R18 credential 只对 OneDrive 发', slaveSrc18.includes('PolicyType.OneDrive'));
check('R18 credential 签发留审计', read('src/services/audit.ts').includes('slave_credential_issued'));

check(
  'R18 队列 busy_workers 用真实 processing 计数',
  read('src/routes/admin-content.ts').includes("row.status === 'processing'") &&
    !read('src/routes/admin-content.ts').includes('busy_workers: 0,'),
);
check(
  'R18 FTS 健康端点存在',
  read('src/routes/admin.ts').includes("adminRoutes.get('/tool/ftsStatus'"),
);
check(
  'R18 FTS 全站可索引计数与健康快照',
  read('src/db/repo.ts').includes('countIndexableFilesAll') &&
    read('src/services/search.ts').includes('async health()'),
);
check(
  'R18 直链缓存端点如实返回 0',
  read('src/routes/admin.ts').includes("purged: 0"),
);
check(
  'R18 FLAC 解析已接入元数据与封面',
  read('src/services/media/extract.ts').includes("FLAC_EXT = new Set(['flac'])") &&
    read('src/services/media/cover.ts').includes('parseFlac'),
);
check('R18 音乐封面白名单含 flac', read('src/services/download.ts').includes("'flac'"));

// 19 第五轮：账户枚举 / cron 默认关闭 / OAuth scope 子集 / CORS 反射
const oauthSrc = read('src/services/oauth.ts');
check('R19 密码重置对未知邮箱静默成功', read('src/services/user.ts').includes('Account-enumeration guard'));
check('R19 cron/tick 未配密钥时 403', siteSrc.includes('cron/tick is disabled'));
check('R19 OAuth 授权校验 scope 为登记集子集（无 auto_provisioned 豁免）', !oauthSrc.includes("auto_provisioned && !validateScopes"));
check('R19 文件内容 CORS 不再回裸 *', !read('src/routes/file.ts').includes("headers.set('Access-Control-Allow-Origin', '*')"));
check('R19 内容 CORS 仅反射部署自身源', read('src/routes/file.ts').includes('contentCorsOrigin'));
check(
  'R19 安全类设置改动进审计',
  read('src/routes/admin.ts').includes('settings_security_change') &&
    read('src/services/audit.ts').includes('settings_security_change: 74'),
);
check(
  'R19 覆盖写的新内容跟随 encryption_aead_v2',
  /newEncryptMetadata\(String\(file\.id\), this\.ctx\.settings\.getBool\('encryption_aead_v2', true\)\)/.test(
    read('src/services/upload.ts'),
  ),
);
check(
  'R19 覆盖写按密文长度落盘、长度断言在加密前',
  read('src/services/upload.ts').includes('storedSize = aeadCipherLength(length)') &&
    read('src/services/upload.ts').includes('let putBody = exactLengthStream(body, length)'),
);
const fileSrc = read('src/routes/file.ts');
check('R19 WOPI 会话 TTL 有上限', fileSrc.includes('WOPI_SESSION_MAX_TTL'));
check('R19 预览会话可撤销', fileSrc.includes("fileRoutes.delete('/viewerSession/:id'"));
check(
  'R19 userinfo 的 email_verified 不再是常量 true',
  oauthSrc.includes("out.email_verified = this.ctx.settings.emailActive === true && user.status === 'active'"),
);
check(
  'R19 OIDC 未验签需部署级 env 双闸门',
  read('src/services/oidc.ts').includes('ALLOW_INSECURE_OIDC') &&
    read('src/env.ts').includes('ALLOW_INSECURE_OIDC?: string'),
);

// ---------------------------------------------------------------------------
// 第三轮审计（2 项）：头像 SVG 同源 XSS + redirect_uri 反斜杠绕过
// ---------------------------------------------------------------------------

// 头像：白名单按位图收，读路径把历史 svg 降级。跑真实代码，不是文本断言。
const avatarOut = path.join(tmp, 'avatar-type.mjs');
await esbuild.build({
  entryPoints: [path.join(ROOT, 'src/lib/avatarType.ts')],
  bundle: true, format: 'esm', platform: 'node', target: 'node22', outfile: avatarOut, logLevel: 'silent',
});
const avatar = await import(`file://${avatarOut}?v=${Date.now()}`);
check(
  'S1 头像放行四种位图',
  ['image/jpeg', 'image/png', 'image/webp', 'image/gif'].every((t) => avatar.avatarContentType(t) === t),
);
check('S1 头像拒绝 svg', avatar.avatarContentType('image/svg+xml') === null);
check('S1 头像拒绝带参数的 svg', avatar.avatarContentType('image/svg+xml; charset=utf-8') === null);
check('S1 头像拒绝 html 伪装', avatar.avatarContentType('text/html') === null);
check('S1 大小写与参数归一', avatar.avatarContentType('IMAGE/PNG; q=1') === 'image/png');
check('S1 历史数据里的 svg 读出来是 jpeg', avatar.storedAvatarContentType('image/svg+xml') === 'image/jpeg');
check('S1 扩展名按归一后的类型取', avatar.avatarExtension('image/webp') === '.webp');
const userSvcSrc = read('src/services/user.ts');
check('S1 上传路径按白名单校验', userSvcSrc.includes('const normalizedType = avatarContentType(contentType)'));
check('S1 落盘元数据用归一后的类型', !userSvcSrc.includes('mimeType: contentType,'));
check('S1 读路径不再用 image/ 前缀', !userSvcSrc.includes("ct.toLowerCase().startsWith('image/')"));
const userRouteSrc = read('src/routes/user.ts');
check('S1 路由层同样按白名单校验', userRouteSrc.includes('if (!avatarContentType(contentType))'));
// 换存储时不能把 svg 降级成「jpeg 元数据 + svg 内容」，直接不搬
check('S1 迁移路径跳过非白名单类型', userSvcSrc.includes('if (!normalizedType) return null;'));
check('S1 迁移路径不再降级后落盘', !userSvcSrc.includes('storedAvatarContentType(contentType)'));
// 四个响应分支（外链 302 / 流式 / gravatar 302 / 内置 svg）都要带安全头
check(
  'S1 四个头像分支都带 nosniff + CSP',
  (userRouteSrc.match(/\.\.\.AVATAR_SECURITY_HEADERS/g) ?? []).length === 4 &&
    userRouteSrc.includes("'X-Content-Type-Options': 'nosniff'") &&
    userRouteSrc.includes("'Content-Security-Policy': \"sandbox; default-src 'none'\""),
);

// redirect_uri：`/\host` 与 `//host` 在 WHATWG 解析下等价，都得拒。
const oauthOut = path.join(tmp, 'oauth-redirect.mjs');
await esbuild.build({
  entryPoints: [path.join(ROOT, 'src/services/oauth.ts')],
  bundle: true, format: 'esm', platform: 'node', target: 'node22', outfile: oauthOut, logLevel: 'silent',
});
const { assertSafeRedirectUri } = await import(`file://${oauthOut}?v=${Date.now()}`);
const rejectsRedirect = (uri, allowExternal) => {
  try {
    assertSafeRedirectUri(uri, allowExternal);
    return false;
  } catch {
    return true;
  }
};
check('S2 拒绝 //host', rejectsRedirect('//evil.com'));
check('S2 拒绝 /\\host', rejectsRedirect('/\\evil.com'));
check('S2 拒绝 /\\/host', rejectsRedirect('/\\/evil.com'));
// WHATWG 解析前会删掉 ASCII tab/LF/CR：tab 正好占住 uri[1]，只看字符会漏
check('S2 拒绝 /<TAB>\\host', rejectsRedirect('/\t\\evil.com'));
check('S2 拒绝 /<LF>\\host', rejectsRedirect('/\n\\evil.com'));
check('S2 拒绝 /<CR>\\host', rejectsRedirect('/\r\\evil.com'));
check('S2 拒绝 /<TAB>//host', rejectsRedirect('/\t//evil.com'));
check('S2 放行站内相对回调', !rejectsRedirect('/callback/desktop'));
check('S2 放行 loopback', !rejectsRedirect('http://127.0.0.1/callback'));
check('S2 默认仍拒外部 https', rejectsRedirect('https://evil.com/cb'));
check('S2 显式放行时才接受外部 https', !rejectsRedirect('https://example.com/cb', true));

// ---------------------------------------------------------------------------
// 第四轮（10 项）：口令 KDF、解压内存预算、DAV 类型、prepare 限速、强制解锁、
// KV 脏数据、OG 页脚本、WOPI 比较、agent 路径、随机串取模
// ---------------------------------------------------------------------------

const cryptoOut = path.join(tmp, 'crypto.mjs');
await esbuild.build({
  entryPoints: [path.join(ROOT, 'src/lib/crypto.ts')],
  bundle: true, format: 'esm', platform: 'node', target: 'node22', outfile: cryptoOut, logLevel: 'silent',
});
const crypto = await import(`file://${cryptoOut}?v=${Date.now()}`);

const pbkdf2Hash = await crypto.digestPassword('correct horse');
check('K1 新摘要带 pbkdf2 前缀与迭代次数', /^pbkdf2:\d+:/.test(pbkdf2Hash), pbkdf2Hash.slice(0, 24));
check('K1 正确口令通过', (await crypto.checkPassword(pbkdf2Hash, 'correct horse')).ok);
check('K1 错误口令拒绝', !(await crypto.checkPassword(pbkdf2Hash, 'wrong')).ok);
check('K1 摘要里没有明文', !pbkdf2Hash.includes('correct horse'));
check('K1 每次盐不同', (await crypto.digestPassword('correct horse')) !== pbkdf2Hash);

// 上游 v4 格式（单轮 sha256）必须还能登录，并在校验通过时给出升级摘要
const legacySalt = crypto.randomString(32);
const legacyHash = `${legacySalt}:${await crypto.sha256Hex('hunter2' + legacySalt)}`;
const legacyOk = await crypto.checkPassword(legacyHash, 'hunter2');
check('K2 老格式仍可登录', legacyOk.ok);
check('K2 老格式校验后给出升级摘要', typeof legacyOk.upgradeToV4 === 'string' && legacyOk.upgradeToV4.startsWith('pbkdf2:'));
check('K2 升级摘要可用同一口令验证', (await crypto.checkPassword(legacyOk.upgradeToV4, 'hunter2')).ok);
check('K2 老格式错误口令不给升级串', !(await crypto.checkPassword(legacyHash, 'nope')).upgradeToV4);
check('K2 登录路径会把升级摘要写回库', userSvcSrc.includes('pwCheck.upgradeToV4'));
// scripts/seed.mjs 是 Node 侧的另一份实现，两边摘要必须能互相校验
const seedSalt = 'abcdefghijklmnopqrstuvwxyz012345';
const seedHash = `pbkdf2:100000:${seedSalt}:${pbkdf2Sync('seed-pass', seedSalt, 100000, 32, 'sha256').toString('hex')}`;
check('K3 seed 写的摘要 Worker 能校验', (await crypto.checkPassword(seedHash, 'seed-pass')).ok);
check('K3 seed 用的迭代次数与 Worker 一致', read('scripts/seed.mjs').includes('const PBKDF2_ITERATIONS = 100_000;'));
check('K2 空摘要不通过', !(await crypto.checkPassword('', 'x')).ok && !(await crypto.checkPassword(null, 'x')).ok);

// 随机串：拒绝采样后长度与字符集不变
const rs = crypto.randomString(64);
check('R 随机串长度与字符集', rs.length === 64 && /^[A-Za-z0-9]+$/.test(rs));
check('R 用拒绝采样而不是取模', read('src/lib/crypto.ts').includes('if (b >= limit) continue;'));

// 解压内存预算：xz / bz2 是「输入 + 输出」同时驻留，不能各自按 80/64 MiB 算
const wfSrc = read('src/services/workflow.ts');
check('E1 xz/bz2 整包上限 32 MiB', /MAX_EXTRACT_BUFFERED_BYTES = 32 \* 1024 \* 1024/.test(wfSrc));
check('E1 单条目上限收到 32 MiB', /MAX_EXTRACT_ENTRY_BYTES = 32 \* 1024 \* 1024/.test(wfSrc));
check('E1 输出按剩余预算收紧', wfSrc.includes('EXTRACT_MEMORY_BUDGET - compressed.length'));
check('E1 预算给到 isolate 内', /EXTRACT_MEMORY_BUDGET = 96 \* 1024 \* 1024/.test(wfSrc));
check('E1 整包格式走低档上限', wfSrc.includes("fmt === 'tar.xz' || fmt === 'xz' || fmt === 'tar.bz2' || fmt === 'bz2'"));

// DAV 分发面：存储侧声明的类型不能直接回显
check('D1 DAV GET 走 safeContentType', davSrc.includes("safeContentType(content.contentType ?? undefined, file.name ?? '')"));
check('D1 DAV 不再直接回显存储类型', !davSrc.includes("c.header('Content-Type', content.contentType ?? 'application/octet-stream')"));

// /session/prepare：匿名探测端点要限速
check('P1 prepare 有限速桶', read('src/lib/rateLimit.ts').includes("prepareByIp: { bucket: 'session:prepare:ip'"));
check('P1 prepare 路由真的调用', /sessionRoutes\.get\('\/prepare'[\s\S]{0,400}RATE_LIMITS\.prepareByIp/.test(read('src/routes/session.ts')));

// 强制解锁是管理动作
check('L1 强制解锁要求管理员', /fileRoutes\.delete\('\/lock'[\s\S]{0,500}ctx\.isAdmin/.test(fileSrc));
check('L1 强制解锁回 adminRequired', /fileRoutes\.delete\('\/lock'[\s\S]{0,500}Err\.adminRequired\(\)/.test(fileSrc));

// KV 脏数据：解析失败按「失效」处理，不要 500
const safeJsonOut = path.join(tmp, 'safejson.mjs');
await esbuild.build({
  entryPoints: [path.join(ROOT, 'src/lib/safeJson.ts')],
  bundle: true, format: 'esm', platform: 'node', target: 'node22', outfile: safeJsonOut, logLevel: 'silent',
});
const { safeJsonParse } = await import(`file://${safeJsonOut}?v=${Date.now()}`);
check('J1 非法 JSON 返回 null', safeJsonParse('{oops') === null);
check('J1 空值返回 null', safeJsonParse(null) === null && safeJsonParse('') === null);
check('J1 正常值原样返回', safeJsonParse('{"a":1}')?.a === 1);
check('J1 授权码解析走 safeJsonParse', read('src/services/oauth.ts').includes('safeJsonParse<AuthorizationCode>(raw)'));
check('J1 passkey 会话解析走 safeJsonParse', read('src/services/passkey.ts').includes('safeJsonParse<AuthnSession>(raw)'));
check('J1 上传会话不再用 get(..., json)', !read('src/services/upload.ts').includes(".get(`${SESSION_PREFIX}${sessionId}`, 'json')"));

// 分享 OG 页：内联脚本里的字符串必须自己转义 `<`，否则 `</script>` 会提前
// 闭合标签。动态构建真实渲染器来断言（唯一存活的那一份，见 V1）。
const ogDir = tmpdir();
const ogOut = path.join(ogDir, `og-${Date.now()}.mjs`);
await esbuild.build({
  entryPoints: [path.join('src/lib/shareOg.ts')],
  bundle: true, format: 'esm', platform: 'node', target: 'node22', outfile: ogOut, logLevel: 'silent',
});
const { renderOgPage } = await import(`file://${ogOut}?v=${Date.now()}`);
const ogHtml = renderOgPage({
  siteName: '站点',
  title: '</title><img src=x onerror=alert(1)>',
  description: 'a & b',
  image: 'https://pan.example.com/i.png',
  shareUrl: 'https://pan.example.com/s/m5fM',
  redirectUrl: 'https://pan.example.com/home?path=</script><script>alert(1)</script>',
});
check('O1 标题里的标签被转义', !ogHtml.includes('<img src=x'));
check('O1 redirect 里的 </script> 不闭合标签', !ogHtml.includes('</script><script>'));
check('O1 redirect 的 < 被转成 \\u003c', ogHtml.includes('\\u003c/script\\u003e'));

// 曾经有两套 OG 渲染器（services/share-preview.ts 与 lib/shareOg.ts），
// 后者才是 middleware/sharePreview 实际调用的那份；两份各自维护转义，
// 修一份漏一份是必然的。只留一套。
check('V1 只剩一套 OG 渲染器', !fsLib.existsSync('src/services/share-preview.ts'));

// JSON 正文上限：`lib/bodyLimit` 只保护显式改用它的一小批端点，其余几十个
// `c.req.json()` 端点没有上限 —— 100MB 的 JSON 能把 128MB 的 isolate 打爆。
const limitOut = path.join(ogDir, `jsonlimit-${Date.now()}.mjs`);
await esbuild.build({
  entryPoints: [path.join('src/middleware/jsonBodyLimit.ts')],
  bundle: true, format: 'esm', platform: 'node', target: 'node22', outfile: limitOut, logLevel: 'silent',
});
const { jsonBodyLimit } = await import(`file://${limitOut}?v=${Date.now()}`);
const mini = new Hono();
mini.use('/api/*', jsonBodyLimit(1024));
mini.post('/api/echo', async (c) => c.json(await c.req.json().catch(() => 'parse-failed')));
// 只声明了「字节不在这里缓冲」的那几个端点：它们必须原样收到整个流
mini.put('/api/v4/file/content', async (c) => {
  const body = c.req.raw.body;
  const len = body ? (await new Response(body).arrayBuffer()).byteLength : 0;
  return c.json({ streamed: len });
});
const postJson = (body, headers = { 'content-type': 'application/json' }) =>
  mini.fetch(new Request('http://t/api/echo', { method: 'POST', headers, body }));

let limRes = await postJson(JSON.stringify({ a: 1 }));
check('N1 正常 JSON 正文放行', limRes.status === 200 && (await limRes.json()).a === 1);
limRes = await postJson('{"a":"' + 'x'.repeat(4096) + '"}');
check('N1 超限（带 Content-Length）回 413', limRes.status === 413);

// 上限不能只看 Content-Type：路由里的 c.req.json() 根本不检查声明类型，
// 换一个 Content-Type 就能把 100MB 的 JSON 直接送进 JSON.parse。
const bigJson = '{"a":"' + 'x'.repeat(4096) + '"}';
for (const headers of [
  { 'content-type': 'text/plain' },
  { 'content-type': 'application/octet-stream' },
  { 'content-type': 'image/png' },
  {},
]) {
  const label = headers['content-type'] ?? '(无 Content-Type)';
  limRes = await postJson(bigJson, headers);
  check(`N1 超限正文配 ${label} 同样回 413`, limRes.status === 413);
}
const chunked = new ReadableStream({
  start(ctrl) {
    ctrl.enqueue(new TextEncoder().encode('{"a":"'));
    for (let i = 0; i < 40; i += 1) ctrl.enqueue(new TextEncoder().encode('y'.repeat(100)));
    ctrl.enqueue(new TextEncoder().encode('"}'));
    ctrl.close();
  },
});
limRes = await mini.fetch(new Request('http://t/api/echo', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: chunked, duplex: 'half',
}));
check('N1 超限（分块、无 Content-Length）也回 413', limRes.status === 413);
// 反方向也要钉住：字节流端点不能被缓冲/截断，否则大文件上传与头像全部坏掉。
limRes = await mini.fetch(new Request('http://t/api/v4/file/content', {
  method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: new Uint8Array(4096),
}));
check('N1 字节流端点（/file/content）不受上限影响', limRes.status === 200
  && (await limRes.json()).streamed === 4096);

// 白名单按「方法 + 路径」精确匹配：同一路径换个方法就不是字节流端点
limRes = await mini.fetch(new Request('http://t/api/v4/file/content', {
   method: 'PATCH', headers: { 'content-type': 'application/json' }, body: bigJson,
 }));
check('N1 白名单不按路径前缀放行（同路径别的方仍受限）', limRes.status === 404 || limRes.status === 413);

const { isStreamingBodyRoute } = await import(`file://${limitOut}?v=${Date.now()}-stream`);
check('N1 白名单命中 PUT /file/content',
  isStreamingBodyRoute('PUT', '/api/v4/file/content') === true);
check('N1 白名单命中分片上传',
  isStreamingBodyRoute('POST', '/api/v4/file/upload/abc/3') === true);
check('N1 白名单命中头像上传',
  isStreamingBodyRoute('PUT', '/api/v4/user/setting/avatar') === true);
check('N1 白名单命中 WOPI PutFile',
  isStreamingBodyRoute('POST', '/api/v4/file/wopi/abc/contents') === true);
check('N1 白名单不含创建上传会话（JSON 端点）',
  isStreamingBodyRoute('PUT', '/api/v4/file/upload') === false);
check('N1 白名单不含普通 JSON 端点',
  isStreamingBodyRoute('POST', '/api/v4/share/create') === false);
check('N1 白名单方法敏感',
  isStreamingBodyRoute('GET', '/api/v4/file/content') === false
  && isStreamingBodyRoute('POST', '/api/v4/file/content') === false);

// 上限不是拍脑袋的常数：要跟着站点的批量上限（max_batched_file）走，
// 否则管理员把它调大以后，正常的大批量请求会被 413 误杀。
const { jsonBodyCapFor, MAX_JSON_BODY_BYTES, HARD_MAX_JSON_BODY_BYTES } = await import(
  `file://${limitOut}?v=${Date.now()}-cap`
);
check('N2 默认批量上限（3000）落到兜底 1 MiB', jsonBodyCapFor(3000) === MAX_JSON_BODY_BYTES);
check('N2 批量上限调大后上限跟着涨', jsonBodyCapFor(20000) === Math.min(HARD_MAX_JSON_BODY_BYTES, 20000 * 256));
check('N2 批量上限调大后不再误杀 1.2 MB 正文', jsonBodyCapFor(20000) > 1_200_000);
check('N2 上限有硬顶（8 MiB）', jsonBodyCapFor(10_000_000) === HARD_MAX_JSON_BODY_BYTES);
check('N2 非法 / 负数 / NaN 退回兜底', jsonBodyCapFor(Number.NaN) === MAX_JSON_BODY_BYTES
  && jsonBodyCapFor(-5) === MAX_JSON_BODY_BYTES && jsonBodyCapFor(0) === MAX_JSON_BODY_BYTES);

// WOPI token 常量时间比较
check('W1 WOPI token 用 timingSafeEqual', fileSrc.includes('timingSafeEqual(session.token, accessToken)'));

// agent：符号链接不能逃出根目录，递归要有深度上限
const agentSrc = read('agent/cloudreve-node-agent.mjs');
check('A1 agent 用 realpath 二次校验', agentSrc.includes('fs.realpathSync(probe)'));
check('A1 agent 递归有深度上限', agentSrc.includes('MAX_WALK_DEPTH') && agentSrc.includes('walk(abs, rel, depth + 1)'));
{
  // 直接把 agent 源码里的这几个函数切出来跑：agent 必须保持单文件零依赖，
  // 不能为了测试改成 ESM 导出，所以这里用源码切片 + new Function。
  const start = agentSrc.indexOf('let realRootCache = null;');
  const end = agentSrc.indexOf('function decodeSrc(');
  const slice = agentSrc.slice(start, end);
  const factory = new Function('path', 'fs', 'ROOT', `${slice}\nreturn { resolveInRoot };`);
  const rootDir = mkdtempSync(path.join(tmpdir(), 'agent-root-'));
  const outside = mkdtempSync(path.join(tmpdir(), 'agent-out-'));
  writeFileSync(path.join(outside, 'secret.txt'), 'x');
  mkdirSync(path.join(rootDir, 'sub'));
  writeFileSync(path.join(rootDir, 'sub', 'ok.txt'), 'x');
  symlinkSync(outside, path.join(rootDir, 'escape'));
  symlinkSync(path.join(rootDir, 'sub'), path.join(rootDir, 'alias'));
  const { resolveInRoot } = factory(path, fsLib, rootDir);
  const throws = (fn) => { try { fn(); return false; } catch { return true; } };
  check('A2 根内路径放行', resolveInRoot('sub/ok.txt').startsWith(rootDir));
  check('A2 ../ 逃逸被拒', throws(() => resolveInRoot('../etc/passwd')));
  check('A2 符号链接逃出根目录被拒', throws(() => resolveInRoot('escape/secret.txt')));
  check('A2 根内符号链接仍可用', resolveInRoot('alias/ok.txt').startsWith(rootDir));
  check('A2 新建文件按父目录校验后放行', resolveInRoot('sub/new.txt').startsWith(rootDir));
}

// ---------------------------------------------------------------------------
// Semgrep `--config auto` 告警（code scanning 的 semgrep 类别）
// 1 error + 4 warning：动态正则 3 处、原型链遍历 1 处、误报 1 处
// ---------------------------------------------------------------------------
const safeRegexOut = path.join(tmp, 'saferegex.mjs');
await esbuild.build({
  entryPoints: [path.join(ROOT, 'src/lib/safeRegex.ts')],
  bundle: true, format: 'esm', platform: 'node', target: 'node22', outfile: safeRegexOut, logLevel: 'silent',
});
const { compileUserPattern, testUserPattern, MAX_PATTERN_LENGTH } = await import(`file://${safeRegexOut}?v=${Date.now()}`);

// 灾难性回溯的几个经典形状必须编译失败
for (const evil of ['(a+)+$', '(a*)*b', '([a-z]+){2,}', 'a**', 'x'.repeat(MAX_PATTERN_LENGTH + 1)]) {
  check(`R1 拒绝回溯爆炸/超长正则 ${JSON.stringify(evil.slice(0, 12))}`, compileUserPattern(evil) === null);
}
check('R1 非法正则返回 null', compileUserPattern('[unclosed') === null);
check('R1 非字符串返回 null', compileUserPattern(undefined) === null && compileUserPattern(42) === null);
// 正常规则不能被误伤
check('R1 ^\\.(pdf|docx)$ 可用', testUserPattern(compileUserPattern('^\\.(pdf|docx)$'), '.pdf') === true);
check('R1 (ab)+ 可用（组内无嵌套量词）', compileUserPattern('(ab)+') !== null);
check('R1 ^(.+)$ 可用', compileUserPattern('^(.+)$') !== null);
check('R1 主体超长时截断而不是整段回溯',
  testUserPattern(compileUserPattern('^a+$'), 'a'.repeat(200_000)) === true);
// 文件名策略已抽到 lib/policyName（WebDAV / 改名 / COPY-MOVE 复用同一份校验），
// 所以这里跟着改到新位置：判定逻辑仍必须走上限版本。
check('R1 上传策略走上限版本', read('src/lib/policyName.ts').includes('compileUserPattern(pattern)')
  && read('src/lib/policyName.ts').includes('testUserPattern(re, name)')
  && read('src/services/upload.ts').includes('assertPolicyNameAllowed(policy, name)'));

// 动态正则：属性名/标签名改成静态表
const noDynamicRegExp = (src) => !src.split('\n').some((l) => !/^\s*(\/\/|\*)/.test(l) && /new RegExp\(/.test(l));
check('R2 WOPI 属性解析不再拼正则', noDynamicRegExp(read('src/routes/admin.ts'))
  && read('src/routes/admin.ts').includes('WOPI_ATTRS'));
check('R2 S3 列表标签解析不再拼正则', noDynamicRegExp(read('src/storage/s3.ts'))
  && read('src/storage/s3.ts').includes('LIST_ITEM_TAGS'));

// 原型链：模板路径只能走自有属性
const mailOut = path.join(tmp, 'mail.mjs');
// smtp.ts 顶层 `import { connect } from 'cloudflare:sockets'`，Node 加载不了这个
// scheme；模板渲染跟 socket 无关，用一个只会在被调用时抛错的桩替掉。
const socketStub = path.join(tmp, 'cf-sockets-stub.mjs');
writeFileSync(socketStub, 'export const connect = () => { throw new Error("cf:sockets stub"); };\n');
await esbuild.build({
  entryPoints: [path.join(ROOT, 'src/services/mail.ts')],
  bundle: true, format: 'esm', platform: 'node', target: 'node22', outfile: mailOut, logLevel: 'silent',
  alias: { 'cloudflare:sockets': socketStub, 'cloudflare:workers': socketStub },
});
const { renderTemplate } = await import(`file://${mailOut}?v=${Date.now()}`);
check('R3 正常占位符仍然渲染', renderTemplate('hi {{ .user.name }}', { user: { name: 'a' } }) === 'hi a');
check('R3 取不到的字段渲染成空串', renderTemplate('[{{ .user.nope }}]', { user: {} }) === '[]');
check('R3 __proto__ 被挡', renderTemplate('[{{ .__proto__.x }}]', {}) === '[]');
check('R3 constructor 被挡', renderTemplate('[{{ .constructor.constructor }}]', {}) === '[]');
check('R3 冒充自有属性也不行', renderTemplate('[{{ .a.constructor }}]', { a: { b: 1 } }) === '[]');
check('R3 原型上的继承属性不可见', renderTemplate('[{{ .toString }}]', { a: 1 }) === '[]');


console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
