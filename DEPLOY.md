# 部署手册

全程走一键部署，手机浏览器就能弄完，本机不用装任何东西。

## 1. 先弄个 Postgres 数据库

这是唯一需要你手动准备的东西。Neon 最省事，其它 PostgreSQL 也能直接用：

| 供应商 | `DATABASE_URL` 用哪串 | 备注 |
|---|---|---|
| Neon | 控制台首页的 Connection string（带不带 `-pooler` 都行） | 走 HTTP 驱动，不需要连接池；新串默认带 `channel_binding=require`，HTTP 驱动忽略它，走 `postgres.js` 时见下 |
| Supabase | Settings → Database → **Shared pooler / Transaction pooler**（6543） | 直连 `db.<ref>.supabase.co` 只有 IPv6，Cloudflare Workers / Vercel 连不上，serverless 一律用 shared pooler（IPv4）；6543 不支持预处理语句（本仓库默认关）；粘贴时带的 `pgbouncer=` / `schema=` / `workaround=` 参数会自动忽略 |
| Supabase（Vercel Marketplace 集成） | 不用改：应用自动读 `POSTGRES_URL` / `POSTGRES_URL_NON_POOLING` | 没有 `DATABASE_URL` 时按这个顺序回落；配了 `DATABASE_URL` 仍以它为准 |
| Xata（Postgres） | 数据库的 Postgres 连接串 | 现在的 Xata 就是标准 Postgres 分支，直接填 |
| Prisma Postgres | **Pooled** 连接串（`pooled.db.prisma.io:5432`） | 直连 `db.prisma.io` 留给迁移；`connection_limit` / `pool_timeout` 等参数会自动忽略；`prisma+postgres://`（Accelerate）不支持，会直接报错提示；用 Hyperdrive 时 Hyperdrive 里填**直连**串 |
| PlanetScale Postgres | 集群的 `postgresql://...`（应用流量用 6432 PgBouncer） | 默认串带 `sslmode=verify-full&sslrootcert=system&sslnegotiation=direct`：Node 原样支持，Cloudflare Workers 不支持 ALPN 会自动去掉 `sslnegotiation`；单条连接别超过 24h（postgres.js 默认 30~60 分钟换连） |
| Railway / Render / 自建 | 你自己的 `postgresql://` | 外网连接建议带 `?sslmode=require`；未写时远程主机默认先尝试 TLS（`prefer`），失败再回落明文 |
| CockroachDB | — | **暂不支持**：迁移 0010 的归档只增不改依赖 PL/pgSQL 触发器与序列，CockroachDB 不兼容 |

Neon 注册用 GitHub 登录，新建项目挑个近的区域，复制 Dashboard 首页那串 `postgresql://...` 就行，免费档够用。其它库大多强制 TLS，把 `sslmode=require` 带上。

**不支持：PlanetScale 的 MySQL 版、Turso（SQLite）、MongoDB Atlas（文档库）。** 现有 schema 和几百条查询全是 PostgreSQL 方言，这三家不是同一个协议/模型，接不了——要用得另做一套数据层。

`DB_PROVIDER` 一般不用填：连接串是 `*.neon.tech` 就走 Neon HTTP，其余自动走标准 PG 协议（`postgres.js`）。只有**主库**是 Neon 自定义域名时才需要写 `DB_PROVIDER=neon`；备库（`DATABASE_URL_2..5`）与分域库（`AUDIT_DB` / `METADATA_DB`）各自按 URL 识别驱动，可以和主库用不同供应商。

Neon HTTP 在网络中断或网关错误时只自动重试普通查询和全部由普通查询组成的批次。写入、混合事务、带锁或无法判断副作用的查询会直接返回错误。回包丢失时，写入可能已经提交，请先核对数据库记录再决定是否重试。批量复制中断后也要核对目标库，避免重复追加同一批数据。

驱动差异已统一处理：Neon HTTP 与 `postgres.js` 共用同一套 SQL；`postgres.js` 默认关掉命名预处理语句（兼容 Supabase 6543 / PgBouncer / Prisma Pooled，只有 Hyperdrive 连接会自动打开）、JSON/JSONB 参数只序列化一次、`undefined` 参数归一为 `NULL`，TLS 默认 `prefer`、连接串里的 `sslmode=no-verify/verify-ca` 归一为 `require`，并自动剥掉 ORM 专用参数（`schema` / `pgbouncer` / `connection_limit` / `workaround` 等）。Cloudflare Workers 的 socket 没有 ALPN、读不了证书文件、也拿不到对端证书做 SCRAM channel binding，所以 `sslnegotiation=direct`、`sslcert`/`sslkey`/`sslrootcert=<文件>` 会被自动去掉，`channel_binding=require` 降级成 `prefer`（TLS 仍由 `sslmode` 强制）。全量同步的 `COPY` 在 Neon 上走内联文本、在 `postgres.js` 上走流式接口（两种驱动都能用）。迁移/种子/轮换密钥脚本（`db:migrate` / `db:seed` / `db:rotate-key`）与运行时共用同一套连接串归一化；`db:migrate` 会读写 `schema_migrations` 账本跳过已应用的迁移，postgres 路径结束时会主动关闭连接。

非 Neon 的库建议在 Cloudflare 控制台建一个 **Hyperdrive**，把绑定加到 `wrangler.toml`（见文件里的注释）。不配也能跑，但 Cloudflare Workers 每个请求都要新建 1 条连接（EdgeOne / Vercel 的 Node 函数会跨请求复用一个小连接池），新连接要重做 TCP+TLS+认证，冷启动会慢一些。

**Hyperdrive 必须关掉查询缓存**：Hyperdrive 的查询缓存默认开启（`max_age` 60 秒 + `stale_while_revalidate` 15 秒），而且**写库后不会失效**。本应用大量读路径要求读己之写（登录态、权限、容量、订单状态），开着会让改密码/封禁/改容量最长 75 秒后才生效。创建时加 `--caching-disabled`，已建的用 `npx wrangler hyperdrive update <ID> --caching-disabled` 关掉；连接池与预处理语句缓存（本仓库走 Hyperdrive 时会打开 `prepare`）不受影响。Hyperdrive 是事务级池化，只支持事务级 advisory lock（`pg_advisory_xact_lock`），本仓库正好只用这一种。

## 2. 一键部署

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/LegspCpd/Cloudreve-Worker)

点按钮，登 Cloudflare，授权完进部署页，把 `DATABASE_URL` 填成第 1 步那串，其他留空，点 Deploy。构建通常一两分钟。

部署脚本在背后帮你干了这些，不用管：

- 建 Cloudflare 的 KV namespace（放缓存和会话）和 R2 bucket（默认存储桶）
- 把真实资源 ID 填回 `wrangler.toml`
- 把 `DATABASE_URL` 写成 Worker 的运行时 Secret
- 备好官方前端（仓库 Release 里有预构建包就直接用，秒级；没有才拉官方源码现构建），跟 Worker 一起发

建表也在里面了——迁移脚本打包进了 Worker，第一次打开站点时自动执行，不用跑任何迁移命令。

