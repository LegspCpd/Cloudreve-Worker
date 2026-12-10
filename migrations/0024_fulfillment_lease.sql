-- 0024: 履行租约 + 权益发放账本
--
-- 0022 给了幂等键（网关交易号），但幂等键只保证「同一个回调不会重复触发履行」，
-- 保证不了「权益只发一次」：如果权益已写入 users、而 Worker 在写 fulfilled 之前
-- 被终止，自动重试会再发一次（积分翻倍、容量包重复追加）。所以发放侧必须有
-- 自己的幂等账本，并与权益写入同事务。
--
-- 另一半问题：领到履行权的订单进入 fulfilling 后，执行环境被切断就永远卡在
-- 那儿 —— 自动重试只扫 fulfillment_failed。这里加租约（lease）：
-- 领取时写 fulfill_token + fulfill_lease_until，标记完成必须带同一个 token；
-- 租约过期且没被标记，说明执行者已死，可以安全回收。

ALTER TABLE orders ADD COLUMN IF NOT EXISTS fulfill_token TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS fulfill_lease_until TIMESTAMPTZ;

-- 租约过期的 fulfilling 订单要能被回收，走部分索引
CREATE INDEX IF NOT EXISTS orders_fulfillment_lease
  ON orders (fulfill_lease_until) WHERE status = 'fulfilling';

-- 权益发放账本：一行 = 一笔订单的权益是否真的落地。
--   applied_at IS NULL  = 行已建但权益未确认（同事务失败会整体回滚，不会留下）
--   applied_at NOT NULL = 权益已写入，重试必须跳过
-- order_no 唯一约束是「只发一次」的最终防线（比状态机更硬）。
CREATE TABLE IF NOT EXISTS payment_grants (
    order_no      TEXT PRIMARY KEY,
    user_id       INTEGER     NOT NULL,
    product_type  TEXT        NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    applied_at    TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS payment_grants_user ON payment_grants (user_id);
