/**
 * TOTP 验证码的一次性消费 —— 防重放。
 *
 * `validateTotp` 按上游 `pquerna/otp` 的行为接受「当前 / 下一个 / 上一个」三个
 * 30 秒窗口，于是同一个 6 位码在最长约 90 秒里都是「有效」的：登录成功后再拿
 * 同一个码打一次 2FA 接口、或者在 30 秒内重放一次被截获的登录请求，都能过。
 * 上游 Go 版同样没有这层保护，但那是它的历史包袱，不是这里的理由 ——
 * 一次性口令用两次就不是一次性了。
 *
 * 做法：把**命中的时间片**记在 `key_values` 里（与 WebDAV 锁同一张表、同一套
 * 原子写法），新的时间片必须严格大于已记录的那一个。
 *
 * 为什么不用 KV：KV 没有 CAS，`get` → 判断 → `put` 是 check-then-set，
 * 两个并发重放会一起读到「还没用过」。这里的判定与写入必须是同一条 SQL。
 *
 * 记录带 24 小时 TTL（`expire_at`）：过期的行视同不存在，行不会无限累积；
 * 而 24 小时远大于任何可接受的时间偏差，过期不会让旧码重新可用。
 */
import type { Sql } from '../db';

const PREFIX = 'totp_step:';
const TTL_MS = 24 * 60 * 60 * 1000;

let ready: Promise<void> | null = null;

/** `key_values` 由迁移 0018 建表；这里幂等兜底，与 `kvStore` / `davLocks` 一致。 */
async function ensureTable(sql: Sql): Promise<void> {
  if (!ready) {
    ready = (async () => {
      await sql`
        CREATE TABLE IF NOT EXISTS key_values (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          metadata TEXT,
          expire_at TIMESTAMPTZ
        )
      `;
    })().catch((e) => {
      ready = null;
      throw e;
    });
  }
  await ready;
}

/**
 * 消费一个 TOTP 时间片。返回 false 表示这个码（或更早的码）已经用过了。
 *
 * 两条 SQL 都是「判定 + 写入」一次完成，所以并发重放只会有一次返回 true：
 *   1. 已有记录且更旧 → 用 `UPDATE ... WHERE value < $new RETURNING` 原地抬升；
 *   2. 没有记录 → `INSERT ... WHERE NOT EXISTS` 补一条。
 * 同一时间片的两次请求都走不到这两条的成功分支（`value < $new` 不成立、
 * `NOT EXISTS` 也不成立），于是恰好一个成功。
 */
export async function consumeTotpStep(sql: Sql, userId: number, counter: number): Promise<boolean> {
  await ensureTable(sql);
  const key = `${PREFIX}${userId}`;
  const value = String(counter);
  const expireAt = new Date(Date.now() + TTL_MS).toISOString();

  // 过期行按「没记录」处理：先清掉，后面的 NOT EXISTS 才会放行
  await sql`DELETE FROM key_values WHERE key = ${key} AND expire_at <= now()`;

  const bumped = (await sql(
    `UPDATE key_values
        SET value = $2, expire_at = $3::timestamptz
      WHERE key = $1 AND value ~ '^[0-9]+$' AND value::bigint < $4::bigint
      RETURNING key`,
    [key, value, expireAt, value],
  )) as Array<{ key: string }>;
  if (bumped.length > 0) return true;

  const inserted = (await sql(
    `INSERT INTO key_values (key, value, metadata, expire_at)
     SELECT $1, $2, NULL, $3::timestamptz
      WHERE NOT EXISTS (SELECT 1 FROM key_values WHERE key = $1)
     RETURNING key`,
    [key, value, expireAt],
  )) as Array<{ key: string }>;
  return inserted.length > 0;
}