## 3. 不想用按钮：面板手动接仓库

Workers & Pages → Create → 选你 fork 的仓库，只填两格：

| 框 | 命令 |
|---|---|
| 构建命令 | `npm install` |
| 部署命令 | `npm run deploy` |

输出目录留空。然后在项目**设置 → 环境变量**里加 `DATABASE_URL`，保存后重新部署。

> 构建命令那格**别填 `npm run build`**。它是给 CI 做 dry-run 检查用的，放构建阶段会白打一遍包、多拉一遍前端，构建时间成倍涨（一两分钟变八九分钟）。

`npm run deploy` 对已经存在的同名 KV / R2 是直接复用，不存在才新建，重跑几次不会多出一堆垃圾资源。

## 4. 第一次打开

打开 Worker 地址（`https://cloudreve-worker.<你的子域>.workers.dev`），注册第一个账号。**第一个注册的用户自动是管理员**，登进去就能进管理后台。

要是管理员权限丢了找不回来，在环境变量里同时配 `ADMIN_EMAIL` 和 `ADMIN_PASSWORD`，Worker 会保证这个邮箱存在、密码一致、在管理员组里。用完建议把这两个变量删掉。

## 5. 环境变量

配置位置：Cloudflare → 你的 Worker → 设置 → 变量和机密。

| 变量 | 必填 | 说明 |
|---|---|---|
| `DATABASE_URL` | 是 | Neon 连接串，主库，唯一可写的那个 |
| `SITE_URL` | 建议 | 站点对外地址，比如 `https://pan.example.com`。分享短链、下载直链、OAuth 回调都要靠它拼绝对地址；不设就回落到后台的 siteURL，两者都没配时用**本次请求的域名**兜底（能用，但多域名部署下拼出来的地址随访问域名变，所以还是显式配一个更稳） |
| `JWT_SECRET` | 否 | 令牌签名密钥，32 位以上随机串。不设会自动生成一个入库 |
| `ADMIN_EMAIL` | 否 | 兜底管理员邮箱，得和 `ADMIN_PASSWORD` 一起配 |
| `ADMIN_PASSWORD` | 否 | 兜底管理员密码，建议存成 Secret |
| `FRONTEND_URL` | 否 | 前端单独部署到别处时才填，填了反代优先于内置资源 |
| `CORS_ALLOW_ORIGINS` | 否 | 允许跨域的源，逗号分隔，比如 `https://a.com,https://b.com`。前后端同源不用配 |
| `R2_PUBLIC_BASE` | 否 | R2 的公共域名，配了生成的直链不带签名 |
| `OPEN_VIP` | 否 | Frontend bundle variant: `1` = extended build, unset / other = stock build. Must be a build-time variable (Workers Builds env var / repo Actions secrets or vars). |
| `KV_COUNT` | 否 | 建几个 KV namespace，1–5，默认 1。⚠️ 见下面那条 |
| `DATABASE_URL_2` … `_5` | 否 | 备库，需自行维护数据同步。最后一个只做冷备，其他槽位可供 `DB_FAILOVER` 切换 |
| `AUDIT_DB` / `METADATA_DB` | 否 | 可选：把审计日志 / 文件元数据单独写一个库（拆列表热路径）。不占备库槽位，普通部署不用配 |
| `DB_FAILOVER` | 否 | 填 `1` 打开主库故障切换，降级窗口内读写切到第一个备库 |
| `DB_SYNC_SKIP` | 否 | 全量同步时要跳过的表，逗号分隔。一般不用配 |
| `ENCRYPTION_MASTER_KEY` | 否 | 文件密钥信封的独立主密钥。不配时用站点 `secret_key` 派生；配了就不要随意更换（`ENCRYPTION_MASTER_KEY_PREVIOUS` 用于过渡） |
| `BACKUP_ENCRYPTION_KEY` | **备份必填** | 备份快照独立加密密钥，不配就不生成备份（拒绝把 settings 里的密钥/密码明文写进 R2） |
| `REMOTE_DOWNLOAD_ALLOW_SLAVE_DOMAIN` | 否 | 未设 | 设 `1` 才允许把**域名** URL 的离线下载分派给从节点。默认只分派 IP 字面量（域名可能在节点侧解析到内网，Worker 侧拦不住）。开启前确认节点自身出网隔离到位 |
| `CRON_SECRET` | **建议必配** | `/api/v4/site/cron/tick` 的共享密钥。**不配时该端点直接 403，定时清理 / 备份 / 节点同步全部停摆**。配好后在 EdgeOne 定时器的 URL 上带 `?token=<secret>`（定时器配不了请求头），或在外部调度器用 `X-Cron-Secret` 头。Cloudflare 的定时触发走内部通道，不经过这个端点，不受影响 |
| `TRUSTED_IP_HEADER` | 否 | 未设 | 自建反代注入真实客户端 IP 的头名，比如 `X-Real-IP`。**只在 Worker 前面确实有你自己控制的反代时配** —— 这个头客户端能伪造，配错等于允许换 IP 绕过登录限速 |
| `ALLOW_INSECURE_OIDC` | 否 | 未设 | 设 `1` 才承认后台的 `oidc_allow_unsigned_id_token`。双闸门是故意的：那个开关等于「谁都能声称自己是任意 sub」，不能让人用被盗的管理员会话在线打开。未验签身份即使开着也**不能**登录已有绑定、不能建号 |
| `KV_PURGE_AFTER_DEPLOY` | 否 | `scripts/deploy.mjs` 默认在**部署成功后**清缓存；设 `0` 则完全跳过。绝不在部署前清（部署失败会留下空缓存 + 旧代码） |

`KV_COUNT` 那个坑再说一遍：填在「设置 → 变量和机密」是运行时变量，而绑定数量构建时就得定下来，构建读不到它，结果静默变回 1，站点还不报错。正确位置是 Workers Builds 的环境变量，或者仓库根目录放个 `KV_COUNT` 文件。

邮件、存储策略、全文检索、用户组权限、WebDAV 账号这些都不在环境变量里，全在管理后台配。

## 6. 后台里要配的

### 存储策略（不配传不了文件）

管理后台 → 存储策略 → 添加。

