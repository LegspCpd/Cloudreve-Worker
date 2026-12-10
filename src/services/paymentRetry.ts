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
 */
import type { Env } from '../env';
import { loadSettings } from '../settings/provider';
import { AppContext } from './context';
import { HashIDCodec } from '../lib/hashid';
import { JWTService } from '../lib/jwt';
import { PaymentService } from './payment';

export async function retryPaymentFulfillments(env: Env): Promise<number> {
  const settings = await loadSettings(env);
  const ctx = new AppContext(
    env,
    settings,
    new HashIDCodec(settings.hashIdSalt),
    new JWTService(settings.secretKey),
  );
  return new PaymentService(ctx).retryDue(20);
}
