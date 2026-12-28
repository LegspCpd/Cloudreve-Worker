#!/usr/bin/env node
/**
 * Cloudreve 从节点 Agent（参考实现，零依赖）。
 *
 * 作用：让 Cloudreve-Worker 的「节点存储策略」把文件写到这台机器的磁盘上。
 * 协议与官方 Cloudreve 从机（`/api/v4/slave/*`）一致，所以官方从机也能用；
 * 这个脚本只是为了「懒得装第二个 Cloudreve」的场景 —— 单文件，直接 node 跑。
 *
 * 用法：
 *   NODE_NODE_SECRET=xxx node agent/cloudreve-node-agent.mjs --root /data/cloudreve
 *
 * 参数（也可用同名大写环境变量）：
 *   --root     文件根目录，默认 ./data
 *   --port     监听端口，默认 8666
 *   --secret   主→从 HMAC 密钥，**必填**，要与管理后台「节点密钥」一致
 *   --allow-private-fetch  允许远程下载抓内网/回环地址（默认禁止，做内网源时用）
 *   --host     监听地址，默认 0.0.0.0
 *   --node-id  本节点 id（只用于日志，校验时不比对）
 *
 * 反向代理记得：① 走 HTTPS；② 放开 PUT/POST/DELETE；
 * ③ 关闭请求体大小限制（默认 nginx 1MB 会让大文件分片失败）；
 * ④ 不要改写路径（签名是对路径算的）。
 */
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import zlib from 'node:zlib';

// ---------------------------------------------------------------------------
// 配置
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      out[key] = next;
      i += 1;
    } else {
      out[key] = 'true';
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const env = process.env;

/**
 * 允许抓取内网 / 回环地址。
 *
 * 默认禁止：远程下载是「服务端替用户去抓 URL」，不拦就能打内网服务。但如果
 * 这台节点的用途就是拉内网 NAS / 局域网源，可以显式打开（`--allow-private-fetch`
 * 或 `NODE_ALLOW_PRIVATE_FETCH=1`），风险自负。端到端测试也用它来连本地假服务器。
 */
const ALLOW_PRIVATE_FETCH =
  args['allow-private-fetch'] === 'true' || env.NODE_ALLOW_PRIVATE_FETCH === '1';

const ROOT = path.resolve(args.root ?? env.NODE_ROOT ?? './data');
const PORT = Number(args.port ?? env.NODE_PORT ?? 8666);
const HOST = args.host ?? env.NODE_HOST ?? '0.0.0.0';
const SECRET = args.secret ?? env.NODE_SECRET ?? env.NODE_NODE_SECRET ?? '';
const NODE_ID = args['node-id'] ?? env.NODE_ID ?? '0';

/**
 * 视频转码（edge 自建任务类型）。
 *
 * --enable-transcode / NODE_ENABLE_TRANSCODE=1 才接任务；FFmpeg 路径用
 * --ffmpeg-path / NODE_FFMPEG_PATH 覆盖（默认 PATH 里找 `ffmpeg`）。
 * 转码是重 CPU 操作，跑在节点这台真实服务器上；产物经主站下发的
 * 预签名 PUT URL 直接进对象存储桶，不在节点磁盘驻留。
 */
const ENABLE_TRANSCODE =
  args['enable-transcode'] === 'true' || env.NODE_ENABLE_TRANSCODE === '1';
const FFMPEG_PATH = args['ffmpeg-path'] ?? env.NODE_FFMPEG_PATH ?? 'ffmpeg';
const TRANSCODE_MAX_SOURCE_BYTES = 8 * 1024 * 1024 * 1024; // 源文件上限 8GB
const TRANSCODE_MAX_OUTPUT_BYTES = 5 * 1024 * 1024 * 1024; // 单 PUT 上限 5GB（R2/S3 限制）

if (!SECRET) {
  console.error('[node-agent] 缺少 --secret（或环境变量 NODE_SECRET）');
  process.exit(1);
}

fs.mkdirSync(ROOT, { recursive: true });

// ---------------------------------------------------------------------------
// 签名（与 Go pkg/auth 逐字一致）
// ---------------------------------------------------------------------------

/** Go 的 json.Marshal 默认开启 HTML 转义：< > & 要转成 \u003c \u003e \u0026 */
function goJson(value) {
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (ch) => {
    return '\\u' + ch.codePointAt(0).toString(16).padStart(4, '0');
  });
}

/** base64url，**保留** = 填充（Go 用 base64.URLEncoding） */
function base64Url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
}

function signContent(content, expires) {
  const mac = crypto.createHmac('sha256', SECRET).update(Buffer.from(`${content}:${expires}`, 'utf8')).digest();
  return `${base64Url(mac)}:${expires}`;
}

/** Go 的 textproto.CanonicalMIMEHeaderKey：每段首字母大写、其余小写 */
function canonicalHeader(name) {
  return name
    .split('-')
    .map((part) => (part ? part[0].toUpperCase() + part.slice(1).toLowerCase() : part))
    .join('-');
}

function signedHeaderString(headers) {
  return Object.entries(headers)
    .map(([k, v]) => [canonicalHeader(k), Array.isArray(v) ? v[0] : v])
    .filter(([k]) => k.startsWith('X-Cr-') && k !== 'X-Cr-Filename')
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
}

function timingSafeEqual(a, b) {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

/**
 * 校验签名。规则同上游 `middleware.SignRequired`：
 *   PUT/POST/PATCH → 签请求头（正文参与，分片上传正文不参与）
 *   GET/HEAD/DELETE → 签 URL 的 `?sign=`（只签路径）
 */
function verify(req, url, rawBody) {
  const method = req.method.toUpperCase();
  const signHeader = req.headers.authorization ?? '';
  const querySign = url.searchParams.get('sign') ?? '';

  let provided;
  let expected;

  if (method === 'PUT' || method === 'POST' || method === 'PATCH') {
    if (!signHeader.startsWith('Bearer Cr ')) {
      return 'authorization header is missing';
    }
    provided = signHeader.slice('Bearer Cr '.length);
    // `POST /api/v4/slave/upload/:id` 不签正文（pkg/auth.isUploadDataRequest）
    const isUploadData = url.pathname.includes('/api/v4/slave/upload/') && method !== 'PUT';
    const body = isUploadData ? '' : rawBody.toString('utf8');
    const content = goJson({
      Path: decodePath(url.pathname),
      Header: signedHeaderString(req.headers),
      Body: body,
    });
    expected = content;
  } else {
    if (!querySign) return 'sign is missing in query';
    provided = querySign;
    expected = decodePath(url.pathname);
  }

  const idx = provided.lastIndexOf(':');
  if (idx < 0) return 'invalid sign format';
  const expires = Number(provided.slice(idx + 1));
  if (!Number.isFinite(expires) || expires === 0) return 'expire timestamp is missing';
  if (expires < Math.floor(Date.now() / 1000)) return 'signature expired';

  const want = signContent(expected, expires);
  if (!timingSafeEqual(want, provided)) return 'invalid sign';
  return null;
}

function decodePath(pathname) {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return pathname;
  }
}

// ---------------------------------------------------------------------------
// 文件工具
// ---------------------------------------------------------------------------

let realRootCache = null;

/** ROOT 解开符号链接后的真实路径（缓存一次）。 */
function realRoot() {
  if (realRootCache === null) realRootCache = fs.realpathSync(ROOT);
  return realRootCache;
}

