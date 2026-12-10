#!/usr/bin/env node
// Issue 分诊：补 label、查完整性、找疑似重复。
//
// 只做三件不越界的事：
//   1. 按内容补 `kind/*`（模板自带的不覆盖）
//   2. 模板必填段落空着就标 `needs-info` 并留一条 sticky 说明 —— 人补齐后自动转回
//   3. 标题相似度高的旧 issue 提一句「可能重复」，**不自动关**
//
// 不猜意图、不问「你是不是想问 X」：判断依据只有 body 的结构和 label。
import {
  HttpError,
  apiJson,
  apiList,
  addLabels,
  ensureLabel,
  readEvent,
  removeLabel,
  repo,
  stickyComment,
  stepSummary,
} from './lib/github.mjs';

const MARKER = '<!-- issue-triage -->';

// 与 .github/ISSUE_TEMPLATE/*.yml 的 label 同步。改模板时一起改这里。
const REQUIRED = {
  bug: ['部署平台', '版本 / 提交', '复现步骤', '期望行为', '实际行为'],
  feature: ['你想解决什么', '你希望的实现方式'],
};

const LABELS = [
  ['kind/bug', 'd73a4a', '缺陷'],
  ['kind/feature', 'a2eeef', '功能建议'],
  ['kind/question', 'd876e3', '使用疑问'],
  ['kind/docs', '0075ca', '文档问题'],
  ['kind/untriaged', 'ededed', '待分类'],
  ['needs-info', 'fbca04', '缺少复现信息'],
  ['needs-template', 'fef2c0', '没有用模板提'],
  ['triage/ready', '0e8a16', '信息齐全'],
  ['possible-duplicate', 'd4c5f9', '可能重复'],
];

const event = readEvent();
const issue = event.issue;
if (!issue) {
  console.log('非 issue 事件，跳过');
  process.exit(0);
}
if (issue.user?.type === 'Bot') {
  console.log('bot 提交的 issue，跳过');
  process.exit(0);
}

const number = issue.number;
const labels = new Set((issue.labels ?? []).map((l) => l.name));
const title = (issue.title ?? '').trim();
const body = (issue.body ?? '').trim();

for (const [name, color, desc] of LABELS) await ensureLabel(name, color, desc);

// ---------------------------------------------------------------------------
// 分类：模板已经带 kind/* 的不要覆盖（人可能故意改过）
// ---------------------------------------------------------------------------
const kindLabels = [...labels].filter((l) => l.startsWith('kind/'));
if (!kindLabels.length) {
  const text = `${title}\n${body}`.toLowerCase();
  const guess = [];
  if (/bug|error|crash|exception|traceback|失败|报错|崩溃|白屏|不一致|丢/.test(text)) guess.push('kind/bug');
  if (/feat|建议|希望|能否|可不可以|enhancement|支持一下|有没有计划/.test(text)) guess.push('kind/feature');
  if (/怎么|如何|请问|请教|疑问|how to/.test(text)) guess.push('kind/question');
  if (/文档|readme|说明写错|翻译|typo/.test(text)) guess.push('kind/docs');
  await addLabels(number, guess.length ? guess : ['kind/untriaged']);
  if (guess.length) console.log(`labels → ${guess.join(', ')}`);
}

