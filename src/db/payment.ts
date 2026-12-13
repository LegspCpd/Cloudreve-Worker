/**
 * 支付体系数据访问（orders / gift_codes，migrations/0005_payment.sql）。
 *
 * 对应上游闭源 Pro 的 order/giftcode inventory——上游结构不可得，
 * 这里按前端消费的形状自建。所有读路径都过滤 deleted_at。
 */
import { getSql, toDate, toJson, toNum, toNumOrNull, type Sql } from './index';
import type { GiftCodeRow, OrderRow, OrderStatus, VasProductType } from './types';

function normalizeOrder(r: Record<string, unknown>): OrderRow {
  return {
    id: toNum(r.id),
    created_at: toDate(r.created_at) ?? new Date(),
    updated_at: toDate(r.updated_at) ?? new Date(),
    deleted_at: toDate(r.deleted_at),
    user_id: toNum(r.user_id),
    order_no: String(r.order_no ?? ''),
    product_type: String(r.product_type ?? 'storage') as VasProductType,
    product_snapshot: toJson<Record<string, unknown>>(r.product_snapshot, {}),
    amount: toNum(r.amount),
    status: String(r.status ?? 'pending') as OrderStatus,
    provider: String(r.provider ?? ''),
    provider_trade_no: (r.provider_trade_no as string) ?? null,
    paid_at: toDate(r.paid_at),
    fulfilled_at: toDate(r.fulfilled_at),
    error: (r.error as string) ?? null,
    fulfillment_key: (r.fulfillment_key as string) ?? null,
    fulfill_attempts: toNum(r.fulfill_attempts),
    next_retry_at: toDate(r.next_retry_at),
    fulfill_token: (r.fulfill_token as string) ?? null,
    fulfill_lease_until: toDate(r.fulfill_lease_until),
  };
}

function normalizeGiftCode(r: Record<string, unknown>): GiftCodeRow {
  return {
    id: toNum(r.id),
    created_at: toDate(r.created_at) ?? new Date(),
    updated_at: toDate(r.updated_at) ?? new Date(),
    deleted_at: toDate(r.deleted_at),
    code: String(r.code ?? ''),
    product_type: String(r.product_type ?? 'storage') as VasProductType,
    product_payload: toJson<Record<string, unknown>>(r.product_payload, {}),
    batch: (r.batch as string) ?? null,
    used_by: toNumOrNull(r.used_by),
    used_at: toDate(r.used_at),
  };
}

export class OrderRepo {
  private sql: Sql;
  constructor(env: import('../env').Env) {
    this.sql = getSql(env);
  }

  async create(args: {
    user_id: number;
    order_no: string;
    product_type: VasProductType;
    product_snapshot: Record<string, unknown>;
    amount: number;
    provider: string;
  }): Promise<OrderRow> {
    const rows = (await this.sql`
      INSERT INTO orders (user_id, order_no, product_type, product_snapshot, amount, provider)
      VALUES (${args.user_id}, ${args.order_no}, ${args.product_type},
              ${JSON.stringify(args.product_snapshot)}::jsonb, ${args.amount}, ${args.provider})
      RETURNING *
    `) as Record<string, unknown>[];
    return normalizeOrder(rows[0]!);
  }

  async byOrderNo(orderNo: string): Promise<OrderRow | null> {
    const rows = (await this.sql`
      SELECT * FROM orders WHERE order_no = ${orderNo} AND deleted_at IS NULL LIMIT 1
    `) as Record<string, unknown>[];
    return rows[0] ? normalizeOrder(rows[0]) : null;
  }

  async byId(id: number): Promise<OrderRow | null> {
    const rows = (await this.sql`
      SELECT * FROM orders WHERE id = ${id} AND deleted_at IS NULL LIMIT 1
    `) as Record<string, unknown>[];
    return rows[0] ? normalizeOrder(rows[0]) : null;
  }

  /** 某用户的订单（分页，倒序）。 */
  async listByUser(
    userId: number,
    page: number,
    pageSize: number,
  ): Promise<{ items: OrderRow[]; total: number }> {
    const offset = (page - 1) * pageSize;
    const rows = (await this.sql`
      SELECT * FROM orders WHERE user_id = ${userId} AND deleted_at IS NULL
      ORDER BY id DESC LIMIT ${pageSize} OFFSET ${offset}
    `) as Record<string, unknown>[];
    const cnt = (await this.sql`
      SELECT COUNT(*)::int AS c FROM orders WHERE user_id = ${userId} AND deleted_at IS NULL
    `) as { c: number }[];
    return { items: rows.map(normalizeOrder), total: Number(cnt[0]?.c ?? 0) };
  }

