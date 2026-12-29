-- =============================================================================
-- 0027_refresh_rotation.sql —— refresh token 轮换结果缓存（并发刷新幂等）
--
-- 背景：官方前端在 access token 临近过期时会并发发出多个刷新请求，它们带着
-- 同一条 refresh token。S27 的一次性轮换把第二个请求当成重放并吊销整个会话，
-- 正常用户会被自动踢出登录。现在首次轮换把新 token 对存进 result，在宽限期
-- （见 src/services/user.ts 的 REFRESH_ROTATION_GRACE_SECONDS）内重复出示同一
-- 条 token 时直接返回同一份结果（幂等）；超过宽限期才判定为重放并吊销。
--
-- rotated_at 标记该行确实由新代码写入（旧代码写入的存量行为 NULL，重复出示
-- 时仍按重放处理，不享受宽限期）。
-- =============================================================================

ALTER TABLE used_refresh_tokens ADD COLUMN IF NOT EXISTS rotated_at TIMESTAMPTZ;
ALTER TABLE used_refresh_tokens ADD COLUMN IF NOT EXISTS result JSONB;