| 类型 | 填什么 |
|---|---|
| **R2** | 类型选 **`s3`**（R2 走 S3 协议），填桶名、Endpoint（`https://<accountid>.r2.cloudflarestorage.com`）、AccessKey / SecretKey，区域填 `auto` |
| AWS S3 / MinIO | 类型 `s3`，填桶名、Endpoint、AK/SK、区域 |
| 阿里云 OSS | 类型 `oss`，Endpoint `https://oss-cn-hangzhou.aliyuncs.com`，区域也填 `oss-cn-hangzhou`，桶名不要带域名 |
| 腾讯云 COS | 类型 `cos`，Endpoint `https://cos.ap-guangzhou.myqcloud.com`，区域 `ap-guangzhou` |
| 华为云 OBS | 类型 `obs`，Endpoint `https://obs.cn-north-4.myhuaweicloud.com`，**区域必填**，不填会按 `us-east-1` 签名然后全部 403 |
| 金山 KS3 | 类型 `ks3`，Endpoint `https://ks3-cn-beijing.ksyuncs.com`（按地区换 `cn-shanghai` / `cn-guangzhou` 等），区域填 `BEIJING` 这种大写英文名。2022-07-08 之后建的桶只能用三级域名（`<桶名>.ks3-cn-beijing.ksyuncs.com`）访问，别再勾 path style |
| 七牛 Kodo | 类型 `qiniu`，Endpoint 必须是 **S3 兼容端点** `https://s3.cn-east-1.qiniucs.com`，不是 `upload.qiniup.com`；桶名填**「S3 空间名」**（空间名全局唯一时跟显示名一样，否则七牛另分配一个，填错 404，空间概览里能查到） |
| OneDrive / SharePoint | 类型 `onedrive`，还得在策略页点授权跳微软登录。授权过期了要重新授权 |
| 又拍云 | 类型 `upyun`，填空间名、操作员、密码、加速域名 |
| 本机磁盘 | 类型 `local` 或 `remote`，**必须绑一个从节点**，见下面「节点存储」 |
| 负载均衡 | 类型 `load_balance`，在几个策略之间按权重分流 |

加完别忘了去**用户组 → 编辑**把这个策略绑给用户组。组没绑策略，上传会报 `No policy selected`。

各后端能力不一样，别默认「都能直传」：

| 后端 | 浏览器直传 | 分片 | 下载 | 列举导入 | 备注 |
|---|---|---|---|---|---|
| S3 / R2 / OSS / COS / OBS / KS3 / 七牛 | 是 | 是 | 预签名直出 | 支持 | 桶要配 CORS，否则浏览器直传被拦；也可以开中转（`relay`）绕开 |
| OneDrive | 是 | 是 | 预签名直出 | 支持 | 收尾回调走 POST，其余走 GET |
| 又拍云 | 否 | 否 | Worker 中转 | **不支持** | 自有 REST 协议、没有 S3 兼容层，上传下载都过 Worker；单文件受 Workers 请求体上限约束，无断点续传 |
| 节点存储（`local` / `remote`） | 否 | 否 | Worker 转发节点 | **不支持** | 从节点离线就整片不可用 |

七牛走的是七牛的 S3 兼容层，只覆盖 S3 的一个子集（官方《兼容 API》有明细）。对象读写、分块上传、预签名都在支持范围内；签名不认的那些 `x-amz-*` 扩展（存储类型、服务端加密、tagging）在策略里配了也没效果。

### 节点存储（把文件放到自己机器的磁盘上）

Cloudflare 的 Worker 没有硬盘，所以「本地存储」只能由一台有磁盘的机器提供。那台机器叫**从节点**，Worker 当主站，把读写按签名 RPC 发过去。

两种从节点都行：

- **官方 Cloudreve 从机**：`conf.ini` 里 `[System] Mode = slave`、`[Slave] Secret = <密钥>`，正常启动即可。
- **仓库自带的 agent**：`agent/cloudreve-node-agent.mjs`，单文件零依赖，适合不想再装一套 Cloudreve 的场景。

协议是同一套（`/api/v4/slave/*` + HMAC 签名），所以两种可以混用。

#### 1. 在机器上跑起来

```bash
# 官方从机
./cloudreve -c conf.ini

# 或者自带的 agent
node agent/cloudreve-node-agent.mjs --root /data/cloudreve --port 8666 --secret <密钥>
```

| agent 参数 | 环境变量 | 默认 | 说明 |
|---|---|---|---|
| `--root` | `NODE_ROOT` | `./data` | 文件落盘的根目录 |
| `--port` | `NODE_PORT` | `8666` | 监听端口 |
| `--secret` | `NODE_SECRET` | 必填 | 主→从签名密钥，跟后台填的一致 |
| `--host` | `NODE_HOST` | `0.0.0.0` | 监听地址 |

反代（nginx / Caddy）三件事别忘：走 HTTPS、放开 `PUT` / `DELETE`、`client_max_body_size` 改成 `0` 或者不小于分片大小（默认 25MB，nginx 默认 1MB 会让分片 413）。

#### 2. 后台加节点

管理后台 → 节点 → 新建。类型选 `slave`。

| 字段 | 填什么 |
|---|---|
| 名称 | 随便，自己认得出就行 |
| 地址 | `https://node.example.com`（不带 `/api/v4/slave`，代码自己拼） |
| 密钥 | 跟从机的 `--secret` / `[Slave] Secret` 完全一致 |
| 权重 | 只有任务分派用，存储策略用不到，填 1 |

保存后点**测试**。它会给从机发一次签名 ping，通了才说明密钥对得上。

**节点密钥要当管理员口令对待。** 拿到它就能在允许范围内替用户收发文件，所以：

- **分派任务前配置 `settings.allowed_users`**。在节点的 `settings` 对象中加入 `"allowed_users": [7, 8]`，把示例值换成获准使用节点的用户数字 ID。`capabilities` 保留原有的 Base64 能力位。分派任务和处理回调都会核对用户范围，未配置时默认拒绝。只有明确允许节点代表全站用户时才使用 `["*"]`。旧版 JSON 格式的 `capabilities.allowed_users` 仍可用于回调，显式设置的新字段优先。
- 轮换：从机换 `--secret` → 后台节点页把密钥改成新的 → 点测试。旧密钥立刻失效，不需要重启 Worker。
- 别把 `--secret` 写进 systemd 单元文件明文（用 `EnvironmentFile` + `chmod 600`），也别让它出现在 shell history 里。
- 审计页搜 `slave_upload_*` / `slave_scope_denied`，异常时段有记录就说明密钥可能外泄了。

**旧节点升级前的迁移步骤**

如果 `capabilities` 里存的是 `{"allowed_users":[7,8]}` 这类 JSON，旧任务的回调仍可按其中的名单鉴权，但调度器无法从 JSON 读取能力位，会跳过该节点。只复制用户列表或只通过 ping 测试都不足以恢复分派。

1. 暂停提交新任务，等在途任务完成。用有写权限的管理员账号通过 `GET /api/v4/admin/node/:id` 读取并安全备份原节点配置。不要记录或分享返回的密钥。
2. 把原有名单放进 `settings.allowed_users`，保留其他设置。若这个字段已存在，以它为准，包括表示拒绝所有用户的空数组。不要自动扩大范围。
3. 将 `capabilities` 改为节点实际支持且获准执行的 Base64 能力位。创建压缩包、解压、离线下载、转码分别占第 1、2、3、4 位（从 0 起算）。例如仅启用离线下载是 `CA==`，离线下载加转码是 `GA==`。不要把旧 JSON 直接转成 Base64。
4. 通过 `PUT /api/v4/admin/node/:id` 一次写回完整的 `node` 对象，包括原 ID、名称、地址、密钥、状态、权重、类型和上面两项修改。此接口会替换设置，不能只发两个字段。
5. 重新读取并核对配置。恢复分派前，用名单内用户提交一个小任务，确认由目标节点接收且回调成功。若仍跳过，核对节点状态、用户组的 `allowed_nodes` 和目标存储策略。迁移失败时暂停分派并还原备份，旧 JSON 本身仍只支持回调鉴权。

