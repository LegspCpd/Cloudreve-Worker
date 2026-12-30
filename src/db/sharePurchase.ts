/**
 * Settle a paid share in a single statement. Lock both accounts in ID order
 * before testing the balance. A snapshot-only check can admit two different
 * receipts even when the second UPDATE no longer has enough funds.
 *
 * The locked offer must still match the quoted owner and price. The unique
 * receipt gates both balance updates, including duplicate concurrent buys.
 * Parameters are share ID, buyer ID, seller ID and the quoted credit amount.
 */
export const SHARE_PURCHASE_SQL = `
WITH offer AS (
  -- Match the share-before-recipient lock order used by saves.
  SELECT id, expires FROM shares
  WHERE id = $1 AND user_shares = $3 AND score = $4::int AND score > 0
    AND deleted_at IS NULL AND file_shares IS NOT NULL
    AND (remain_downloads IS NULL OR remain_downloads > 0)
  FOR SHARE
), accounts AS (
  SELECT id, settings FROM users
  WHERE id IN ($2::int, $3::int) AND deleted_at IS NULL AND EXISTS (SELECT 1 FROM offer)
  ORDER BY id FOR NO KEY UPDATE
), ready AS (
  SELECT count(*) FILTER (WHERE id = $3 AND $3 <> $2) = 1 AS seller_ok,
         count(*) FILTER (WHERE id = $2 AND COALESCE((settings->>'credit')::numeric, 0) >= $4::numeric) = 1 AS funded,
         EXISTS (SELECT 1 FROM offer WHERE expires IS NULL OR expires > clock_timestamp()) AS current_offer
  FROM accounts
), purchase AS (
  INSERT INTO share_purchases (share_id, user_id, amount)
  SELECT $1, $2, $4 FROM ready WHERE seller_ok AND funded AND current_offer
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
       (SELECT count(*)::int FROM purchase) AS purchased,
       seller_ok, current_offer
FROM ready
`;
