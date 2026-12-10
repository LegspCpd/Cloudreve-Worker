/**
 * 积分转账的单语句实现：扣付款人、加收款人，在**同一条语句**里完成。
 *
 * 拆成两条 UPDATE 的话，扣款成功后「加卖方」失败（DB 抖动、并发写冲突）
 * 就是买方被扣、卖方没收，账不平且没有补偿路径。
 *
 * 抽成常量而不是写在 repo 方法里，是为了能在 PGlite 里直接跑一遍 ——
 * 涉及钱的 SQL 不该只靠类型检查。参数：$1 付款人、$2 收款人、$3 金额。
 */
export const CREDIT_TRANSFER_SQL = `
WITH charged AS (
  UPDATE users SET settings = jsonb_set(
    COALESCE(settings, '{}'::jsonb), '{credit}',
    to_jsonb(COALESCE((settings->>'credit')::numeric, 0) - $3::numeric)
  ), updated_at = now()
  WHERE id = $1 AND COALESCE((settings->>'credit')::numeric, 0) >= $3::numeric
  RETURNING id
), payee AS (
  UPDATE users SET settings = jsonb_set(
    COALESCE(settings, '{}'::jsonb), '{credit}',
    to_jsonb(COALESCE((settings->>'credit')::numeric, 0) + $3::numeric)
  ), updated_at = now()
  WHERE id = $2 AND EXISTS (SELECT 1 FROM charged)
  RETURNING id
)
SELECT (SELECT count(*)::int FROM charged) AS charged,
       (SELECT count(*)::int FROM payee) AS payee
`;