  /** 管理端订单列表（分页）。 */
  async list(page: number, pageSize: number): Promise<{ items: OrderRow[]; total: number }> {
    const offset = (page - 1) * pageSize;
    const rows = (await this.sql`
      SELECT * FROM orders WHERE deleted_at IS NULL
      ORDER BY id DESC LIMIT ${pageSize} OFFSET ${offset}
    `) as Record<string, unknown>[];
    const cnt = (await this.sql`
      SELECT COUNT(*)::int AS c FROM orders WHERE deleted_at IS NULL
    `) as { c: number }[];
    return { items: rows.map(normalizeOrder), total: Number(cnt[0]?.c ?? 0) };
  }

  /**
   * 原子地把订单从 pending 标成 paid。返回是否成功——并发回调（notify 与
   * return 同时到达）只有一个能赢，输的那个拿到 false 直接跳过履行。
   */
  async markPaid(orderNo: string, providerTradeNo: string | null): Promise<OrderRow | null> {
    const rows = (await this.sql`
      UPDATE orders
      SET status = 'paid', provider_trade_no = ${providerTradeNo},
          paid_at = now(), updated_at = now()
      WHERE order_no = ${orderNo} AND status = 'pending' AND deleted_at IS NULL
      RETURNING *
    `) as Record<string, unknown>[];
    return rows[0] ? normalizeOrder(rows[0]) : null;
  }

  /**
   * 原子领取履行权：paid / fulfillment_failed → fulfilling，同时立一份**租约**。
   *
   * 租约解决的是「领完权就被切断」：旧实现只看 fulfillment_failed，订单一旦进
   * 入 fulfilling 就再没有回收路径，会永久卡住。现在领取写 `fulfill_token` 与
   * `fulfill_lease_until`；标记完成必须带同一个 token，租约过期且未被标记即可
   * 判定执行者已死、安全回收。
   */
  async claimFulfillment(
    orderNo: string,
    key: string,
    token: string,
    leaseSec = 600,
  ): Promise<OrderRow | null> {
    const rows = (await this.sql`
      UPDATE orders
      SET status = 'fulfilling', fulfillment_key = ${key},
          fulfill_token = ${token},
          fulfill_lease_until = now() + make_interval(secs => ${leaseSec}),
          fulfill_attempts = fulfill_attempts + 1,
          next_retry_at = NULL, updated_at = now()
      WHERE order_no = ${orderNo} AND deleted_at IS NULL
        AND (
          status IN ('paid', 'fulfillment_failed')
          OR (status = 'fulfilling'
              AND (fulfill_lease_until IS NULL OR fulfill_lease_until < now()))
        )
      RETURNING *
    `) as Record<string, unknown>[];
    return rows[0] ? normalizeOrder(rows[0]) : null;
  }

  /**
   * 履行成功。必须仍持有**本次**租约令牌 —— 租约过期被回收后，旧执行者
   * 迟到的「完成」不能把新执行者的结果覆盖掉。
   */
  async markFulfilled(id: number, token: string): Promise<boolean> {
    const rows = (await this.sql`
      UPDATE orders SET status = 'fulfilled', fulfilled_at = now(), error = NULL,
          next_retry_at = NULL, fulfill_lease_until = NULL, updated_at = now()
      WHERE id = ${id} AND status = 'fulfilling' AND fulfill_token = ${token}
      RETURNING id
    `) as { id: number }[];
    return rows.length > 0;
  }

  /** 履行失败：保留 paid 已确认的事实，进入可重试的失败态（同样要持租约令牌）。 */
  async markFailed(id: number, token: string, error: string): Promise<boolean> {
    const rows = (await this.sql`
      UPDATE orders SET status = 'fulfillment_failed',
          error = ${String(error ?? '').slice(0, 500)},
          next_retry_at = now() + interval '5 minutes',
          fulfill_lease_until = NULL, updated_at = now()
      WHERE id = ${id} AND status = 'fulfilling' AND fulfill_token = ${token}
      RETURNING id
    `) as { id: number }[];
    return rows.length > 0;
  }

