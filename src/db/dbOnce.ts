/**
 * 「每个数据库 + 每种准备动作，每个 isolate 只执行一次」。
 *
 * 运行期兜底 DDL（key_values / site_state / 审计状态表）需要同时满足两条约束：
 *
 *   1. 一个 isolate 内只跑一次 —— Cloudflare Workers 上 postgres.js 的句柄是
 *      请求级的（每请求新建），按对象身份记（WeakMap）会导致**每个请求**都
 *      重放一遍 `CREATE TABLE IF NOT EXISTS`；
 *   2. 不同数据库各自准备 —— 主库与 failover 切过去的备库（或分域库）是不同
 *      连接串，只按模块级布尔记号会漏建表。
 *
 * 因此以 `sqlDbKey(sql)`（驱动 + 归一化连接串，建句柄时打在隐藏属性上）为
 * 键；拿不到键的假句柄（单测）退回按对象身份记。失败时删除记录，下次重试。
 */
import { sqlDbKey, type Sql } from './index';

const byDb = new Map<string, Promise<void>>();
const byHandle = new WeakMap<object, Promise<void>>();

export function oncePerDatabase(sql: Sql, run: () => Promise<void>): Promise<void> {
  const key = sqlDbKey(sql);
  const existing = key ? byDb.get(key) : byHandle.get(sql);
  if (existing) return existing;
  const promise = Promise.resolve()
    .then(run)
    .catch((err) => {
      if (key) byDb.delete(key);
      else byHandle.delete(sql);
      throw err;
    });
  if (key) byDb.set(key, promise);
  else byHandle.set(sql, promise);
  return promise;
}

/** 测试用：清空按数据库记录的就绪标记。 */
export function resetOncePerDatabase(): void {
  byDb.clear();
}
