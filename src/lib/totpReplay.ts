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
 * **必须是单条语句。** 之前写成「DELETE 过期行 → UPDATE 抬升 → INSERT …
 * WHERE NOT EXISTS」三步：前两步各自原子，但首次使用（表里还没有行）时两个并发
 * 请求都能让 UPDATE 匹配 0 行、都能让 INSERT 的 `NOT EXISTS` 成立 —— 一个插进去，
 * 另一个撞主键 `23505`，最后冒成 500 而不是「这个码用过了」。READ COMMITTED
 * 下这是确定的竞态，不是巧合。
 *
 * 单条 `INSERT … ON CONFLICT (key) DO UPDATE … WHERE` 把判定与写入合成一件事：
 * 冲突时 PostgreSQL 会对已存在的行加行锁、在锁内重新求值 `WHERE`，所以并发的
 * 第二个请求看到的是已经抬升过的 `value`，`value < EXCLUDED.value` 不成立 →
 * 0 行返回 → false。没有窗口，也不会再抛唯一约束。
 *
 * `WHERE` 覆盖三种「可以消费」的情形：
 *   1. 记录已过期（`expire_at <= now()`）—— 过期视同没有记录；
 *   2. 记录更旧（`value::bigint < EXCLUDED.value::bigint`）—— 正常推进；
 *   3. 其余一律拒绝：同片复用、更早的片、以及 `value` 不是数字的脏行
 *      （`~ '^[0-9]+$'` 不成立 → 既不能比较也不能覆盖，按「用过」处理）。
 */
export async function consumeTotpStep(sql: Sql, userId: number, counter: number): Promise<boolean> {
  await ensureTable(sql);
  const key = `${PREFIX}${userId}`;
  const value = String(counter);
  const expireAt = new Date(Date.now() + TTL_MS).toISOString();

  const rows = (await sql(
    `INSERT INTO key_values (key, value, metadata, expire_at)
     VALUES ($1, $2, NULL, $3::timestamptz)
     ON CONFLICT (key) DO UPDATE
        SET value = EXCLUDED.value,
            expire_at = EXCLUDED.expire_at
      WHERE (key_values.expire_at IS NOT NULL AND key_values.expire_at <= now())
         OR (key_values.value ~ '^[0-9]+$' AND key_values.value::bigint < EXCLUDED.value::bigint)
     RETURNING key`,
    [key, value, expireAt],
  )) as Array<{ key: string }>;
  return rows.length > 0;
}

/**
 * 单请求内的「同一个时间片只落一次库」闸门。
 *
 * 有些操作会在一个请求里过两道 TOTP 闸：`PATCH /user/setting` 同时「关掉 2FA」
 * 和「改密码」（站点开了 `reauth_2fa`）时，关 2FA 要验一次码、改密码前的
 * 二次验证又要验一次 —— 用户手里只有一个码。第一次消费把它写进库，第二次再走
 * `consumeTotpStep` 就会被判成重放，一个完全合法的请求反而失败。
 *
 * 语义：同一个 `step` 在本请求内第二次出现直接算通过（人已经证明过一次），
 * 不同 `step` 照常落库。状态由调用方持有 —— `UserService` 是每请求新建的实例，
 * 所以这份状态不会跨请求：另一个请求拿同一个码来，仍旧被 `consumeTotpStep` 拒。
 *
 * 被库拒绝（重放 / 更早的码）时**不推进**状态，后续的码该落库还得落库。
 */
export async function consumeTotpStepOnce(
  state: { step: number | null },
  consume: (step: number) => Promise<boolean>,
  step: number,
): Promise<boolean> {
  if (state.step === step) return true;
  const ok = await consume(step);
  if (ok) state.step = step;
  return ok;
}
