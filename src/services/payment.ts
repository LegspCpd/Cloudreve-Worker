/**
 * 支付 / 增值服务（edge 自建 Pro 功能）。
 *
 * 商品与支付提供商配置都存在 settings 表的 JSON 键里（管理面板「增值服务」
 * 标签页编辑），由官方前端 SettingsWrapper 的通用保存链路落库：
 *
 *   payment          JSON  支付提供商列表 [{id,name,type,enabled,epay_url,pid,key,channel}]
 *   storage_products JSON  容量商品 [{id,name,price,unit,size,duration}]
 *   group_sell_data  JSON  用户组商品 [{id,name,price,unit,group_id,duration}]
 *   credit_products  JSON  积分商品 [{id,name,price,unit,credit}]
 *
 * 支付协议实现：易支付（Epay）——国内聚合支付事实标准，MD5 签名 +
 * 浏览器跳转 submit + 服务端异步 notify。签名规则（与 Epay 官方文档一致）：
 * 参数按名 ASCII 升序、排除 sign/sign_type/空值，拼 k1=v1&k2=v2，直接
 * 后接商户密钥（无 &），取 MD5 hex 小写。
 */
import type { AppContext } from './context';
import type { OrderRow, VasProductType } from '../db/types';
import { GiftCodeRepo, OrderRepo } from '../db/payment';
import { AppError, Err } from '../lib/errors';
import { md5 } from '../lib/md5';
import { randomString, sha256Hex, timingSafeEqual } from '../lib/crypto';
import { MailService } from './mail';
import { logAudit } from './audit';
import { invalidateUser } from './userCache';
import { walDone, walFail, walStart } from './wal';

// ---------------------------------------------------------------------------
// 配置（settings JSON 键）
// ---------------------------------------------------------------------------

export interface PaymentProviderConfig {
  id: string;
  name: string;
  type: 'epay';
  enabled: boolean;
  /** 易支付网关根地址，如 https://pay.example.com */
  epay_url: string;
  pid: string;
  key: string;
  /** 支付渠道：alipay / wxpay / qqpay */
  channel: string;
}

export interface StorageProduct {
  id: string;
  name: string;
  /** 单价，单位元（展示/下单货币由 currency_* 设置决定，金额统一存分） */
  price: number;
  /** 容量字节数 */
  size: number;
  /** 有效期天数，0 = 永久 */
  duration: number;
}

export interface GroupProduct {
  id: string;
  name: string;
  price: number;
  /** 目标用户组 ID（groups.id 数字） */
  group_id: number;
  duration: number;
}

export interface CreditProduct {
  id: string;
  name: string;
  price: number;
  credit: number;
}

/**
 * 主币金额 → 最小货币单位（"分"）。
 *
 * `unit` 来自设置 `currency_unit`，语义是「1 个主币 = 多少个最小单位」
 * （前端 i18n `currencyUnitDes`：「最小货币单位 (如美元 → 美分为 100)」）。
 * 默认 100（人民币分 / 美元分）。
 *
 * 原实现恒用 `* 100`，于是管理员把 currency_unit 改成 1000（例如某些小额货币）
 * 之后，面板上显示 1、实际只按 100 个最小单位下单 —— 网关收的钱差 10 倍，
 * 回调校验金额时又对不上，订单永远停在未支付。
 */
function yuanToMinor(price: unknown, unit = 100): number {
  const n = Number(price ?? 0);
  if (!Number.isFinite(n) || n < 0) return 0;
  const scale = Number.isFinite(unit) && unit > 0 ? Math.floor(unit) : 100;
  return Math.round(n * scale);
}

/**
 * 把最小单位金额格式化成网关金额字符串，精度必须与下单时的 currency_unit 匹配。
 *
 * 原实现写死 `toFixed(2)`：unit=1000（3 位小数货币）时 price 1.234 会被写成
 * "1.23"，网关确认收款后回调又是 1.23，折回 1230 分 ≠ 订单的 1234 分 ——
 * 金额校验失败，订单永远卡在 pending/paid 不发货。小数位取 unit 的十进制位数，
 * 保证 money × unit 能精确还原成下单时的最小单位金额。
 */
