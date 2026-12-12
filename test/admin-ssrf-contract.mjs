// 管理端节点测试端点的 SSRF 契约。
//
// 背景：POST /admin/node/test、/node/test/downloader 的 server / aria2.url
// 都来自请求体（管理员可填任意地址）。裸 fetch 等于开一个 SSRF 通道去打内网
// —— 云元数据 169.254.169.254、本地 Redis/etcd 端口等。
// 项目里 lib/ssrf.ts 的 safeFetch 已有完整防护（协议、DNS 解析、逐跳重定向、
// IPv4-in-IPv6 解封装），这些端点必须用它。
//
// 跑法：npm run test:admin-ssrf
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0; let failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
}
const codeOnly = (s) =>
  s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

const src = readFileSync(path.join(ROOT, 'src/routes/admin-content.ts'), 'utf8');
const code = codeOnly(src);

// 1) 引入了 safeFetch
check('import 了 safeFetch', /import \{ safeFetch \} from '\.\.\/lib\/ssrf';/.test(code));

// 2) 三处出站请求全部走 safeFetch，且没有残留的裸 fetch
{
  const safe = [...code.matchAll(/await safeFetch\(/g)].length;
  const raw = [...code.matchAll(/await fetch\(/g)].length;
  check('有 3 处 safeFetch', safe === 3, 'found ' + safe);
  check('没有残留裸 fetch', raw === 0, 'found ' + raw + ' raw fetch');
}

// 3) 三个具体端点逐个确认
for (const [label, re] of [
  ['/node/test 的 ping 走 safeFetch', /safeFetch\(`\$\{server\}\/api\/v4\/slave\/ping`/],
  ['/node/test/downloader 的 aria2 走 safeFetch', /safeFetch\(rpc,/],
  ['/node/test/downloader 的 slave 走 safeFetch', /safeFetch\(`\$\{server\}\/api\/v4\/slave\/download\/test`/],
]) {
  check(label, re.test(code));
}

// 4) safeFetch 本身必须有实质防护（否则这个修复无意义）
{
  const ssrf = readFileSync(path.join(ROOT, 'src/lib/ssrf.ts'), 'utf8');
  check('safeFetch 存在', /export async function safeFetch\(/.test(ssrf));
  check('校验协议/主机', /assertSafeRemoteUrl/.test(ssrf));
  check('解析 DNS 后复查 IP', /resolveAndCheckHost/.test(ssrf));
  check('重定向手动处理（逐跳重校验）', /redirect: 'manual'/.test(ssrf));
  check('阻断私网 IPv4', /isBlockedIpv4/.test(ssrf));
  check('阻断私网 IPv6', /isBlockedIpv6/.test(ssrf));
  check('IPv4-in-IPv6 解封装', /effectiveIp/.test(ssrf));
}

// 5) 正常功能不被破坏：超时与请求体仍保留
{
  const timeouts = [...code.matchAll(/AbortSignal\.timeout\(10000\)/g)].length;
  check('仍设置 10s 超时', timeouts >= 3, 'found ' + timeouts);
  check('aria2 请求体仍完整', /aria2\.getVersion/.test(code));
  check('slave 签名仍保留', /Bearer Cr \$\{sign\}/.test(code));
}

// 6) 同款问题的第 4 处：captcha cap 的 instance URL（来自站点设置）
{
  const site = readFileSync(path.join(ROOT, 'src/routes/site.ts'), 'utf8');
  const siteCode = codeOnly(site);
  check('site.ts 引入了 safeFetch', /import \{ safeFetch \} from '\.\.\/lib\/ssrf';/.test(siteCode));
  check('cap 的 instance 校验走 safeFetch', /safeFetch\(`\$\{instance\}\/\$\{siteKey\}\/siteverify`/.test(siteCode));
  // Turnstile / reCAPTCHA 是硬编码官方域名，不需要额外校验
  // Anchored on the surrounding quotes so the match cannot drift to
  // challenges.cloudflare.com.evil.tld (CodeQL: "missing regular expression anchor").
  check(
    'Turnstile 仍是硬编码官方域名',
    siteCode.includes("'https://challenges.cloudflare.com/turnstile/v0/siteverify'"),
  );
  check(
    'reCAPTCHA 仍是硬编码官方域名',
    siteCode.includes("'https://www.recaptcha.net/recaptcha/api/siteverify'"),
  );
}

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
