# Cloudreve-Worker 深度审计报告

审计范围：`src/` 下 150 个 TypeScript 源文件，重点覆盖支付、分享、认证、存储、归档、检索、管理端、分域、主备同步、缓存。

结果：发现并修复 **28 个问题**（high 10 / medium 16 / low-medium 2）。

验证方式：每个修复都配了契约测试（多数用 PGlite 真 Postgres 内核跑真 SQL，或 esbuild 打包后真实执行被测函数），当前 **59 个测试套件全绿**、`tsc --noEmit` 通过、EdgeOne 构建产物**逐字节可复现**。

## 问题清单

| # | 问题 | 级别 | 根因 | 修复 |
|---|---|---|---|---|
| 1 | 转存绕过访问白名单与 ShareDownload 权限 | high | `resolveShareSource` 只解析源文件不校验 ACL/组权限，名单外人可转存后从自己空间下载 | 加 `shareAclAllows` + `GroupPermission.ShareDownload` 双校验 |
| 2 | 付费分享购买非原子，可重复扣款/钱蒸发 | medium-high | 先查后写，并发下双扣；卖方缺失时买方被扣而无入账 | 单语句 `already` + `seller_ok` CTE 原子化 |
| 3 | 限次分享并发超额下载 | medium | 先读 remain 再扣，两个并发请求都能通过 | `reserveShareDownload` 原子预占后再发内容 |
| 4 | `list` 名称搜索未转义 LIKE 通配符 | medium | `%`/`_` 被当通配符，搜字面量变全表命中 | `escapeLike` 转义 + `ESCAPE '\'` |
| 5 | metadata 值过滤同样未转义 | medium | 同上，`?meta_key=%` 命中全部 | 同 #4 |
| 6 | `searchUnder` 空页时 total 退化为 0 | medium | COUNT 复用被 LIMIT 的查询，最后一页返回 0 | 独立 COUNT 兜底 + rootP 占位先分配 |
| 7 | `setPolicyIds` 旧列更新在事务外 | low-medium | 组策略切换中途失败留下半套数据 | UPDATE 移入 transaction |
| 8 | tar pax 多字节文件名截断 | high | 用 UTF-16 字符下标切 UTF-8 字节 | 按字节切片重写 `parsePax` |
| 9 | `currency_unit` 从不参与金额换算 | medium-high | 价格单位配置被忽略，金额差 100 倍 | `yuanToMinor(price, unit)` 三处调用点修正 |
| 10 | 全文检索静默吞错 | medium | `.catch(() => undefined)` 掩盖真实错误，索引悄悄失败 | `ignoreStatus(path, init, codes)` 只忽略明确可忽略码 |
| 11 | 批量删实体破坏引用且留孤儿 | high | 直接删实体行，不查引用计数、不删物理对象、不退配额 | `byIds` → 过滤孤儿 → 删对象 → 退配额 → hardDelete |
| 12 | 密钥设置键读写两份集合 | low-medium | GET 隐藏的与 PATCH 保护的键集不同，可改不可见项 | 共享 `SETTINGS_SECRET_KEYS` |
| 13 | 组策略空结果按调用方式分叉 | medium | 不传 user 回落默认策略并被当成「已允许」，越权上传 | 空结果统一回落 + `assertPolicyAllowed` 传 requireUser |
| 14 | HashID 编码非法 id 静默产出空串 | medium | hashids 对负数/小数/超安全整数返回 ''，客户端全部请求失败且无日志 | 先校验非负安全整数，非法抛错 |
| 15 | 2FA 第二步可降级为免验证 | high | `if (secret && !validate)` 短路，等待期关掉 2FA 后免码登录 | secret 缺失即清会话+审计+抛错；正常路径无条件校验 |
| 16 | OIDC 撞唯一约束复用账号绕过封禁 | high | `byEmail` 不过滤 status，复用前不判封禁 | 复用前判 `status !== 'active'` |
| 17 | 社交登录同款封禁绕过 | high | 同 #16，`byEmailWithGroup` 同样不看 status | 同 #16 |
| 18 | 实体详情把回收站文件列成关联文件 | medium | `files` 无 deleted_at，回收站项未排除，显示一串 uuid | `AND NOT (file_children IS NULL AND name <> '')` |
| 19 | 策略转移破坏共享实体 | high | 原地改共享实体 source 再删旧对象，其它引用者 404 | `reference_count > 1` 时先脱钩成独占实体 |
| 20 | 批量删除报错只有 URI + 保留期取错人 | medium | 错误原因被丢弃；`ctx.user` 是管理员而非文件属主 | 报 `URI: reason`；按 `file.owner_id` 取属主组 |
| 21 | WebDAV PROPFIND 超 5000 项静默截断 | medium | 客户端以为目录就这么多项，同步漏文件 | `pagination.total_items` 超限回 507 + `X-Dav-Error` |
| 22 | 主备同步清单漏 6 张业务表 | high | 清单外表不同步，切备库后数据消失且报告显示 0 行 | 补齐 + 契约测试自动比对 migrations |
| 23 | 缓存清理前缀写错，一次性会话清不掉 | medium | `prefix:'session:'` 被 kvRouter 再叠角色前缀，实际查 `session:session:*` | 改空前缀（角色前缀由 kvRouter 加） |
| 24 | 分域下按元数据搜索完全失效 | high | metadata 搬到域库且主库侧被清空，主库内 JOIN 恒空 | `fileIdsMatching` 域库查 → 主库 `ANY` 过滤 |
| 25 | 分域下主备同步清空备库 | high | 同步「读空主库 → TRUNCATE 备库 → 灌 0 行」 | 按 domainUrl 判定跳过分域表 |
| 26 | 文件进回收站后直链仍可下载 | medium-high | 软删除不清 direct_links，`/f/` `/d/` 仍 302 到对象 | 签发前判回收站状态并 404 |
| 27 | 路径分段解码产生新分隔符 | medium | `a%2Fb` 解成 `a/b`，对象键层级错位 | `%2F`/`%2E`/`%5C` 保留不解码 |
| 28 | TOTP 脏密钥抛 500 锁死登录页 | medium | `'====='` 解出空数组，importKey 抛 DOMException | base32Decode 空结果返回 null |

