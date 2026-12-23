#!/usr/bin/env node
/**
 * 隐私 / 信息外泄检查。
 *
 * `scripts/secret-scan.mjs` 管的是「这串字符是不是某家的密钥」。这里管另外
 * 四类同样会把用户信息或内部数据带出去的地方：
 *
 *   1. CI 日志     —— workflow 里把 secrets 直接 echo 出来。日志在公开仓库
 *                     对所有人可见，Actions 的自动打码只覆盖注册过的值，
 *                     拼过、截过、urlencode 过的都会漏。
 *   2. 运行日志     —— console.* 里打 email / ip / token / password。CF 的
 *                     Workers Logs 会把它们原样留下来，运维随手 `wrangler tail`
 *                     就把全站用户的邮箱看了一遍。
 *   3. 第三方上报   —— 代码里出现 analytics / 错误上报 / 埋点域名。网盘存的是
 *                     用户文件，任何外部 beacon 都是隐私事故。
 *   4. 敏感文件     —— 提交了 .env / 私钥 / 证书 / 数据库 dump / 备份目录。
 *
 * 规则分两级：
 *   · fail —— 一定是问题，不需要人工判断。
 *   · warn —— 形态可疑，需要人看一眼（例如日志里打了 email 变量，但可能是
 *             已经在打码后的值）。
 *
 * 纯 Node、无第三方依赖、不出网：与 secret-scan 同一套取舍 —— 外链下载失败
 * 就静默跳过的扫描器，比没有扫描器更糟。
 *
 * 用法：
 *   node scripts/ci/privacy-check.mjs           # fail 级违规返回 1
 *   node scripts/ci/privacy-check.mjs --warn    # warn 也算失败（默认不算）
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const args = new Set(process.argv.slice(2));
const WARN_AS_FAIL = args.has('--warn');

/** 单文件上限：超过的一律是产物或二进制。 */
const MAX_BYTES = 1_500_000;

const SKIP_DIRS = /^(node_modules|dist|dist-server|\.wrangler|frontend|_frontend_src|_fe_tmp|cloud-functions|edgeone-publish|\.git)\//;

/** 允许出现在源码里的第三方域名（自托管项目：应为空）。 */
const TRACKER_HOSTS = [
  'google-analytics.com',
  'googletagmanager.com',
  'analytics.google.com',
  'doubleclick.net',
  'sentry.io',
  'sentry-cdn.com',
  'cloudflareinsights.com',
  'static.cloudflareinsights.com',
  'hotjar.com',
  'mixpanel.com',
  'segment.io',
  'segment.com',
  'posthog.com',
  'amplitude.com',
  'plausible.io',
  'umami.is',
  'hm.baidu.com',
  'cnzz.com',
  'clarity.ms',
  'fullstory.com',
];

/** 必须拦下的文件类型（路径匹配）。 */
const FORBIDDEN_FILES = [
  // .example / .sample / .template 是给人看的空壳，不算泄露
  { re: /(^|\/)\.env(\.|$)/, re2: /\.(example|sample|template|dist)$/, what: 'environment file' },
  { re: /\.(pem|key|p12|pfx|jks|keystore)$/i, what: 'private key / certificate' },
  { re: /(^|\/)id_(rsa|dsa|ecdsa|ed25519)$/, what: 'ssh private key' },
  { re: /(^|\/)\.npmrc$/, what: 'npm auth file (may carry a token)' },
  { re: /(^|\/)\.dev\.vars(\.|$)/, re2: /\.(example|sample|template)$/, what: 'wrangler local secrets' },
  // 迁移脚本是 schema，不是数据；只有显式 dump/backup 才算
  { re: /(^|\/)(dump|backup|snapshot)[^/]*\.sql$/i, what: 'database dump' },
  { re: /\.(cbe|cbe1|cbe2)$/i, what: 'cloudreve encrypted backup' },
];

let failCount = 0;
let warnCount = 0;

function fail(file, msg) {
  failCount += 1;
  console.log(`FAIL [${file}] ${msg}`);
}
function warn(file, msg) {
  warnCount += 1;
  console.log(`warn [${file}] ${msg}`);
}

/** 受版本控制的文件列表。 */
function trackedFiles() {
  const out = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, maxBuffer: 1 << 28 });
  return out
    .toString('utf8')
    .split('\0')
    .filter(Boolean);
}

// Read once and measure the buffer: stat-then-read is a TOCTOU window (the file
// can grow between the two calls), and the size check only exists to skip
// minified bundles without holding them in memory.
function read(file) {
  if (/\.(png|jpe?g|gif|webp|ico|woff2?|ttf|otf|zip|gz|tar|pdf|mp4|wasm|node|map)$/i.test(file)) return null;
  let buf;
  try {
    buf = readFileSync(path.join(ROOT, file));
  } catch {
    return null;
  }
  if (buf.byteLength > MAX_BYTES) return null;
  return buf.toString('utf8');
}

const files = trackedFiles().filter((f) => !SKIP_DIRS.test(f));

// ---------------------------------------------------------------------------
// 1. 敏感文件
// ---------------------------------------------------------------------------
for (const f of files) {
  for (const rule of FORBIDDEN_FILES) {
    if (!rule.re.test(f)) continue;
    if (rule.re2 && rule.re2.test(f)) continue;
    fail(f, `${rule.what} is committed; keep it out of the repo and load it from a secret`);
  }
}

