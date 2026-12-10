#!/usr/bin/env node
// PR 守卫：把「不该出现在 PR 里的东西」变成红灯。
//
// 触发在 pull_request_target 上（见 pr-guard.yml 的说明），所以这里**只读 API
// 数据**，不 checkout、不执行 PR 里的任何代码。规则分两类：
//
//   error —— 会让仓库进入不一致状态，或者能把代码执行权/凭证带进来
//   warn  —— 不挡合并，但 review 前应该知道（体量、冲突、缺 issue 关联）
//
// 内部人（OWNER / MEMBER / COLLABORATOR）在「标题 / 描述」这类风格规则上降级为
// warn：硬性的一律照拦（产物、workflow 提权、已发布迁移）。
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  apiJson,
  apiList,
  readEvent,
  readRepoFile,
  repo,
  repoTree,
  sleep,
  stickyComment,
  addLabels,
  removeLabel,
  ensureLabel,
  annotate,
  stepSummary,
} from './lib/github.mjs';

const DRY = process.argv.includes('--dry');
// --emit <dir>：pull_request 事件下的产物模式。那个事件上 token 只读，评论和
// 打 label 都做不了 —— 判定结果写成本地文件，由 upload-artifact 带走，
// 报告 workflow（workflow_run 事件，有写 token）再贴回 PR。见 pr-guard.yml。
// 参数必须成对出现：workflow 和脚本不是同一次部署生效时（base.sha 落后一次
// 推送），旧脚本会忽略它不认识的参数、静默走进写路径然后在只读 token 上
// 403 崩掉 —— 这里 fail fast，让版本错位在日志第一行就露出来。
const EMIT_IDX = process.argv.indexOf('--emit');
let EMIT_DIR = null;
if (EMIT_IDX >= 0) {
  EMIT_DIR = process.argv[EMIT_IDX + 1];
  if (!EMIT_DIR || EMIT_DIR.startsWith('--')) {
    console.error('--emit 需要一个输出目录参数');
    process.exit(2);
  }
}
const MARKER = '<!-- pr-guard -->';

// 标题：conventional commits，冒号后要有内容。允许中文（`fix: 修复分页 total 退化`）。
const TITLE_RE = /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([\w./-]+\))?!?:\s+\S.{5,}$/i;

// 不该进版本库的文件。`*.log` / `*.tmp` 只按文件名后缀判，避免误伤文档。
const JUNK_RE = /(^|\/)(\.DS_Store|Thumbs\.db|npm-debug\.log|yarn-error\.log|pnpm-debug\.log)$|\.(log|tmp|orig|rej)$|(^|\/)node_modules\//;
const ENV_EXEMPT = /(^|\/)\.env\.(example|sample|template)$/;

const ARTIFACT_PREFIXES = ['cloud-functions/', 'frontend/'];
const WORKFLOW_PREFIXES = ['.github/workflows/', '.github/actions/'];

const event = readEvent();
const pr = event.pull_request;
if (!pr) {
  console.log('非 pull_request 事件，跳过');
  process.exit(0);
}

const repoName = repo();
const prNumber = pr.number;
const internal = ['OWNER', 'MEMBER', 'COLLABORATOR'].includes(pr.author_association);
const labels = new Set((pr.labels ?? []).map((l) => l.name));

// GitHub 会异步算 mergeable，第一次常是 null。等三次还是 null 就按「未知」写。
let info = await apiJson(`/repos/${repoName}/pulls/${prNumber}`);
for (let i = 0; i < 3 && info.mergeable === null; i += 1) {
  await sleep(2500);
  info = await apiJson(`/repos/${repoName}/pulls/${prNumber}`);
}

const files = await apiList(`/repos/${repoName}/pulls/${prNumber}/files`);
const touched = files.map((f) => f.filename);
const touchedLower = touched.map((p) => p.toLowerCase());
const headRepo = pr.head?.repo?.full_name ?? repoName;
const headSha = pr.head?.sha;

const findings = [];
/** body 用来说明「为什么这条规则存在」，只对首次看到的规则追加。 */
const add = (level, id, title, detail, files2 = []) => {
  findings.push({ level, id, title, detail, files: files2 });
};

function touchList(predicate) {
  return touched.filter((p) => predicate(p));
}

