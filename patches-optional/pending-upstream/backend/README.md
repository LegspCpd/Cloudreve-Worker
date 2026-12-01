# 上游 Go PR 的处置

截至 2026-12-01，上游 `cloudreve/Cloudreve` 还有 5 个 open PR。逐个看过 diff，
没有一个需要做成待命文件。理由写在这儿，免得下次再翻一遍。

| PR | 内容 | 处置 |
|---|---|---|
| #3631（11-23） | JWT `sub` 解不出来时按匿名处理，不让整个 API 回 404 | **已实现**：`src/middleware/app.ts` 里 `uid === null → undefined`，已跑在线上 |
| #3616（10-20） | Postgres 连接支持 `sslmode` 配置 | **不适用**：我们走 `DATABASE_URL`，SSL 由连接串 / Neon / Hyperdrive 决定，没有独立的 host/user/password 配置项 |
| #3610（10-14） | SQLite 开 WAL + busy_timeout 防死锁 | **不适用**：只支持 PostgreSQL（Neon / postgres.js） |
| #3602（09-29） | Docker entrypoint 用 `exec` 让 Cloudreve 当 PID 1 收 SIGTERM | **不适用**：Workers / EdgeOne 没有容器和 PID 1 |
| #2507（11-28） | 从节点加 p2p QUIC 传输 | **不适用**：我们只做主站侧从节点 RPC，不跑从节点模式；没有 QUIC 传输层 |

另外几个 open issue 是**功能请求、不是 PR**，没有代码可抄，因此不在此备文件：

- #3624 管理端文件/事件列表按用户排除
- #3623 高级搜索里加全文 / 语义条件（我们刚做的高级搜索是文件名+属性；语义搜索要模型，不在路线图）
- #3159 移动同名时弹窗选覆盖/跳过（纯前端交互，上游没写）
- #3604 存储策略健康检查与通知

上游哪天真把这些做成了 PR，再按 `frontend/` 那套流程处理。