#### 3. 建策略、绑组

存储策略 → 添加 → 类型选 **`remote`** → 「节点」下拉里选刚才那台 → 保存 → 用户组里绑上。

> `local` 类型也能用（服务端是同一个驱动），但前端的 `local` 向导里没有节点选择框，所以实际请用 `remote`。

#### 4. 跑通了看什么

- 上传一个文件，去从机的 `--root` 目录下应该能看到 `uploads/<uid>/...`
- 下载：返回的是**节点的签名直链**，浏览器直接从节点拉，不走 Worker
- 排错：从机日志会直接打原因 —— `invalid sign` 是密钥不一致，`signature expired` 是两边时间差超过 60 秒，`40001` 之外的多半是反代改了路径或拦了方法

#### 5. 分享链接的社交预览

把分享链接贴到微信 / Telegram / Discord 时，对方看到的卡片有标题、大小、分享者和缩略图 —— 这是给社交媒体爬虫单独渲染的 OG 页面（对应上游 PR #3234），普通浏览器照原样进 SPA。

不需要配置。分享带密码、已过期或不存在时，卡片描述统一显示「Invalid Link」，不泄露具体原因。预览**不增加浏览量**，也不写审计。

#### 6. 让节点接任务（可选）

管理后台 → 节点 → 编辑 → 能力位，勾上「远程下载」。之后用户的离线下载会分派到这台机器上跑：

| | 请求内执行 | 分派到节点 |
|---|---|---|
| 单文件大小 | 上限 200MB | 无上限 |
| Worker CPU | 占满本次请求的预算 | 几乎不占 |
| 完成延迟 | 请求返回即完成 | 最多一分钟（cron 同步状态） |

要点：

- 分派信息写在任务的私有状态里，cron 每分钟拉一次从节点的任务状态写回任务表；前端本来就在轮询任务列表，所以感知延迟最多一分钟。
- 产物是**节点回头调主站**的 `/api/v4/slave/statelessUpload/*` 落库的（文件行、实体、容量记账都在主站做），所以网盘里能正常看到、也能正常下载。
- **先升级配套的 `agent/cloudreve-node-agent.mjs`，再启用打包和解压。** 旧版 agent 无法处理空目录、直传凭据和用户组的解压大小限制。升级后可用含空目录、空文件和普通文件的小 ZIP 核对打包、解压以及目标存储桶中的内容。
- 自带 agent 支持 UTF-8 文件名的常规 ZIP（store、deflate 和传统 ZipCrypto 密码）。其他格式、指定其他编码或启用站点加密的文件走主站处理。打包仍在分派前检查预估大小，解压同时受节点上限和用户组配置的展开大小限制。官方 Cloudreve 从机使用不同的任务参数，暂不兼容这里的打包、解压、离线下载和转码任务。
- 一台节点都没有时，一切照旧走请求内执行，行为与之前完全一致。

### 邮件

两种方式任选其一：

1. **Resend（推荐）**：在平台环境变量里添 `RESEND_API_KEY` 和 `RESEND_FROM`（发件地址，需已在 Resend 验证域名；也可复用后台的发件人地址）。走 HTTPS API，不需要 SMTP 端口，Vercel / EdgeOne / Workers 都能用；配了就优先于 SMTP，后台「测试发信」也直接走它。
2. **SMTP**：管理后台 → 设置 → 邮件，填 SMTP 主机、端口、用户名、密码、加密方式、发件人。

开了「注册需邮件激活」之后，新用户必须收邮件激活才能登——发信没配好会导致所有人都注册不了，想清楚了再开。

### 站点地址

管理后台 → 设置 → 站点，把 siteURL 填成你的站点地址，跟 `SITE_URL` 保持一致。要填多个就用英文逗号分隔，**每一段都得带 `https://`**，只写 `pan.example.com` 会报 `Invalid siteURL`。

### 开 WebDAV

用户组 → 编辑 → 勾上 WebDAV 权限；然后用户在「连接与挂载」里创建 WebDAV 账号，拿到的是专用密码，**不是登录密码**。

地址填 `https://你的域名/dav`（带不带结尾斜杠都行）。Windows 映射网络驱动器、
MT管理器、Alist / OpenList、rclone、Cyberduck 都验证过，账号密码就是上面那个专用密码。

**单文件上传上限 100 MB**（Cloudflare 套餐层限制，不是代码限制）：Free / Pro 是
100 MB，Business 200 MB，Enterprise 可以在 zone 的 Network → Maximum Upload Size
自助调到 5 GB。超过的话请求在到达 Worker 之前就被 CF 挡回 413，代码里无法拦截或
提示。大文件请用网页端上传（走存储的直传/分片，不经过 Worker），或者把策略绑到
从节点后用网页端写入节点磁盘。

挂载失败先看这三条：

| 现象 | 原因 |
|---|---|
| 提示「找不到网络路径」/ 直接连不上 | 地址少了 `/dav`，或者用了 `http://`（Windows 只对 HTTPS 自动发 Basic 凭据） |
| 能进目录但文件打不开 | 看响应里 `X-Correlation-ID` 对应日志；中文名问题已修（href 双重编码） |
| 上传大文件报 413 | 上面那条 100 MB 限制 |

### 开文件加密

存储策略 → 编辑 → 文件加密 → 打开开关。之后往这个策略上传的新文件会在浏览器里加密再上传，存储后端只看到密文；下载时 Worker 自动解密，用户无感。已有文件保持原样，重新上传或在线编辑一次才会转成密文。

几个要注意的：

| 情况 | 行为 |
|---|---|
| 中转（relay）策略 | 不加密。前端对 relay 本来就不加密，硬标会让下载时把明文当密文解成乱码 |
| 缩略图 | 加密文件不生成缩略图（存储里的密文没法解码） |
| 直链 | 强制走本站代理，不会给出存储直链（直链拿到的是密文） |
| WOPI / OnlyOffice | 打开时解密后交给 OnlyOffice，保存时重新加密，可以正常编辑 |
| 加密的压缩包 | 浏览目录、在线解压上限 32MB（要先整段解密到内存，Worker 是 128MB） |
| 界面标识 | 文件列表不显示锁标，前端没有消费 `encrypted_with` 的地方 |
| 密钥 | 存在数据库里，与存储后端分开。存储方读不到明文，但 Worker 自己能解密 |
| 关闭加密 | 只影响之后的上传；已经加密的文件不会自动解密 |

网页端上传由浏览器加密，WebDAV 上传由服务端加密，两条都会落成密文。服务端自己生成的写入——压缩到网盘、离线下载落盘、从节点存储——目前不加密。

**两种格式，说清楚各自覆盖谁：**