// ---------------------------------------------------------------------------
// error：产物 / 前端包
// ---------------------------------------------------------------------------
const artifacts = touchList((p) => ARTIFACT_PREFIXES.some((x) => p.startsWith(x)));
if (artifacts.length) {
  add(
    'error',
    'artifact',
    '不许提交 CI 产物',
    `${artifacts.length} 个文件来自构建产物，CI 会自己生成并提交`,
    artifacts.slice(0, 12),
  );
}

// ---------------------------------------------------------------------------
// error：改 CI / action 定义（提权面）
// ---------------------------------------------------------------------------
const workflowFiles = touchList((p) => WORKFLOW_PREFIXES.some((x) => p.startsWith(x)));
if (workflowFiles.length && !labels.has('ci-approved') && !internal) {
  add(
    'error',
    'workflow',
    'PR 不能改 workflow',
    'workflow 能拿到仓库写权限和 secrets，改动需要维护者加 `ci-approved` 标签后重跑',
    workflowFiles.slice(0, 12),
  );
}

// ---------------------------------------------------------------------------
// error：依赖与锁文件脱节（npm ci 必红，且 npm ci 是唯一被允许的装依赖方式）
//
// 只加/改 scripts 不需要动 lock —— 所以先比依赖集合，别拿「改了 package.json」
// 一刀切，否则所有只会加测试脚本的 PR 都会误报。
// ---------------------------------------------------------------------------
const touchedPkg = touched.includes('package.json');
const touchedLock = touched.includes('package-lock.json');
if (touchedPkg && !touchedLock) {
  const depSnap = (text) => {
    try {
      const p = JSON.parse(text);
      return JSON.stringify(
        ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'].map((k) => [k, p[k] ?? {}]),
      );
    } catch {
      return null;
    }
  };
  const [headPkg, basePkg] = await Promise.all([
    readRepoFile(headRepo, headSha, 'package.json'),
    readRepoFile(repoName, info.base?.sha, 'package.json'),
  ]);
  const [headDeps, baseDeps] = [depSnap(headPkg), depSnap(basePkg)];
  // 读不到 base 或 head（浅克隆/超大文件）时保守处理：按「改了依赖」算。
  if (!headDeps || !baseDeps || headDeps !== baseDeps) {
    add('error', 'lockfile', '依赖变了但没更新 lock', '`npm ci` 要求 `package-lock.json` 与 `package.json` 一致，不一致直接 EUSAGE 退出', [
      'package.json',
    ]);
  }
}

// ---------------------------------------------------------------------------
// error：已发布迁移被改写（重命名 / 删除 / 原地修改都不会重跑，只会让存量库对不上）
// ---------------------------------------------------------------------------
const oldMigrations = files.filter((f) => /^migrations\/.*\.sql$/.test(f.filename) && f.status !== 'added');
if (oldMigrations.length) {
  add(
    'error',
    'migration-rewrite',
    '已发布的迁移不能改',
    '迁移是一次性执行的，改旧文件不会重跑；新增行为请加新文件并 bump `BOOTSTRAP_FLAG`',
    oldMigrations.map((f) => `${f.filename}（${f.status}）`).slice(0, 12),
  );
}

// ---------------------------------------------------------------------------
// error：垃圾文件
// ---------------------------------------------------------------------------
const junk = touched.filter((p) => JUNK_RE.test(p) && !ENV_EXEMPT.test(p));
if (junk.length) {
  add('error', 'junk', '提交里混进了本机垃圾文件', '这些文件进仓库后每次 checkout 都会出现', junk.slice(0, 12));
}

// ---------------------------------------------------------------------------
// error：超大新增文件（GitHub 对 >100MB 直接拒，但 2MB 的单文件已经是事故）
// ---------------------------------------------------------------------------
const added = files.filter((f) => f.status === 'added');
if (added.length) {
  const sizes = await repoTree(headRepo, headSha);
  const big = added
    .map((f) => ({ path: f.filename, size: sizes.get(f.filename) ?? 0 }))
    .filter((x) => x.size > 2 * 1024 * 1024);
  if (big.length) {
    add(
      'error',
      'large-file',
      '新增了超过 2MiB 的文件',
      '二进制/数据文件不进仓库；确实需要就上传到 Release 或对象存储',
      big.map((x) => `${x.path}（${(x.size / 1024 / 1024).toFixed(1)}MiB）`),
    );
  }
}

