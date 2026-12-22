// 12 项安全审计的静态/动态契约（防止回退）。
// 覆盖：支付状态机与回调校验、AEAD、CI 权限、备份加密、OIDC、部署清理、
// SSRF 解析后校验、迁移账本、文档一致性。
// 跑法：node test/security-fixes.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';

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

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
