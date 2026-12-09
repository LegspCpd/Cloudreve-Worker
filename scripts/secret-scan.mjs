#!/usr/bin/env node
/**
 * 全仓库密钥 / 凭据扫描。
 *
 * 覆盖两层：
 *   1. 当前工作树（git ls-files 里的全部文件）
 *   2. **全部历史 blob**（`git rev-list --objects --all` 去重后逐个扫）
 *      —— 只在历史里出现过的密钥同样算泄露：public 仓库任何人都能翻。
 *
 * 不依赖第三方 action / 二进制：gitleaks、trufflehog 在 CI 里同样要先下载，
 * 出网一抖就是「扫描跳过」，反而给出虚假的安全感。这里纯 Node + git 命令。
 *
 * 规则分两类：
 *   · `strict` —— 命中即失败。AI / 云厂商 / 平台的密钥都有固定前缀，误报率极低。
 *   · `heuristic` —— 只报告不失败。`secret = "xxx"` 这类形态在文档和测试里
 *     大量出现，硬失败会把正常代码挡住；列出来供人工过一遍。
 *
 * 用法：
 *   node scripts/secret-scan.mjs                 # 扫工作树 + 全部历史
 *   node scripts/secret-scan.mjs --worktree      # 只扫工作树（快）
 *   node scripts/secret-scan.mjs --history       # 只扫历史
 *   SCAN_ALLOWLIST=a.js,b.js node scripts/...     # 额外白名单（逗号分隔）
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);

const args = new Set(process.argv.slice(2));
const onlyWorktree = args.has('--worktree');
const onlyHistory = args.has('--history');

/** 单文件最大扫描体积：再大的多半是产物或二进制。 */
const MAX_BYTES = 2_000_000;

/**
 * 命中即失败的规则。
 *
 * 每条都要求足够的长度/熵，避免把文档里的 `sk-xxx` 占位符也算进来 ——
 * 占位符通常很短或是重复字符。
 */
