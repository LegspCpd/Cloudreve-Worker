<div align="center">

<a href="https://cloudreve.org/"><img src="https://raw.githubusercontent.com/cloudreve/frontend/master/public/static/img/logo192.png" width="120" alt="Cloudreve"></a>

# Cloudreve-Worker

**跑在 Cloudflare Workers 上的 Cloudreve v4 前端/后端 —— 用 TypeScript 重写。**

![License](https://img.shields.io/badge/license-GPL--3.0-blue)
![Runtime](https://img.shields.io/badge/runtime-Cloudflare%20Workers-F38020?logo=cloudflare&logoColor=white)
![Language](https://img.shields.io/badge/language-TypeScript-3178C6?logo=typescript&logoColor=white)
![Database](https://img.shields.io/badge/database-PostgreSQL-336791)
![Upstream](https://img.shields.io/badge/aligned%20with-Cloudreve%204.19.1-lightgrey)
[![Ask DeepWiki](https://img.shields.io/badge/Ask%20DeepWiki-deepwiki.com-8A2BE2?logo=wikipedia&logoColor=white)](https://deepwiki.com/LegspCpd/Cloudreve-Worker)

[上游主页](https://cloudreve.org) • [上游演示站](https://demo.cloudreve.org) • [上游文档](https://docs.cloudreve.org) • [上游仓库](https://github.com/cloudreve/Cloudreve)

<br>

<img src="https://raw.githubusercontent.com/cloudreve/docs/master/images/homepage.png" width="860" alt="Cloudreve 界面截图">

<sub>Logo 与截图来自上游 Cloudreve 项目。本项目使用官方前端，界面与上游一致。</sub>

</div>

> [!IMPORTANT]
> **本项目不是 Cloudreve 官方项目**，是基于 Cloudreve 的第三方移植，与官方无隶属关系。Cloudreve 的名称、Logo 和前端归上游作者所有。使用中遇到问题请在本仓库提 Issue，不要打扰上游。

> [!NOTE]
> **本项目基于 AI 辅助开发。** 不愿意使用 AI 产出代码的，可以不用本项目，详见 [AI 辅助开发声明](#ai-辅助开发声明)。

---

## 简介

Cloudreve v4 的后端，用 TypeScript 照着重写，跑在 Cloudflare Workers 上。不是拿 Go 编译过去的 —— Go 在 Workers 上跑不了。

存储走 R2 / S3 / OneDrive / 又拍云等，数据库用任意 PostgreSQL（Neon 走 HTTP 驱动，Supabase / CockroachDB / Xata / Prisma Postgres / Railway / Render / 自建走标准协议），前端是官方那套，跟 Worker 一起发布。

## 运行平台

| 平台 | 入口 | 状态 |
|---|---|---|
| Cloudflare Workers | `src/index.ts` | 主平台，功能最全 |
| EdgeOne Pages | `api/makers.ts` | 次平台，日常维护 |
| 阿里云 ESA | `api/esa.ts` | 已弃用，文件保留，不再构建或部署 |

## 部署

> [!TIP]
> **推荐手动部署**：Fork 本仓库后接入 Cloudflare，之后 Sync fork 就能拿到本项目的更新。一键部署生成的是独立副本，不会跟随更新。

1. 去 [neon.tech](https://neon.tech) 新建项目，复制 **Connection string**（`postgresql://` 开头）。
2. 在 GitHub 上 **Fork** 本仓库。
3. Cloudflare → Workers & Pages → Create → 选你 fork 的仓库，构建命令填 `npm install`，部署命令填 `npm run deploy`，输出目录留空。
4. 项目设置 → 环境变量里加 `DATABASE_URL`，保存后重新部署。
5. 打开 Worker 地址，注册第一个账号，**自动成为管理员**。

`npm run deploy` 会自动创建 KV 和 R2（已有同名则复用）并写回 `wrangler.toml`，建表在首次打开站点时自动执行。

> [!WARNING]
> 构建命令别改成 `npm run build`，那是 CI 的 dry-run 检查，放构建阶段会让构建时间成倍涨。

**部署后必做：**

- 把 `SITE_URL` 设成你的 Worker 地址，否则分享短链和下载直链不对
- 管理后台添加**存储策略**并绑给用户组，默认没有存储后端，传不了文件

**更新：** 在你 fork 的页面点 Sync fork，Workers Builds 会自动重新部署。

<details>
<summary>一键部署（不推荐，不跟随更新）</summary>

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/LegspCpd/Cloudreve-Worker)

部署页把 `DATABASE_URL` 填成 PostgreSQL 连接串，点 Deploy 即可。

</details>

完整步骤、存储策略、节点存储、WebDAV、排错见 [DEPLOY.md](DEPLOY.md)。

## 环境变量

只有 `DATABASE_URL` 必填，其余都是可选的。位置：Workers → 设置 → 变量和机密。

| 变量 | 必填 | 说明 |
|---|---|---|
| `DATABASE_URL` | 是 | PostgreSQL 连接串（Neon / Supabase / CockroachDB / Xata / Prisma Postgres / 自建） |
| `DB_PROVIDER` | 否 | `neon` 或 `postgres`；留空按连接串域名自动判断 |
| `HYPERDRIVE` | 否 | Cloudflare 绑定，不是变量。非 Neon 的 Postgres 建议配，边缘连接池 |
| `SITE_URL` | 建议 | 站点对外地址；不设回落到后台 siteURL |
| `JWT_SECRET` | 否 | 令牌签名密钥；不设自动生成入库 |
| `ADMIN_EMAIL` + `ADMIN_PASSWORD` | 否 | 兜底管理员，两个都配才生效，用于找回管理员权限，建议存成 Secret |
| `FRONTEND_URL` | 否 | 前端单独部署到别处才填，反代优先 |
| `CORS_ALLOW_ORIGINS` | 否 | 允许跨域的源，逗号分隔；同源不用配 |
| `R2_PUBLIC_BASE` | 否 | R2 公共域名，配了直链不带签名 |
| `OPEN_VIP` | 否 | Frontend bundle variant. `1` = extended build; unset / other = stock build. Build-time variable (Workers Builds / repo Actions secrets & vars), not a runtime one. |
| `KV_COUNT` | 否 | KV namespace 数量，1–5，默认 1 |
| `DATABASE_URL_2` … `_5` | 否 | 备库，按顺序。全部自动从主库整库同步；除最后一个外都可作为 `DB_FAILOVER` 的切换目标 |
| `AUDIT_DB` / `METADATA_DB` | 否 | 可选：审计日志 / 文件元数据单独写一个库（拆热路径），不占上面的备库槽位 |
| `DB_FAILOVER` | 否 | 填 `1` 开启主库故障切换，仅作应急 |

> [!IMPORTANT]
> `KV_COUNT` 不能填在「变量和机密」里，那是运行时变量，绑定数量构建时就要定，读不到会**静默回落成 1**。请配在 **Workers Builds 的环境变量**，或在仓库根目录放个 `KV_COUNT` 文件。

邮件 SMTP、存储策略、全文检索、用户组权限、WebDAV 账号都在管理后台配。

**多 KV：** `KV_COUNT=2..5` 后按角色拆分（站点缓存 / 会话 / 上传 / 外部凭据 / 自举标记），缓解并发写入限速。

**备库：** 只读冷备，**不是双活**。切到备库期间写入的数据，下次同步会被主库覆盖。配多个时按 `DATABASE_URL_2`、`_3`… 的顺序切，最后一个永远只做备份不接流量。

## 功能

文件管理（上传下载、移动复制、重命名、删除、回收站）、分享和直链、WebDAV（含 RFC 4918 写锁）、多存储策略、用户组和权限、管理后台、离线下载和压缩解压、支付和礼品卡、OIDC / QQ 登录、OAuth 授权、审计日志、文件加密、Windows 桌面客户端接入。

**存储后端：** R2 / S3 / OSS / COS / OBS / KS3 / 七牛 / OneDrive / 又拍云，以及**节点存储**。S3 系（含七牛的 S3 兼容端点）支持浏览器直传和分片；又拍云没有 S3 兼容层，只能走 Worker 中转，不分片、不支持列举导入。各家的端点、区域、桶名要求见 [DEPLOY.md](DEPLOY.md#存储策略不配传不了文件)。

**节点存储：** 把一台有磁盘的机器加成从节点（官方 Cloudreve 从机，或仓库里的 `agent/cloudreve-node-agent.mjs`），文件就落在它的本地磁盘上。Worker 没有硬盘，这是「本地文件系统存储」在云函数里的唯一形态。从节点还能接离线下载任务，没有 200MB 体积闸门，也不占 Worker 的 CPU 预算。

**文件加密：** 存储策略里打开「文件加密」后，新上传的文件在浏览器内用 AES-256-CTR 加密再上传，存储后端（OneDrive/S3/R2）只见到密文；下载时由 Worker 还原明文，用户侧无感。密钥存数据库、与存储后端分离，存储方读不到明文——但 Worker 自己能解密，不是口令式零知识。中转（relay）策略不加密（与官方前端一致），加密文件不生成缩略图。

**Pro 功能：** 可写分享（访客在分享里上传、改名、删除）、分享访问白名单（按用户/用户组）、分享禁下载与可写转存、付费分享、2FA 敏感操作二次验证、OAuth state 防 CSRF、WOPI 另存为、视频首帧封面、存量文件媒体元数据补扫。

可写分享和白名单**只有后端和 API**：分享设置里的「允许访客上传与编辑」开关是现成的，但分享页的写按钮被官方前端两处 `owned` 判断挡住；白名单连设置界面都没有。要接界面看 [`patches-optional/`](patches-optional/README.md)，里面写了改哪两行。

**对齐上游 `4.19.1` 后 master**：4.15 ~ 4.19 的修复都已并入，并跟到上游 master（2026-12-10，e2204ea2）：3D 模型查看器（glb/gltf/fbx/obj/stl/ply）、自定义侧边栏导航按用户组可见、大目录删除改自底向上分批（不再把几万文件一次性塞进内存）、直链与分片直传的签名修复、qBittorrent 5.2 适配（边缘版无下载器，不适用）。前端跟到上游最新（含 Milkdown 编辑器与 3D 查看器）。

**和官方的差异：** Pro 功能已全部对齐。主从多机集群用「负载均衡虚拟策略」近似，Office 协作委托外部 OnlyOffice（本站当 WOPI host），视频转码未做——边缘没有常驻转码进程。

## 种子 / 磁力离线下载（预览）

Workers 没有 TCP/UDP socket，BT 的 peer 协议在运行时层面跑不了。磁力/种子下载走**种子网关**：网关（默认 Seedr，免费注册即可，什么都不用装）替站点加入 swarm，完成后给 HTTP 直链，Worker 再把文件分片流式写进**当前登录用户的空间**——占用户配额，容量不够在开始写入前就被拦下并明确提示，取消任务会连网关上的下载一起停。

两条入口，数据同源（同一张任务表、同一套配额与落盘逻辑）：

- 网盘里右键「离线下载」，直接贴磁力/种子链接（官方弹窗原样，无需任何前端改动）；
- `https://你的域名/qbittorrent`——Cloudreve 风格管理页，中英双语，提交 / 进度 / 取消。

配置（管理员，设置 API 或后台设置提交，键都走 `PATCH /api/v4/admin/settings`）：

| 键 | 必填 | 默认 | 说明 |
|---|---|---|---|
| `torrent_gateway_enabled` | 是 | `0` | 置 `1` 开启 |
| `torrent_gateway_provider` | 否 | `seedr` | 网关类型：`seedr` / `torbox` / `offcloud`（全部免费注册、不用绑卡） |
| `torrent_gateway_username` | seedr | 空 | Seedr 账号邮箱 |
| `torrent_gateway_password` | seedr | 空 | Seedr 密码（basic 认证），免费档 2GB |
| `torrent_gateway_api_key` | torbox / offcloud | 空 | 对应网关的 API Key（TorBox 在 Settings → API；OffCloud 在账户设置页）。key 型网关只填这一个 |
| `torrent_gateway_max_file_size` | 否 | `524288000` | 单文件上限（字节）。免费档 Workers 50 子请求/请求，500MB 是安全量级；付费档可调到 2GB |

各家免费档差异：Seedr 2GB 空间、速度中等；TorBox 免费档每天限量、速度较慢但稳定；OffCloud 免费注册，种子转存可能提示 `not_available`（免费档不含该能力，报错会带原因）。挑一个用就行，任务与配额逻辑完全一致。

任务进度由 cron 推进：CF 每 2 分钟一条专用触发器，EdgeOne 靠 HTTP cron（约 10 分钟一轮）。文件按 25MB 分片写入，Worker 内存里最多同时一个分片。


## 本地开发

Node.js 22.12 起就能跑（`engines` 下限），推荐 24 LTS（`.node-version` 钉的是 24.24.0）。
22 / 24 / 26 三个大版本都在 CI 里跑全量测试（`Node Matrix` 工作流），不强制升级。

```bash
npm install                      # 装依赖
cp .dev.vars.example .dev.vars   # 填 DATABASE_URL
npm run typecheck                # 类型检查
npm run dev                      # 本地起服务
npm run deploy                   # 部署
```

其他脚本：`db:migrate` 建表、`kv:setup` 配 KV、`kv:prepare` 回填 KV ID、`kv:purge` 清缓存重填、`smoke` 冒烟测试、`test:node` 从节点端到端测试、`test:share-og` 分享社交预览测试。

## AI 辅助开发声明

本项目大量使用 AI 模型辅助开发（作者主要通过 API 在本地编码），仓库里相当一部分代码有 AI 参与产出。附带冒烟测试和从节点端到端测试（`npm run smoke`、`npm run test:node`），但仍可能有疏漏，上生产前请自行评估，重要数据做好备份。

**不愿意使用 / 不接受 AI 产出代码的，可以不用本项目**，可直接自建官方 [Cloudreve](https://github.com/cloudreve/Cloudreve)。

## 许可

GPL-3.0。本项目是 [cloudreve/Cloudreve](https://github.com/cloudreve/Cloudreve)（GPL-3.0）的移植，沿用同一许可，见 `LICENSE`。

## 致谢

- [cloudreve/Cloudreve](https://github.com/cloudreve/Cloudreve) —— 上游项目，行为参照与前端均来自它
- [Cloudflare Workers](https://workers.cloudflare.com/) 与 [Neon](https://neon.tech) —— 让这套架构成为可能
- AI 模型 —— 参与了本项目的代码编写与重构：
  - Claude Opus 5.5
  - ChatGPT 5.6 Sol
  - DeepSeek 4.1 Flash