/**
 * 把符号链接解开后再做一次 containment 校验。
 *
 * 字符串前缀检查挡不住「根目录里有个指向 /etc 的符号链接」：`link/passwd`
 * 解析出来是 `ROOT/link/passwd`，前缀对得上，真实文件却在根外。目标还不存在
 * 时（新建文件）逐级退到最近的已存在父目录再校验。
 */
function assertRealInRoot(abs) {
  let probe = abs;
  const tail = [];
  for (;;) {
    let real;
    try {
      real = path.join(fs.realpathSync(probe), ...tail.reverse());
    } catch (e) {
      if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw e;
      const parent = path.dirname(probe);
      if (parent === probe) throw new Error('path escapes node root');
      tail.push(path.basename(probe));
      probe = parent;
      continue;
    }
    const root = realRoot();
    if (real !== root && !real.startsWith(root + path.sep)) {
      throw new Error('path escapes node root');
    }
    return;
  }
}

/** 相对路径 → 绝对路径，并做 containment 校验（不许 ../ 或符号链接逃出 ROOT）。 */
function resolveInRoot(rel) {
  const clean = String(rel ?? '').replace(/^\/+/, '');
  const abs = path.resolve(ROOT, clean);
  const base = ROOT.endsWith(path.sep) ? ROOT : ROOT + path.sep;
  if (abs !== ROOT && !abs.startsWith(base)) {
    throw new Error('path escapes node root');
  }
  assertRealInRoot(abs);
  return abs;
}

function decodeSrc(src) {
  // base64url，可能带 = 填充
  const normalized = src.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(normalized, 'base64').toString('utf8');
}

async function readBody(req, limit = Infinity) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limit) throw new Error('request body too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function send(res, status, payload, headers = {}) {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': typeof payload === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    ...headers,
  });
  res.end(body);
}

function sendEnvelope(res, code, msg = '', data = null) {
  send(res, 200, { code, msg, data });
}

// ---------------------------------------------------------------------------
// 上传会话
// ---------------------------------------------------------------------------

/** sessionId → { abs, size, chunkSize, received:Set<number>, overwrite } */
const sessions = new Map();
const SESSION_TTL = 24 * 3600 * 1000;

function gcSessions() {
  const now = Date.now();
  for (const [id, s] of sessions) {
    if (now - s.createdAt > SESSION_TTL) sessions.delete(id);
  }
}

// ---------------------------------------------------------------------------
// 任务（主站分派过来，在后台跑）
// ---------------------------------------------------------------------------

/** nodeTaskId → { type, state, status, error, createdAt } */
const tasks = new Map();
let taskSeq = 1;
const TASK_TTL = 24 * 3600 * 1000;

function gcTasks() {
  const now = Date.now();
  for (const [id, t] of tasks) {
    if (now - t.createdAt > TASK_TTL) tasks.delete(id);
  }
}

/**
 * 反向调用主站的 `/api/v4/slave/*`。
 *
 * 签名与主站打过来时同款（同一个 secret），只是方向相反：节点当客户端。
 * 主站靠 `X-Cr-Node-Id` + HMAC 认这台机器，所以这两个头必须带上。
 */
async function masterRpc(masterSiteUrl, method, path, payload, nodeId) {
  const base = String(masterSiteUrl || '').replace(/\/+$/, '');
  if (!base) throw new Error('task state has no master_site_url');
  const target = new URL(`/api/v4/slave/${path.replace(/^\/+/, '')}`, base);
  const bodyText = payload === undefined ? '' : JSON.stringify(payload);
  const expires = Math.floor(Date.now() / 1000) + 300;
  const headers = {
    'X-Cr-Node-Id': String(nodeId ?? 0),
    'X-Cr-Site-Id': 'node-agent',
    'X-Cr-Site-Url': base,
    'X-Cr-Version': 'node-agent',
  };
  const content = goJson({ Path: target.pathname, Header: signedHeaderString(headers), Body: bodyText });
  const sign = signContent(content, expires);
  const res = await fetch(target.toString(), {
    method,
    headers: {
      ...headers,
      Authorization: `Bearer Cr ${sign}`,
      'Content-Type': 'application/json; charset=utf-8',
    },
    ...(payload === undefined ? {} : { body: bodyText }),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json) throw new Error(`master returned HTTP ${res.status}`);
  if (json.code !== 0) throw new Error(`master returns code ${json.code}: ${json.msg ?? ''}`);
  return json.data;
}

// [agent-ssrf-block:start] —— test/agent-ssrf-parity.mjs 提取本段与主站做双向比对
// ---------------------------------------------------------------------------
// SSRF 校验 —— 与主站 src/lib/ssrf.ts 逐行对齐（含 CVE-2026-79913 修复）
//
// 之前的简化版拦不住三类绕过（均为实际可复现的 SSRF）：
//   ① IPv4 藏在 IPv6 里：`[::ffff:7f00:1]`、`[64:ff9b::7f00:1]`（NAT64）、
//      `[2002:7f00:1::]`（6to4）、`[::7f00:1]`（IPv4-compatible）—— 判断
//      IPv6 段时没把封装拆出来，实际路由会解包到 127.0.0.1；
//   ② 域名正则写错：`^(localhost|\.localhost|.*\.local|\.internal)$` 要求
//      字符串以 `.internal` 结尾且**整段**匹配，`metadata.google.internal`
//      这种真实元数据域名根本进不了名单（还有 `127.0.0.1.nip.io`）；
//   ③ 只校验初始 URL：fetch 默认跟随 302，公网地址可以 302 到内网。
// 这里的算法必须与主站保持一致 —— `test/agent-ssrf-parity.mjs` 用同一批
// 攻击向量对两份实现做双向比对，漂移会直接红。
// ---------------------------------------------------------------------------

function ipv4ToInt(parts) {
  return ((parts[0] << 24) >>> 0) + (parts[1] * 0x10000) + (parts[2] * 0x100) + parts[3];
}

function parseIpv4(raw) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(raw);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((n) => n > 255)) return null;
  return parts;
}