// ---------------------------------------------------------------------------
// error：新增的 scripts/test-*.mjs 没注册到 package.json（等于永不执行）
// ---------------------------------------------------------------------------
const newTestScripts = added.map((f) => f.filename).filter((p) => /^scripts\/test-[\w-]+\.mjs$/.test(p));
if (newTestScripts.length) {
  const pkgText = await readRepoFile(headRepo, headSha, 'package.json');
  if (pkgText) {
    let pkg = null;
    try {
      pkg = JSON.parse(pkgText);
    } catch {
      add('error', 'package-json', 'package.json 不是合法 JSON', '解析失败，请检查尾逗号/注释');
    }
    if (pkg) {
      const blob = JSON.stringify(pkg.scripts ?? {});
      const unregistered = newTestScripts.filter((p) => !blob.includes(p.split('/').pop()));
      if (unregistered.length) {
        add(
          'error',
          'unregistered-test',
          '新增测试没有挂到 npm script',
          '没有出现在 `package.json` 的 scripts 里，CI 永远不会跑到它',
          unregistered,
        );
      }
    }
  }
}

// ---------------------------------------------------------------------------
// error（内部人降级）：标题 / 描述
// ---------------------------------------------------------------------------
const title = (pr.title ?? '').trim();
if (!TITLE_RE.test(title)) {
  add(
    internal ? 'warn' : 'error',
    'title',
    '标题不合规',
    '要 `type(scope): 做了什么`，冒号后写清具体行为。`fix: 各种修复` / `update` 这种没法用来生成 changelog',
  );
}

const bodyText = (info.body ?? '').replace(/\s+/g, ' ').trim();
if (bodyText.length < 80) {
  add(
    internal ? 'warn' : 'error',
    'description',
    'PR 描述太短',
    '至少要写：改了什么、为什么、怎么验证的（80 字以上，模板空壳不算）',
  );
}

// ---------------------------------------------------------------------------
// warn：体量、冲突、issue 关联、commit 标题
// ---------------------------------------------------------------------------
const totalChurn = (info.additions ?? 0) + (info.deletions ?? 0);
if (files.length > 40 || totalChurn > 3000) {
  add(
    'warn',
    'size',
    'PR 体量偏大',
    `${files.length} 个文件 / +${info.additions ?? 0} −${info.deletions ?? 0}。超过这个量级出问题时没法二分定位，建议按主题拆`,
  );
}

if (info.mergeable === false) {
  add('warn', 'conflict', '与 base 分支冲突', 'GitHub 状态：`dirty`，合并前需要 rebase');
}

const refsIssue = /(close[sd]?|fix(e[sd])?|resolve[sd]?)\s+#\d+/i.test(bodyText) || /#\d+/.test(bodyText);
if (!refsIssue) {
  add('warn', 'no-issue', '没有关联 issue', '正文里没看到 `Closes #N` 或 issue 链接；纯讨论性的改动可以忽略这条');
}

const badCommits = await apiList(`/repos/${repoName}/pulls/${prNumber}/commits`).catch(() => []);
const messy = badCommits
  .map((c) => c.commit.message.split('\n')[0].trim())
  .filter((m) => /^(wip|tmp|test|update|fix|fix bug|changes?|asdf|\.+)$/i.test(m) || m.length > 120);
if (messy.length) {
  add('warn', 'commit-msg', 'commit 标题看不出内容', '推送前 `git rebase -i` 整理一下，合并后这些标题会进 main 的历史', messy.slice(0, 6));
}

// ---------------------------------------------------------------------------
// 收尾：annotations → step summary → sticky 评论 → label
// ---------------------------------------------------------------------------
const errors = findings.filter((f) => f.level === 'error');
const warns = findings.filter((f) => f.level === 'warn');

for (const f of findings) {
  annotate(f.level === 'error' ? 'error' : 'warning', f.detail, {
    file: f.files[0],
    title: f.title,
  });
}