## 问题分布（为什么这些会被漏掉）

| 类型 | 数量 | 特征 |
|---|---|---|
| 冷门入口漏了主路径的检查 | 8 | 主路径写对了，复用/分支路径没跟着改 |
| 静默失败 / 吞错 | 6 | 不报错，只是结果不对 |
| 边界格式（解析器） | 5 | 只在特定输入下触发 |
| 配置 / 清单与现实脱节 | 4 | 代码自洽，但假设与实际数据形态不符 |
| 分域等非默认部署 | 2 | 单机部署下完全正常 |
| 其它（原子性、权限、金额） | 3 | |

## 审计排除项（已核查确认无问题）

为避免后人重复踩查，以下曾被怀疑但**实测确认正确**：

- `lib/webauthn.ts` CBOR 解码器：畸形输入全部抛错；65535 元素 DoS 实测首元素即抛（0ms）；tag 递归不死循环
- `services/passkey.ts` 校验链：rpIdHash（两处）/ UP 标志 / userHandle / signCount 严格递增，齐全
- `lib/totp.ts`：RFC 6238 附录 B 官方向量（287082 / 081804 / 005924）逐位吻合
- `lib/sevenzip.ts` `Cursor.num()`：7z NUMBER 最多 7 个额外字节，2^53 以上有浮点精度丢失但仅在偏移 >9PB 时触发，现实不可达
- `kvRouter.pIdem`：list → get 往返不会双叠前缀（正是为此设计）
- `ancestorPaths` 批量路径拼接：第一轮就记全目标行父指针，父子同批/深链均正确
- `lib/rateLimit.ts`：原子 SQL 计数 + fail-closed + isolate 兜底，设计正确
- `lib/cronLease.ts`：原子 CAS + 过期回收 + holder 校验
- `fs.ts eachChild` 分页用 orderBy:'name'：遍历源目录、写目标目录，源排序不受影响
- `verify-backup.mjs` 独立解密实现：与 `backupCrypto.ts` 逐字节一致（magic / IV / AAD / tag 位置）