function parseIpv6(raw) {
  let s = raw;
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
  if (!s.includes(':')) return null;
  const v4Tail = /^(.*:)(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(s);
  if (v4Tail) {
    const quad = parseIpv4(v4Tail[2]);
    if (!quad) return null;
    const hi = ((quad[0] << 8) | quad[1]).toString(16);
    const lo = ((quad[2] << 8) | quad[3]).toString(16);
    s = `${v4Tail[1]}${hi}:${lo}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 2 && missing < 0) return null;
  const groups = halves.length === 2 ? [...head, ...Array(missing).fill('0'), ...tail] : head;
  if (groups.length !== 8) return null;
  const out = [];
  for (const g of groups) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null;
    out.push(Number.parseInt(g, 16));
  }
  return out;
}

function hextetsToIpv4(hi, lo) {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

/**
 * 把「封装了 IPv4 的 IPv6」还原成那个 IPv4 字符串（对齐主站 effectiveIp）：
 * IPv4-mapped `::ffff:a.b.c.d`、NAT64 `64:ff9b::/96`、IPv4-compat `::/96`、
 * 6to4 `2002::/16`、Teredo `2001:0::/32`（末 32 位按位取反）。
 */
function effectiveIp(raw) {
  const v4 = parseIpv4(raw);
  if (v4) return raw;
  const h = parseIpv6(raw);
  if (!h) return raw;
  const [h0, h1, h2, h3, h4, h5, h6, h7] = h;
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0xffff) {
    return hextetsToIpv4(h6, h7);
  }
  if (h0 === 0x64 && h1 === 0xff9b && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
    return hextetsToIpv4(h6, h7);
  }
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0) {
    if (h6 === 0 && h7 <= 1) return raw; // :: / ::1 本身就是特殊地址，别当 IPv4
    return hextetsToIpv4(h6, h7);
  }
  if (h0 === 0x2002) return hextetsToIpv4(h1, h2);
  if (h0 === 0x2001 && h1 === 0x0000) {
    return hextetsToIpv4(h6 ^ 0xffff, h7 ^ 0xffff);
  }
  return raw;
}

function isBlockedIpv4(dotted) {
  const parts = parseIpv4(dotted);
  if (!parts) return false;
  const n = ipv4ToInt(parts);
  const inRange = (base, bits) => {
    const b = ipv4ToInt(parseIpv4(base));
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (n & mask) === (b & mask);
  };
  return (
    inRange('0.0.0.0', 8) ||
    inRange('10.0.0.0', 8) ||
    inRange('100.64.0.0', 10) ||
    inRange('127.0.0.0', 8) ||
    inRange('169.254.0.0', 16) ||
    inRange('172.16.0.0', 12) ||
    inRange('192.0.0.0', 24) ||
    inRange('192.0.2.0', 24) ||
    inRange('192.88.99.0', 24) ||
    inRange('192.168.0.0', 16) ||
    inRange('198.18.0.0', 15) ||
    inRange('198.51.100.0', 24) ||
    inRange('203.0.113.0', 24) ||
    inRange('224.0.0.0', 4) ||
    inRange('240.0.0.0', 4)
  );
}

function isBlockedIpv6(raw) {
  const h = parseIpv6(raw);
  if (!h) return false;
  const h0 = h[0];
  const allZeroExceptLast = h.slice(0, 7).every((x) => x === 0);
  if (allZeroExceptLast && (h[7] === 0 || h[7] === 1)) return true;
  if ((h0 & 0xfe00) === 0xfc00) return true;
  if ((h0 & 0xffc0) === 0xfe80) return true;
  if ((h0 & 0xff00) === 0xff00) return true;
  if (h0 === 0x2001 && h[1] === 0x0db8) return true;
  return false;
}

const BLOCKED_HOST_SUFFIXES = ['localhost', '.localhost', '.local', '.internal', '.localdomain', '.home.arpa'];

function isBlockedHostname(host) {
  const h = host.toLowerCase().replace(/\.$/, '');
  if (h === '') return true;
  if (h === 'metadata.google.internal' || h === 'metadata') return true;
  if (BLOCKED_HOST_SUFFIXES.some((s) => (s.startsWith('.') ? h.endsWith(s) : h === s))) return true;
  // 纯数字 / 0x 十六进制的「伪 IP」（2130706433 = 127.0.0.1、0x7f000001）：
  // 标准点分十进制解析不出来就一律拒绝，浏览器会替我们把它解释成 IP。
  const looksLikeNumericHost = /^[\d.]+$/.test(h) || /^0x[0-9a-f]+$/i.test(h);
  if (looksLikeNumericHost) {
    if (!parseIpv4(h)) return true;
    return isBlockedIpv4(h);
  }
  return false;
}

/**
 * 从机侧的 SSRF 兜底检查，行为对齐主站 assertSafeRemoteUrl：
 * 拆封装、全量 CIDR、域名黑名单、伪 IP 主机名、拒绝带凭据的 URL。
 */
function assertSafeRemoteUrl(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    throw new Error('invalid remote url');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error('only http(s) is allowed');
  }
  if (u.username || u.password) {
    throw new Error('url must not contain credentials');
  }
  if (ALLOW_PRIVATE_FETCH) return u;
  const host = u.hostname;
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  if (parseIpv4(bare)) {
    if (isBlockedIpv4(bare)) throw new Error('refusing to fetch a private/loopback address');
    return u;
  }
  if (bare.includes(':')) {
    const inner = effectiveIp(bare);
    if (parseIpv4(inner)) {
      if (isBlockedIpv4(inner)) throw new Error('refusing to fetch a private/loopback address');
      return u;
    }
    if (isBlockedIpv6(bare)) throw new Error('refusing to fetch a private address');
    return u;
  }
  if (isBlockedHostname(bare)) throw new Error('refusing to fetch a local/internal hostname');
  return u;
}

/**
 * 解析后校验（连接侧）：域名必须在真正连接前解析 A/AAAA 并逐条检查，
 * 防「域名解析到 127.0.0.1 / 169.254.169.254」的 DNS rebinding。
 * （校验与连接各解析一次仍有 TOCTOU 窗口，主站同样如此 —— 纵深一层。）
 */
async function assertResolvableHost(hostname) {
  if (ALLOW_PRIVATE_FETCH) return;
  const bare = hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
  if (parseIpv4(bare) || bare.includes(':')) return; // IP 字面量，URL 级已判
  let addresses = [];
  try {
    addresses = await dns.lookup(bare, { all: true });
  } catch {
    throw new Error('remote hostname could not be resolved');
  }
  if (addresses.length === 0) throw new Error('remote hostname has no dns records');
  for (const { address } of addresses) {
    const inner = effectiveIp(address);
    if (parseIpv4(inner)) {
      if (isBlockedIpv4(inner)) throw new Error('remote hostname resolves to a private address');
      continue;
    }
    if (isBlockedIpv6(address)) throw new Error('remote hostname resolves to a private ipv6 address');
  }
}

/** 允许跟随的最大重定向跳数（与主站 safeFetch 一致）。 */
const MAX_REDIRECTS = 5;

/**
 * 带 SSRF 校验的 fetch：redirect: 'manual' + **逐跳**重新校验。
 * fetch 默认自动跟随 302，公网地址可以一跳 302 到 `http://169.254.169.254/`。
 */
async function safeFetch(raw, init = {}) {
  let current = assertSafeRemoteUrl(raw).toString();
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertResolvableHost(new URL(current).hostname);
    const res = await fetch(current, { ...init, redirect: 'manual' });
    const isRedirect = res.status >= 300 && res.status < 400;
    const location = isRedirect ? res.headers.get('Location') : null;
    if (!isRedirect || !location) return res;
    let next;
    try {
      next = new URL(location, current).toString();
    } catch {
      throw new Error('redirected to an invalid url');
    }
    current = assertSafeRemoteUrl(next).toString();
    try {
      await res.body?.cancel();
    } catch {
      /* 丢弃上一跳响应体，避免连接泄漏 */
    }
  }
  throw new Error('too many redirects');
}

/** 远端文件大小：HEAD 拿不到就用 Range 探测（CDN 常见）。全部走 safeFetch。 */
async function remoteSize(url) {
  const head = await safeFetch(url, { method: 'HEAD' }).catch(() => null);
  const size = head?.ok ? Number(head.headers.get('content-length')) : 0;
  if (Number.isSafeInteger(size) && size > 0) return size;
  const probe = await safeFetch(url, { method: 'GET', headers: { Range: 'bytes=0-0' } });
  await probe.body?.cancel();
  if (!probe.ok) return 0;
  const total = probe.status === 206
    ? Number(probe.headers.get('content-range')?.split('/')[1])
    : Number(probe.headers.get('content-length'));
  return Number.isSafeInteger(total) && total > 0 ? total : 0;
}
// [agent-ssrf-block:end]

/** 把 downloader 子对象里的凭据（token / password / secret）清空。状态接口回显时用。 */
function maskSecretsDeep(v) {
  if (Array.isArray(v)) return v.map(maskSecretsDeep);
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, x] of Object.entries(v)) {
      out[k] = /token|password|secret|pass/i.test(k) ? '' : maskSecretsDeep(x);
    }
    return out;
  }
  return v;
}
/** 状态接口回显的 state：下载器凭据（aria2 token / qBittorrent 密码）不回显。解析失败返回空串。 */
function redactTaskState(stateRaw) {
  try {
    const obj = JSON.parse(stateRaw);
    if (obj && typeof obj === 'object' && obj.downloader) obj.downloader = maskSecretsDeep(obj.downloader);
    return JSON.stringify(obj);
  } catch {
    return '';
  }
}