  /**
   * 领取成功后立刻被切断的订单（执行者已死）：先标成失败态再进重试队列。
   *
   * 只回收租约**真的过期**的行，并顺手作废旧 token —— 万一旧执行者其实还活着
   * （只是慢），它随后的 markFulfilled 会因 token 不匹配而失效。
   */
  async reclaimExpiredLeases(limit: number): Promise<number> {
    const rows = (await this.sql`
      UPDATE orders
      SET status = 'fulfillment_failed',
          error = COALESCE(error, 'fulfillment lease expired before completion'),
          fulfill_token = NULL, fulfill_lease_until = NULL,
          next_retry_at = now(), updated_at = now()
      WHERE id IN (
        SELECT id FROM orders
         WHERE status = 'fulfilling' AND deleted_at IS NULL
           AND (fulfill_lease_until IS NULL OR fulfill_lease_until < now())
         ORDER BY id ASC LIMIT ${limit}
      )
      RETURNING id
    `) as { id: number }[];
    return rows.length;
  }

  /**
   * 到期可重试的订单。同步回跳只确认收款（paid），异步通知丢失时订单会
   * 永久停在 paid —— 必须把这类订单也纳入重试队列，否则客户付了钱收不到货。
   * 幂等键 + payment_grants 账本保证重复领取不会重复发货。
   */
  async listDueRetries(limit: number): Promise<OrderRow[]> {
    const rows = (await this.sql`
      SELECT * FROM orders
       WHERE deleted_at IS NULL AND status IN ('paid', 'fulfillment_failed')
         AND (next_retry_at IS NULL OR next_retry_at <= now())
         AND fulfill_attempts < 8
       ORDER BY id ASC LIMIT ${limit}
    `) as Record<string, unknown>[];
    return rows.map(normalizeOrder);
  }

  /** 到期可重试的订单数（cron 告警用：> 0 说明还有钱收了货没发）。 */
  async countDueRetries(): Promise<number> {
    const rows = (await this.sql`
      SELECT COUNT(*)::int AS n FROM orders
       WHERE deleted_at IS NULL AND status IN ('paid', 'fulfillment_failed')
         AND (next_retry_at IS NULL OR next_retry_at <= now())
         AND fulfill_attempts < 8
    `) as Array<Record<string, unknown>>;
    return Number(rows[0]?.n ?? 0);
  }

  /** 管理员手动重试：重置为 paid（保留幂等键由 claim 覆盖）。 */
  async resetForRetry(id: number): Promise<boolean> {
    const rows = (await this.sql`
      UPDATE orders SET status = 'paid', next_retry_at = now(), updated_at = now()
       WHERE id = ${id} AND status IN ('paid', 'fulfillment_failed') AND deleted_at IS NULL
      RETURNING id
    `) as Array<{ id: number }>;
    return rows.length > 0;
  }

  /** 管理端「已付未履行」查询。 */
  async listUnfulfilled(limit: number): Promise<OrderRow[]> {
    const rows = (await this.sql`
      SELECT * FROM orders
       WHERE deleted_at IS NULL
         AND status IN ('paid', 'fulfilling', 'fulfillment_failed')
       ORDER BY id ASC LIMIT ${limit}
    `) as Record<string, unknown>[];
    return rows.map(normalizeOrder);
  }

  /**
   * 网关明确关闭 / 退款时，取消尚未履行的订单，避免 cron 的 retryDue 把它
   * 当作「已付未履行」重新发货（钱退了却把货送出去）。
   *
   * 只动 pending / paid / fulfillment_failed 且 fulfilled_at 为空的行：
   *   - fulfilled 已发货，权益可能已被使用，不做自动回退；
   *   - fulfilling 正在发货，交给履行流程的租约/令牌判定，不在这里抢占；
   *   - 已 fulfillment_failed 但账本已 applied 的（权益已落地）同样不动 ——
   *     它不在未履行队列的实发范围内，取消只影响状态展示。
   * 返回实际取消的行数供审计留痕。
   */
  async cancelUnpaid(orderNo: string, reason: string): Promise<number> {
    const rows = (await this.sql`
      UPDATE orders
         SET status = 'canceled',
             error = ${'gateway closed: ' + String(reason ?? '').slice(0, 120)},
             next_retry_at = NULL, fulfill_lease_until = NULL,
             fulfill_token = NULL, updated_at = now()
       WHERE order_no = ${orderNo} AND deleted_at IS NULL
         AND fulfilled_at IS NULL
         AND status IN ('pending', 'paid', 'fulfillment_failed')
      RETURNING id
    `) as { id: number }[];
    return rows.length;
  }