| 格式 | 谁在用 | 有完整性校验吗 |
|---|---|---|
| `aes-256-ctr`（v1） | **浏览器上传**（官方前端在客户端加密）、所有存量文件 | **没有**。密文被改，解密端无法察觉 |
| `aes-256-gcm-chunked`（v2） | 服务端自己产生的加密写入（压缩到网盘、离线下载落盘、从节点转存、**WebDAV PUT / 在线编辑保存的覆盖写**） | 有。每 64KiB 一块 AES-GCM，块序号 + 文件 ID 进 AAD，Range 只解密覆盖块，篡改立即报错 |

也就是说：**普通文件上传目前拿到的仍是 v1（CTR），没有 AEAD 保护**。要改这一点必须端到端改造官方前端的客户端加密（上传侧生成 v2 帧、下载侧按帧解密），不是服务端单方面能开的开关。`encryption_aead_v2` 只控制服务端生成的那部分写入，别把它当成「上传已全程 AEAD」。

### 视频封面和媒体信息

文件上传完，后端读它的头和尾，把时长、分辨率、ID3 标签、EXIF 写进 `metadata`；文件信息面板、音频内嵌封面都靠这份数据。纯 JS 解析，不用装 ffmpeg。

| 事 | 怎么做 |
|---|---|
| 视频封面 | 播放时页面自己截一帧传回来，存成 `thumb:cover`，之后列表直接显示。跨域直链播放、且桶没配 CORS 的视频拿不到（canvas 被污染），走中转或节点存储的没问题 |
| 老文件没有元数据 | `POST /api/v4/admin/media/backfill`，一次 200 个，返回里的 `remaining` 是还剩多少，调到 0 就补完。默认只扫「从没抽过」的文件 |
| 后开的开关 | 比如先开 `media_meta_music`、过几天才开 `media_meta_exif`，那批文件早就有 metadata 行了，默认补扫轮不到。请求体带 `{"force": true}` 从头重扫，已有的行覆盖写 |
| 关掉 | 后台设置 `thumb_video_cover_enabled=0` 不再注入截图脚本；`media_meta_ffprobe` / `media_meta_music` / `media_meta_exif` 控制上传时的解析 |

### 分享与权限

| 事 | 怎么做 |
|---|---|
| 可写分享 | 分享设置里勾「允许访客上传与编辑」。访客能看到上传 / 新建文件夹 / 重命名 / 删除，写入以**你的身份**落盘、占**你的**容量 |
| 匿名可写分享 | 默认关闭（fail-closed）：要允许匿名访客写，必须在用户组设置里显式打开 `esclate_anonymity`；未设置 / `false` 时只能给登录用户授予写权限，已存在的可写分享不受影响 |
| 可写分享的限制 | 只能操作分享目录以内；同一次上传的分片跟属主配额算 |
| 分享白名单 | 只有 API，官方前端没有这个界面。见下 |
| 2FA 二次验证 | `reauth_2fa=1` 后改密码、删账号要带 TOTP。**官方前端那两个表单没有验证码输入框**，开了会直接失败，除非你自己打了前端补丁 |

白名单的用法 —— 建分享或改分享时传 `acl`：

```bash
# 只给 3、7 号用户和 2 号用户组看
curl -X PUT https://pan.example.com/api/v4/share \
  -H "Authorization: Bearer <token>" -H 'Content-Type: application/json' \
  -d '{"uri":"cloudreve://my/docs","acl":{"users":[3,7],"groups":[2]}}'

# 清空白名单（变回谁拿到链接都能看）
curl -X POST https://pan.example.com/api/v4/share/<shareId> \
  -H "Authorization: Bearer <token>" -H 'Content-Type: application/json' \
  -d '{"uri":"cloudreve://my/docs","acl":{}}'
```

名单外的人打开分享链接一律看到「链接已过期」，看不到分享是否存在、有没有密码。属主自己不受名单限制。

## 7. 多 KV

单 KV 并发一高会撞写入限速。`KV_COUNT` 设成 2 到 5 之后按角色分开：

| 绑定 | 管什么 |
|---|---|
| `KV_1` | 站点设置缓存 |
| `KV_2` | 会话、验证码、2FA |
| `KV_3` | 上传会话、打包、WebDAV 锁 |
| `KV_4` | 外部凭据缓存 |
| `KV_5` | 自举标记 |

`KV` 还是兜底，没配 `KV_n` 的时候所有角色都回落给它，所以 count=1 时留这一个就行。超过 5 会直接拒绝构建。

缓存怎么维护：构建期跑 `npm run kv:purge` 清空重填，运行时靠每小时的 Cron 覆盖写刷新。

## 8. 多数据库容灾

在别的库（或 Neon 另建项目）准备好连接串，按顺序填进 `DATABASE_URL_2` 到 `_5`。**本版本不内置构建期主备全量同步**（原 `db-sync.mjs` 已移除）：备库的数据需要用 pg_dump / 逻辑复制等工具自行维护；日常配置与账号备份走 Worker 每日快照（`BACKUP_ENCRYPTION_KEY` → R2，见第 10 节）。

如果自行调用 `src/db/replicate.ts` 的同步函数，请先核对源库、目标库和备份。同步会覆盖所选表，清理和后续各批复制分开提交，中断时目标库可能只包含部分数据。未选中的子表有记录且通过外键引用所选表时，同步会中止，避免级联清除未选中的记录。配置的跳过表和分域表在两条同步路径上都受保护。

切换规则：主库出现**可用性错误**（连不上、网关 5xx、连接被池化器回收等）且 `DB_FAILOVER=1` 时，进入 30 秒降级窗口，读写切到**第一个备库**（`DATABASE_URL_2`）；窗口结束后再试主库，成功即恢复。**最后一个备库只做冷备不接流量**——比如配了 `_2`、`_3`、`_4`、`_5`：能切的是 `_2`、`_3`、`_4`，`_5` 纯备份；只配了一个 `_2` 时它属于「最后一个」，不会被切换。

冷备不是双活——切换期间写进备库的数据不会自动回灌主库，主库恢复后需要人工核对。主库与备库可以是不同供应商（各自按连接串选驱动）。

分域库是另外两个环境变量，不占备库槽位：`AUDIT_DB`（`audit_logs`）、`METADATA_DB`（`metadata`）。配了就会自动建表并搬迁存量，域库查询失败时 30 秒内回退主库。

首次分域前请备份两库，尽量在写入较少时操作。迁移按批核对目标记录并校准序列，最后在主库短暂阻塞该表写入，核对所有批次的记录版本。复制期间主库有变化会取消清理，保留主库记录供重试。两库之间没有分布式事务，失败时目标库可能已有部分副本。如果相同主键或元数据键对应的内容不同，先核对两侧记录和备份，解决冲突后再重试。

## 9. 定时任务

`wrangler.toml` 里已经配了 `crons = ["0 * * * *"]`，每小时整点跑一次，干两件事：刷新缓存、清理回收站到期的文件。不用额外配。

想手动触发一次：Cloudflare → Worker → 触发器 → Cron。

## 10. EdgeOne 部署

CI 会把同一份产物发到两个站，各发一次。GitHub → Settings → Secrets and variables → Actions 里加：