/** 后台跑一个任务，状态写进 tasks 表。 */
function startTask(type, stateRaw) {
  gcTasks();
  const id = taskSeq++;
  tasks.set(id, { type, state: stateRaw, status: 'processing', createdAt: Date.now() });
  console.log(`[node-agent] 接任务 #${id} ${type}`);

  (async () => {
    try {
      if (type === 'remote_download') {
        const st = JSON.parse(stateRaw);
        const size = await remoteSize(st.url);
        if (!size) throw new Error('remote file size is unknown');
        await withTaskUpload(st, size, undefined, async (session) => {
          const tmp = tmpPathFor(`download_${id}`);
          try {
            const res = await safeFetch(st.url);
            const written = await saveResponse(res, tmp, size);
            if (written !== size) throw new Error(`downloaded ${written} bytes but expected ${size}`);
            await publishTaskFile(st, session, tmp, size);
          } finally {
            await fsp.rm(tmp, { force: true }).catch(() => {});
          }
        });
      } else if (type === 'transcode') {
        await runTranscodeTask(JSON.parse(stateRaw), id);
      } else if (type === 'slave_create_archive') {
        await runCreateArchiveTask(JSON.parse(stateRaw), id);
      } else if (type === 'slave_extract_archive') {
        await runExtractArchiveTask(JSON.parse(stateRaw), id);
      } else {
        throw new Error(`unsupported task type: ${type}`);
      }
      const t = tasks.get(id);
      if (t) t.status = 'completed';
    } catch (err) {
      const t = tasks.get(id);
      if (t) {
        t.status = 'error';
        t.error = err.message;
      }
      console.error(`[node-agent] 任务 #${id} 失败：`, err.message);
    }
  })();

  return id;
}

// ---------------------------------------------------------------------------
// 视频转码（edge 自建任务类型）
// ---------------------------------------------------------------------------

/** 按画质档取目标高度（与主站 WorkflowService.TRANSCODE_PRESETS 一致）。 */
const TRANSCODE_PRESETS = { '480p': 480, '720p': 720, '1080p': 1080 };

function tmpPathFor(name) {
  return path.join(ROOT, `_task_tmp_${crypto.randomUUID()}_${name}`);
}

async function saveResponse(res, file, maxBytes) {
  if (!res.ok || !res.body) throw new Error(`source returned HTTP ${res.status}`);
  let seen = 0;
  const limit = new Transform({
    transform(chunk, _encoding, cb) {
      seen += chunk.length;
      if (seen > maxBytes) return cb(new Error(`source exceeds ${maxBytes} bytes`));
      cb(null, chunk);
    },
  });
  // Propagate source and counter errors and close the file before cleanup.
  await pipeline(Readable.fromWeb(res.body), limit, fs.createWriteStream(file, { flags: 'wx' }));
  return seen;
}

async function withTaskUpload(st, size, mimeType, write) {
  const session = await masterRpc(st.master_site_url, 'PUT', 'statelessUpload/prepare', {
    upload_request: { props: { uri: st.dst, size, mime_type: mimeType } },
    user_id: st.user_id,
  }, st.node_id);
  const sessionId = session?.Props?.UploadSessionID;
  if (!sessionId) throw new Error('master did not return a usable upload session');
  try {
    await write(session);
  } catch (error) {
    await masterRpc(st.master_site_url, 'POST', 'statelessUpload/failed', {
      upload_session: { Props: { UploadSessionID: sessionId } }, user_id: st.user_id,
    }, st.node_id).catch(() => {});
    throw error;
  }
}

// ETags are opaque values in XML text, never markup. Keep quotes intact.
const xmlTextEntities = { '&': '&amp;', '<': '&lt;', '>': '&gt;' };
function partETag(value) {
  return value.replace(/[&<>]/g, ch => xmlTextEntities[ch]);
}

// Some providers send whitespace while assembling the object, then an XML
// error with HTTP 200. Require the result itself to be the complete envelope.
function hasCompletedMerge(xml) {
  const body = xml.trim().replace(/^<\?xml\s[^?]*\?>\s*/, '');
  const root = /^<((?:[\w.-]+:)?CompleteMultipartUploadResult)(?:\s[^<>]*?)?(\/?)>/.exec(body);
  if (!root) return false;
  if (root[2]) return root[0].length === body.length;
  return body.endsWith('</' + root[1] + '>');
}

