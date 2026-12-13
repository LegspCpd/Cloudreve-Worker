// 第三方安全审计修复的静态契约（防止回退）。
//
// 本轮修复的四个高危 + 两个中危：
//   H1 OAuth refresh 丢 scope（越权）      —— user.refresh() 透传 scopes/clientId
//                                             + grant 撤销校验
//   H2 agent SSRF 绕过                    —— 见 test/agent-ssrf-parity.mjs（动态）
//   H3 .xml 同源内联 XSS                  —— disposition.ts XML 家族（test:lib 动态钉）
//   H4 节点验签空密钥                     —— verifyNodeSignature fail-closed + upsert 非空
//   M7 refresh token 轮换 + 复用检测      —— jti + UsedRefreshPrefix + 复用吊销全会话
//   M8 支付恒时比较 / 礼品卡脱敏 / 兑换限速
// 跑法：node test/security-audit-fixes.mjs
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');

let pass = 0, fail = 0;
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log('ok   ' + name); }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ` — ${detail}` : '')); }
};

// --- H1 OAuth refresh 不丢 scope ---
const userSvc = read('src/services/user.ts');
const oauthSvc = read('src/services/oauth.ts');
const jwtLib = read('src/lib/jwt.ts');
check('H1 issueToken 支持 oauth scopes/clientId 透传',
  userSvc.includes('oauth?: { scopes: string[]; clientId: string; refreshTTLSeconds?: number | null }') &&
  userSvc.includes('...(oauth ? { scopes: oauth.scopes, clientId: oauth.clientId } : {})'));
check('H1 refresh 有 client_id 分支并校验 grant',
  userSvc.includes('if (claims.client_id)') &&
  userSvc.includes('activeRefreshGrant(') &&
  userSvc.includes("throw new AppError(40020, 'Invalid refresh token')"));
check('H1 grant 无效 / scopes 空时 fail-closed',
  userSvc.includes('if (!grant) throw new AppError(40020') &&
  userSvc.includes('if (scopes.length === 0) throw new AppError(40020'));
check('H1 activeRefreshGrant 只认未撤销的 grant',
  oauthSvc.includes('if (!app || !app.is_enabled) return null;') &&
  oauthSvc.includes('if (scopes === null) return null;'));
check('H1 新 token 一定带 scopes claim（checkScope 对 undefined 全量放行）',
  userSvc.includes('scopes = grant.scopes.length ? grant.scopes : (claims.scopes ?? [])'));

// --- H4 节点验签空密钥 ---
const nodeRpc = read('src/lib/nodeRpc.ts');
const adminContent = read('src/routes/admin-content.ts');
check('H4 入站验签对空密钥 fail-closed',
  nodeRpc.includes("if (!(args.slaveKey ?? '').trim())") &&
  nodeRpc.includes("reason: 'node has no slave key configured'"));
check('H4 创建/更新 slave 节点强制非空密钥',
  adminContent.includes("if (type === 'slave' && !slaveKey)") &&
  adminContent.includes("throw Err.param('Slave node key is required')"));

// --- M7 refresh token 轮换 + 复用检测 ---
check('M7 refresh token 带 jti', jwtLib.includes('jti: crypto.randomUUID()'));
check('M7 已用标记前缀', jwtLib.includes("UsedRefreshPrefix = 'jwt_refresh_used_'"));
check('M7 refresh 检查复用并吊销全会话',
  userSvc.includes('UsedRefreshPrefix') &&
  userSvc.includes('refresh_token_reuse_detected') &&
  userSvc.includes('if (claims.jti)'));
check('M7 轮换标记 TTL 覆盖 token 剩余有效期',
  userSvc.includes('expirationTtl: Math.max(60, (claims.exp ?? Math.floor(Date.now() / 1000)) - Math.floor(Date.now() / 1000))'));

// --- M8 支付 / 礼品卡 ---
const paySvc = read('src/services/payment.ts');
const payRoute = read('src/routes/payment.ts');
const rateLimit = read('src/lib/rateLimit.ts');
check('M8 回调签名恒时比较',
  paySvc.includes('timingSafeEqual(epaySign(params, provider.key).toLowerCase(), sign.toLowerCase())') &&
  !paySvc.includes('.toLowerCase() !== sign.toLowerCase()'));
check('M8 礼品卡审计只记指纹',
  paySvc.includes('code_fingerprint') && !paySvc.includes("code: clean"));
check('M8 兑换码明文不再进日志（sha256 截断指纹）',
  paySvc.includes('sha256Hex(clean)).slice(0, 16)'));
check('M8 兑换接口限速接线',
  rateLimit.includes("redeemByUser: { bucket: 'redeem:user', limit: 10, windowSec: 60 }") &&
  payRoute.includes('RATE_LIMITS.redeemByUser'));
check('M8 找回密码邮箱维度限速（轰炸主防线）',
  rateLimit.includes("resetByEmail: { bucket: 'reset:email', limit: 3, windowSec: 300 }") &&
  read('src/routes/user.ts').includes('RATE_LIMITS.resetByEmail'));

// --- 配套：审计事件已注册 ---
check('配套 审计事件 refresh_token_reuse_detected 已注册',
  read('src/services/audit.ts').includes('refresh_token_reuse_detected'));

// --- 关联测试文件在位 ---
check('配套 agent SSRF 对齐测试在位', read('test/agent-ssrf-parity.mjs').includes('双向'));
check('配套 XML XSS 回归在位', read('scripts/test-lib.mjs').includes('XML 家族降级'));

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