// ---------------------------------------------------------------------------
// 段落解析：模板渲染出来的正文就是 `### 字段名\n\n内容`
// ---------------------------------------------------------------------------
function sectionsOf(md) {
  const marks = [...md.matchAll(/^###\s+(.+?)\s*$/gm)];
  const out = new Map();
  for (let i = 0; i < marks.length; i += 1) {
    const start = marks[i].index + marks[i][0].length;
    const end = i + 1 < marks.length ? marks[i + 1].index : md.length;
    out.set(marks[i][1].trim(), md.slice(start, end).trim());
  }
  return out;
}

const isBlank = (v) => !v || /^_no response_$/i.test(v) || v.replace(/[#>*_`\-\s\d.]/g, '').length < 3;

const sections = sectionsOf(body);
const usedTemplate = sections.size >= 3;
const kind = labels.has('kind/feature') ? 'feature' : 'bug';
const required = REQUIRED[kind];
const missing = usedTemplate ? required.filter((f) => isBlank(sections.get(f))) : [];

// 没用模板：正文又短，就认定信息不足。这里只按长度判，不做语义猜测。
const tooThin = !usedTemplate && body.replace(/\s/g, '').length < 120;

// ---------------------------------------------------------------------------
// 疑似重复：标题关键词搜旧 issue，再算字符 bigram 相似度
// ---------------------------------------------------------------------------
function bigrams(s) {
  const t = s.replace(/[[\]【】()（）`#*_]/g, ' ').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const set = new Set();
  for (let i = 0; i < t.length - 1; i += 1) set.add(t.slice(i, i + 2));
  return set;
}

function similarity(a, b) {
  const [x, y] = [bigrams(a), bigrams(b)];
  if (!x.size || !y.size) return 0;
  let inter = 0;
  for (const g of x) if (y.has(g)) inter += 1;
  return inter / (x.size + y.size - inter);
}

function searchTerms(t) {
  const words = t
    .replace(/\[[^\]]*\]/g, ' ')
    .split(/[\s,，。:：;；、/|]+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2 && !/^(bug|feat|feature|问题|报错|求助|请问|关于|the|and|for|with|not)$/i.test(w));
  return [...new Set(words)].sort((a, b) => b.length - a.length).slice(0, 2);
}

let duplicate = null;
const terms = searchTerms(title);
if (terms.length) {
  const query = encodeURIComponent(`repo:${repo()} is:issue ${terms.map((w) => `"${w}"`).join(' ')}`);
  try {
    const found = await apiJson(`/search/issues?q=${query}&per_page=10`);
    const scored = (found.items ?? [])
      .filter((i) => i.number !== number)
      .map((i) => ({ i, s: similarity(title, i.title ?? '') }))
      .sort((a, b) => b.s - a.s);
    if (scored.length && scored[0].s >= 0.55) duplicate = scored[0];
  } catch (e) {
    // 搜索有独立限流（30 次/分钟），撞上了就跳过，不影响主流程。
    if (!(e instanceof HttpError)) throw e;
    console.log(`search skipped: ${e.status}`);
  }
}

// ---------------------------------------------------------------------------
// label 收口
// ---------------------------------------------------------------------------
const needInfo = missing.length > 0 || tooThin;
if (needInfo) {
  await addLabels(number, ['needs-info']);
  await removeLabel(number, 'triage/ready');
} else if (usedTemplate) {
  await removeLabel(number, 'needs-info');
  await addLabels(number, ['triage/ready']);
}
if (!usedTemplate) await addLabels(number, ['needs-template']);
if (duplicate) await addLabels(number, ['possible-duplicate']);
else await removeLabel(number, 'possible-duplicate');

// ---------------------------------------------------------------------------
// sticky 评论
// ---------------------------------------------------------------------------
const lines = [MARKER];
if (missing.length) {
  lines.push(`缺少这些必填段落，补齐后这里会自动更新：`, '');
  for (const f of missing) lines.push(`- \`${f}\``);
  lines.push(
    '',
    '直接在**这条 issue 的正文里**补（不是回在评论里）——正文才是模板的一部分，评论补的内容下次检查仍算缺失。',
  );
} else if (tooThin) {
  lines.push(
    '正文太短，没法复现。请按 [缺陷报告模板](https://github.com/' +
      repo() +
      '/blob/main/.github/ISSUE_TEMPLATE/bug_report.yml) 补上：部署平台、版本、复现步骤、期望与实际行为。',
    '',
    '有原始报错就贴文本（截图里的报错搜不到，也复制不出来）。',
  );
} else if (!usedTemplate) {
  lines.push(
    '这条 issue 没用模板，所以没法自动检查完整性。下次提的时候用表单会省一轮来回。',
    '',
    '如果信息其实齐了，忽略这条即可。',
  );
}

if (duplicate) {
  lines.push(
    '',
    `可能和 #${duplicate.i.number} 重复（标题相似度 ${(duplicate.s * 100).toFixed(0)}%）：${duplicate.i.title}`,
    '',
    `如果确实是同一件事，在这里说一声，我把这条并过去；如果是不同的触发条件，说明一下差异在哪。`,
  );
}

if (lines.length > 1) {
  lines.push('', `<sub>由 \`.github/workflows/issue-triage.yml\` 自动生成 · 每次编辑都会重算</sub>`);
  const r = await stickyComment(number, MARKER, lines.join('\n'));
  console.log(`comment ${r}`);
} else {
  console.log('无需评论');
}

stepSummary(
  [
    `### Issue #${number} 分诊`,
    '',
    `- 模板：${usedTemplate ? '是' : '否'}`,
    `- 缺少段落：${missing.length ? missing.join('、') : '无'}`,
    `- 疑似重复：${duplicate ? `#${duplicate.i.number}（${(duplicate.s * 100).toFixed(0)}%）` : '无'}`,
  ].join('\n'),
);

console.log(`done: missing=${missing.length} duplicate=${duplicate ? duplicate.i.number : '-'}`);