  // -------------------------------------------------------------------------
  // 权益发放（幂等）
  //
  // 订单层的幂等键只保证「同一个回调不会重复触发履行」，保证不了「权益只发
  // 一次」：权益已经写进 users、Worker 在写 fulfilled 之前被终止，重试就会
  // 再发一遍（积分翻倍、容量包重复追加）。所以发放侧必须有自己的账本，并且
  // 与权益写入放在**同一个事务**里 —— 三条语句要么全成、要么全不成。
  //
  // 顺序很关键：先建账本行（order_no 唯一），再让权益语句以
  // `EXISTS (... AND applied_at IS NULL)` 作前置条件，最后标记 applied_at。
  // 事务内后一条语句能看到前一条的写入，所以重试时 EXISTS 为假、权益不会
  // 再写第二次。返回值 telling 调用方本次到底有没有真发放。
  // -------------------------------------------------------------------------

  private async grantOnce(
    orderNo: string,
    userId: number,
    productType: VasProductType,
    entitlement: ReturnType<Sql>,
  ): Promise<'applied' | 'already'> {
    // 结果按语句顺序返回：0 是「发放前账本是否还没标记」的探测，
    // 2 才是权益语句 —— 只有它返回行才说明「本次真的发放了」。
    //
    // 探测这一条是为了区分两种「权益语句 0 行」：
    //   - 账本已 applied → 重复回调，正常 already
    //   - 账本未 applied 但权益没改到任何行 → 目标用户不存在（或被删），
    //     这时不能把账本记成已发放（等于永久吞掉这笔权益），也抛错让订单
    //     落到 fulfillment_failed，管理端能看见并人工处理。
    const [stateRows, , appliedRows] = (await this.sql.transaction([
      this.sql`
        SELECT applied_at IS NULL AS pending FROM payment_grants
         WHERE order_no = ${orderNo} LIMIT 1
      `,
      this.sql`
        INSERT INTO payment_grants (order_no, user_id, product_type)
        VALUES (${orderNo}, ${userId}, ${productType})
        ON CONFLICT (order_no) DO NOTHING
      `,
      entitlement,
      this.sql`
        UPDATE payment_grants SET applied_at = now()
         WHERE order_no = ${orderNo} AND applied_at IS NULL
           AND EXISTS (SELECT 1 FROM users WHERE id = ${userId} AND deleted_at IS NULL)
      `,
    ] as never)) as unknown as [Array<{ pending: boolean }>, unknown[], unknown[]];

    const applied = Array.isArray(appliedRows) && appliedRows.length > 0;
    const wasPending = Array.isArray(stateRows) && stateRows[0]?.pending === true;
    if (wasPending && !applied) {
      throw new Error(
        `payment entitlement could not be applied: user ${userId} for order ${orderNo} does not exist`,
      );
    }
    return applied ? 'applied' : 'already';
  }

  /** 容量包：账本 + JSONB 追加同事务。 */
  async grantStorageOnce(
    orderNo: string,
    userId: number,
    pack: { size: number; expire_at: string | null },
  ): Promise<'applied' | 'already'> {
    return this.grantOnce(
      orderNo,
      userId,
      'storage',
      this.sql`
        UPDATE users SET settings = jsonb_set(
          COALESCE(settings, '{}'::jsonb),
          '{quota_packs}',
          COALESCE(settings->'quota_packs', '[]'::jsonb) || ${JSON.stringify([pack])}::jsonb,
          true
        ), updated_at = now()
        WHERE id = ${userId}
          AND EXISTS (SELECT 1 FROM payment_grants WHERE order_no = ${orderNo} AND applied_at IS NULL)
        RETURNING id
      `,
    );
  }

  /** 积分：账本 + 原子累加同事务。 */
  async grantCreditOnce(
    orderNo: string,
    userId: number,
    credit: number,
  ): Promise<'applied' | 'already'> {
    return this.grantOnce(
      orderNo,
      userId,
      'credit',
      this.sql`
        UPDATE users SET settings = jsonb_set(
          COALESCE(settings, '{}'::jsonb),
          '{credit}',
          to_jsonb(COALESCE((settings->>'credit')::numeric, 0) + ${credit})
        ), updated_at = now()
        WHERE id = ${userId}
          AND EXISTS (SELECT 1 FROM payment_grants WHERE order_no = ${orderNo} AND applied_at IS NULL)
        RETURNING id
      `,
    );
  }