// ---------------------------------------------------------------------------
// 2. CI 日志里直接输出 secrets
// ---------------------------------------------------------------------------
const WORKFLOWS = files.filter((f) => /^\.github\/workflows\/.*\.ya?ml$/.test(f));
/** 会把内容写进日志的命令。 */
const ECHO_CMD = /\b(echo|printf|cat|printenv|env)\b/;

for (const f of WORKFLOWS) {
  const text = read(f);
  if (!text) continue;
  const lines = text.split('\n');
  let inRun = false;
  let runIndent = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const indent = line.match(/^\s*/)[0].length;
    if (/^\s*(run:\s*[|>]|run:\s*\S)/.test(line)) {
      inRun = true;
      runIndent = indent;
      // 单行 run: 也检查
      if (/^\s*run:\s*[^|>]/.test(line)) {
        if (ECHO_CMD.test(line) && /\$\{\{\s*secrets\./.test(line)) {
          fail(f, `line ${i + 1}: secret printed to the job log`);
        }
        inRun = false;
      }
      continue;
    }
    if (inRun && line.trim() !== '' && indent <= runIndent) inRun = false;
    if (!inRun) continue;
    if (!ECHO_CMD.test(line)) continue;
    // ${{ secrets.X }} 直接进 echo
    if (/\$\{\{\s*secrets\./.test(line)) {
      fail(f, `line ${i + 1}: secret printed to the job log`);
      continue;
    }
    // 先把 secret 存进 env 再 echo：看这一步的 env 块有没有引用 secrets
    const stepStart = lines.slice(0, i).join('\n').lastIndexOf('- name:');
    if (stepStart < 0) continue;
    const stepText = lines.slice(0, i).join('\n').slice(stepStart);
    if (/\$\{\{\s*secrets\./.test(stepText) || /\$\{\{\s*github\.token\s*\}\}/.test(stepText)) {
      warn(f, `line ${i + 1}: step holds a secret and echoes output — make sure it is not the secret itself`);
    }
  }
}

// ---------------------------------------------------------------------------
// 3. 运行日志里的个人信息
// ---------------------------------------------------------------------------
const PII_IN_LOG = [
  {
    re: /console\.(log|warn|error|info|debug)\s*\([^)]*\b(user\.?email|\.email|emailAddress)\b/i,
    what: 'logs an email address',
  },
  {
    re: /console\.(log|warn|error|info|debug)\s*\([^)]*\b(password|passwd|secret|accessKey|secretKey|apiKey|authorization)\b/i,
    what: 'logs a credential',
  },
  {
    re: /console\.(log|warn|error|info|debug)\s*\([^)]*\b(clientIp|remoteAddr|x-forwarded-for)\b/i,
    what: 'logs a client IP',
  },
  {
    // 打印整个对象是最常见的一种：字段是后来加的，日志没人回头看。
    re: /console\.(log|warn|error|info|debug)\s*\([^)]*JSON\.stringify\s*\(\s*(user|users|file|files|body|req|request|session|row|rows|settings)\b/i,
    what: 'serialises a whole object into the log — new fields land there unnoticed',
  },
];

for (const f of files) {
  if (!/^src\/.*\.ts$/.test(f)) continue;
  const text = read(f);
  if (!text) continue;
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.includes('secret-scan:allow') || line.includes('privacy:allow')) continue;
    for (const rule of PII_IN_LOG) {
      if (rule.re.test(line)) warn(f, `line ${i + 1}: ${rule.what} — Workers Logs keeps it`);
    }
  }
}

// ---------------------------------------------------------------------------
// 4. 第三方上报 / 埋点域名
// ---------------------------------------------------------------------------
for (const f of files) {
  if (!/\.(ts|tsx|js|mjs|html|json|yml|yaml)$/.test(f)) continue;
  const text = read(f);
  if (!text) continue;
  for (const host of TRACKER_HOSTS) {
    if (!text.includes(host)) continue;
    // 本检查脚本自身列了这些域名，跳过
    if (f === 'scripts/ci/privacy-check.mjs') continue;
    fail(f, `references ${host} — an outbound beacon from a file host is a privacy leak`);
  }
}

// ---------------------------------------------------------------------------
// 5. 硬编码的真实邮箱（排除测试与示例）
// ---------------------------------------------------------------------------
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@(?!example\.|test\.|localhost|invalid\b|cloudreve\.(org|com)|frontend\b)([A-Za-z0-9-]+\.)+[A-Za-z]{2,}\b/g;
for (const f of files) {
  if (!/^src\/.*\.ts$/.test(f)) continue;
  const text = read(f);
  if (!text) continue;
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.includes('privacy:allow') || line.trimStart().startsWith('*') || line.trimStart().startsWith('//')) continue;
    const m = line.match(EMAIL_RE);
    if (m) warn(f, `line ${i + 1}: hard-coded address ${m[0]} — looks like real personal data`);
  }
}

// ---------------------------------------------------------------------------
console.log('');
console.log(`privacy check: ${failCount} failure(s), ${warnCount} warning(s)`);
if (failCount > 0 || (WARN_AS_FAIL && warnCount > 0)) {
  console.log('');
  console.log('FAILED - see the FAIL lines above; each one names the file and the rule it broke:');
  console.log('  · environment file / key  -> remove it from the repo and rotate the credential');
  console.log('  · secret printed in CI    -> read it from env in the step instead of echo/printf');
  console.log('  · tracker host            -> remove the outbound beacon; a file host must not phone home');
  process.exit(1);
}
