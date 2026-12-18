-- =============================================================================
-- 0026_audit_v4b.sql —— 审计 v4 剩余项的持久化支撑
--
-- 1) file_entities.quota_owner / quota_amount：每条「文件 ↔ 实体」关联记录
--    当时向谁预占了多大容量（S4）。转存/共享实体被多份文件引用时，删除
--    文件按这条关联退款给实际记账的用户，而不是一律退给 entity.created_by。
--    存量行按文件属主 + 实体大小回填（单版本文件完全准确）。
-- 2) upload_session_chunks：上传会话每片到达状态落库，靠主键原子 upsert，
--    并发分片不再对 KV 单 blob 做读-改-写而互相覆盖（S14）。
-- 3) used_refresh_tokens：refresh token 已用 jti，靠主键 INSERT ... ON CONFLICT
--    实现原子的「首次使用判定」，并发重放只有一次成功（S27）。
-- 4) dav_accounts.uri_secret：WebDAV 账号 URI 里携带的分享密码（若存在）
--    从 uri 字段拆出并加密封存，库泄露不再直接暴露分享密码（第五节 #2）。
-- =============================================================================

ALTER TABLE file_entities ADD COLUMN IF NOT EXISTS quota_owner INTEGER;
ALTER TABLE file_entities ADD COLUMN IF NOT EXISTS quota_amount BIGINT NOT NULL DEFAULT 0;

UPDATE file_entities fe
   SET quota_owner = f.owner_id,
       quota_amount = e.size
  FROM files f, entities e
 WHERE fe.file_id = f.id
   AND fe.entity_id = e.id
   AND fe.quota_amount = 0;

CREATE TABLE IF NOT EXISTS upload_session_chunks (
    session_id  TEXT NOT NULL,
    chunk_index INTEGER NOT NULL,
    part        JSONB,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (session_id, chunk_index)
);

CREATE INDEX IF NOT EXISTS idx_upload_session_chunks_created
    ON upload_session_chunks (created_at);

CREATE TABLE IF NOT EXISTS used_refresh_tokens (
    jti        TEXT PRIMARY KEY,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_used_refresh_tokens_expires
    ON used_refresh_tokens (expires_at);

ALTER TABLE dav_accounts ADD COLUMN IF NOT EXISTS uri_secret TEXT;
