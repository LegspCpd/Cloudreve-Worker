-- 0023: 可审计的迁移账本。每条 SQL 迁移执行成功后写入一行；
-- KV marker 仍是快速跳过路径，账本用于审计「到底执行过哪些迁移」。
CREATE TABLE IF NOT EXISTS schema_migrations (
    name TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
