// 仓库卫生检查：拦住「不该进 public 仓库的东西」。
//
// 背景：这是个 **public** 仓库，而值班巡检、事故复盘、数据盘点这类文档很容易
// 顺手 commit 进来 —— 里面有真实域名、管理员邮箱、用户/文件/分享数量、密钥名，
// 等于把生产环境摊在公网上。这类内容对仓库使用者（clone 去自建的人）也毫无
// 价值，只会增加噪音。
//
// 这里把它做成可执行的约束：谁再往仓库里塞「巡检报告 / 生产域名 / 连接串 /
// 日志」都会被 CI 挡住。规则只针对**确实会泄露**的形态，不限制正常文档。
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);

let pass = 0;
let fail = 0;
const problems = [];

function check(name, cond, detail) {
  if (cond) {
    pass += 1;
    console.log('ok   ' + name);
  } else {
    fail += 1;
    problems.push(`${name}${detail ? ` — ${detail}` : ''}`);
    console.log('FAIL ' + name + (detail ? ` — ${detail}` : ''));
  }
}

let files;
try {
  files = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n')
    .filter(Boolean);
} catch (e) {
  console.log('SKIP 不是 git 工作区，跳过仓库卫生检查');
  process.exit(0);
}

/** 本文件自身含规则里的字面量，跳过。 */
const SELF = path.relative(ROOT, fileURLToPath(import.meta.url)).replaceAll('\\', '/');

/** 二进制/依赖类不参与文本扫描。 */
const BINARY_RE = /\.(png|jpe?g|gif|webp|ico|woff2?|ttf|otf|zip|gz|tar|pdf|mp4|wasm)$/i;

/** 明确允许保留的运维文档（部署必需、不含生产数据）。 */
const ALLOWED_DOCS = new Set(['docs/key-rotation.md']);

/**
 * 真实部署的域名与账号。
 *
 * ⚠️ 不写明文：本仓库是 public，把生产域名写进检查脚本本身就是二次泄露
 * （grep 一下就能拿到）。这里用 base64 存两段，运行时解码再拼成正则。
 * GitHub 仓库路径 `LegspCpd/Cloudreve-Worker` 是公开信息，不在此列。
 */
const host = (b64) => Buffer.from(b64, 'base64').toString('utf8');
const PROD_HOST_RE = new RegExp(
  `${host('bGVnc3BjcGQ=')}\\.(top|asia)|${host('bWFyY2g3dGg=')}\\.work`,
  'i',
);

// ---- 1) 文件名层面：报告 / 日志 / 工作区记忆 / 审计快照 -------------------
{
  const badPathPatterns = [
    /\/(inspection|巡检)[-_]?.*\.md$/i,
    /\/(report|复盘|盘点)[-_]?.*\.md$/i,
    /\.log$/i,
    /^\.workbuddy\//,
    /(^|\/)(runs?|audit)[-_]?\d*\.json$/i,
    /(^|\/)probe[-_].*\.ya?ml$/i,
  ];
  const hits = files.filter(
    (f) => f !== SELF && badPathPatterns.some((re) => re.test(f) || re.test(`/${f}`)),
  );
  check('没有巡检/复盘/日志/审计快照入库', hits.length === 0, hits.slice(0, 5).join(', '));
}

// ---- 2) docs/ 只放经过确认的运维文档 -------------------------------------
{
  const docs = files.filter((f) => f.startsWith('docs/') && f.endsWith('.md'));
  const notAllowed = docs.filter((f) => !ALLOWED_DOCS.has(f));
  check(
    'docs/ 下只有白名单文档',
    notAllowed.length === 0,
    `未在白名单：${notAllowed.join(', ')}（要新增文档先改本测试的白名单）`,
  );
}

// ---- 3) 文本内容层面：生产域名 / 连接串 / 私钥 ---------------------------
{
  /** 真实 Neon 连接串：主机名里带随机段，不是文档里的 ep-test 示例。 */
  const connRe = /postgres(?:ql)?:\/\/[^\s'"`]*@ep-(?!test)[a-z0-9-]{8,}/i;
  const privateKeyRe = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;

  const offenders = [];
  for (const f of files) {
    if (f === SELF || BINARY_RE.test(f)) continue;
    const abs = path.join(ROOT, f);
    let st;
    try {
      st = statSync(abs);
    } catch {
      continue; // 已删除但仍在 index 里的情况
    }
    if (!st.isFile() || st.size > 2_000_000) continue;
    let text;
    try {
      text = readFileSync(abs, 'utf8');
    } catch {
      continue;
    }
    if (PROD_HOST_RE.test(text)) offenders.push(`${f}: 生产域名`);
    if (connRe.test(text)) offenders.push(`${f}: 真实数据库连接串`);
    if (privateKeyRe.test(text)) offenders.push(`${f}: 私钥`);
  }
  check('没有生产域名 / 连接串 / 私钥入库', offenders.length === 0, offenders.slice(0, 5).join(' | '));
}

// ---- 4) 文档类不得含运营数据统计（用户数 / 文件数 / 邮箱 / uid）----------
{
  /** 只查 .md：表结构 SQL 里出现 "user" 之类是正常的。 */
  const dataPatterns = [
    /用户[数]\s*[:：]?\s*\d+/,
    /文件[数]\s*[:：]?\s*\d+/,
    /分享[数]\s*[:：]?\s*\d+/,
    /\buid\s*=\s*\d+/i,
    /[a-z0-9._%+-]+@[a-z0-9.-]+\.(top|work|asia)\b/i,
  ];
  const offenders = [];
  for (const f of files) {
    if (f === SELF || !f.endsWith('.md')) continue;
    let text;
    try {
      text = readFileSync(path.join(ROOT, f), 'utf8');
    } catch {
      continue;
    }
    if (dataPatterns.some((re) => re.test(text))) offenders.push(f);
  }
  check('文档里没有运营数据/真实邮箱', offenders.length === 0, offenders.join(', '));
}

// ---- 5) .gitignore 必须挡住本地机密与构建中间物 --------------------------
{
  let gi = '';
  try {
    gi = readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
  } catch {
    /* 没有就报失败 */
  }
  for (const entry of ['.dev.vars', '.env', 'node_modules/', 'dist/', '.workbuddy/']) {
    check(`.gitignore 含 ${entry}`, gi.includes(entry));
  }
}

// ---- 6) 源码里不得硬编码生产域名 ----------------------------------------
{
  const offenders = [];
  for (const f of files) {
    if (f === SELF) continue;
    if (!/^(src|scripts|api|test)\//.test(f)) continue;
    if (BINARY_RE.test(f)) continue;
    let text;
    try {
      text = readFileSync(path.join(ROOT, f), 'utf8');
    } catch {
      continue;
    }
    if (PROD_HOST_RE.test(text)) offenders.push(f);
  }
  check('源码/脚本里没有硬编码生产域名', offenders.length === 0, offenders.join(', '));
}

console.log(`\n${pass} 通过 / ${fail} 失败`);
if (fail) {
  console.log('\n要留档的东西请放本地（.workbuddy/ 已被忽略），不要进仓库：');
  for (const p of problems) console.log(`  · ${p}`);
}
process.exit(fail === 0 ? 0 : 1);
