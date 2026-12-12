/**
 * 后端版本号。放在 lib 里是为了让存储驱动（`storage/nodeRelay.ts`）也能引用，
 * 而不必从 `routes/site` 反向导入（那会绕出路由 → 服务 → 存储的循环依赖）。
 */
/** 对齐上游 release tag（4.20.0）；前端据此判断后端是否支持某版本特性。 */
export const BACKEND_VERSION = '4.20.0';
