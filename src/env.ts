/**
 * Worker 环境绑定与运行时上下文类型。
 */

export interface Env {
  // --- 机密（wrangler secret put） ---
  /**
   * 主库连接串，形如 postgresql://user:pass@ep-xxx.aws.neon.tech/cloudreve?sslmode=require
   *
   * 多库模式下它仍是**唯一可写的主库**。其余连接串放 `DATABASE_URL_2..5`。
   */
  DATABASE_URL: string;
  /**
   * Vercel Marketplace 的 Supabase 集成注入的主库连接串（连接池）。
   * 没有 `DATABASE_URL` 时作为主库的回落（见 db/index.ts 的 primaryDatabaseUrl）。
   */
  POSTGRES_URL?: string;
  /** Supabase 集成的直连串（迁移/管理工具用）；仅在 `POSTGRES_URL` 也没有时回落。 */
  POSTGRES_URL_NON_POOLING?: string;
  /**
   * 备库连接串（可选，自己建好后填）。取值形如
   * `postgresql://...:...@ep-yyy.aws.neon.tech/cloudreve?sslmode=require`。
   *
   * 语义：
   *   - 正常情况下请求**只打主库**，备库不接业务流量；
   *   - 本版本**不再内置构建期全量同步**（`scripts/db-sync.mjs` 已移除），
   *     备库数据需自行用 pg_dump / 逻辑复制等工具维护；日常配置备份走 Worker
   *     每日快照（`services/backup.ts` → R2）；
   *   - 主库发生可用性错误且设了 `DB_FAILOVER=1` 时，30s 降级窗口内切到
   *     第一个备库（最后一个备库只作冷备，不参与切换）。
   *
   * ⚠️ 备库是**冷备**，不是双活：切换期间写到备库的数据不会自动回到主库，
   * 主库恢复后需要人工核对同步。
   */
  DATABASE_URL_2?: string;
  DATABASE_URL_3?: string;
  DATABASE_URL_4?: string;
  DATABASE_URL_5?: string;
  /** 可选分域：audit_logs 单独写这个库（不占 DATABASE_URL_2..5 的备库槽位）。 */
  AUDIT_DB?: string;
  /** 可选分域：metadata 表同上。 */
  METADATA_DB?: string;
  /**
   * 故障切换闸门：`1` / `true` 时，主库连不上会自动降级到第一个可用的
   * 备库（只读语义，仍然允许写 —— 否则站点直接不可用；风险见上）。
   * 缺省关闭：默认行为是「主库挂了就报错」，不做隐式切换。
   */
  DB_FAILOVER?: string;
  /**
   * 数据库驱动：`neon`（Neon HTTP）或 `postgres`（标准 PostgreSQL 线协议）。
   *
   * 不配时按连接串域名自动判断：`*.neon.tech` 走 neon，其余一律走 postgres。
   * `postgres` 覆盖 Supabase / Xata（Postgres）/ Prisma Postgres / PlanetScale
   * Postgres / Railway / Render / 自建 Postgres —— 它们都讲同一套 PG 协议，
   * SQL 与迁移不用改。用 Neon 的自定义域名时才需要显式写 `neon`。
   * 备库 / 分域库各自按 URL 识别驱动，不受该值影响。
   */
  DB_PROVIDER?: string;
  /**
   * Cloudflare Hyperdrive 绑定（可选）。
   *
   * 绑了之后运行时用 `connectionString` 连它（边缘连接池），否则每个 isolate
   * 自己维持 1 条到数据库的连接。非 Neon 的 Postgres 建议配 Hyperdrive：
   * Workers 的连接不能跨请求共享，直连时每条新连接都要付一次 TCP+TLS+认证。
   */
  HYPERDRIVE?: { connectionString: string };
  /**
   * 全量同步（`db/replicate.ts` 的 `syncDatabases`，需自行调用）时跳过这些表
   * （逗号分隔）。缺省用 `replicate.ts` 的内置默认值。一般不需要配。
   */
  DB_SYNC_SKIP?: string;
  /**
   * JWT 签名密钥。留空时回退到数据库 settings 表里的 `secret_key`。
   * 生产环境建议显式设置，避免依赖数据库可读性。
   */
  JWT_SECRET?: string;

