#!/usr/bin/env node
// 仓库结构自检：不跑业务测试、不装依赖，只验证「引用的东西真实存在」。
//
// 这类错误的共同点是**在 CI 里红得很晚**：脚本名写错时，要等那一步执行到才炸；
// workflow 引用了不存在的 action 时，报错看不懂。这里在几秒内全扫一遍。
//
// 覆盖：
//   1. package.json 的 scripts 引用的文件是否存在
//   2. scripts/test-*.mjs 是否都挂到了 npm script（没挂等于永不执行）
//   3. 所有 .mjs / .cjs 能否通过语法解析（node --check）
//   4. workflow 里 `npm run x` / `node <path>` 是否都存在
//   5. workflow 的 uses 是否钉了版本（第三方必须钉 40 位 SHA）
//   6. 每个 workflow 都有 name / on / jobs / permissions / concurrency
//   7. 文档里写的 `npm run x` 是否都存在
import { execFile } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const problems = [];
const warnings = [];
const fail = (scope, msg) => problems.push(`[${scope}] ${msg}`);
const warn = (scope, msg) => warnings.push(`[${scope}] ${msg}`);

const rel = (p) => path.relative(ROOT, p).replace(/\\/g, '/');
const exists = (p) => {
  try {
    return statSync(path.join(ROOT, p)).isFile();
  } catch {
    return false;
  }
};

const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const scripts = pkg.scripts ?? {};

