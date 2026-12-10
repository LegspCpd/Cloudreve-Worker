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
check('1 金额严格格式', paySvc.includes('^\\d{1,10}(\\.\\d{1,2})?$'));
check('1 状态机含 fulfilling / fulfillment_failed', paySvc.includes("'fulfilling'") && paySvc.includes("'fulfillment_failed'"));
check('1 markFailed 不再只匹配 pending', payDb.includes("status IN ('paid', 'fulfilling')"));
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
check('11 迁移账本与 CI 校验', read('src/db/provision.ts').includes('schema_migrations') && read('.github/workflows/ci.yml').includes('test:migrations'));
check('12 文档说明备份范围与支付恢复', read('DEPLOY.md').includes('不是完整的数据库备份') && read('DEPLOY.md').includes('已付未履行'));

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

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