  // 邮件（SMTP）配置**不在环境变量里**。它在数据库的 settings 表里，由管理后台的
  // 「邮件」设置页维护 —— 键名是 smtpHost / smtpPort / smtpUser / smtpPass /
  // smtpEncryption / fromName / fromAdress / replyTo（见
  // `src/settings/provider.ts` 的 `smtp` getter），协议实现在 `src/services/smtp.ts`。
  // 之所以这样安排：官方前端的面板只有这组 SMTP 字段，配置若放环境变量，
  // 管理员在面板里改了什么都不会生效，面板就成了摆设。

  // --- 变量（可选，wrangler.toml 故意不声明 [vars]，见该文件注释） ---
  /** 本站对外地址，用于拼分享链接 / 下载直链；缺省回落到设置里的 siteURL */
  SITE_URL?: string;
  /**
   * 官方前端的地址。两种用法二选一：
   *   - 配了 `[assets]`（推荐）：官方前端构建产物随 Worker 一起发布，此变量留空；
   *   - 没配 `[assets]`：填写官方前端的独立部署地址（如 Cloudflare Pages），
   *     非 /api 的请求会原样反代过去。
   */
  FRONTEND_URL?: string;
  /** 文件加密的独立主密钥（不入库）。不配时由站点 secret_key 派生。 */
  ENCRYPTION_MASTER_KEY?: string;
  /**
   * 主密钥轮换过渡期专用：同时持有上一把主密钥，读 enc_meta 时旧信封也能解封。
   * 轮换流程：先设 `ENCRYPTION_MASTER_KEY=新` + `ENCRYPTION_MASTER_KEY_PREVIOUS=旧` 部署，
   * 跑 `scripts/rotate-master-key.mjs` 把存量记录重加密到新密钥，再去掉 PREVIOUS。
   * 不配则只认当前主密钥。
   */
  ENCRYPTION_MASTER_KEY_PREVIOUS?: string;
  /** 备份快照独立加密密钥。不配就不备份（拒绝明文 settings 落 R2）。 */
  BACKUP_ENCRYPTION_KEY?: string;
  /**
   * `/api/v4/site/cron/tick` 的共享密钥（可选）。
   *
   * EdgeOne 的定时器配不了请求头，所以用 `?token=<secret>`；能带头的外部
   * 调度器用 `X-Cron-Secret`。**不配时端点一律 403**（公开可触发的清理/备份/
   * 节点同步等于未授权攻击面）。Cloudflare 的 scheduled 事件直接调 runCronTasks，
   * 不经过这个 HTTP 端点，所以 CF 定时任务不受影响。
   */
  CRON_SECRET?: string;
  /**
   * 填 `1` 才承认设置里的 `oidc_allow_unsigned_id_token`。
   *
   * 「跳过 IdP 验签」是部署级危险开关，只给本地开发 / 自签 IdP 用。放在 env 里
   * 是为了让它**不能**从管理后台在线打开：后台会话一旦被盗，攻击者拿到的也
   * 只是「改设置」权限，而不是「让任何人都能声称自己是任意 sub」的能力。
   * 未验签身份在本版依然不能登录既有绑定、不能建号（见 services/oidc.ts）。
   */
  ALLOW_INSECURE_OIDC?: string;
  /**
   * 前置代理注入客户端 IP 的请求头名（如 `X-Real-IP` / `X-Client-IP`）。
   *
   * 只在「Worker 前面确实有你自己控制的反代」时才配 —— 该头是客户端可伪造的，
   * 配错等于让人随便换 IP 绕过登录限速。不配时只有 CF-Connecting-IP 算可信。
   */
  TRUSTED_IP_HEADER?: string;
  /** 填 1 才允许把域名型远程下载 URL 分派给从节点（有 DNS rebinding 风险）。 */
  REMOTE_DOWNLOAD_ALLOW_SLAVE_DOMAIN?: string;
  ENVIRONMENT?: string;
  /**
   * 允许跨域访问 API 的源，逗号分隔（如 `https://a.com,https://b.com`）。
   * 留空 = 关闭跨域，与原版配置项 AllowOrigins 为 UNSET 时的行为一致。
   * 前端与 Worker 同源部署时不需要配置。
   */
  CORS_ALLOW_ORIGINS?: string;
  /** 可选的 R2 公共域名，配置后 R2 直链不带签名 */
  R2_PUBLIC_BASE?: string;
  /**
   * 每日数据库快照的触发小时（UTC，0-23），默认 18（北京凌晨 2 点）。
   * 只在 R2 绑定时生效，见 `services/backup.ts`。
   */
  BACKUP_HOUR?: string;
  /**
   * 兜底管理员（两者都配了才生效）：保证这个邮箱存在、密码一致、属于
   * 管理员组。用于找回管理员权限 —— 手机部署没有本机 CLI，没处跑
   * 原版的 `cloudreve --reset-admin-password`。见 `services/envAdmin.ts`。
   */
  ADMIN_EMAIL?: string;
  ADMIN_PASSWORD?: string;

