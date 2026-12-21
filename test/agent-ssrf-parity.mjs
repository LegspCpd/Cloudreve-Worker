// agent 与主站 SSRF 校验的双向对齐测试。
//
// 背景：agent（从节点）里那份校验是从主站 src/lib/ssrf.ts 简化来的，简化
// 结果漏了三类真实可复现的绕过 —— ① IPv4-in-IPv6 封装（::ffff:、64:ff9b:、
// 2002:、::compat）没拆包；② 域名黑名单正则写错（`.internal` 只能匹配恰好
// 等于 `.internal` 的串，metadata.google.internal 根本拦不住）；③ 只校验
// 初始 URL，fetch 默认跟随 302，公网地址可以重定向进内网。而且响应体会被
// 存成用户自己的网盘文件 —— 这是**能读回内容**的 SSRF，云元数据凭据、内网
// 服务内容都能直接下载回来。
//
// agent 必须保持单文件零依赖，所以主站逻辑是逐行内联的副本；这个测试用
// 同一批攻击向量对两份实现做**双向**判定比对（主站拒的 agent 必拒、主站
// 放的 agent 必放），任何一侧单独改动导致漂移都会直接红。
//
// 跑法：`node test/agent-ssrf-parity.mjs`（CI 的 for f in test/*.mjs 自动收录）
import { build } from 'esbuild';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const AGENT = path.join(ROOT, 'agent', 'cloudreve-node-agent.mjs');

let passed = 0;
let failed = 0;
function check(label, ok, detail = '') {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${label}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${label}${detail ? ` → ${detail}` : ''}`);
  }
}

/** 主站实现（esbuild 现场编译）。 */
async function loadMaster() {
  const outDir = path.join(ROOT, 'node_modules', '.cache', 'agentparity');
  mkdirSync(outDir, { recursive: true });
  const bundlePath = path.join(outDir, 'ssrf.mjs');
  await build({
    entryPoints: [path.join(ROOT, 'src/lib/ssrf.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    outfile: bundlePath,
    logLevel: 'silent',
  });
  const mod = await import(`file://${bundlePath}`);
  return {
    assertSafeRemoteUrl: (raw) => mod.assertSafeRemoteUrl(raw),
  };
}

/** 从 agent 源文件提取 [agent-ssrf-block] 标记之间的代码（跳过标记行本身）。 */
function extractSsrfBlock() {
  const src = readFileSync(AGENT, 'utf8');
  const startMark = '// [agent-ssrf-block:start]';
  const endMark = '// [agent-ssrf-block:end]';
  const s = src.indexOf(startMark);
  const e = src.indexOf(endMark);
  if (s < 0 || e < 0 || e <= s) {
    throw new Error('agent-ssrf-block markers missing in agent source');
  }
  // 标记行可能带尾注，从下一行开始取，到 end 标记行首为止
  return src.slice(src.indexOf('\n', s) + 1, e);
}

/** agent 实现：从源文件提取 [agent-ssrf-block] 标记之间的代码在沙箱里执行。 */
function loadAgent() {
  const block = extractSsrfBlock();
  const sandbox = new Function(
    'ALLOW_PRIVATE_FETCH',
    'dns',
    'fetch',
    `${block}\nreturn { assertSafeRemoteUrl, assertResolvableHost, safeFetch };`,
  );
  return sandbox(false, {}, globalThis.fetch);
}

const master = await loadMaster();
const agent = loadAgent();

const verdict = (fn, url) => {
  try {
    fn(url);
    return 'allow';
  } catch {
    return 'deny';
  }
};

// 用户报告里逐个实测放行的绕过样本 + 主站黑名单的常见形态。
// 注意 127.0.0.1.nip.io 在 URL 级两边都放行（域名不做 URL 级黑名单），
// 拦截发生在 DNS 解析层 —— 见下方 assertResolvableHost 用例。
const ATTACK_VECTORS = [
  'http://[::ffff:7f00:1]/',
  'http://[::ffff:127.0.0.1]/',
  'http://[64:ff9b::7f00:1]/',
  'http://[64:ff9b::127.0.0.1]/',
  'http://[2002:7f00:1::]/',
  'http://[::7f00:1]/',
  'http://[::127.0.0.1]/',
  'http://[2001:0:1111:2222:3333:4444:ff80:fffe]/', // Teredo，末 32 位取反存 127.0.0.1
  'http://metadata.google.internal/',
  'http://metadata/',
  'http://foo.localhost/',
  'http://localhost/',
  'http://foo.internal/',
  'http://foo.local/',
  'http://foo.localdomain/',
  'http://x.home.arpa/',
  'http://169.254.169.254/',
  'http://10.0.0.1/',
  'http://192.168.1.1/',
  'http://172.16.0.1/',
  'http://100.64.0.1/',
  'http://2130706433/', // 127.0.0.1 的十进制伪 IP
  'http://0x7f000001/',
  'http://0177.0.0.1/', // 八进制伪 IP（非标准点分，fail-closed）
  'http://user:pass@1.2.3.4/',
  'http://[fe80::1]/',
  'http://[fc00::1]/',
  'http://[fd00::1]/',
  'http://[ff02::1]/',
  'http://[2001:db8::1]/',
];