function minorToGatewayMoney(amountFen: number, unit: number): string {
  const scale = Number.isFinite(unit) && unit > 0 ? Math.floor(unit) : 100;
  // unit 是 10 的幂时 log10 即小数位；12.34 元 / unit=100 → 2 位，1.234 / 1000 → 3 位。
  const decimals = Math.max(0, Math.min(6, Math.round(Math.log10(scale))));
  return (amountFen / scale).toFixed(decimals);
}

/** 回调 money 允许的小数位上限：跟随订单快照的 unit，最少 2 位兼容历史订单。 */
function moneyDecimals(unit: number): number {
  const scale = Number.isFinite(unit) && unit > 0 ? Math.floor(unit) : 100;
  return Math.max(2, Math.min(6, Math.round(Math.log10(scale))));
}

export interface ShopConfig {
  providers: PaymentProviderConfig[];
  storage: StorageProduct[];
  group: GroupProduct[];
  credit: CreditProduct[];
  currency: { code: string; symbol: string; unit: number };
  creditEnabled: boolean;
}

function parseJsonArray<T>(raw: string | undefined | null): T[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? (v as T[]) : [];
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// 服务
// ---------------------------------------------------------------------------

/** 一次权益发放的目标（订单或礼品卡）：账本键 + 属主 + 商品快照。 */
export interface FulfillTarget {
  /** 订单领取时取得的令牌，礼品卡使用卡号和当前使用人校验。 */
  token: string | null;
  /** 幂等账本键：订单号，或 `gift:<卡 id>` */
  order_no: string;
  user_id: number;
  product_type: VasProductType;
  product_snapshot: Record<string, unknown>;
}

export class PaymentService {
  private readonly orders: OrderRepo;
  private readonly giftCodes: GiftCodeRepo;

  constructor(private readonly ctx: AppContext) {
    this.orders = new OrderRepo(ctx.env);
    this.giftCodes = new GiftCodeRepo(ctx.env);
  }

  /** 商店配置汇总（商店页与下单共用）。 */
  shopConfig(): ShopConfig {
    const s = this.ctx.settings;
    const providers = parseJsonArray<PaymentProviderConfig>(s.get('payment', '{}'))
      .filter((p) => p && p.enabled && p.type === 'epay' && p.epay_url && p.pid && p.key)
      .map((p) => ({ ...p, epay_url: p.epay_url.replace(/\/+$/, '') }));
    return {
      providers,
      storage: parseJsonArray<StorageProduct>(s.get('storage_products', '[]')),
      group: parseJsonArray<GroupProduct>(s.get('group_sell_data', '[]')),
      credit: parseJsonArray<CreditProduct>(s.get('credit_products', '[]')),
      currency: {
        code: s.get('currency_code', 'CNY'),
        symbol: s.get('currency_symbol', '¥'),
        unit: s.getInt('currency_unit', 100),
      },
      creditEnabled: s.getBool('credit_enabled', false),
    };
  }

  // -------------------------------------------------------------------------
  // 下单（易支付）
  // -------------------------------------------------------------------------

  /**
   * 创建订单并返回易支付跳转 URL。
   * 浏览器 302 到 payUrl 完成支付；异步通知与同步回跳都会触发履行（幂等）。
   */
  async createEpayOrder(args: {
    productType: VasProductType;
    productId: string;
    providerId: string;
    channel?: string;
  }): Promise<{ order_no: string; pay_url: string }> {
    const user = this.ctx.requireUser();
    const cfg = this.shopConfig();

    const provider = cfg.providers.find((p) => p.id === args.providerId);
    if (!provider) throw Err.param('Payment provider not found or not enabled');

    // 1 主币 = unit 个最小单位（设置 currency_unit，默认 100）。下单金额与
    // 回跳给网关的 money 必须用同一个 unit，否则两边差倍数、订单永远不成立。
    const unit = cfg.currency.unit;

    // 找商品并做快照
    let snapshot: Record<string, unknown>;
    let name: string;
    let priceFen: number;
    // 商品配置必须在收钱**之前**校验：这些值一旦进快照就不可变，若有 NaN / 0 /
    // 不存在的组，支付成功后 fulfill() 会抛错，钱收了货发不出去，只能人工补救。
    const safeDuration = (v: unknown): number => {
      const d = Number(v ?? 0);
      if (!Number.isSafeInteger(d) || d < 0 || d > 36500) throw Err.param('Invalid product duration');
      return d;
    };
    if (args.productType === 'storage') {
      const p = cfg.storage.find((x) => x.id === args.productId);
      if (!p) throw Err.param('Storage product not found');
      const size = Number(p.size);
      if (!Number.isSafeInteger(size) || size <= 0) throw Err.param('Invalid storage size');
      const duration = safeDuration(p.duration);
      name = `容量包 - ${p.name}`;
      priceFen = yuanToMinor(p.price, unit);
      snapshot = { product_id: p.id, name: p.name, size, duration, currency_unit: unit };
    } else if (args.productType === 'group') {
      const p = cfg.group.find((x) => x.id === args.productId);
      if (!p) throw Err.param('Group product not found');
      const groupId = Number(p.group_id);
      if (!Number.isSafeInteger(groupId) || groupId <= 0) throw Err.param('Invalid group id');
      if (!(await this.ctx.groups.byId(groupId))) throw Err.param('Target group not found');
      const duration = safeDuration(p.duration);
      name = `用户组 - ${p.name}`;
      priceFen = yuanToMinor(p.price, unit);
      snapshot = { product_id: p.id, name: p.name, group_id: groupId, duration, currency_unit: unit };
    } else {
      if (!cfg.creditEnabled) throw Err.param('Credit system is not enabled');
      const p = cfg.credit.find((x) => x.id === args.productId);
      if (!p) throw Err.param('Credit product not found');
      const credit = Number(p.credit);
      if (!Number.isSafeInteger(credit) || credit <= 0) throw Err.param('Invalid credit amount');
      name = `积分 - ${p.name}`;
      priceFen = yuanToMinor(p.price, unit);
      snapshot = { product_id: p.id, name: p.name, credit, currency_unit: unit };
    }

    if (priceFen <= 0 || !Number.isSafeInteger(priceFen)) throw Err.param('Invalid product price');

    const orderNo = `E${Date.now().toString(36).toUpperCase()}${randomString(6).toUpperCase()}`;
    await this.orders.create({
      user_id: user.id,
      order_no: orderNo,
      product_type: args.productType,
      product_snapshot: snapshot,
      amount: priceFen,
      provider: provider.id,
    });
    logAudit(this.ctx, 'payment_created', user.id, { order_no: orderNo, name, amount: priceFen });

    // 易支付 submit 参数（签名按名 ASCII 升序）
    const siteUrl = this.ctx.settings.siteUrl;
    const params: Record<string, string> = {
      pid: provider.pid,
      type: args.channel || provider.channel || 'alipay',
      out_trade_no: orderNo,
      notify_url: `${siteUrl}/api/v4/payment/notify/epay`,
      return_url: `${siteUrl}/shop?order_no=${orderNo}`,
      name,
      // 易支付协议要求的是**主币**金额，小数位必须与本单的 unit 一致，
      // 否则网关回调折回最小单位时对不上订单金额（见 minorToGatewayMoney）。
      money: minorToGatewayMoney(priceFen, unit),
    };
    const sign = epaySign(params, provider.key);
    const query = new URLSearchParams({ ...params, sign, sign_type: 'MD5' });
    return { order_no: orderNo, pay_url: `${provider.epay_url}/submit.php?${query.toString()}` };
  }

  /**
   * 易支付异步通知 / 同步回跳。支付确认与商品履行是两条可恢复的步骤：
   *   pending → paid（确认收款）→ fulfilling（领取履行权）→ fulfilled
   *                                  └→ fulfillment_failed（可重试）
   * 幂等键 = provider:trade_no；重复通知 / 双通道回跳不会重复发货。
   */
  /**
   * 处理易支付回调。
   *
   * `opts.deferFulfillment` 给同步回跳用：只确认收款，发货交给异步通知或 cron。
   */
  async handleEpayCallback(
    params: Record<string, string>,
    opts: { deferFulfillment?: boolean } = {},
  ): Promise<OrderRowPublic | null> {
    const cfg = this.shopConfig();
    // pid 未命中就拒绝：绝不回退到第一个提供商（跨商户订单/串号风险）
    const pid = params.pid ?? '';
    const provider = pid ? cfg.providers.find((p) => p.pid === pid) : undefined;
    if (!provider) throw new AppError(40019, 'Unknown payment provider pid');

    const sign = params.sign ?? '';
    // 恒时比较：MD5 签名虽弱，比较也不该给时序侧信道留缝（oauth/2FA 同款）
    if (!sign || !timingSafeEqual(epaySign(params, provider.key).toLowerCase(), sign.toLowerCase())) {
      throw new AppError(40019, 'Invalid payment signature');
    }

    const orderNo = params.out_trade_no ?? '';
    const status = params.trade_status ?? '';
    if (!orderNo || /[^A-Za-z0-9_-]/.test(orderNo) || orderNo.length > 128) {
      throw Err.param('Invalid out_trade_no');
    }
    // 易支付的交易终态：TRADE_SUCCESS / TRADE_FINISHED 都表示钱已到账；
    // 旧实现只认 TRADE_SUCCESS，网关回 TRADE_FINISHED 时订单永远不发货。
    const SUCCESS_STATUSES = new Set(['TRADE_SUCCESS', 'TRADE_FINISHED']);
    if (!SUCCESS_STATUSES.has(status)) {
      // 退款 / 关闭通知：已发放的权益不做自动回退（可能已被使用），但未履行
      // 的订单必须停止重试 —— 否则同步回跳已确认收款的 paid 订单会被 cron
      // 当作「已付未履行」重新发货，等于钱退了还把货送出去。
      const CLOSED_STATUSES = new Set(['TRADE_CLOSED', 'TRADE_REFUND', 'TRADE_FAILED', 'TRADE_CANCELED']);
      const canceled = CLOSED_STATUSES.has(status)
        ? await this.orders.cancelUnpaid(orderNo, status)
        : false;
      logAudit(this.ctx, 'payment_notify_ignored', 0, {
        order_no: orderNo,
        trade_status: status,
        trade_no: params.trade_no ?? '',
        unfulfilled_order_canceled: canceled,
      });
      return null;
    }

    // 成功通知必需字段：缺一个都不能发货
    const tradeNo = params.trade_no ?? '';
    const money = params.money ?? '';
    if (!tradeNo || tradeNo.length > 128) throw Err.param('Missing trade_no');

    const order = await this.orders.byOrderNo(orderNo);
    if (!order) throw Err.userNotFound();
    // 换算比必须取**下单时**的 currency_unit（存在订单快照里）：管理员事后再
    // 改设置不能让在途订单失效。历史订单没有该字段就按 100 兜底（当时的实现
    // 恒用 100，与快照语义一致）。
    const orderUnitRaw = Number(
      (order.product_snapshot as Record<string, unknown> | null)?.currency_unit ?? 100,
    );
    const orderUnit = Number.isFinite(orderUnitRaw) && orderUnitRaw > 0 ? orderUnitRaw : 100;
    // money 的小数位跟随订单快照的 unit：unit=1000 时网关回传 "1.234"（3 位），
    // 固定两位小数的正则会把它当成非法金额直接拒收。
    // 用静态正则 + 单独的小数位校验，避免把 orderUnit 拼进 RegExp 构造式
    // （Semgrep 的动态正则告警）；moneyDecimals 只返回 2-6，语义完全等价。
    if (!/^\d{1,10}(\.\d{1,6})?$/.test(money)) throw Err.param('Invalid money format');
    const decimalPlaces = money.includes('.') ? money.length - money.indexOf('.') - 1 : 0;
    if (decimalPlaces > moneyDecimals(orderUnit)) throw Err.param('Invalid money format');
    if (!Number.isFinite(Number(money)) || Number(money) <= 0) {
      throw Err.param('Invalid money amount');
    }
    const paidFen = Math.round(Number(money) * orderUnit);
    if (!Number.isFinite(paidFen) || paidFen <= 0) throw Err.param('Invalid money amount');
    // 商户必须一致：签名只能证明「这个网关发的」，不能证明属于这笔订单
    if (order.provider !== provider.id) {
      logAudit(this.ctx, 'payment_fulfill_failed', order.user_id, {
        order_no: orderNo,
        error: `provider mismatch: order ${order.provider}, callback ${provider.id}`,
      });
      throw new AppError(40019, 'Payment provider does not match order');
    }
    if (paidFen !== Number(order.amount)) {
      logAudit(this.ctx, 'payment_fulfill_failed', order.user_id, {
        order_no: orderNo,
        error: `amount mismatch: order ${order.amount} fen, paid ${money} yuan`,
      });
      throw new AppError(40019, `Paid amount mismatch: order ${order.amount} fen, callback ${money} yuan`);
    }

    // 交易绑定必须在状态判断之前完成：同一订单不该出现第二个交易号。
    // 只做「已存交易号 != 本次交易号 → 拒绝」，不是靠状态推断。
    if (order.provider_trade_no && order.provider_trade_no !== tradeNo) {
      logAudit(this.ctx, 'payment_fulfill_failed', order.user_id, {
        order_no: orderNo,
        error: `trade_no mismatch: order ${order.provider_trade_no}, callback ${tradeNo}`,
      });
      throw new AppError(40019, 'Payment trade_no does not match the order');
    }

    // 已履行 / 正在履行：直接返回，绝不重复发货
    if (order.status === 'fulfilled' || order.status === 'fulfilling') return orderPublic(order);

    // 确认收款（原子 pending → paid）
    if (order.status === 'pending') {
      await this.orders.markPaid(orderNo, tradeNo);
    }

    // 同步回跳（浏览器 302 兜底路径）只确认收款，不在这里发货：请求可能被
    // 用户关页面/断网中断，发货做一半会留下 fulfilling 卡单。异步通知会立刻发，
    // 没等到通知的由 cron 的 retryDue 在 2 分钟内补上。
    if (opts.deferFulfillment) {
      logAudit(this.ctx, 'payment_notify_deferred', order.user_id, { order_no: orderNo });
      return orderPublic(order);
    }

    const key = `${provider.id}:${tradeNo}`;
    await this.fulfillOrder(order.order_no, key);
    const done = await this.orders.byOrderNo(order.order_no);
    return orderPublic(done ?? order);
  }

  /**
   * 领取履行权并执行发货。cron 的自动重试与管理员手动重试走同一条路径。
   */
  async fulfillOrder(orderNo: string, key: string): Promise<void> {
    // 每次领取拿一个新令牌：租约过期被回收后，旧执行者手里的令牌自动失效，
    // 它迟到的「完成」不会把新执行者的结果盖掉。
    const token = crypto.randomUUID();
    const claimed = await this.orders.claimFulfillment(orderNo, key, token);
    if (!claimed) return; // 另一个执行者已领走 / 已履行 / 租约仍有效

    const wal = await walStart(this.ctx.env, 'payment.fulfill', claimed.order_no, {
      userId: claimed.user_id,
      productType: claimed.product_type,
    });
    try {
      await this.fulfill({
        token,
        order_no: claimed.order_no,
        user_id: claimed.user_id,
        product_type: claimed.product_type,
        product_snapshot: claimed.product_snapshot ?? {},
      });
      const marked = await this.orders.markFulfilled(claimed.id, token);
      if (!marked) {
        // 租约已被回收、别人接手了：本次不发收据，交给新执行者收尾
        await walFail(
          this.ctx.env,
          wal,
          'payment.fulfill',
          claimed.order_no,
          new Error('fulfillment lease lost before completion'),
        );
        return;
      }
      logAudit(this.ctx, 'payment_paid', claimed.user_id, { order_no: claimed.order_no });
      logAudit(this.ctx, 'payment_fulfilled', claimed.user_id, { order_no: claimed.order_no });
      await walDone(this.ctx.env, wal);
      this.sendReceiptMail(claimed);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await this.orders.markFailed(claimed.id, token, `fulfill failed: ${msg}`);
      await walFail(this.ctx.env, wal, 'payment.fulfill', claimed.order_no, e);
      logAudit(this.ctx, 'payment_fulfill_failed', claimed.user_id, {
        order_no: claimed.order_no,
        error: msg,
      });
      throw e;
    }
  }

  /** 管理员手动重试已付未履行的订单。 */
  async adminRetry(orderNo: string): Promise<boolean> {
    const order = await this.orders.byOrderNo(orderNo);
    if (!order || (order.status !== 'fulfillment_failed' && order.status !== 'paid')) return false;
    if (!(await this.orders.resetForRetry(order.id))) return false;
    await this.fulfillOrder(order.order_no, order.fulfillment_key ?? `manual:${order.id}`);
    return true;
  }

  /** 待履行队列（管理端查询）。 */
  async unfulfilled(limit = 100): Promise<OrderRowPublic[]> {
    return (await this.orders.listUnfulfilled(limit)).map(orderPublic);
  }

  /**
   * cron 自动重试：到期失败订单按原幂等键重新发货。
   * 没有常驻进程，所以与 seed 清理、节点任务同步一样挂在定时触发上。
   */
  async retryDue(limit = 20): Promise<number> {
    // 先回收「领了权但执行者已死」的订单：它们停在 fulfilling，不在失败队列里，
    // 不回收就永远没有重试机会。
    const reclaimed = await this.orders.reclaimExpiredLeases(limit).catch(() => 0);
    if (reclaimed > 0) {
      console.warn(`[payment] reclaimed ${reclaimed} expired fulfillment lease(s)`);
    }
    const rows = await this.orders.listDueRetries(limit);
    let done = 0;
    for (const order of rows) {
      try {
        await this.fulfillOrder(order.order_no, order.fulfillment_key ?? `retry:${order.id}`);
        done += 1;
      } catch (e) {
        console.error(`payment fulfillment retry failed for ${order.order_no}:`, e instanceof Error ? e.message : e);
      }
    }
    return done;
  }

  /** 重试后仍卡在「已付未履行」的订单数（告警邮件与 cron 状态用）。 */
  async countDueRetries(): Promise<number> {
    return this.orders.countDueRetries();
  }

  // -------------------------------------------------------------------------
  // 履行（订单与礼品卡共用）
  // -------------------------------------------------------------------------

  /**
   * 发送支付收据邮件（`mail_receipt_template`）。fire-and-forget：
   * 邮件失败只记不抛 —— 钱已收、货已发，收据发不出去不该让回调报错。
   */
  private sendReceiptMail(order: OrderRow): void {
    const deliver = (async () => {
      const mail = new MailService(this.ctx);
      if (!mail.available) return;
      const user = await this.ctx.users.byId(order.user_id);
      if (!user) return;
      await mail.sendReceiptEmail(user, {
        orderNo: order.order_no,
        productName: String(order.product_snapshot?.name ?? order.product_type),
        productType: order.product_type,
        amountFen: Number(order.amount ?? 0),
        currencyUnit: Number(
          (order.product_snapshot as Record<string, unknown> | null)?.currency_unit ?? 100,
        ),
        tradeNo: order.provider_trade_no,
        paidAt: order.paid_at,
      });
    })();
    const run = deliver.catch(() => undefined);
    if (this.ctx.waitUntil) this.ctx.waitUntil(run);
  }

  /**
   * 把商品落到用户身上。全部写 users.settings JSONB，读侧惰性判过期：
   *   storage → settings.quota_packs 追加 {size, expire_at}
   *   group   → settings.group_pack = {group_id, prev_group_id, expire_at}
   *   credit  → settings.credit += credit
   */
  /**
   * 发放权益。**幂等**：同一 order_no 只会真发一次。
   *
   * 账本行 + 权益写入 + 标记已发放在同一事务里（见 OrderRepo.grant*Once），
   * 所以「权益提交成功、标记完成前进程被杀」这条路径重试时不会再发一遍。
   */
  async fulfill(grant: FulfillTarget): Promise<void> {
    try {
      await this.applyEntitlement(grant);
    } finally {
      // The transaction can commit even if its response never arrives.
      await invalidateUser(this.ctx.env, grant.user_id).catch(() => undefined);
    }
  }

  private async applyEntitlement(grant: FulfillTarget): Promise<void> {
    const user = await this.ctx.users.byId(grant.user_id);
    if (!user) throw Err.userNotFound();
    const now = Date.now();
    const snapshot = grant.product_snapshot ?? {};
    const orderNo = grant.order_no;

    if (grant.product_type === 'storage') {
      const size = Math.max(0, Number(snapshot.size ?? 0));
      if (!size) throw Err.param('Invalid storage size');
      const duration = Number(snapshot.duration ?? 0);
      const expireAt = duration > 0 ? new Date(now + duration * 86400000).toISOString() : null;
      const r = await this.orders.grantStorageOnce(orderNo, grant.user_id, { size, expire_at: expireAt }, grant.token);
      if (r === 'already') {
        logAudit(this.ctx, 'payment_grant_skipped', grant.user_id, { order_no: orderNo });
        return;
      }
      logAudit(this.ctx, 'storage_added', grant.user_id, { size });
      return;
    }

    if (grant.product_type === 'group') {
      const groupId = Number(snapshot.group_id ?? 0);
      if (!groupId) throw Err.param('Invalid group id');
      const group = await this.ctx.groups.byId(groupId);
      if (!group) throw Err.param('Target group not found');
      const duration = Number(snapshot.duration ?? 0);
      const expireAt = duration > 0 ? new Date(now + duration * 86400000).toISOString() : null;
      const r = await this.orders.grantGroupOnce(orderNo, grant.user_id, groupId, expireAt, grant.token);
      if (r === 'already') {
        logAudit(this.ctx, 'payment_grant_skipped', grant.user_id, { order_no: orderNo });
        return;
      }
      logAudit(this.ctx, 'group_changed', grant.user_id, { group_id: groupId });
      return;
    }

    const credit = Math.max(0, Number(snapshot.credit ?? 0));
    if (!credit) throw Err.param('Invalid credit amount');
    const r = await this.orders.grantCreditOnce(orderNo, grant.user_id, credit, grant.token);
    if (r === 'already') {
      logAudit(this.ctx, 'payment_grant_skipped', grant.user_id, { order_no: orderNo });
      return;
    }
    logAudit(this.ctx, 'points_change', grant.user_id, { credit, reason: 'purchase' });
  }

  // -------------------------------------------------------------------------
  // 礼品卡
  // -------------------------------------------------------------------------

  /** 用户兑换礼品卡。成功返回商品摘要。 */
  async redeemGiftCode(code: string): Promise<{ product_type: VasProductType; name: string }> {
    const user = this.ctx.requireUser();
    const clean = code.trim().toUpperCase();
    if (!clean) throw Err.param('Gift code is required');

    // 先原子占卡，再履行；履行失败则把卡退回（未使用），保证不吞卡
    const claimed = await this.giftCodes.redeem(clean, user.id);
    if (!claimed) throw new AppError(40056, 'Gift code not found or already used');
    // 审计日志只记指纹不记明文：兑换码本质是货币凭据，日志（可能进备份、
    // 被管理面板导出、被日志平台收集）里躺一堆未兑换的明文码等于送钱。
    const codeFingerprint = (await sha256Hex(clean)).slice(0, 16);
    logAudit(this.ctx, 'redeem_gift_code', user.id, {
      code_fingerprint: codeFingerprint,
      product_type: claimed.product_type,
    });

    try {
      // 礼品卡同样走幂等发放：账本键用卡 id，退回再兑换不会重复发放
      await this.fulfill({
        token: null,
        order_no: `gift:${claimed.id}`,
        user_id: user.id,
        product_type: claimed.product_type,
        product_snapshot: claimed.product_payload ?? {},
      });
    } catch (e) {
      // 只释放仍属于本人的未发放礼品卡。响应丢失时账本可能已提交。
      await this.giftCodes.revert(claimed.id, user.id).catch(() => undefined);
      throw e;
    }
    return {
      product_type: claimed.product_type,
      name: String((claimed.product_payload ?? {}).name ?? claimed.product_type),
    };
  }

  /** 管理员批量生成礼品卡。 */
  async generateGiftCodes(args: {
    count: number;
    product_type: VasProductType;
    payload: Record<string, unknown>;
  }): Promise<string[]> {
    const count = Math.min(Math.max(1, args.count), 200);
    const batch = `B${Date.now().toString(36).toUpperCase()}`;
    const codes: string[] = [];
    for (let i = 0; i < count; i++) {
      const code = `GC${randomString(16).toUpperCase()}`;
      await this.giftCodes.create({
        code,
        product_type: args.product_type,
        product_payload: args.payload,
        batch,
      });
      codes.push(code);
    }
    return codes;
  }
}

/** 路由层返回给前端的订单形状。 */
export interface OrderRowPublic {
  id: number;
  order_no: string;
  product_type: VasProductType;
  product_name: string;
  amount: number;
  status: string;
  created_at: string;
  paid_at: string | null;
}

export function orderPublic(o: {
  id: number;
  order_no: string;
  product_type: VasProductType;
  product_snapshot: Record<string, unknown> | null;
  amount: number;
  status: string;
  created_at: Date;
  paid_at: Date | null;
}): OrderRowPublic {
  return {
    id: o.id,
    order_no: o.order_no,
    product_type: o.product_type,
    product_name: String(o.product_snapshot?.name ?? ''),
    amount: o.amount,
    status: o.status,
    created_at: o.created_at.toISOString(),
    paid_at: o.paid_at ? o.paid_at.toISOString() : null,
  };
}

// ---------------------------------------------------------------------------
// 易支付签名
// ---------------------------------------------------------------------------

/**
 * 易支付 MD5 签名：参数按名 ASCII 升序、排除 sign/sign_type/空值，
 * 拼 `k1=v1&k2=v2` 后直接接商户密钥（无 &），MD5 hex 小写。
 */
export function epaySign(params: Record<string, string>, key: string): string {
  const sorted = Object.keys(params)
    .filter((k) => k !== 'sign' && k !== 'sign_type' && params[k] !== '' && params[k] !== undefined)
    .sort();
  const query = sorted.map((k) => `${k}=${params[k]}`).join('&');
  return md5(query + key);
}