  // --- 绑定 ---
  /**
   * KV：会话吊销名单、上传会话状态、验证码、实体 URL 缓存、OneDrive token 缓存。
   *
   * 多 KV 模式下它仍然是**兜底绑定**：`lib/kvRouter.ts` 按角色优先取
   * `KV_1..KV_5`，拿不到就回落到这里。所以 N=1 的部署只需这一个绑定。
   */
  KV: KVNamespace;
  /** 分角色 KV（可选，由 wrangler.toml 的 [[kv_namespaces]] 声明，KV_COUNT 控制数量）。 */
  KV_1?: KVNamespace;
  KV_2?: KVNamespace;
  KV_3?: KVNamespace;
  KV_4?: KVNamespace;
  KV_5?: KVNamespace;
  /**
   * 归档区 KV（**可选**）。独立于 KV_1..KV_5，用来留「被覆盖前的旧值」。
   *
   * 为什么不复用上面某个角色：归档是**只增不减**的历史，而业务 KV 是
   * 可被整体清理的缓存区。混在一起的话清一次业务缓存就把历史清了。
   * 未绑定时归档功能整体降级为 no-op（见 `services/archive.ts`）。
   */
  ARCHIVE_KV?: KVNamespace;
  /**
   * R2：内置对象存储后端。**可选绑定**——不绑也能跑，前提是所有存储策略
   * 都配了 access_key（任意 S3 兼容端点，含 COS/OBS/MinIO），头像功能不可用。
   * deploy.mjs 在 bucket 创建失败时会自动把这段绑定从 wrangler.toml 摘除。
   */
  R2?: R2Bucket;
  /**
   * R2 账户级 S3 API 端点（如 `https://<accountid>.r2.cloudflarestorage.com`）。
   * 配置后 R2 绑定策略可生成预签名直传 URL（解掉 Workers 请求体 100/200MB 上限）；
   * 不配则维持 Worker 中转模式。也可以直接在策略的 `server` 设置里填。
   */
  R2_S3_API_BASE?: string;
  /** R2 API token 的访问密钥：与 R2_S3_API_BASE 一起启用绑定策略的预签名直传。 */
  R2_S3_ACCESS_KEY?: string;
  R2_S3_SECRET_KEY?: string;
  /**
   * 备份快照专用 R2 桶（**可选**，S16）。
   *
   * 快照里有 users 密码摘要、storage_policies 的密钥、settings 的 SMTP/支付
   * 密钥。R2 绑定了 `R2_PUBLIC_BASE`（公开直读域名）时，写进同一个 R2 的
   * `backups/` 对象按日期猜路径就能下载。配了这个独立绑定后快照只写独立桶；
   * 没配且主 R2 是公开桶时每日备份直接跳过（fail closed）并在后台诊断里告警。
   */
  BACKUP_R2?: R2Bucket;
  /**
   * 官方前端的静态资源绑定。仅当 wrangler.toml 里配置了 `[assets]` 时存在，
   * 此时静态文件与 SPA 回落由平台的资源层直接处理，Worker 只在兜底路径上用它。
   */
  ASSETS?: Fetcher;
  /**
   * 强一致会话失效模式（`1` / `true`）：
   * 认证路径跳过 coloCache（2 秒）直读 Postgres `key_values`，
   * 把 Cloudflare 跨 colo 的注销/改密/撤销分享窗口从 2 秒压到真正的 0 秒。
   * 代价是每次请求多一次跨区 DB 往返；默认关闭（2 秒窗口，性能基本不变）。
   * 见 lib/sessionState.ts。
   */
  STRICT_REVOCATION?: string;
}