const BENIGN_VECTORS = [
  'http://1.2.3.4/',
  'http://8.8.8.8/',
  'http://example.com/',
  'http://example.com:8080/path?q=1',
  'http://[2606:4700::6810:85e5]/',
  'https://example.com/',
];

console.log('[1] 用户报告的绕过样本全部被 agent 拒绝');
for (const url of ATTACK_VECTORS) {
  check(`agent 拒绝 ${url}`, verdict(agent.assertSafeRemoteUrl, url) === 'deny');
}

console.log('[2] 正常 URL 两边都放行');
for (const url of BENIGN_VECTORS) {
  const m = verdict(master.assertSafeRemoteUrl, url);
  const a = verdict(agent.assertSafeRemoteUrl, url);
  check(`一致放行 ${url}`, m === 'allow' && a === 'allow', `master=${m} agent=${a}`);
}

console.log('[3] 全量向量双向判定一致（防漂移主闸）');
for (const url of [...ATTACK_VECTORS, ...BENIGN_VECTORS]) {
  const m = verdict(master.assertSafeRemoteUrl, url);
  const a = verdict(agent.assertSafeRemoteUrl, url);
  check(`判定一致 ${url}`, m === a, `master=${m} agent=${a}`);
}

console.log('[4] agent DNS 解析层：域名解析进私网必须拒绝（nip.io 类）');
const agentWithDns = (records) => {
  const block = extractSsrfBlock();
  const mod = new Function(
    'ALLOW_PRIVATE_FETCH',
    'dns',
    'fetch',
    `${block}\nreturn { assertResolvableHost };`,
  )(false, { lookup: async () => records }, globalThis.fetch);
  return (host) => mod.assertResolvableHost(host);
};

try {
  await agentWithDns([{ address: '127.0.0.1' }])('127.0.0.1.nip.io');
  check('解析到 127.0.0.1 被拒', false, 'was allowed');
} catch {
  check('解析到 127.0.0.1 被拒', true);
}
try {
  await agentWithDns([{ address: '169.254.169.254' }])('metadata.nip.io');
  check('解析到 169.254.169.254 被拒', false, 'was allowed');
} catch {
  check('解析到 169.254.169.254 被拒', true);
}
try {
  await agentWithDns([{ address: '64:ff9b::7f00:1' }])('wrapped.example.com');
  check('解析到 NAT64 封装的回环被拒', false, 'was allowed');
} catch {
  check('解析到 NAT64 封装的回环被拒', true);
}
try {
  await agentWithDns([{ address: '1.2.3.4' }])('public.example.com');
  check('解析到公网 IP 放行', true);
} catch (err) {
  check('解析到公网 IP 放行', false, err.message);
}

console.log('[5] agent safeFetch：302 重定向进内网必须逐跳拦截');
const redirectAgent = (fakeFetch) => {
  const block = extractSsrfBlock();
  return new Function(
    'ALLOW_PRIVATE_FETCH',
    'dns',
    'fetch',
    `${block}\nreturn { safeFetch };`,
  )(
    false,
    { lookup: async () => [{ address: '93.184.216.34' }] },
    fakeFetch,
  );
};

const fakeRedirect = async (url) => {
  // 用 URL 解析 hostname 做精确比较，而非子串匹配（后者会把
  // evil-public.example.com.attacker.tld 之类也当成命中，CodeQL 会告警）。
  const target = String(url);
  let host = '';
  try {
    host = new URL(target).hostname;
  } catch {
    /* 非绝对 URL，按未命中处理 */
  }
  if (host === 'public.example.com') {
    return new Response(null, {
      status: 302,
      headers: { Location: 'http://169.254.169.254/latest/meta-data/' },
    });
  }
  return new Response('ok', { status: 200 });
};
try {
  const res = await redirectAgent(fakeRedirect)('http://public.example.com/file');
  // fake fetch 不会自己跟随重定向，返回的就是 302 本身 —— 说明逐跳校验
  // 没拦住；拦住了应该直接抛 UnsafeRemoteUrlError。
  check('302 到内网被逐跳拦截', false, `returned HTTP ${res.status}`);
} catch {
  check('302 到内网被逐跳拦截', true);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