async function publishTaskFile(st, session, file, size) {
  const props = session.Props;
  const sessionId = props.UploadSessionID;
  if (!props.UploadUrls?.length) {
    if (!props.SavePath || (props.Driver && !['local', 'remote'].includes(props.Driver))) {
      throw new Error('task requires a direct upload policy or storage on this node');
    }
    const savePath = props.SavePath;
    const abs = resolveInRoot(savePath);
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    await fsp.rename(file, abs);
    await masterRpc(st.master_site_url, 'POST', 'statelessUpload/complete', {
      upload_session: { Props: { UploadSessionID: sessionId } }, user_id: st.user_id,
    }, st.node_id);
    sessions.delete(sessionId);
    return;
  }

  const driver = props.Driver;
  const drive = driver === 'onedrive';
  const chunkSize = session.ChunkSize || size;
  const count = Math.ceil(size / chunkSize);
  if (!driver || !session.CallbackSecret || !Number.isSafeInteger(chunkSize) || chunkSize <= 0 ||
      !Array.isArray(props.UploadUrls) || props.UploadUrls.length !== (drive ? 1 : count) ||
      (!drive && !props.CompleteURL)) {
    throw new Error('master returned incomplete direct upload credentials');
  }
  const parts = [];
  const contentType = 'application/octet-stream';
  for (let i = 0; i < count; i++) {
    const start = i * chunkSize;
    const end = Math.min(size, start + chunkSize) - 1;
    const response = await fetch(props.UploadUrls[drive ? 0 : i], {
      method: 'PUT', redirect: 'error', duplex: 'half',
      body: fs.createReadStream(file, { start, end }),
      headers: {
        'Content-Type': contentType, 'Content-Length': String(end - start + 1),
        ...(drive ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
      },
    });
    await response.body?.cancel();
    if (!response.ok || (drive && (response.status === 202) !== (i + 1 < count))) {
      throw new Error(`unexpected storage response for part ${i + 1}: HTTP ${response.status}`);
    }
    if (!drive) {
      const tag = response.headers.get('etag');
      if (!tag) throw new Error(`missing ETag for part ${i + 1}`);
      const escaped = partETag(tag);
      parts.push(`<Part><PartNumber>${i + 1}</PartNumber><ETag>${escaped}</ETag></Part>`);
    }
  }
  if (!drive) {
    const merge = await fetch(props.CompleteURL, {
      method: 'POST', redirect: 'error', headers: { 'Content-Type': contentType },
      body: `<CompleteMultipartUpload>${parts.join('')}</CompleteMultipartUpload>`,
    });
    // CompleteMultipartUpload can report a storage error inside an HTTP 200.
    const xml = await merge.text();
    if (!merge.ok || !hasCompletedMerge(xml)) {
      throw new Error(`storage merge failed: HTTP ${merge.status}`);
    }
  }
  const base = st.master_site_url.replace(/\/+$/, '');
  const callbackUrl = `${base}/api/v4/callback/${driver}/${sessionId}/${session.CallbackSecret}`;
  const callback = await fetch(callbackUrl, { method: driver === 'onedrive' ? 'POST' : 'GET', redirect: 'error' });
  const result = await callback.json().catch(() => null);
  if (!callback.ok || result?.code !== 0) {
    throw new Error(`upload callback failed: HTTP ${callback.status}, code ${result?.code ?? 'unknown'}`);
  }
}

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(FFMPEG_PATH, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderrTail = '';
    child.stderr.on('data', (d) => {
      // 只留尾部：ffmpeg 的日志极长，出错时真正有用的是最后几十行
      stderrTail = (stderrTail + d.toString()).slice(-4000);
    });
    child.on('error', (e) => reject(new Error(`failed to launch ffmpeg (${FFMPEG_PATH}): ${e.message}`)));
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited with code ${code}: ${stderrTail.slice(-800)}`));
    });
  });
}

async function runTranscodeTask(st, taskId) {
  if (!ENABLE_TRANSCODE) {
    throw new Error('transcode is not enabled on this node (start with --enable-transcode)');
  }
  const height = Object.hasOwn(TRANSCODE_PRESETS, st.preset) ? TRANSCODE_PRESETS[st.preset] : 720;
  const srcPath = tmpPathFor(`src_${taskId}`);
  const outPath = tmpPathFor(`out_${taskId}.mp4`);
  try {
    const res = await safeFetch(st.src_url);
    const seen = await saveResponse(res, srcPath, TRANSCODE_MAX_SOURCE_BYTES);
    console.log(`[node-agent] 转码任务 #${taskId}：源文件 ${seen} B，开始 FFmpeg → ${height}p`);
    await runFfmpeg([
      '-nostdin', '-protocol_whitelist', 'file', '-i', srcPath,
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23',
      '-vf', `scale=-2:'trunc(min(ih,${height})/2)*2'`,
      '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart',
      outPath,
    ]);
    const size = (await fsp.stat(outPath)).size;
    if (!size || size > TRANSCODE_MAX_OUTPUT_BYTES) throw new Error(`invalid transcoded size: ${size}`);
    await withTaskUpload(st, size, 'video/mp4', session => publishTaskFile(st, session, outPath, size));
  } finally {
    await fsp.rm(srcPath, { force: true }).catch(() => {});
    await fsp.rm(outPath, { force: true }).catch(() => {});
  }
}
// ---------------------------------------------------------------------------
// 打包 / 解压任务（slave_create_archive / slave_extract_archive，审计 v5 #3）
// ---------------------------------------------------------------------------

const MAX_CREATE_TOTAL = 20 * 2 ** 30; // 打包来源总大小上限（节点有磁盘，远宽于边缘 200MB）
const MAX_EXTRACT_ARCHIVE = 4 * 2 ** 30; // 压缩包本体上限
const MAX_EXTRACT_TOTAL = 16 * 2 ** 30; // 解压展开总大小上限
const MAX_ZIP_ENTRIES = 10000;

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/**
 * 把文件列表打成 zip（store / deflate，UTF-8 文件名）。
 * entries: [{ name: 'zip 内路径', abs: '磁盘路径' }]，空文件和目录没有 abs。
 */
async function buildZip(entries, outAbs, { deflate = true, onProgress } = {}) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const data = entry.abs ? await fsp.readFile(entry.abs) : Buffer.alloc(0);
    const nameBytes = Buffer.from(entry.name, 'utf8');
    const crc = crc32(data);
    let method = 0;
    let payload = data;
    if (deflate && data.length > 64) {
      try {
        payload = zlib.deflateRawSync(data, { level: 6 });
        if (payload.length < data.length) method = 8;
        else payload = data;
      } catch {
        payload = data;
      }
    }
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 名
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10); // time
    local.writeUInt16LE(0x21, 12); // date（合法占位 1980-01-01）
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    parts.push(local, nameBytes, payload);
    central.push({ nameBytes, crc, csize: payload.length, size: data.length, method, offset });
    offset += 30 + nameBytes.length + payload.length;
  }
  const cdStart = offset;
  for (const e of central) {
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(e.method, 10);
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0x21, 14);
    cd.writeUInt32LE(e.crc, 16);
    cd.writeUInt32LE(e.csize, 20);
    cd.writeUInt32LE(e.size, 24);
    cd.writeUInt16LE(e.nameBytes.length, 28);
    cd.writeUInt32LE(e.offset, 42);
    parts.push(cd, e.nameBytes);
    offset += 46 + e.nameBytes.length;
  }
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(central.length, 8);
  eocd.writeUInt16LE(central.length, 10);
  eocd.writeUInt32LE(offset - cdStart, 12);
  eocd.writeUInt32LE(cdStart, 16);
  parts.push(eocd);
  onProgress?.();
  await fsp.writeFile(outAbs, Buffer.concat(parts));
}

/** 读 zip 中央目录（只支持传统 zip：无 ZIP64；加密条目在读取时解密）。 */
function readZipCentral(buf) {
  const eocdSig = 0x06054b50;
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i >= buf.length - 22 - 65535; i--) {
    if (buf.readUInt32LE(i) === eocdSig) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('End of central directory not found (not a zip file?)');
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error('ZIP64 archives are not supported on this node yet');
  }
  if (cdOffset + cdSize > buf.length) throw new Error('Corrupt zip central directory');
  const entries = [];
  let off = cdOffset;
  for (let i = 0; i < count; i++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) {
      throw new Error(`Corrupt zip central directory entry #${i}`);
    }
    const flags = buf.readUInt16LE(off + 8);
    const method = buf.readUInt16LE(off + 10);
    const crc = buf.readUInt32LE(off + 16);
    const csize = buf.readUInt32LE(off + 20);
    const size = buf.readUInt32LE(off + 24);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.subarray(off + 46, off + 46 + nameLen).toString('utf8');
    entries.push({ name, flags, method, crc, csize, size, localOff });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/** ZipCrypto 解密（与主站 src/lib/zipCrypto.ts 同算法，密钥流用明文推进）。 */
