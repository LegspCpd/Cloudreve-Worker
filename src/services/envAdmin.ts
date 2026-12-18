/**
 * 环境变量兜底管理员。
 *
 * 对应一个真实场景：部署者没有本机（手机上一键部署），站长把管理员
 * 账号搞丢了，或者第一个注册者占掉了管理员组。在部署环境里配
 * ADMIN_EMAIL + ADMIN_PASSWORD（建议用 Secret）后，Worker 会保证：
 *
 *   - 该邮箱存在（不存在就创建）；
 *   - 密码与 ADMIN_PASSWORD 一致；
 *   - 属于管理员组（id = 1）且处于激活状态。
 *
 * 幂等与失效：把「email + 环境变量里的明文密码」的 SHA-256 记在 KV 里，只有
 * 这对环境变量的**值发生变化**时才重新落库 —— 站长事后在网页里改密码不会
 * 被下次冷启动覆盖；删掉这对环境变量则什么都不做（账号原样保留）。
 *
 * ⚠️ marker 必须由**稳定输入**算出来：曾经拿 `digestPassword()`（每次随机盐）
 * 的结果去算 marker，两次调用必然不同 → KV 比较永远不等 → 每次冷启动都把密码
 * 重置回环境变量值（管理员在界面改的密码被静默回滚，环境变量里的密码成为
 * 永久凭证）。落库的密码摘要仍然走带盐的 digestPassword。
 */
import type { Env } from '../env';
import { digestPassword, sha256Hex } from '../lib/crypto';
import { FileRepo, UserRepo } from '../db/repo';
import { kvFor } from '../lib/kvRouter';
import { resolveDb, type DbHandle } from '../db/shard';

const MARKER_KEY = 'bootstrap:env-admin:v1';

/** 检查并应用环境变量里的管理员配置。未配置时直接返回。 */
export async function ensureEnvAdmin(env: Env, db: DbHandle = resolveDb(env)): Promise<void> {
  const email = env.ADMIN_EMAIL?.trim().toLowerCase();
  const password = env.ADMIN_PASSWORD;
  if (!email || !password) return;

  const marker = await sha256Hex(`${email}\n${password}`);
  if ((await kvFor(env, 'flag').get(MARKER_KEY)) === marker) return;

  const digest = await digestPassword(password);
  const users = new UserRepo(db.sql);
  const existing = await users.byEmailWithGroup(email);
  if (existing) {
    await users.updatePassword(existing.id, digest);
    if (existing.group.id !== 1) await users.updateGroup(existing.id, 1);
    if (existing.status !== 'active') await users.updateStatus(existing.id, 'active');
  } else {
    const user = await users.create({
      email,
      nick: email.split('@')[0] ?? email,
      passwordDigest: digest,
      groupId: 1,
      status: 'active',
    });
    await new FileRepo(db.sql).ensureRoot(user.id);
  }
  await kvFor(env, 'flag').put(MARKER_KEY, marker);
}
