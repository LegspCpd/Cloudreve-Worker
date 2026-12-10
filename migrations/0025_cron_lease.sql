-- 0025: 跨 isolate 的 cron 租约
--
-- EdgeOne 部署没有平台级定时器，靠公开的 `POST /cron/tick` 推。原实现用
-- KV 的「读时间戳 → 写时间戳」做节流，这不是原子操作：并发请求（或跨
-- isolate）会同时通过检查，各跑一轮 cron（清理、节点任务同步、备份）。
--
-- KV 没有 CAS 语义，所以互斥必须落在数据库：一行一条租约，靠
-- `ON CONFLICT ... WHERE expires_at < now()` 的原子更新抢占。抢不到就跳过
-- 本轮，抢到的人负责执行并在结束时把租约置为过期。

CREATE TABLE IF NOT EXISTS cron_leases (
    name       TEXT PRIMARY KEY,
    holder     TEXT        NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