const lines = [];
lines.push(MARKER);
lines.push(`### PR 检查：${errors.length ? `**${errors.length} 项未通过**` : '通过'}${warns.length ? ` · ${warns.length} 项提示` : ''}`);
lines.push('');
lines.push('| 级别 | 规则 | 详情 |');
lines.push('| --- | --- | --- |');
for (const f of findings) {
  const icon = f.level === 'error' ? '❌' : '⚠️';
  const detail = f.files.length
    ? f.detail + '<br>`' + f.files.slice(0, 6).join('` `') + '`'
    : f.detail;
  lines.push(`| ${icon} | ${f.title} | ${detail} |`);
}
if (!findings.length) lines.push('| ✅ | — | 没有命中任何规则 |');
lines.push('');

const explained = new Set(findings.map((f) => f.id));
const notes = [];
if (explained.has('artifact'))
  notes.push(
    '**CI 产物**：`cloud-functions/[[default]].js` 由 `ci.yml` 的 artifact job 生成并自动提交。PR 带它会导致：跟流水线抢写、真实代码 diff 被几百 KB 的压缩产物埋掉、下一轮构建用旧产物覆盖。要验证可复现性，本地重建后比 sha256，不要签入。',
  );
if (explained.has('workflow'))
  notes.push(
    '**workflow**：`.github/workflows/**` 里的文件能拿到仓库写权限和 secrets。外部 PR 改它等于申请提权，需要维护者显式加 `ci-approved` 后重跑。',
  );
if (explained.has('migration-rewrite'))
  notes.push(
    '**迁移**：`migrations/*.sql` 只允许新增。改旧文件不会重跑（自举 marker 已经是新版），存量库和新建库会分叉。',
  );
if (explained.has('lockfile'))
  notes.push('**锁文件**：CI 用 `npm ci`，它要求 `package-lock.json` 与 `package.json` 严格一致，不一致直接 EUSAGE 退出。');
if (notes.length) {
  lines.push('<details><summary>为什么是这些规则</summary>', '', ...notes.map((n) => '- ' + n), '', '</details>');
}

lines.push('');
lines.push(
  `<sub>由 \`.github/workflows/pr-guard.yml\` 生成 · [运行记录](${process.env.GITHUB_SERVER_URL ?? 'https://github.com'}/${repoName}/actions/runs/${process.env.GITHUB_RUN_ID ?? ''}) · 规则见 \`scripts/ci/README.md\`</sub>`,
);

const commentBody = lines.join('\n');

if (EMIT_DIR) {
  mkdirSync(EMIT_DIR, { recursive: true });
  const verdict = {
    prNumber,
    headSha,
    runId: Number(process.env.GITHUB_RUN_ID || 0),
    errors: errors.map((f) => ({ id: f.id, title: f.title })),
    warns: warns.map((f) => ({ id: f.id, title: f.title })),
    comment: commentBody,
  };
  writeFileSync(path.join(EMIT_DIR, 'verdict.json'), JSON.stringify(verdict, null, 2));
  writeFileSync(path.join(EMIT_DIR, 'verdict.md'), commentBody);
  console.log(`verdict written to ${EMIT_DIR}/ (${errors.length} error(s))`);
  process.exit(errors.length ? 1 : 0);
}

if (DRY) {
  console.log('\n===== sticky comment (dry) =====\n' + commentBody);
  stepSummary(commentBody.replace(MARKER, ''));
  process.exit(errors.length ? 1 : 0);
}

await ensureLabel('guard:failed', 'd73a4a', 'PR 守卫未通过');
await ensureLabel('guard:passed', '0e8a16', 'PR 守卫通过');

const commentUrl = await stickyComment(prNumber, MARKER, commentBody);
console.log(`comment ${commentUrl}`);

if (errors.length) {
  await addLabels(prNumber, ['guard:failed']);
  await removeLabel(prNumber, 'guard:passed');
  stepSummary(`❌ PR #${prNumber} 守卫未通过：${errors.map((e) => e.title).join(' / ')}`);
  console.log(`\n${errors.length} error(s)`);
  process.exit(1);
}

await addLabels(prNumber, ['guard:passed']);
await removeLabel(prNumber, 'guard:failed');
stepSummary(`✅ PR #${prNumber} 守卫通过${warns.length ? `（${warns.length} 条提示）` : ''}`);
console.log('pr-guard ok');