| Secret | 对应 | 站点 |
|---|---|---|
| `EO_ID` / `EO_KEY` | 腾讯云 SecretId / SecretKey | 国内站 edgeone.cloud.tencent.com |
| `EO_GOL_ID` / `EO_GOL_KEY` | 腾讯云 SecretId / SecretKey | 国际站 pages.edgeone.ai |

只配一组就只发那个站。SecretId 以 `AKID` 开头，SecretKey 是 32 位随机串；填反了 CI 会直接报错（两边填成同一个值会被拦下）。

Variables（不是 Secret）里可选：

| 变量 | 作用 |
|---|---|
| `EO_ZONE_ID` / `EO_GOL_ZONE_ID` | Makers 工作空间 ID。不填就用 `DescribeZones` 自动查 |
| `EDGEONE_PROJECT` | 项目名，默认 `cloudreve-worker-edgeone` |
| `EDGEONE_ENV` | 环境 slug，默认 `Production` |
| `DEPLOY_HEALTHCHECK_URL` | Cloudflare 部署后的只读探测地址，填自己站点的公网地址（仓库里不写生产域名）；不填则跳过探测。探测失败会自动 `wrangler rollback` 到上一个版本 |
| `EO_HEALTHCHECK_URL` / `EO_CN_HEALTHCHECK_URL` / `EO_GOL_HEALTHCHECK_URL` | EdgeOne 部署后的探测地址：国内站优先 `EO_CN_HEALTHCHECK_URL`、国际站优先 `EO_GOL_HEALTHCHECK_URL`，都没有则用 `EO_HEALTHCHECK_URL`；**三个只配一个也能用**（会套到实际部署的站点上）。不填则跳过探测。探测失败会自动 `revert` 到上一个生产部署 |
| `DEPLOY_HEALTHCHECK_HEADERS` / `EO_HEALTHCHECK_HEADERS` | 可选，探测请求附带的额外请求头，JSON 对象或每行 `Name: value`。不配就不带；配了探测会先带这些头、失败再自动退回不带，站点要不要请求头都能过 |

以上健康检查相关的名字 **Secret 和 Variable 都可以**（CI 读取时 `secrets.X || vars.X`，两处填一处即可）。

EdgeOne 项目必须是「直接上传」类型。绑着 Git 集成的项目，push 会在平台上再构建一次，可能把这次上传的内容覆盖回旧版。

## 11. Vercel 部署

CI 用 Vercel Build Output API v3 组装预构建目录（`vercel-publish/`），再由固定版本 CLI 执行 `vercel deploy --prebuilt --prod`。先在 Vercel 建一个空项目（项目名默认 `cloudreve-worker`，或把项目 ID 填进 `VERCEL_PROJECT_ID`），**不要连 Git 集成**：Vercel 侧不需要也不允许再跑构建，连了 Git 会被平台构建覆盖 CI 上传的产物。

函数跑在 Vercel Node.js Runtime（`nodejs22.x`），支持完整 TCP socket：数据库既可以填普通 `postgresql://user:pass@host:5432/db`（走 postgres.js），也可以填 Neon 连接串（自动走 Neon HTTP），由 `DATABASE_URL` 自动选择，不需要额外设置 `DB_PROVIDER`。发信推荐配 `RESEND_API_KEY` 走 Resend HTTPS（见「邮件」），后台 SMTP 直连也可用。

业务环境变量**直接在 Vercel 项目 → Settings → Environment Variables 配标准名即可**，跟 Cloudflare 面板一样：`DATABASE_URL`、`DATABASE_URL_2`…`_5`、`DB_FAILOVER`、`DB_PROVIDER`、`AUDIT_DB`、`METADATA_DB`、`JWT_SECRET`、`SITE_URL`、`RESEND_API_KEY`、`RESEND_FROM`、`OPEN_VIP`，不需要加 `VERCEL_` 前缀；普通 `postgresql://` 与 Neon 连接串都支持，按 URL 自动选驱动。从 Vercel Marketplace 装的 Supabase 集成只注入 `POSTGRES_URL` / `POSTGRES_URL_NON_POOLING`，没有 `DATABASE_URL` 时应用会自动用它（`POSTGRES_PRISMA_URL` 等其余变量忽略）。GitHub 侧只放部署凭据（下面第一组）；如果希望在 GitHub 里统一管理，也可以另配带 `VERCEL_` 前缀的 Secrets/Variables 便于区分平台，CI 会自动映射成上述标准名写入 Vercel（含 `VERCEL_DB_PROVIDER` / `VERCEL_AUDIT_DB` / `VERCEL_METADATA_DB`），不会影响平台已有变量。

Vercel Node 函数跨请求复用 `postgres.js` 连接池（不再每次请求重新 TCP+TLS+认证），数据库连接池上限建议按 Vercel 并发实例数预留；高并发建议用 Neon / Supabase Transaction pooler 一类带服务端池化的连接串。

**缓存与 KV 在 Vercel 上的落点**（Vercel 没有 Workers 的 KV 绑定和 `caches.default`）：

- 热点缓存层（站点设置 / 默认策略 / 用户行 / 存储策略 / 鉴权纪元 / WebDAV 锁列表）走 **Vercel Runtime Cache**：`api/vercel.ts` 注册 `@vercel/functions` 的 `getCache()`，`src/lib/coloCache.ts` 在没有 `caches.default` 时改走它。区域级、跨函数实例共享、TTL + tag 失效（删除时 `delete` + `expireTag` 全局传播），内置无需额外服务；Hobby 每月含 100 万读 / 20 万写，超额只暂停不扣费，失败自动回落 KV / 数据库。
- KV 角色（session 一次性状态 / upload 上传会话与 WebDAV 锁 / cred 凭据缓存 / flag 自举标记 / site 设置副本）没有绑定时由 `kvRouter` 回落到 Postgres 的 `key_values` 表（迁移 0018，与 EdgeOne 同一套兜底），因为 Runtime Cache 是临时缓存（会 LRU 淘汰、单条 2 MB 上限），不能存会话 / 上传这类不能丢的状态。后续若想全量迁到外部 KV，可在 Vercel Marketplace 装 Upstash Redis（原 Vercel KV），无需改数据库。

GitHub → Settings → Secrets and variables → Actions 里配置：

| 名称 | 位置 | 作用 |
|---|---|---|
| `VERCEL_TOKEN` | Secret（必填） | Vercel Access Token，在 vercel.com/account/tokens 创建；不填则跳过 Vercel 部署 |
| `VERCEL_PROJECT_ID` | Secret 或 Variable | 项目 ID（`prj_` 开头），可不填：不填时按 `VERCEL_PROJECT_NAME` 查找 |
| `VERCEL_PROJECT_NAME` | Variable | 项目名，默认 `cloudreve-worker`（Vercel 只允许小写，填 `Cloudreve-Worker` 会自动转小写） |
| `VERCEL_TEAM_ID` | Secret 或 Variable | 团队/scope ID，个人账号留空 |
| `VERCEL_HEALTHCHECK_URL` | Secret 或 Variable | 部署后的只读探测地址；不填则跳过探测并告警 |
| `VERCEL_HEALTHCHECK_HEADERS` | Secret 或 Variable | 可选额外请求头（JSON 对象或每行 `Name: value`），自适应降级 |
| `VERCEL_DATABASE_URL` 等 `VERCEL_*` 业务变量 | Secret / Variable（可选） | 仅在想由 Actions 同步业务变量时填；写入 Vercel 时会去掉 `VERCEL_` 前缀，映射为 `DATABASE_URL` 等标准名 |
| `VERCEL_SKIP_ENV_SYNC` | Variable | 设为 `1` 时不同步业务变量，全部以 Vercel 控制台为准 |

