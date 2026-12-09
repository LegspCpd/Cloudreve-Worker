# 待命补丁

这个目录**不参与构建**，`scripts/fetch-frontend.mjs` 只 walk `frontend-patches/`。
里面放「上游还没合并、但我们提前合好的成品文件」和「已经做完、留作记录的实现说明」。

## 已上线（不用再看）

2026-11-29 的 `151ff37` 已经把这三项真正打进 `frontend-patches/` 并发版：

- 可写分享按钮：`useActionDisplayOpt.ts` 去掉 `parent.owned` / `fs() != share` 两处硬编码，改听能力位
- 分享访问白名单：`ShareSetting.tsx` 手风琴 + `thunks/share.ts` 透传 acl（后端收 hashid）
- 2FA 重验：`SecuritySetting.tsx` 六位验证码输入，`/user/setting` 下发 `reauth_2fa`

下面这三个文件现在只是当时的草稿备份，留着对照，不再需要手动套用。

## 待命的上游 PR（`pending-upstream/`）

上游前端仓库还有 5 个 open PR 没合并。成品文件是按「上游 f36227ec + 当时那套
frontend-patches」合成的，放在 `pending-upstream/frontend/<PR>/`。
**当前一个都没启用；前端基线已经升到 83621f04（2026-12-10），启用前必须重新
合成一次** —— 这些文件是整文件覆盖，直接拷过去会把上游的新改动一起盖掉。
等上游真合并了，用激活脚本拷过去再走发版流程：

```
node scripts/activate-pending.mjs --list     # 看清单和落点
node scripts/activate-pending.mjs --check    # 确认都还在待命、没误进构建
node scripts/activate-pending.mjs pr344-obs-callback   # 拷进 frontend-patches/
```

| 目录 | 上游 PR | 做什么 | 对我们的价值 |
|---|---|---|---|
| `pr349-wopi-newtab` | frontend#349（open，10-14） | WOPI 的 `openInNew` 不再套 iframe，直接开新窗口 | 上游 issue #3609；我们的 WOPI 另存为同款 |
| `pr345-flat-tree-more` | frontend#345（open，07-16） | 扁平树（分享给我）不显示「显示更多」 | 对应我们 `sharedWithMe` 扁平列表 |
| `pr344-obs-callback` | frontend#344（open，07-14） | OBS 分片传完回调 `/callback/obs/...` | **真缺口**：我们 OBS 上传器只 finish 不回调，占位实体不会转正 |
| `pr340-oidc-nonce` | frontend#340（open，06-15） | OAuth consent 把 `nonce` 透传给授权服务 | 我们 OAuth 客户端自己签 token，暂用不上；上游合了再开 |
| `pr346-i18n-typo` | frontend#346（open，07-18） | 12 种语言 dashboard.json 的输入提示拼写 | 纯文案，跟着上游走 |

### 激活前要确认的事

1. 上游合并时可能改了 PR 内容（review 后 squash / 改基线）。激活前先看一眼
   `git diff`，确认待命文件跟上游合并后的版本语义一致；不一致就重做。
2. `viewer.ts` 和 `api.ts` 的待命文件是**合过我们补丁的版本**——前者保留了 `.vtt`
   字幕修正，后者保留了 OIDC/QQ/支付等新增 API。别用上游 PR 的原文件覆盖。
3. 拷进 `frontend-patches/` 会改补丁指纹 → 包名变 → 必须走完整发版：
   推分支 → CI 出三个包 → 换 `frontend/` → 重建 EO 产物 → 合 main。
   本机 details 见 `.workbuddy/memory/2026-11-29.md`。

## 上游 Go PR（`backend/`）

5 个 open Go PR 里没有我们能直接用的东西，原因写在 `backend/README.md`：
JWT sub 匿名化我们已经做了，SSLMode 我们用 DATABASE_URL 不需要，SQLite WAL /
Docker PID 1 / QUIC 从节点跟 Workers 移植无关。

## 什么时候动这里

- 上游合并了对应 PR → 用激活脚本，走发版
- 上游自己关掉了 PR → 删掉对应目录
- 上游加了同款功能但实现不同 → 以上游为准，删待命文件