function decryptZipCrypto(raw, password, checkByte) {
  if (raw.length <= 12) throw new Error('ZipCrypto header truncated');
  let key0 = 0x12345678, key1 = 0x23456789, key2 = 0x34567890;
  const upd = (b) => {
    key0 = (CRC_TABLE[(key0 ^ b) & 0xff] ^ (key0 >>> 8)) >>> 0;
    key1 = (key1 + (key0 & 0xff)) >>> 0;
    key1 = ((Math.imul(key1, 134775816) >>> 0) + 1) >>> 0;
    key2 = (CRC_TABLE[(key2 ^ (key1 >>> 24)) & 0xff] ^ (key2 >>> 8)) >>> 0;
  };
  const stream = () => {
    const temp = (key2 | 2) >>> 0;
    return (Math.imul(temp, temp ^ 1) >>> 8) & 0xff;
  };
  for (const ch of Buffer.from(password, 'utf8')) upd(ch);
  let verify = 0;
  for (let i = 0; i < 12; i++) verify = (raw[i] ^ stream()) & 0xff, upd(verify);
  if (verify !== checkByte) throw new Error('Wrong password for encrypted zip entry');
  const out = Buffer.alloc(raw.length - 12);
  for (let i = 0; i < out.length; i++) out[i] = (raw[12 + i] ^ stream()) & 0xff, upd(out[i]);
  return out;
}

/** 解一个 zip 条目（store / deflate；加密条目给 password）。 */
function readZipEntry(buf, entry, password) {
  const lfh = buf.readUInt32LE(entry.localOff);
  if (lfh !== 0x04034b50) throw new Error('Bad local file header');
  const nameLen = buf.readUInt16LE(entry.localOff + 26);
  const extraLen = buf.readUInt16LE(entry.localOff + 28);
  const dataStart = entry.localOff + 30 + nameLen + extraLen;
  let data = buf.subarray(dataStart, dataStart + entry.csize);
  if (entry.flags & 0x1) {
    if (!password) throw new Error(`Encrypted entry "${entry.name}" requires a password`);
    const checkByte =
      (entry.flags & 0x08) !== 0
        ? // 数据描述符模式：用 DOS time 高字节（本地头里拿）
          buf.readUInt16LE(entry.localOff + 10) >> 8 & 0xff
        : (entry.crc >>> 24) & 0xff;
    data = decryptZipCrypto(buf.subarray(dataStart, dataStart + entry.csize + 12), password, checkByte);
  }
  if (entry.method === 0) return data.length >= entry.size ? data.subarray(0, entry.size) : data;
  if (entry.method === 8) {
    const out = zlib.inflateRawSync(data, { maxOutputLength: Math.max(1, entry.size) });
    if (out.length !== entry.size) throw new Error(`Inflated size mismatch for "${entry.name}"`);
    return out;
  }
  throw new Error(`Unsupported zip method ${entry.method}`);
}

