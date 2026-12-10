# CI 检查脚本

| 文件 | 跑在哪 | 干什么 |
| --- | --- | --- |
| `pr-guard.mjs` | `pr-guard.yml`（`pull_request_target`） | PR 规则判定 + sticky 评论 + label |
| `repo-checks.mjs` | `repo-checks.yml`（`pull_request`） | 结构完整性、引用存在性、语法 |
| `issue-triage.mjs` | `issue-triage.yml`（`issues`） | 分类、必填段落、疑似重复 |
| `lib/github.mjs` | — | REST 封装（fetch + 退避重试 + 分页） |

`pr-guard` 跑在 `pull_request_target` 上，所以它**不 checkout PR 的 head**，只用 API 读数据。改动它的时候别引入 `git` / `node` 执行 PR 内容的步骤，否则就是把写 token 递给 fork。

## PR 规则

| 级别 | 规则 | 判据 |
| --- | --- | --- |
| error | CI 产物 | 改动命中 `cloud-functions/` 或 `frontend/` |
| error | workflow 提权 | 改动命中 `.github/workflows/`、`.github/actions/`，且无 `ci-approved` 标签 |
| error | 锁文件脱节 | 改了 `package.json` 没改 `package-lock.json` |
| error | 已发布迁移被改 | `migrations/*.sql` 状态不是 `added` |
| error | 垃圾文件 | `.DS_Store`、`*.log`、`*.tmp`、`node_modules/`、`.env`（`.env.example` 除外） |
| error | 超大新增文件 | 新增文件 > 2 MiB |
| error | 新测试没挂 script | 新增 `scripts/test-*.mjs` 但 `package.json` 里没引用 |
| error | 标题 / 描述 | 标题不符合 `type(scope): 说明`；描述 < 80 字（内部人降级为 warn） |
| warn | 体量 | > 40 文件或 > 3000 行改动 |
| warn | 冲突 | `mergeable === false` |
| warn | 无 issue 关联 | 正文里没有 `#N` |
| warn | commit 标题 | `wip` / `update` / `fix` 这类看不出内容的标题 |

`ci-approved` 和 `frontend-package` 是维护者手动加的豁免标签。

## 本地跑

```bash
npm run check:repo                       # 结构自检，几秒
node scripts/ci/pr-guard.mjs --dry       # 需要 GITHUB_EVENT_PATH 指向一个真实 PR 事件 JSON
```

`--dry` 只打印结论，不评论、不打 label。

## 调阈值

都在脚本顶部或规则段落里，改完推上去下次事件生效（`pr-guard` 读的是 **base 分支** 上的脚本，所以合并后才生效）。
