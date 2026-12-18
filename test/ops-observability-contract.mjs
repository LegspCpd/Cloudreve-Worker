// 运维可观测性改进的契约测试（审计清单 #45/#47/#52 + #12）。
//
// 钉住三件事：
//   1. cron 与支付重试的心跳键 —— 「Cron Trigger 到底有没有生效」从
//      「翻日志」变成「访问 /site/cron-status」；
//   2. 卡单告警链路 —— 钱已收、货没发是最不该静默的故障，重试后仍有
//      到期卡单时必须触发管理员邮件（KV 去重防刷屏）；
//   3. 生产配置体检端点 —— Workers 没有启动拦截可用，ENCRYPTION_MASTER_KEY
//      回落 secret_key 这类风险靠管理端体检如实上报。
// 跑法：node test/ops-observability-contract.mjs
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
// 仓库在 Windows 上检出为 CRLF，断言里带换行的模式统一归一成 LF。
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

let pass = 0, fail = 0;
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log('ok   ' + name); }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ` — ${detail}` : '')); }
};

// --- 心跳与状态端点 ---
const cronSvc = read('src/services/cron.ts');
const paymentRetry = read('src/services/paymentRetry.ts');
const siteRoutes = read('src/routes/site.ts');
check('cron 每轮写心跳键', cronSvc.includes("CRON_STATUS_KEY = 'cron:last_run:v1'") &&
  cronSvc.includes(`kvFor(env, 'site').put(\n      CRON_STATUS_KEY`));
check('支付重试每轮写心跳键（含 done/remaining）',
  paymentRetry.includes("PAYMENT_RETRY_STATUS_KEY = 'cron:last_payment_retry:v1'") &&
  paymentRetry.includes('done, remaining'));
check('/site/cron-status 读取两条心跳键',
  siteRoutes.includes("siteRoutes.get('/cron-status'") &&
  siteRoutes.includes('CRON_STATUS_KEY') && siteRoutes.includes('PAYMENT_RETRY_STATUS_KEY'));
check('cron-status 仅管理员可见',
  siteRoutes.includes("if (!ctx.user || !ctx.isAdmin) return fail(c, Err.adminRequired());"));

// --- 卡单告警 ---
check('重试后仍有卡单才触发告警',
  paymentRetry.includes('if (remaining > 0)') && paymentRetry.includes('alertStuckOrders(env, ctx, remaining)'));
check('countDueRetries 走完整 COUNT 而非抽样',
  read('src/db/payment.ts').includes('SELECT COUNT(*)::int AS n FROM orders') &&
  paymentRetry.includes('await service.countDueRetries()'));
check('告警邮件 6 小时去重',
  paymentRetry.includes("ALERT_DEDUPE_KEY = 'cron:alert:payment_stuck:v1'") &&
  paymentRetry.includes('ALERT_DEDUPE_TTL = 6 * 3600'));
check('告警收件人在 SQL 直接按 IsAdmin 位筛（get_bit 7）且按邮箱升序取第一个',
  paymentRetry.includes('get_bit(g.permissions, 7) = 1') &&
  paymentRetry.includes('ORDER BY u.email ASC LIMIT 1') &&
  !paymentRetry.includes('LIMIT 50'));
check('SMTP 不可用时告警静默跳过（不干扰重试主流程）',
  paymentRetry.includes('if (!mail.available) return;'));

// --- 生产配置体检 ---
const adminContent = read('src/routes/admin-content.ts');
check('体检端点存在且仅管理路由可挂载',
  adminContent.includes("adminContentRoutes.get('/system/prodCheck'"));
check('体检覆盖 ENCRYPTION_MASTER_KEY 回落风险',
  adminContent.includes("'encryption_master_key'") &&
  adminContent.includes('ENCRYPTION_MASTER_KEY'));
check('体检覆盖 secret_key / hash_id_salt / 存储策略 / 管理员 / SMTP / 备份密钥',
  ["'secret_key'", "'hash_id_salt'", "'storage_policies'", "'admin_users'", "'smtp'", "'backup_encryption_key'"]
    .every((id) => adminContent.includes(id)));
check('体检输出分级（error/warn/info）与汇总',
  adminContent.includes("level: 'error' | 'warn' | 'info'") &&
  adminContent.includes('summary: { errors, warns'));
check('管理员判定走 SQL 位运算（get_bit 7 = LSB of byte 0；PG get_bit 是 MSB-first）',
  adminContent.includes('get_bit(g.permissions, 7) = 1'));

// --- index.ts 兼容：retryPaymentFulfillments 返回对象后调用处不报错 ---
const indexSrc = read('src/index.ts');
check('scheduled 处理器兼容新返回类型', indexSrc.includes('await retryPaymentFulfillments(env)'));

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