  /** 用户组：账本 + settings.group_pack / group_users 同事务。 */
  async grantGroupOnce(
    orderNo: string,
    userId: number,
    groupId: number,
    expireAt: string | null,
  ): Promise<'applied' | 'already'> {
    return this.grantOnce(
      orderNo,
      userId,
      'group',
      this.sql`
        UPDATE users SET
          settings = jsonb_set(
            COALESCE(settings, '{}'::jsonb),
            '{group_pack}',
            jsonb_build_object(
              'group_id', ${groupId}::int,
              'prev_group_id', COALESCE((settings->'group_pack'->>'prev_group_id')::int, group_users),
              'expire_at', ${expireAt}::text
            ),
            true
          ),
          group_users = ${groupId},
          updated_at = now()
        WHERE id = ${userId}
          AND EXISTS (SELECT 1 FROM payment_grants WHERE order_no = ${orderNo} AND applied_at IS NULL)
        RETURNING id
      `,
    );
  }

  /** 某订单是否已发放过权益（管理端排查用）。 */
  async grantOf(orderNo: string): Promise<{ applied: boolean; at: Date | null } | null> {
    const rows = (await this.sql`
      SELECT applied_at FROM payment_grants WHERE order_no = ${orderNo} LIMIT 1
    `) as Array<{ applied_at: unknown }>;
    if (!rows[0]) return null;
    const at = toDate(rows[0].applied_at);
    return { applied: at !== null, at };
  }
}

export class GiftCodeRepo {
  private sql: Sql;
  constructor(env: import('../env').Env) {
    this.sql = getSql(env);
  }

  async create(args: {
    code: string;
    product_type: VasProductType;
    product_payload: Record<string, unknown>;
    batch?: string | null;
  }): Promise<GiftCodeRow> {
    const rows = (await this.sql`
      INSERT INTO gift_codes (code, product_type, product_payload, batch)
      VALUES (${args.code}, ${args.product_type},
              ${JSON.stringify(args.product_payload)}::jsonb, ${args.batch ?? null})
      RETURNING *
    `) as Record<string, unknown>[];
    return normalizeGiftCode(rows[0]!);
  }

  /**
   * 兑换：原子地把未使用的卡标上使用人。并发兑换同一张卡只有一个赢。
   * 返回 null 表示卡不存在/已用/已删。
   */
  async redeem(code: string, userId: number): Promise<GiftCodeRow | null> {
    const rows = (await this.sql`
      UPDATE gift_codes SET used_by = ${userId}, used_at = now(), updated_at = now()
      WHERE code = ${code} AND used_by IS NULL AND deleted_at IS NULL
      RETURNING *
    `) as Record<string, unknown>[];
    return rows[0] ? normalizeGiftCode(rows[0]) : null;
  }

  async byCode(code: string): Promise<GiftCodeRow | null> {
    const rows = (await this.sql`
      SELECT * FROM gift_codes WHERE code = ${code} AND deleted_at IS NULL LIMIT 1
    `) as Record<string, unknown>[];
    return rows[0] ? normalizeGiftCode(rows[0]) : null;
  }

  async list(page: number, pageSize: number): Promise<{ items: GiftCodeRow[]; total: number }> {
    const offset = (page - 1) * pageSize;
    const rows = (await this.sql`
      SELECT * FROM gift_codes WHERE deleted_at IS NULL
      ORDER BY id DESC LIMIT ${pageSize} OFFSET ${offset}
    `) as Record<string, unknown>[];
    const cnt = (await this.sql`
      SELECT COUNT(*)::int AS c FROM gift_codes WHERE deleted_at IS NULL
    `) as { c: number }[];
    return { items: rows.map(normalizeGiftCode), total: Number(cnt[0]?.c ?? 0) };
  }

  async remove(id: number): Promise<void> {
    // 已使用的卡保留数据；未使用的软删
    await this.sql`
      UPDATE gift_codes SET deleted_at = now(), updated_at = now()
      WHERE id = ${id} AND used_by IS NULL
    `;
  }

  /**
   * 履行失败时把卡退回可用状态。
   *
   * 不能走 `remove()` + `create()`：`remove` 只删「未使用」的卡（此刻卡已被
   * 标成使用，删不掉），而 `create` 会撞 `gift_codes_code` 唯一索引 ——
   * 两步都静默失败，用户的卡就没了。直接清使用人即可。
   */
  async revert(id: number): Promise<void> {
    await this.sql`
      UPDATE gift_codes SET used_by = NULL, used_at = NULL, updated_at = now()
      WHERE id = ${id}
    `;
  }
}