// ---------------------------------------------------------------------------
// 1. scripts 里的 node <file> 必须存在
// ---------------------------------------------------------------------------
const NODE_FILE_RE = /(?:^|\s)node\s+(\.?\/?(?:scripts|test|lib)\/[^\s'"]+)/g;
for (const [name, cmd] of Object.entries(scripts)) {
  for (const m of cmd.matchAll(NODE_FILE_RE)) {
    const file = m[1].replace(/^\.?\//, '');
    if (!exists(file)) fail('package.json', `scripts["${name}"] 引用了不存在的 ${file}`);
  }
}

// ---------------------------------------------------------------------------
// 2. scripts/test-*.mjs 必须挂到 npm script
// ---------------------------------------------------------------------------
// 聚合器不该被单个 script 引用，白名单放行。
const TEST_SCRIPT_EXEMPT = new Set(['test-all.mjs']);
const scriptBlob = JSON.stringify(scripts);
const testScripts = readdirSync(path.join(ROOT, 'scripts'))
  .filter((f) => /^test-[\w-]+\.mjs$/.test(f))
  .filter((f) => !TEST_SCRIPT_EXEMPT.has(f));
const unregistered = testScripts.filter((f) => !scriptBlob.includes(f));
if (unregistered.length) {
  fail('scripts/', `测试脚本没挂到 npm script，CI 不会跑到：${unregistered.join(', ')}`);
}

// ---------------------------------------------------------------------------
// 3. 语法解析（并发 8 个，30 个文件以上串行会拖到十几秒）
// ---------------------------------------------------------------------------
function collect(dir, out = []) {
  for (const entry of readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const p = `${dir}/${entry.name}`;
    if (entry.isDirectory()) collect(p, out);
    else if (/\.(mjs|cjs)$/.test(entry.name)) out.push(p);
  }
  return out;
}

const jsFiles = [...collect('scripts'), ...collect('test')];
const checkSyntax = (file) =>
  new Promise((resolve) => {
    execFile(process.execPath, ['--check', path.join(ROOT, file)], (err, _stdout, stderr) => {
      resolve(err ? { file, err: String(stderr || err.message).trim().split('\n').slice(0, 4).join(' ') } : null);
    });
  });

const queue = [...jsFiles];
const syntaxErrors = [];
await Promise.all(
  Array.from({ length: 8 }, async () => {
    while (queue.length) {
      const file = queue.shift();
      const bad = await checkSyntax(file);
      if (bad) syntaxErrors.push(bad);
    }
  }),
);
for (const e of syntaxErrors) fail('syntax', `${e.file}: ${e.err}`);

// ---------------------------------------------------------------------------
// 4–6. workflow
// ---------------------------------------------------------------------------
const WF_DIR = path.join(ROOT, '.github/workflows');
const wfFiles = readdirSync(WF_DIR).filter((f) => /\.ya?ml$/i.test(f));
const GITHUB_OWNERS = new Set(['actions', 'github']);

for (const wf of wfFiles) {
  const file = rel(path.join(WF_DIR, wf));
  const text = readFileSync(path.join(WF_DIR, wf), 'utf8');
  const lines = text.split('\n');

  // 注释里出现的命令不算引用。
  const live = lines.filter((l) => !l.trim().startsWith('#')).join('\n');

  for (const m of live.matchAll(/npm run ([a-zA-Z0-9:_-]+)/g)) {
    const name = m[1];
    if (!(name in scripts)) fail(file, `引用了不存在的 npm script：\`${name}\``);
  }

  for (const m of live.matchAll(/(?:^|[\s'"=])node\s+((?:\.\/)?(?:scripts|test|lib)\/[^\s'"]+)/g)) {
    const p = m[1].replace(/^\.\//, '');
    if (!exists(p)) fail(file, `引用了不存在的文件：\`${p}\``);
  }

  for (const m of live.matchAll(/uses:\s*([^@\s]+)@(\S+)/g)) {
    const [target, ref] = [m[1], m[2].replace(/["']$/, '')];
    if (target.startsWith('docker://') || target.startsWith('./')) continue;
    const owner = target.split('/')[0].toLowerCase();
    const pinned = /^[0-9a-f]{40}$/i.test(ref);
    if (!pinned && !GITHUB_OWNERS.has(owner)) {
      fail(file, `第三方 action 未钉 SHA：\`${target}@${ref}\`（应写 40 位 commit SHA）`);
    }
    if (!pinned && GITHUB_OWNERS.has(owner) && !/^v\d+(\.\d+)*$/.test(ref)) {
      warn(file, `用了浮动 ref：\`${target}@${ref}\`（官方 action 至少钉到 vN）`);
    }
  }

  // GitHub 只认顶层键；缺一个整个文件就是废的。
  if (!/^name:\s*\S/m.test(text)) fail(file, '缺少顶层 name');
  if (!/^on:/m.test(text)) fail(file, '缺少顶层 on');
  if (!/^jobs:/m.test(text)) fail(file, '缺少顶层 jobs');
  if (!/^permissions:/m.test(text)) fail(file, '缺少顶层 permissions（不写会拿到仓库默认权限）');
  if (!/^concurrency:/m.test(text)) warn(file, '缺少 concurrency（同一分支会并发跑，浪费额度）');
}

// ---------------------------------------------------------------------------
// 7. 文档里写的命令
// ---------------------------------------------------------------------------
for (const doc of ['README.md', 'DEPLOY.md']) {
  if (!exists(doc)) continue;
  const text = readFileSync(path.join(ROOT, doc), 'utf8');
  for (const m of text.matchAll(/npm run ([a-zA-Z0-9:_-]+)/g)) {
    if (!(m[1] in scripts)) warn(doc, `文档写了不存在的命令：\`npm run ${m[1]}\``);
  }
}

// ---------------------------------------------------------------------------
// 输出
// ---------------------------------------------------------------------------
for (const p of problems) console.error('FAIL ' + p);
for (const w of warnings) console.log('warn ' + w);

const summary = [
  '### 仓库结构自检',
  '',
  `扫描：${jsFiles.length} 个 JS 文件 · ${wfFiles.length} 个 workflow · ${Object.keys(scripts).length} 个 npm script`,
  '',
];
if (problems.length) {
  summary.push(`#### ❌ ${problems.length} 项失败`, '', ...problems.map((p) => `- ${p}`), '');
}
if (warnings.length) {
  summary.push(`#### ⚠️ ${warnings.length} 项提示`, '', ...warnings.map((w) => `- ${w}`), '');
}
if (!problems.length && !warnings.length) summary.push('✅ 没有发现问题');
if (process.env.GITHUB_STEP_SUMMARY) {
  const { appendFileSync } = await import('node:fs');
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary.join('\n') + '\n');
}

if (problems.length) {
  console.error(`\n${problems.length} problem(s), ${warnings.length} warning(s)`);
  process.exit(1);
}
console.log(`\nrepo checks ok (${warnings.length} warning(s))`);
