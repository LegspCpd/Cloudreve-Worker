/**
 * 付费分享「购买」的单语句实现：查重 + 扣买方 + 加卖方 + 记购买，全在**一条语句**里。
 *
 * 之前是三步（addPurchase → transferCredit → 失败 removePurchase），有两个缺陷：
 *   1. 中间有窗口：购买记录已落库但钱还没转，并发的 /share/save 看到
 *      hasPurchased()=true 就放行，用户先把文件拿走，随后转账失败记录被撤，
 *      等于免费拿到。
 *   2. 三步可能被切断在任意一步，留下「记了购买没扣钱」或反之的脏状态。
 *
 * ## 语句内的顺序：必须「先 INSERT 抢占，再动钱」
 *
 * 唯一真正的序列化点是 `share_purchases` 上的 `ON CONFLICT (share_id, user_id)
 * DO NOTHING` —— 它由唯一索引保证只有一个并发事务能拿到那一行。**扣款的 UPDATE
 * 必须排在它之后**，并且只对「抢到了这一行」的事务生效。
 *
 * 早先的写法是反的：先用 `NOT EXISTS (SELECT 1 FROM already)` 判断是否已购买，
 * 再扣钱，最后才 INSERT。那个 NOT EXISTS 读的是**语句快照**，两个并发事务都看
 * 不到对方的未提交行，于是**都能通过检查、都扣了钱**，而 INSERT 只有一个成功
 * ——结果是「扣两次、只有一条购买记录」，钱对不上账。
 *
 * 现在：purchase CTE 用 ON CONFLICT 抢行 → charged 只 `WHERE EXISTS (purchase)`
 * → payee 只 `WHERE EXISTS (charged)`。抢输的那个事务 purchase 为空，charged 与
 * payee 都不执行，一分钱不动。
 *
 * 两个容易踩的坑（都有回归测试盯着，见 test/share-purchase-atomic.mjs）：
 *   - 不能靠 `NOT EXISTS (已购买)` 做幂等：它读语句快照，挡不住并发。
 *   - 扣款必须同时挂「卖方存在」：否则卖方已被删时买方被扣了钱却无人入账。
 *     所以 purchase 里加 `EXISTS (seller_ok)`，抢不到行就什么都不做。
 *
 * 参数：$1 分享 id、$2 买方、$3 卖方、$4 金额。
 * 返回：
 *   - charged=0 && purchased=0 → 已购买（幂等）或余额不足，调用方再区分
 *   - charged=0 && payee=0     → 卖方不存在，**什么都没动**
 *   - charged=1 && purchased=1 → 正常购买
 */
export const SHARE_PURCHASE_SQL = `
WITH seller_ok AS (
  SELECT 1 FROM users WHERE id = $3 AND $3 <> $2 LIMIT 1
), funded AS (
  -- 余额必须在这里就判掉：purchase 一旦插入成功，charged 的 WHERE EXISTS(purchase)
  -- 就成立，扣款会照做（余额会被扣成负数）。把「余额够」作为 INSERT 的前置条件，
  -- 才能保证「插入了购买记录」⟺「接下来一定扣得动」。
  SELECT 1 FROM users
   WHERE id = $2
     AND COALESCE((settings->>'credit')::numeric, 0) >= $4::numeric
   LIMIT 1
), purchase AS (
  INSERT INTO share_purchases (share_id, user_id, amount)
  SELECT $1, $2, $4
  WHERE EXISTS (SELECT 1 FROM seller_ok)
    AND EXISTS (SELECT 1 FROM funded)
  ON CONFLICT (share_id, user_id) DO NOTHING
  RETURNING id
), charged AS (
  UPDATE users SET settings = jsonb_set(
    COALESCE(settings, '{}'::jsonb), '{credit}',
    to_jsonb(COALESCE((settings->>'credit')::numeric, 0) - $4::numeric)
  ), updated_at = now()
  WHERE id = $2
    AND COALESCE((settings->>'credit')::numeric, 0) >= $4::numeric
    AND EXISTS (SELECT 1 FROM purchase)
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
)
SELECT (SELECT count(*)::int FROM charged)  AS charged,
       (SELECT count(*)::int FROM payee)    AS payee,
       (SELECT count(*)::int FROM purchase) AS purchased
`;
