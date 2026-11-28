/**
 * 缓存回填的「代际栅栏」。
 *
 * 防的是这类竞态：
 *   t0 读请求回源数据库，拿到快照 V1
 *   t1 写请求改库成 V2，并失效缓存（清 KV / colo / 内存）
 *   t2 读请求的后台回填把 V1 写进 KV —— 旧值复活，最长活到 TTL
 *
 * 根因是「回填写的是读那一刻的快照，不是写回时的最新值」。修法不是加锁，
 * 而是给每个缓存域一个单调递增的代际号：回源开始时记下 g0，写缓存前再看
 * 一眼，若代际变了（说明中间有人失效过）就丢弃这次回填。
 *
 * 代际是 isolate 内存中的计数器，零网络往返。跨 isolate 的失效仍靠 KV
 * 删除 + TTL 兜底（与 auth epoch 同款取舍）：本 isolate 内的竞态（冷启动
 * 自举、同 colo 突发并发）全部挡住，跨 colo 的最坏窗口等于 TTL。
 *
 * 用法：
 *   const fence = beginRefill('settings');
 *   const data = await loadFromDb();
 *   if (!fence.valid()) return data;        // 数据照常返回，只是不写缓存
 *   await writeCache(data);
 */
const generations = new Map<string, number>();

/** 当前代际。从未失效过就是 0。 */
export function cacheGeneration(domain: string): number {
  return generations.get(domain) ?? 0;
}

/**
 * 失效时调用：递增代际，让所有在途回填（记着旧代际的）写入前自我否决。
 * 必须在清缓存之前调 —— 反过来的话，回写在 bump 与清缓存之间仍能落地。
 */
export function bumpCacheGeneration(domain: string): void {
  generations.set(domain, cacheGeneration(domain) + 1);
}

export interface RefillFence {
  /** 回填开始时记下的代际是否仍然有效。 */
  valid(): boolean;
  /** 起始代际（调试 / 测试用）。 */
  readonly at: number;
}

/** 回源前开一道栅栏。之后的写缓存必须先过 `fence.valid()`。 */
export function beginRefill(domain: string): RefillFence {
  const at = cacheGeneration(domain);
  return { at, valid: () => cacheGeneration(domain) === at };
}
