/**
 * 支付履行的定时重试入口。
 *
 * 安全修复：旧实现里订单在 paid 后履行失败会被 markFailed() 静默忽略
 * （那个 UPDATE 只匹配 status='pending'），而回调再次遇到 paid 又直接返回 ——
 * 钱收了、货没发、重试无效。现在失败态是 fulfillment_failed，cron 按
 * 原幂等键重新执行发货，8 次上限后转人工（管理端 /order/unfulfilled）。
 *
 * 本模块只负责构造无登录态的 AppContext 并调用 PaymentService.retryDue；
 * 履行本身的幂等与并发保护在 services/payment.ts + db/payment.ts。
 *
 * 可观测性（审计清单 #45/#47）：每轮把结果写进 KV（GET /site/cron-status
 * 读取）；重试后**仍有**卡单时给管理员发一封告警邮件 —— 钱已收、货没发是
 * 最不该静默的故障。去重靠 KV 标记（6 小时窗口），避免每 2 分钟的 tick 刷屏。
 */
import type { Env } from '../env';
import { loadSettings } from '../settings/provider';
import { kvFor } from '../lib/kvRouter';
import { BooleanSet, GroupPermission } from '../lib/boolset';
import { AppContext } from './context';
import { HashIDCodec } from '../lib/hashid';
import { JWTService } from '../lib/jwt';
import { MailService } from './mail';
import { PaymentService } from './payment';

export interface PaymentRetryResult {
  done: number;
  /** 本轮重试后仍处于「已付未履行且到期可重试」的订单数 */
  remaining: number;
}

/** 告警邮件的去重窗口：6 小时内最多提醒一次。 */
const ALERT_DEDUPE_KEY = 'cron:alert:payment_stuck:v1';
const ALERT_DEDUPE_TTL = 6 * 3600;
/** cron 状态键（GET /site/cron-status 读取，无敏感字段）。 */
export const PAYMENT_RETRY_STATUS_KEY = 'cron:last_payment_retry:v1';

export async function retryPaymentFulfillments(env: Env): Promise<PaymentRetryResult> {
  const settings = await loadSettings(env);
  const ctx = new AppContext(
    env,
    settings,
    new HashIDCodec(settings.hashIdSalt),
    new JWTService(settings.secretKey),
  );
  const service = new PaymentService(ctx);
  const done = await service.retryDue(20);
  const remaining = await service.countDueRetries();

  await kvFor(env, 'site')
    .put(
      PAYMENT_RETRY_STATUS_KEY,
      JSON.stringify({ at: new Date().toISOString(), done, remaining }),
      { expirationTtl: 7 * 24 * 3600 },
    )
    .catch(() => undefined);

  if (remaining > 0) {
    await alertStuckOrders(env, ctx, remaining);
  }
  return { done, remaining };
}

/**
 * 卡单告警：给管理员（IsAdmin 组用户）发邮件。没有 SMTP 或找不到管理员
 * 就静默跳过 —— 告警是尽力而为的旁路，不能反过来干扰重试主流程。
 */
async function alertStuckOrders(env: Env, ctx: AppContext, remaining: number): Promise<void> {
  try {
    const dedupe = await kvFor(env, 'site').get(ALERT_DEDUPE_KEY);
    if (dedupe) return;
    await kvFor(env, 'site').put(ALERT_DEDUPE_KEY, '1', { expirationTtl: ALERT_DEDUPE_TTL });

    // 管理员 = 用户组带 IsAdmin 位。按邮箱升序取第一个，保证多管理员时
    // 收件人稳定（不会每轮换人）。
    const rows = (await ctx.sql(
      `SELECT u.email, g.permissions FROM users u
        JOIN groups g ON g.id = u.group_users
       WHERE u.status = 'active' AND u.email IS NOT NULL AND u.email <> ''
       ORDER BY u.email ASC LIMIT 50`,
    )) as Array<Record<string, unknown>>;
    const adminEmail = rows.find((r) =>
      permissionsOfRow(r.permissions).enabled(GroupPermission.IsAdmin),
    )?.email;
    if (typeof adminEmail !== 'string' || !adminEmail) return;

    const mail = new MailService(ctx);
    if (!mail.available) return;
    await mail.send(
      adminEmail,
      `[Cloudreve] ${remaining} paid order(s) stuck in fulfillment`,
      `<p>${remaining} paid order(s) still await fulfillment after automatic retries.</p>` +
        `<p>Review them in the admin panel (payments → unfulfilled orders).</p>` +
        `<p>This alert is sent at most once every 6 hours while orders remain stuck.</p>`,
    );
  } catch (e) {
    console.error('payment stuck alert failed:', e instanceof Error ? e.message : e);
  }
}

/** 组 `permissions` 列（bytea → Uint8Array 或 base64 串）转位集。 */
function permissionsOfRow(raw: unknown): BooleanSet {
  if (raw instanceof Uint8Array) return new BooleanSet(raw);
  return BooleanSet.fromBase64(raw as unknown as string);
}