同步规则：只有 GitHub 侧填了值的 `VERCEL_*` 业务变量才会写入 Vercel 项目的 production 环境变量，且一律使用不带前缀的标准名；没填的键不动平台已有配置。探测失败时自动 `vercel rollback` 到上一个就绪的生产部署；无上一版本时会报错并写入失败摘要。

## 12. Windows 桌面客户端

官方客户端走的是 Windows Cloud Files API，不是 WebDAV。

- 客户端登录选「用 Cloudreve 登录」，OAuth 授权完挑一个本地空目录当同步根。
- 绑定时报 `Invalid redirect URI`：服务端得放行相对回调 `/callback/desktop`（已修）。
- 打开同步根报**「云操作不成功」**：服务端文件响应缺 `path` 字段导致目录枚举失败（已修）。
- 添加时报 **Failed to start drive**：这是 Windows 本地的问题，跟服务端没关系。先在客户端里把已有网盘移除，删掉或换一个空目录，重启客户端再添加。

## 13. 更新

Workers Builds 会在仓库有新提交时自动重新部署。你是 fork 的话，在 GitHub 上 Sync fork，或者到 Cloudflare 手动 Retry deployment。

## 14. 边缘版的功能边界

这些不是配置问题，是平台限制或还没做。列出来免得当成故障排查。

| 能力 | 现状 |
|---|---|
| 下载限速 | 代理下载**会限速**：组的 `speed_limit` 编进 `:speed` 段，由 `lib/throttle.ts` 按「每片读完睡一片的时间」压平均速率。直链（公共域名 / OneDrive 直链）不经过 Worker，绕不过去也管不到 |
| 磁力 / BT | 不支持。Workers 没有 TCP/UDP socket，BT 协议跑不了；离线下载只认 HTTP(S) 直链 |
| 离线下载体积 | 没配从节点时单请求上限 200MB（`MAX_WORKFLOW_BYTES`），超过报「太大」而不是排队；配了从节点的远程下载走节点执行，不受此限 |
| 解压 | zip / 7z / tar / tar.gz / gz / xz / tar.xz / bz2 / tar.bz2 都能解。7z 与 xz 共用一套 LZMA/LZMA2 解码器，bz2 是自带的 bzip2 解码器；bz2 / xz 必须整包进内存（上限 64 MiB）。ZIP 支持 ZIP64 与传统 ZipCrypto 密码；7z 支持 Delta / BCJ（x86/PPC/ARM/Thumb/SPARC）滤镜链，BCJ2 / PPMd / 7z AES 加密仍明确报错；**rar 不能解压**，只能浏览目录 |
| 媒体信息 | EXIF：JPEG + PNG / WebP / HEIC / AVIF 尺寸与容器内 EXIF；音频标签 mp3 / m4a / aac / alac / flac / ogg / opus（Ogg 容器含尾页时长）；视频探测 mp4 / mov / 3gp / **mkv / webm / avi**（时长 / 分辨率 / 编码）|
| 视频封面 | 靠浏览器在上传时截帧回传，服务端没有 ffprobe |
| 全文检索 | 配了 Tika + Meilisearch 才有正文搜索；没配就按文件名匹配。`GET /api/v4/admin/tool/ftsStatus` 看索引健康（配置是否完整 / 文档数 / 库里可索引文件数 / `empty_index` 告警） |
| 人机验证 | Turnstile / reCAPTCHA / hCaptcha / Cap 是真实调用；`tcaptcha` 与上游一致走内置 SVG（上游也是 `base64Captcha.VerifyCaptcha`，没接腾讯天御） |
| WebDAV 挂载分享 | 支持。账号 URI 填 `cloudreve://<分享hashid>:<密码>@share/`，密码存在 userinfo 里；可写分享能上传/改名/删除，只读分享的写操作回 403 |
| WOPI / 在线编辑 | 会话、PutFile、锁、另存为都有；复杂协作要用真实 OnlyOffice / Collabora 跑一遍才算验收 |

另外三条容易被当成 bug 的行为，先说清楚：

| 行为 | 为什么 |
|---|---|
| 内容接口的 CORS 只给部署自己的源 | `/api/v4/file/content/*` 以前回 `Access-Control-Allow-Origin: *`，等于让任意网站在浏览器里读用户泄漏的签名 URL。现在只反射 `siteURL` 列表与 `FRONTEND_URL` 里的源；`<img>` / `<video>` / 直链嵌入**不需要** CORS 头也能显示，受影响的只有跨域 JS fetch |
| WOPI 的 `?access_token=` 是独立会话令牌，不是登录令牌 | 它是随机的、绑了属主 + 文件 + 动作，TTL 跟随 `viewer_session_timeout` 但**封顶 12 小时**；`DELETE /api/v4/file/viewerSession/:id` 可随时撤销。Office 只接受 query 形式，所以它必然出现在访问日志和浏览器历史里 —— 这也是不该把它配成几天有效期的原因 |
| 对外 OIDC userinfo 的 `email_verified` 不恒为 true | 只有「站点开了邮箱激活 + 账号状态为 active」才返回 true。邮箱激活关掉时注册根本不做验证，OAuth / OIDC 自动建的号与管理后台建的号也从未验证过 |

从节点协议：无状态上传（prepare / complete / failed / create）与 `GET slave/credential/:id`（OneDrive access token，**只发本节点名下的策略**）已实现。文件读写走 `nodeRelay` + `nodeRpc` 的自建 JSON 协议，不是上游 gob 编码的 `initSlaveFileRouter`，两边不能混用。

## 15. 排错

