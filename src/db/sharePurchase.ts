/**
 * 付费分享「购买」的单语句实现：查重 + 扣买方 + 加卖方 + 记购买，全在**一条语句**里。
 *
 * 之前是三步（addPurchase → transferCredit → 失败 removePurchase），有两个缺陷：
 *   1. 中间有窗口：购买记录已落库但钱还没转，并发的 /share/save 看到
 *      hasPurchased()=true 就放行，用户先把文件拿走，随后转账失败记录被撤，
 *      等于免费拿到。
 *   2. 三步可能被切断在任意一步，留下「记了购买没扣钱」或反之的脏状态。
 *
 * 两个容易踩的坑（都有回归测试盯着，见 test/share-purchase-atomic.mjs）：
 *   - 只靠 `ON CONFLICT DO NOTHING` 挡不住重复扣款：冲突只作用在 INSERT 上，
 *     已购买的人仍会被 UPDATE users 再扣一次、卖方再收一次。所以 charged/payee
 *     都带 `NOT EXISTS (已购买)`。
 *   - 扣款必须同时挂「卖方存在」：否则卖方已被删时买方被扣了钱却无人入账、
 *     也没购买记录，钱凭空蒸发。所以 charged 里加 `EXISTS (卖方)`。
 *
 * 参数：$1 分享 id、$2 买方、$3 卖方、$4 金额。
 * 返回：
 *   - charged=0 && purchased=0 → 已购买（幂等）或余额不足，调用方再区分
 *   - charged=0 && payee=0     → 卖方不存在，**什么都没动**
 *   - charged=1 && purchased=1 → 正常购买
 */
export const SHARE_PURCHASE_SQL = `
WITH already AS (
  SELECT 1 FROM share_purchases WHERE share_id = $1 AND user_id = $2 LIMIT 1
), seller_ok AS (
  SELECT 1 FROM users WHERE id = $3 AND $3 <> $2 LIMIT 1
), charged AS (
  UPDATE users SET settings = jsonb_set(
    COALESCE(settings, '{}'::jsonb), '{credit}',
    to_jsonb(COALESCE((settings->>'credit')::numeric, 0) - $4::numeric)
  ), updated_at = now()
  WHERE id = $2
    AND COALESCE((settings->>'credit')::numeric, 0) >= $4::numeric
    AND NOT EXISTS (SELECT 1 FROM already)
    AND EXISTS (SELECT 1 FROM seller_ok)
  RETURNING id
), payee AS (
  UPDATE users SET settings = jsonb_set(
    COALESCE(settings, '{}'::jsonb), '{credit}',
    to_jsonb(COALESCE((settings->>'credit')::numeric, 0) + $4::numeric)
  ), updated_at = now()
  WHERE id = $3
    AND $3 <> $2
    AND EXISTS (SELECT 1 FROM charged)
  RETURNING id
), purchase AS (
  INSERT INTO share_purchases (share_id, user_id, amount)
  SELECT $1, $2, $4
  WHERE EXISTS (SELECT 1 FROM charged) AND EXISTS (SELECT 1 FROM payee)
  ON CONFLICT (share_id, user_id) DO NOTHING
  RETURNING id
)
SELECT (SELECT count(*)::int FROM charged)  AS charged,
       (SELECT count(*)::int FROM payee)    AS payee,
       (SELECT count(*)::int FROM purchase) AS purchased
`;