/** 与主站 safeEntryPath 同款：拒绝穿越/绝对路径，非法字符换 _。 */
function safeEntryPath(name) {
  if (name.includes('\0') || name.startsWith('/') || /^[a-zA-Z]:/.test(name)) return null;
  const segs = [];
  for (const raw of name.split(/[\\/]/)) {
    if (raw === '' || raw === '.') continue;
    if (raw === '..') return null;
    segs.push(raw.replace(/[:*?"<>|]/g, '_'));
  }
  return segs.length ? segs : null;
}

/** 带大小上限的分段下载（安全 fetch + 超限中止）。 */
async function downloadToFile(url, abs, maxBytes, onProgress) {
  assertSafeRemoteUrl(url);
  const res = await safeFetch(url);
  if (!res.ok || !res.body) throw new Error(`archive source returned HTTP ${res.status}`);
  let seen = 0;
  const counter = new Transform({
    transform(chunk, _enc, cb) {
      seen += chunk.length;
      onProgress?.(seen);
      if (seen > maxBytes) {
        cb(new Error(`download exceeded ${maxBytes} bytes`));
        return;
      }
      cb(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(res.body), counter, fs.createWriteStream(abs));
  return seen;
}

/** 走 statelessUpload 通道把一个本地文件落库到 dst URI。 */
async function uploadToMaster(st, dstUri, abs, size) {
  const output = { ...st, dst: dstUri };
  await withTaskUpload(output, size, undefined, session => publishTaskFile(output, session, abs, size));
}

async function runCreateArchiveTask(st, taskId) {
  const total = st.sources.reduce((a, s) => a + Number(s.size || 0), 0);
  if (total > MAX_CREATE_TOTAL) {
    throw new Error(`Sources total ${total} bytes exceeds the ${MAX_CREATE_TOTAL} byte node limit`);
  }
  const tmpFiles = [];
  const zipAbs = tmpPathFor(`archive_out_${taskId}_${Date.now()}.zip`);
  let done = 0;
  try {
    let idx = 0;
    for (const src of st.sources) {
      idx += 1;
      const size = Number(src.size);
      if (!Number.isSafeInteger(size) || size < 0) throw new Error('Invalid archive source size');
      if (size === 0 && !src.url) {
        tmpFiles.push({ name: src.name });
        continue;
      }
      const abs = tmpPathFor(`archive_src_${taskId}_${idx}`);
      tmpFiles.push({ name: src.name, abs });
      const bytes = await downloadToFile(src.url, abs, Math.min(size, MAX_CREATE_TOTAL - done), (n) => {
        tasks.get(taskId).progress = { loaded: done + n, total };
      });
      if (bytes !== size) throw new Error('Archive source size changed');
      done += bytes;
      tasks.get(taskId).progress = { loaded: done, total };
    }
    await buildZip(tmpFiles, zipAbs);
    const size = (await fsp.stat(zipAbs)).size;
    tasks.get(taskId).progress = { loaded: total, total, phase: 'uploading' };
    await uploadToMaster(st, st.dst, zipAbs, size);
    console.log(`[node-agent] 打包任务 #${taskId} 完成：${tmpFiles.length} 项 → ${st.dst}（${size} B）`);
  } finally {
    for (const f of tmpFiles) if (f.abs) await fsp.rm(f.abs, { force: true }).catch(() => {});
    await fsp.rm(zipAbs, { force: true }).catch(() => {});
  }
}

async function runExtractArchiveTask(st, taskId) {
  if (!st.sources.length) throw new Error('extract task has no source');
  const src = st.sources[0];
  if (Number(src.size || 0) > MAX_EXTRACT_ARCHIVE) {
    throw new Error(`Archive ${src.size} bytes exceeds the ${MAX_EXTRACT_ARCHIVE} byte node limit`);
  }
  const archiveAbs = tmpPathFor(`archive_in_${taskId}_${Date.now()}`);
  try {
    const received = await downloadToFile(src.url, archiveAbs, MAX_EXTRACT_ARCHIVE, (n) => {
      tasks.get(taskId).progress = { loaded: n, total: Number(src.size || 0), phase: 'download' };
    });
    if (src.size != null && received !== Number(src.size)) throw new Error('Archive source size changed');
    const buf = await fsp.readFile(archiveAbs);
    const entries = readZipCentral(buf);
    if (entries.length > MAX_ZIP_ENTRIES) {
      throw new Error(`Archive has ${entries.length} entries, exceeding the ${MAX_ZIP_ENTRIES} limit`);
    }
    const totalBytes = entries.reduce((a, e) => a + (e.size || 0), 0);
    const limit = st.max_expanded_bytes > 0 ? Math.min(st.max_expanded_bytes, MAX_EXTRACT_TOTAL) : MAX_EXTRACT_TOTAL;
    if (totalBytes > limit) {
      throw new Error(`Archive expands to ${totalBytes} bytes, exceeding the ${limit} byte limit`);
    }
    const created = new Set();
    const create = async (uri, type) => {
      await masterRpc(st.master_site_url, 'POST', 'statelessUpload/create', {
        path: uri, type, user_id: st.user_id,
      }, st.node_id);
    };
    let extracted = 0;
    for (const entry of entries) {
      const directory = entry.name.endsWith('/');
      const segs = safeEntryPath(entry.name);
      if (!segs) {
        console.warn(`[node-agent] 跳过非法路径条目：${entry.name}`);
        continue;
      }
      const encoded = segs.map(encodeURIComponent);
      const uri = st.dst + encoded.join('/');
      if (directory || entry.size === 0) {
        // Normal prepare requests create their own parents. Empty entries do
        // not have an upload session, so create missing ancestors in order.
        const parents = directory ? encoded : encoded.slice(0, -1);
        for (let n = 1; n <= parents.length; n++) {
          const path = st.dst + parents.slice(0, n).join('/');
          if (!created.has(path)) await create(path, 1);
          created.add(path);
        }
        if (directory) continue;
      }
      const data = readZipEntry(buf, entry, st.password);
      if (data.length !== entry.size || crc32(data) !== entry.crc) {
        throw new Error('Archive entry size or checksum mismatch');
      }
      if (!data.length) {
        await create(uri, 0);
        extracted += 1;
        continue;
      }
      const tmpAbs = tmpPathFor(`archive_entry_${taskId}_${extracted}`);
      try {
        await fsp.writeFile(tmpAbs, data);
        await uploadToMaster(st, uri, tmpAbs, data.length);
      } finally {
        await fsp.rm(tmpAbs, { force: true }).catch(() => {});
      }
      extracted += 1;
      tasks.get(taskId).progress = { total: entries.length, loaded: extracted, phase: 'extract' };
    }
    console.log(`[node-agent] 解压任务 #${taskId} 完成：${extracted}/${entries.length} 项 → ${st.dst}`);
  } finally {
    await fsp.rm(archiveAbs, { force: true }).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// 路由
// ---------------------------------------------------------------------------

async function handle(req, res) {
  const url = new URL(req.url, 'http://node.local');
  const method = req.method.toUpperCase();
  const p = url.pathname;
  // 验签前先限长：原来无上限缓冲整个正文，未签名的请求可以直接撑爆内存。
  // 签名控制报文是 JSON（KB 级）。分片上传正文不参与签名，验签时用不到它，
  // 只能给一个较大的上限；真正的分片长度在验签之后由会话 chunkSize 校验。
  // 超限抛错，由 handle 的 catch 回 50001，不会崩进程。
  const bodyLimit = p.startsWith('/api/v4/slave/upload/') ? 256 * 1024 * 1024 : 1024 * 1024;
  const rawBody = method === 'GET' || method === 'HEAD' ? Buffer.alloc(0) : await readBody(req, bodyLimit);

  const authError = verify(req, url, rawBody);
  if (authError) {
    console.warn(`[node-agent] ${method} ${p} 验签失败：${authError}`);
    sendEnvelope(res, 40001, authError);
    return;
  }

  // --- ping ---------------------------------------------------------------
  if (p === '/api/v4/slave/ping' && method === 'POST') {
    sendEnvelope(res, 0);
    return;
  }

  // --- 创建上传会话 -------------------------------------------------------
  if (p === '/api/v4/slave/upload' && method === 'PUT') {
    let body;
    try {
      body = JSON.parse(rawBody.toString('utf8') || '{}');
    } catch {
      sendEnvelope(res, 40001, 'invalid json body');
      return;
    }
    const session = body.session ?? {};
    const props = session.Props ?? {};
    const sessionId = String(props.UploadSessionID ?? '');
    const savePath = String(props.SavePath ?? '');
    const size = Number(props.Size ?? 0);
    const chunkSize = Number(session.ChunkSize ?? session.Policy?.Settings?.chunk_size ?? 0) || 25 * 1024 * 1024;

    if (!sessionId || !savePath) {
      sendEnvelope(res, 40001, 'session id / save path is required');
      return;
    }

    let abs;
    try {
      abs = resolveInRoot(savePath);
    } catch (e) {
      sendEnvelope(res, 40001, e.message);
      return;
    }

    // 不再先 existsSync 再开文件：那两次系统调用之间另一个请求可能已经建好
    // 占位文件，`w` 会把它的内容截成 0 字节（CodeQL js/file-system-race 报的
    // 就是这个 check-then-use）。改成让内核判定：
    //   `wx` 只在文件不存在时成功，EEXIST 说明占位已存在 —— 此时按 overwrite
    //   语义决定是覆盖还是回 40001，判断只有这一个来源，没有时间窗。
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    // 预分配：先把文件撑到目标大小，后续分片按偏移写入。
    let fh;
    try {
      fh = await fsp.open(abs, 'wx');
    } catch (e) {
      if (e && e.code === 'EEXIST') {
        if (body.overwrite !== true) {
          sendEnvelope(res, 40001, 'placeholder file already exist');
          return;
        }
        fh = await fsp.open(abs, 'w');
      } else {
        throw e;
      }
    }
    try {
      await fh.truncate(Math.max(size, 0));
    } finally {
      await fh.close();
    }

    gcSessions();
    sessions.set(sessionId, { abs, size, chunkSize, received: new Set(), createdAt: Date.now() });
    console.log(`[node-agent] 建会话 ${sessionId} → ${savePath} (${size} B)`);
    sendEnvelope(res, 0);
    return;
  }

  const uploadMatch = /^\/api\/v4\/slave\/upload\/([^/]+)$/.exec(p);
  if (uploadMatch && method === 'POST') {
    const sessionId = decodeURIComponent(uploadMatch[1]);
    const session = sessions.get(sessionId);
    if (!session) {
      sendEnvelope(res, 40001, 'upload session not found');
      return;
    }
    const index = Number(url.searchParams.get('chunk') ?? 0);
    if (!Number.isInteger(index) || index < 0) {
      sendEnvelope(res, 40001, 'invalid chunk index');
      return;
    }
    const offset = index * session.chunkSize;
    if (offset + rawBody.length > session.size + session.chunkSize) {
      sendEnvelope(res, 40001, 'chunk exceeds expected file size');
      return;
    }
    const fh = await fsp.open(session.abs, 'r+');
    try {
      await fh.write(rawBody, 0, rawBody.length, offset);
    } finally {
      await fh.close();
    }
    session.received.add(index);
    const total = Math.max(1, Math.ceil(session.size / session.chunkSize));
    if (session.received.size >= total) {
      sessions.delete(sessionId);
      console.log(`[node-agent] 上传完成 ${sessionId}（${session.received.size}/${total} 片）`);
    }
    sendEnvelope(res, 0);
    return;
  }

  if (uploadMatch && method === 'DELETE') {
    const sessionId = decodeURIComponent(uploadMatch[1]);
    const session = sessions.get(sessionId);
    sessions.delete(sessionId);
    if (session) {
      // 半截文件删掉，别留垃圾
      await fsp.rm(session.abs, { force: true }).catch(() => {});
    }
    sendEnvelope(res, 0);
    return;
  }

  // --- 文件内容 -----------------------------------------------------------
  const contentMatch = /^\/api\/v4\/slave\/file\/content\/(\d+)\/([^/]+)\/(\d+)\/([^/]+)$/.exec(p);
  if (contentMatch) {
    const [, , srcEncoded, , nameEncoded] = contentMatch;
    let abs;
    try {
      abs = resolveInRoot(decodeSrc(decodeURIComponent(srcEncoded)));
    } catch (e) {
      send(res, 400, e.message);
      return;
    }
    let stat;
    try {
      stat = await fsp.stat(abs);
    } catch {
      send(res, 404, 'not found');
      return;
    }
    if (!stat.isFile()) {
      send(res, 404, 'not found');
      return;
    }

    const download = url.searchParams.get('download') !== null;
    const name = decodeURIComponent(nameEncoded);
    const headers = {
      'Content-Type': 'application/octet-stream',
      'Cache-Control': 'public, max-age=2592000',
      'Accept-Ranges': 'bytes',
      'Last-Modified': new Date(stat.mtimeMs).toUTCString(),
      ETag: `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`,
    };
    if (download) {
      headers['Content-Disposition'] =
        `attachment; filename="${encodeURIComponent(name)}"; filename*=UTF-8''${encodeURIComponent(name)}`;
    } else {
      headers['Content-Disposition'] = `inline; filename*=UTF-8''${encodeURIComponent(name)}`;
    }

    const range = req.headers.range;
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (m) {
        let start = m[1] === '' ? null : Number(m[1]);
        let end = m[2] === '' ? null : Number(m[2]);
        if (start === null && end !== null) {
          // 后缀区间：bytes=-1024
          start = Math.max(0, stat.size - end);
          end = stat.size - 1;
        } else {
          start = start ?? 0;
          end = end === null ? stat.size - 1 : Math.min(end, stat.size - 1);
        }
        if (start > end || start >= stat.size) {
          res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
          res.end();
          return;
        }
        headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;
        headers['Content-Length'] = end - start + 1;
        res.writeHead(206, headers);
        if (method === 'HEAD') {
          res.end();
          return;
        }
        fs.createReadStream(abs, { start, end }).pipe(res);
        return;
      }
    }

    headers['Content-Length'] = stat.size;
    res.writeHead(200, headers);
    if (method === 'HEAD') {
      res.end();
      return;
    }
    fs.createReadStream(abs).pipe(res);
    return;
  }

  // --- 删除文件 -----------------------------------------------------------
  if (p === '/api/v4/slave/file' && method === 'DELETE') {
    let body;
    try {
      body = JSON.parse(rawBody.toString('utf8') || '{}');
    } catch {
      sendEnvelope(res, 40001, 'invalid json body');
      return;
    }
    const files = Array.isArray(body.files) ? body.files : [];
    const failed = [];
    for (const file of files) {
      try {
        await fsp.rm(resolveInRoot(file), { force: true });
      } catch {
        failed.push(file);
      }
    }
    if (failed.length > 0) {
      // CodeNotFullySuccess
      sendEnvelope(res, 40069, 'some files failed to delete', failed);
    } else {
      sendEnvelope(res, 0);
    }
    return;
  }

  // --- 列出 ---------------------------------------------------------------
  if (p === '/api/v4/slave/file/list' && method === 'GET') {
    const startRel = url.searchParams.get('path') ?? '';
    const recursive = url.searchParams.get('recursive') === 'true';
    let startAbs;
    try {
      startAbs = resolveInRoot(startRel);
    } catch (e) {
      send(res, 400, e.message);
      return;
    }
    // 官方从机这里返回 gob 编码，主站用 GobDecode 解；本 agent 直接回 JSON
    const items = [];
    // 递归列举必须有上限：存储根里出现环（bind mount / 自引用链接）时
    // 无限递归会把这个节点的 agent 打死，节点上所有用户一起不可用。
    // readdir(withFileTypes) 对符号链接报的是 symlink 而不是 directory，
    // 所以不会顺着链接进目录；深度上限挡的是真实目录嵌套与环。
    const MAX_WALK_DEPTH = 64;
    async function walk(dir, relBase, depth = 0) {
      if (depth >= MAX_WALK_DEPTH) throw new Error('directory nesting is too deep');
      const entries = await fsp.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
        const abs = path.join(dir, entry.name);
        const stat = await fsp.stat(abs);
        items.push({
          Name: entry.name,
          RelativePath: rel,
          Source: rel,
          Size: stat.size,
          IsDir: entry.isDirectory(),
          LastModify: new Date(stat.mtimeMs).toISOString(),
        });
        if (entry.isDirectory() && recursive) await walk(abs, rel, depth + 1);
      }
    }
    try {
      await walk(startAbs, startRel.replace(/^\/+|\/+$/g, ''));
    } catch (e) {
      send(res, 404, e.message);
      return;
    }
    sendEnvelope(res, 0, '', items);
    return;
  }

  // --- 任务 -----------------------------------------------------------------
  if (p === '/api/v4/slave/task' && method === 'PUT') {
    let body;
    try {
      body = JSON.parse(rawBody.toString('utf8') || '{}');
    } catch {
      sendEnvelope(res, 40001, 'invalid json body');
      return;
    }
    const type = String(body.type ?? '');
    const state = String(body.state ?? '{}');
    if (!type) {
      sendEnvelope(res, 40001, 'task type is required');
      return;
    }
    if (type === 'transcode' && !ENABLE_TRANSCODE) {
      sendEnvelope(res, 40001, 'transcode is not enabled on this node (start with --enable-transcode)');
      return;
    }
    const id = startTask(type, state);
    sendEnvelope(res, 0, '', { id });
    return;
  }

  const taskMatch = /^\/api\/v4\/slave\/task\/(\d+)$/.exec(p);
  if (taskMatch && method === 'GET') {
    const id = Number(taskMatch[1]);
    const t = tasks.get(id);
    if (!t) {
      sendEnvelope(res, 40001, 'task not found');
      return;
    }
    sendEnvelope(res, 0, '', {
      status: t.status,
      error: t.error ?? '',
      ...(t.progress ? { progress: t.progress } : {}),
      private_state: redactTaskState(t.state),
    });
    return;
  }

  if (p === '/api/v4/slave/task/cleanup' && method === 'POST') {
    let body;
    try {
      body = JSON.parse(rawBody.toString('utf8') || '{}');
    } catch {
      sendEnvelope(res, 40001, 'invalid json body');
      return;
    }
    for (const dir of Array.isArray(body.path) ? body.path : []) {
      await fsp.rm(resolveInRoot(dir), { recursive: true, force: true }).catch(() => {});
    }
    sendEnvelope(res, 0);
    return;
  }

  // --- 缩略图（未实现，主站会回落到 CF 图片缩放）---------------------------
  if (/^\/api\/v4\/slave\/file\/thumb\//.test(p)) {
    send(res, 404, 'thumb not supported by this agent');
    return;
  }

  send(res, 404, 'not found');
}

// ---------------------------------------------------------------------------
// 启动
// ---------------------------------------------------------------------------

const server = http.createServer((req, res) => {
  handle(req, res).catch((err) => {
    console.error('[node-agent] 处理失败：', err);
    if (!res.headersSent) sendEnvelope(res, 50001, err.message);
    else res.end();
  });
});

// 大文件分片不受 body 解析插件限制（这里是原生 http，无需额外配置）
server.listen(PORT, HOST, () => {
  console.log('[node-agent] 已启动');
  console.log(`  监听   http://${HOST}:${PORT}`);
  console.log(`  根目录 ${ROOT}`);
  console.log(`  节点   ${NODE_ID}`);
  console.log('  管理后台里「节点地址」填这个 http(s) 地址，「节点密钥」填 --secret 的值');
});