| 现象 | 怎么回事 |
|---|---|
| 打开是「后端已就绪」纯文本页 | 前端没构建成功。看构建日志里 fetch-frontend 那步，重新部署一次 |
| 登录完立刻被登出、刷新令牌失败 | 检查 `DATABASE_URL` 通不通；配了多库的话确认没误开 `DB_FAILOVER` |
| 上传报 `No policy selected` | 用户组没绑存储策略。组未绑时会回落到站点默认策略；如果站点**一条策略都没有**，先去后台建一条（或绑 R2），否则注册能成、上传和头像全挂 |
| 传过头像却显示默认图 / 首字母色块 | 先看响应头 `X-Avatar-Source` 和日志里的 `[avatar]`：`r2` = 内置 R2 出图，`policy:<id>` = 某条策略出图，`moved` = 刚从旧后端搬到当前首选策略，没这个头就是走了默认头像。日志会写明原因（`R2 is no longer bound` = 绑定被摘了，`storage policy N no longer exists` = 策略被删/重建，`object missing` = 对象真没了）。**换过默认存储（例如 R2 → OneDrive）后，旧头像的对象还在老后端上：接口读不到原引用时会用同一个 key 扫 R2 + 其余策略，找到就复制进该用户当前的首选策略并改写 `users.avatar`**（日志 `moved ... to policy://N/...`），所以旧头像会跟着搬到新存储，只会搬一次 |
| 头像搬不动 / 一直 `object missing` | 说明对象已经不在任何可达的后端上：老策略被**就地改成了别的存储**（R2 → OneDrive），旧对象留在原来的桶里，而读它需要的密钥/绑定已经没了。这种只能先恢复老后端（把 R2 绑定加回来、或把旧策略建回去），让它被读到一次，迁移才会发生；对象真被删了就救不回来 |
| 用户点了「使用 Gravatar」但没用 / 头像是默认小人 | 两件事要一起对：① 这个按钮发的是**空 body** 的 PUT（以前会被判成「不是图片」直接 400，现在按上游语义处理：记一个 `gravatar://` 标记，该用户的 `/user/avatar/:id` 直接 302 到 gravatar）；② **邮箱摘要算法**。gravatar 官方与国内镜像（cravatar.com）现在给出的头像地址都是 **sha256**（64 位十六进制），本仓库默认已改成 sha256；如果服务只认 md5，把设置项 `avatar_gravatar_hash` 改成 `md5`。还要求 `/user/avatar` 的邮箱和你在 cravatar 上注册的邮箱**完全一致**（我们按去空白+小写算摘要）。想让所有没传头像的用户都走 gravatar：`avatar_gravatar_enabled=1`，默认关（关着时用内置 SVG 首字母头像） |
| 外链头像（QQ / GitHub）不显示 | 先确认域名在 `avatar_external_hosts`（默认放行 qlogo.cn / qq.com / gtimg.cn / avatars.githubusercontent.com / googleusercontent.com / gravatar.com / cdn.discordapp.com / pbs.twimg.com）。接口现在会 302 到该外链；不在名单里的一律回落到内置默认头像并打一条 `[avatar]` warn |
| 换完头像其它页面还是旧图 | 官方前端部分位置直接请求 `/user/avatar/:id`（不带版本参数）。这类地址现在缓存 60 秒（带 `?v=` / `?key=` 的版本化地址缓存一天） |
| 大文件传不上 | Workers 请求体有上限，大文件得走分片；顺带看下存储策略的分片配置 |
| 报 `Invalid siteURL` | 站点地址每段都要带 `https://` |
| Windows 挂载 WebDAV 说「位置不可用」 | `wrangler.toml` 的 `run_worker_first` 里**必须有 `/dav/*`**，不然静态层对 PROPFIND / PUT 直接回 405 |
| 定时任务没跑 | Cloudflare → Worker → 触发器，看 Cron 在不在，或者手动触发一次。EdgeOne 这类 HTTP 调度走 `/api/v4/site/cron/tick`，**没配 `CRON_SECRET` 时该端点直接 403**，调度 URL 上要带 `?token=<secret>` |
| 从节点上传提示 `allowed_users`，或 ping 成功却接不到任务 | 按「旧节点升级前的迁移步骤」核对 `settings.allowed_users` 和 `capabilities`。旧 JSON 能通过回调鉴权，但无法用于分派 |
| 想清空重来 | 删掉 Neon 项目重建再改 `DATABASE_URL`，或者跑 `npm run kv:purge` 清缓存 |
| 构建从一两分钟变八九分钟 | 前端没走预构建包、退回源码现构建了。先确认构建命令是 `npm install` 不是 `npm run build`，再看构建日志有没有「✅ 前端就绪（Release 预构建包）」这行 |

看运行状态可以开这几个：

- `/api/v4/site/ping` —— 通不通
- `/api/v4/site/db-status` —— 数据库和分域状态
- `/api/v4/site/kv-status` —— KV 绑定状态


### 清理孤儿实体后，用户容量仍然偏高

彻底删除文件或移除历史版本时，系统按文件关联里记录的付款人和字节数退还容量。管理员批量清理和定时回收只负责删除存储对象和孤儿记录，**不会再次退还容量**。同一对象可能被多个用户转存，旧孤儿记录无法证明谁付过费、是否已经退过。按创建人和对象大小自动退款可能误减其他文件的用量。

如果旧版清理中断造成用量偏高，先确认已应用迁移 `0026`，等相关导入、上传和分享转存结束后，在管理端对受影响的用户执行容量校准（`POST /api/v4/admin/user/:id/calibrate`）。校准按 `file_entities.quota_owner` 汇总仍在记账的 `quota_amount`，包含保留的历史版本和回收站内仍计费的文件。关联不变时重复校准结果相同。若关联本身已丢失或损坏，应先核对备份。

对象删除失败时系统会保留记录以便重试。待清理的对象键暂时不能用于新上传，清理完成后可重试。直接在存储供应商处进行的写入不受应用数据库协调。

## 备份的真实范围

每日快照写到 R2 的 `backups/<日期>/snapshot.cbe1`，用 `BACKUP_ENCRYPTION_KEY` 做应用层 AES-GCM 加密（没配就不备份）。只包含 settings / groups / storage_policies / users / passkeys / oauth_* / nodes / site_state 等账号与配置表，**不含** files / entities / file_entities / audit_logs / rate_limits：文件索引可通过重新扫描存储恢复，审计日志与限速计数是易失数据。每张表最多 20000 行，逐表**分别读取**，没有一致性快照事务 —— 所以跨表的外键关系可能对不上（比如快照里 user 已删、绑定的 passkey 还在）。

这是「能恢复账号与配置」的快照，**不是**完整数据库备份，别拿它做灾备基线。真要全量灾备请用 `pg_dump`。恢复流程：`node scripts/verify-backup.mjs <快照> <密钥> <日期>` 先确认可解密，再导入空库演练一次（没演练过的备份等于没有）。备份密钥单独保管，轮换时旧快照要能继续用旧密钥解。

## 支付履行失败怎么处理

订单状态：`pending → paid → fulfilling → fulfilled / fulfillment_failed`。回调确认收款后领取履行权（幂等键 = 网关交易号），失败进入可重试状态；每 2 分钟的定时任务自动重试（最多 8 次）。管理端「已付未履行」查询与手动重试入口在 `/api/v4/payment/admin/order/unfulfilled`、`POST /api/v4/payment/admin/order/:id/retry`。WAL 只记录问题，恢复靠这条重试链路。

履行改成**两段式**：领取时立一份租约（`fulfill_token` + `fulfill_lease_until`），执行者被切断时租约过期即可回收，不会再永久卡在 `fulfilling`；权益发放有独立账本（`payment_grants`，`order_no` 唯一），和权益写入同事务，重复重试不会把积分/容量包发两遍。
