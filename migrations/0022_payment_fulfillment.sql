-- 0022: 支付履行状态机（安全修复）
-- 旧状态：paid 之后直接 fulfilled/failed，但 markFailed 只匹配 pending，
-- 导致「已付款 + 履行失败」永久停在 paid 且回调重复时不重试。
-- 新状态：pending → paid → fulfilling → fulfilled / fulfillment_failed，
-- 失败可重试；fulfillment_key 是幂等键（网关交易号），防止重复发货。

ALTER TABLE orders ADD COLUMN IF NOT EXISTS fulfillment_key TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS fulfill_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS next_retry_at TIMESTAMPTZ;

-- 旧数据里「paid 但没 fulfilled」的一律纳入可重试队列
UPDATE orders SET status = 'fulfillment_failed', next_retry_at = now()
 WHERE status IN ('paid', 'failed') AND fulfilled_at IS NULL;

ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_status_check
  CHECK (status IN ('pending', 'paid', 'fulfilling', 'fulfilled',
                    'fulfillment_failed', 'failed', 'canceled'));

CREATE INDEX IF NOT EXISTS orders_fulfillment_queue
  ON orders (next_retry_at) WHERE status IN ('paid', 'fulfillment_failed');