const STRICT_RULES = [
  // ---- AI / 大模型 ----
  { name: 'OpenAI key', re: /\bsk-[A-Za-z0-9]{20,}\b/g },
  { name: 'OpenAI project key', re: /\bsk-proj-[A-Za-z0-9_-]{20,}\b/g },
  { name: 'Anthropic key', re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g },
  { name: 'Google API key', re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { name: 'HuggingFace token', re: /\bhf_[A-Za-z0-9]{30,}\b/g },
  { name: 'Groq key', re: /\bgsk_[A-Za-z0-9]{40,}\b/g },
  { name: 'xAI key', re: /\bxai-[A-Za-z0-9]{40,}\b/g },
  { name: 'Replicate token', re: /\br8_[A-Za-z0-9]{30,}\b/g },
  { name: 'Perplexity key', re: /\bpplx-[A-Za-z0-9]{30,}\b/g },
  { name: 'Cohere key', re: /\b[A-Za-z0-9]{40}\b(?=.*cohere)/gi },
  // ---- 代码托管 / CI ----
  { name: 'GitHub token', re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g },
  { name: 'GitHub fine-grained PAT', re: /\bgithub_pat_[A-Za-z0-9_]{60,}\b/g },
  { name: 'GitLab token', re: /\bglpat-[A-Za-z0-9_-]{20,}\b/g },
  // ---- 云厂商 ----
  { name: 'AWS access key', re: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: 'AWS secret (ctx)', re: /aws_?secret_?access_?key\s*[:=]\s*["']?[A-Za-z0-9/+=]{40}\b/gi },
  { name: 'Alibaba Cloud AK', re: /\bLTAI[0-9A-Za-z]{12,}\b/g },
  { name: 'Tencent Cloud AK', re: /\bAKID[0-9A-Za-z]{32}\b/g },
  { name: 'Cloudflare global key', re: /\bv1\.0-[A-Za-z0-9_-]{40,}\b/g },
  // ---- 支付 / 通讯 ----
  { name: 'Stripe live key', re: /\b[sr]k_live_[A-Za-z0-9]{20,}\b/g },
  { name: 'Slack token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
  { name: 'Discord bot token', re: /\b[MN][A-Za-z\d]{23,}\.[\w-]{6}\.[\w-]{27}\b/g },
  { name: 'Telegram bot token', re: /\b\d{8,10}:AA[A-Za-z0-9_-]{33}\b/g },
  // ---- 数据库 ----
  { name: 'Neon API key', re: /\bnpg_[A-Za-z0-9]{16,}\b/g },
  { name: 'Postgres URI with password', re: /postgres(?:ql)?:\/\/[^\s'"`:@]{2,}:[^\s'"`@]{6,}@[^\s'"`]+/g },
  { name: 'MySQL URI with password', re: /mysql:\/\/[^\s'"`:@]{2,}:[^\s'"`@]{6,}@[^\s'"`]+/g },
  { name: 'Redis URI with password', re: /rediss?:\/\/[^\s:@]{0,32}:[^\s'"`@]{6,}@[^\s'"`]+/g },
  // ---- 私钥 / 证书 ----
  { name: 'Private key block', re: /-----BEGIN (?:RSA |EC |OPENSSH |PGP |DSA )?PRIVATE KEY-----/g },
  // ---- 通用 JWT（长度/段数足够才算；短的是测试样例） ----
  { name: 'JWT (long)', re: /\beyJ[A-Za-z0-9_-]{16,}\.eyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/g },
];

/**
 * 只报告、不判失败的启发式规则。
 * 这些形态在文档/示例里合法出现，机械判定会误伤。
 */
const HEURISTIC_RULES = [
  { name: 'possible hardcoded password', re: /(?:password|passwd|pwd)\s*[:=]\s*["'][^"'{}<>$\s]{8,}["']/gi },
  { name: 'possible hardcoded secret', re: /(?:secret|token|api_?key|access_?key)\s*[:=]\s*["'][A-Za-z0-9_\-+/=]{16,}["']/gi },
];

/**
 * 白名单：占位符、示例、明显的假值。
 * 加一条要有理由，别为了消警告放行真实形态。
 */
const BENIGN = [
  /REPLACE_WITH/i,
  /your[-_]?(?:token|key|secret|password)/i,
  /example\.(?:com|invalid|org)/i,
  /(?:xxx+|X{4,}|\*{6,}|\.\.\.)/,
  /ep-test\d+/i, // 测试里用的假 Neon 主机
  // Neon 官方文档的示例主机名：ep-cool-name-123456 / ep-xxx / ep-example
  /ep-(?:xxx|cool-name|example|random|sample|your)/i,
  // 示例连接串里的占位账号：user:pass / neondb_owner:AbCdEf123 / postgres:password
  /:\s*(?:pass|password|pwd|secret|AbCdEf\d*|[xX]+)@/,
  /\$\{\{?\s*[A-Z_]+\s*\}?\}/, // 变量引用
  /process\.env\./,
  /<[A-Z_]+>/, // 文档占位 <TOKEN>
];

/** 明确允许的文件：本脚本自身、依赖锁文件（哈希不是密钥）。 */
const FILE_ALLOW = new Set([
  path.relative(ROOT, fileURLToPath(import.meta.url)).replaceAll('\\', '/'),
]);
for (const extra of (process.env.SCAN_ALLOWLIST ?? '').split(',')) {
  if (extra.trim()) FILE_ALLOW.add(extra.trim());
}

const BINARY_RE = /\.(png|jpe?g|gif|webp|ico|woff2?|ttf|otf|zip|gz|tar|pdf|mp4|wasm|node)$/i;
const SKIP_RE = /^(node_modules|dist|dist-server|\.wrangler|frontend|_frontend-src)\//;

function isBenign(match) {
  return BENIGN.some((re) => re.test(match));
}

/**
 * 行内放行标记。命中所在行带 `secret-scan:allow` 就跳过 ——
 * 用于上游公开常量（云厂商示例、官方 CLI 的固定 client secret 之类），
 * 比把整个文件加白名单精确得多，不会连带掩盖同文件里的真密钥。
 */
const INLINE_ALLOW = 'secret-scan:allow';

/** 扫描一段文本，返回命中列表。 */
function scanText(text) {
  const hits = [];
  for (const rule of STRICT_RULES) {
    rule.re.lastIndex = 0;
    let m;
    while ((m = rule.re.exec(text)) !== null) {
      const line = matchLine(text, m.index);
      if (!isBenign(m[0]) && !line.includes(INLINE_ALLOW)) {
        hits.push({ kind: 'strict', rule: rule.name, value: m[0] });
      }
      if (m[0].length === 0) break; // 防零宽匹配死循环
    }
  }
  for (const rule of HEURISTIC_RULES) {
    rule.re.lastIndex = 0;
    let m;
    while ((m = rule.re.exec(text)) !== null) {
      const line = matchLine(text, m.index);
      // 变量引用、占位符、文档示例都放过
      if (!isBenign(m[0]) && !isBenign(line) && !line.includes(INLINE_ALLOW)) {
        hits.push({ kind: 'heuristic', rule: rule.name, value: m[0] });
      }
      if (m[0].length === 0) break;
    }
  }
  return hits;
}

function matchLine(text, index) {
  const start = text.lastIndexOf('\n', index) + 1;
  const end = text.indexOf('\n', index);
  return text.slice(start, end === -1 ? text.length : end);
}

/** 打码：只留前后各 4 个字符，避免把密钥再打印到 CI 日志里。 */
function redact(v) {
  const s = String(v);
  if (s.length <= 12) return `${s.slice(0, 2)}…${s.slice(-2)}`;
  return `${s.slice(0, 4)}…${s.slice(-4)} (len ${s.length})`;
}

let strictCount = 0;
let heuristicCount = 0;
const findings = [];

function record(where, hits) {
  for (const h of hits) {
    if (h.kind === 'strict') {
      strictCount += 1;
      findings.push(`[STRICT] ${where} · ${h.rule} · ${redact(h.value)}`);
    } else {
      heuristicCount += 1;
      findings.push(`[check ] ${where} · ${h.rule} · ${redact(h.value)}`);
    }
  }
}

// ---------------------------------------------------------------------------
// 1. 工作树
// ---------------------------------------------------------------------------
if (!onlyHistory) {
  let files = [];
  try {
    files = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
      .split('\n')
      .filter(Boolean);
  } catch {
    console.log('SKIP worktree scan (not a git repository)');
  }
  let scanned = 0;
  for (const f of files) {
    if (FILE_ALLOW.has(f) || BINARY_RE.test(f) || SKIP_RE.test(f)) continue;
    const abs = path.join(ROOT, f);
    let st;
    try {
      st = statSync(abs);
    } catch {
      continue;
    }
    if (!st.isFile() || st.size > MAX_BYTES) continue;
    let text;
    try {
      text = readFileSync(abs, 'utf8');
    } catch {
      continue;
    }
    scanned += 1;
    record(f, scanText(text));
  }
  console.log(`worktree: scanned ${scanned} files.`);
}

// ---------------------------------------------------------------------------
// 2. 全部历史 blob（去重）
// ---------------------------------------------------------------------------
if (!onlyWorktree) {
  let blobs = [];
  try {
    // `<sha> <type> <path>` 每行；只要 blob 的 sha，去重。
    const out = execFileSync('git', ['rev-list', '--objects', '--all'], {
      cwd: ROOT,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
    });
    const shas = new Set();
    for (const line of out.split('\n')) {
      if (!line) continue;
      const sp = line.indexOf(' ');
      if (sp === -1) continue;
      const sha = line.slice(0, sp);
      const p = line.slice(sp + 1);
      if (!p || BINARY_RE.test(p) || SKIP_RE.test(p)) continue;
      shas.add(sha);
    }
    blobs = [...shas];
  } catch (e) {
    console.log(`SKIP history scan (git rev-list failed: ${e?.message || e}）`);
  }

  console.log(`history: ${blobs.length} blobs, scanning…`);
  const CHUNK = 300;
  for (let i = 0; i < blobs.length; i += CHUNK) {
    const batch = blobs.slice(i, i + CHUNK);
    let content;
    try {
      // ⚠️ 必须用 buffer 读：`cat-file --batch` 的输出里混着二进制 blob，
      // 用 utf8 解码会把非法字节替换成 U+FFFD，字节数变了 → `pos += size`
      // 全部错位 → 后面切出来的「内容」是别的文件的片段，报出一堆假命中。
      content = execFileSync('git', ['cat-file', '--batch'], {
        cwd: ROOT,
        input: batch.map((s) => `${s}\n`).join(''),
        encoding: 'buffer',
        maxBuffer: 512 * 1024 * 1024,
      });
    } catch {
      continue;
    }
    // 解析 `sha blob <size>\n<content>\n` 流。全程按字节走，最后再 latin1 转
    // 字符串（1 字节 = 1 字符，索引不变，正则照样能匹配 ASCII 密钥）。
    let pos = 0;
    for (const sha of batch) {
      const nl = content.indexOf(0x0a, pos);
      if (nl === -1) break;
      const header = content.subarray(pos, nl).toString('latin1');
      const mm = header.match(/ blob (\d+)$/);
      pos = nl + 1;
      if (!mm) {
        // missing / ambiguous：这一条没有内容块
        continue;
      }
      const size = Number(mm[1]);
      if (size === 0) {
        pos += 1; // 空 blob 后面还有一个换行
        continue;
      }
      if (size > MAX_BYTES) {
        pos += size + 1;
        continue;
      }
      const body = content.subarray(pos, pos + size).toString('latin1');
      pos += size + 1;
      record(`history:${sha.slice(0, 8)}`, scanText(body));
    }
  }
}

// ---------------------------------------------------------------------------
// 报告
// ---------------------------------------------------------------------------
const uniq = [...new Set(findings)];
if (uniq.length === 0) {
  console.log('\n✅ no secrets or credentials found.');
  process.exit(0);
}

console.log(`\nfound ${uniq.length} issue(s) - ${strictCount} strict, ${heuristicCount} needs review:\n`);
for (const line of uniq.slice(0, 200)) console.log(`  ${line}`);
if (uniq.length > 200) console.log(`  … and ${uniq.length - 200} more`);

if (strictCount > 0) {
  console.log('\n✘ Confirmed secret leak - must be handled:');
  console.log('  1. Revoke the key on the provider right away (rotating beats deleting files)');
  console.log('  2. Remove it from the worktree AND from history (git filter-repo)');
  console.log('  3. Keep real config in GitHub Secrets / .dev.vars (already gitignored)');
  process.exit(1);
}

console.log('\n⚠️ Only items needing review - not failing. Add confirmed fakes to BENIGN.');
process.exit(0);
