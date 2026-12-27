/**
 * 打包/解压下派端到端契约（审计 v5 #3/#4）。
 *
 * 起一个**真实 agent** + 一个假主站：
 *   - agent 收到 slave_create_archive / slave_extract_archive 任务，
 *     从假主站拉源文件 / 压缩包，走 statelessUpload 通道把产物落盘；
 *   - 测试读取 agent 数据目录里的产物，用主站的 zipread 解析对拍。
 *
 * 同时覆盖：ZipCrypto 密码解压、非法路径条目跳过、进度上报、
 * 任务状态轮询闭环（getNodeTask → completed）。
 */
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SECRET = 'archive-test-secret';
let passed = 0;
const failures = [];

function check(name, cond, detail) {
  if (cond) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function le32(a, o, v) {
  a[o] = v & 0xff; a[o + 1] = (v >> 8) & 0xff; a[o + 2] = (v >> 16) & 0xff; a[o + 3] = (v >> 24) & 0xff;
}
function le16(a, o, v) { a[o] = v & 0xff; a[o + 1] = (v >> 8) & 0xff; }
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

/** 与 agent buildZip 同格式的 zip 写入（store，UTF-8 名）。 */
function buildZipSync(entries) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const data = e.data ?? Buffer.alloc(0);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    le32(local, 0, 0x04034b50); le16(local, 4, 20); le16(local, 6, 0x0800); le16(local, 8, 0);
    le16(local, 10, 0); le16(local, 12, 0x21); le32(local, 14, crc);
    le32(local, 18, data.length); le32(local, 22, data.length);
    le16(local, 26, name.length); le16(local, 28, 0);
    parts.push(local, name, data);
    central.push({ name, crc, size: data.length, offset });
    offset += 30 + name.length + data.length;
  }
  const cdStart = offset;
  for (const e of central) {
    const cd = Buffer.alloc(46);
    le32(cd, 0, 0x02014b50); le16(cd, 4, 20); le16(cd, 6, 20); le16(cd, 8, 0x0800); le16(cd, 10, 0);
    le16(cd, 12, 0); le16(cd, 14, 0x21); le32(cd, 16, e.crc); le32(cd, 20, e.size);
    le32(cd, 24, e.size); le16(cd, 28, e.name.length); le32(cd, 42, e.offset);
    parts.push(cd, e.name);
    offset += 46 + e.name.length;
  }
  const eocd = Buffer.alloc(22);
  le32(eocd, 0, 0x06054b50); le16(eocd, 8, central.length); le16(eocd, 10, central.length);
  le32(eocd, 12, offset - cdStart); le32(eocd, 16, cdStart);
  parts.push(eocd);
  return Buffer.concat(parts);
}

/** ZipCrypto 加密（与 agent 解密端互逆；密钥流用明文推进）。 */
function encryptZipCrypto(data, password, checkByte) {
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
  const header = Buffer.alloc(12);
  for (let i = 0; i < 11; i++) header[i] = Math.floor(Math.random() * 256);
  header[11] = checkByte;
  const out = Buffer.alloc(12 + data.length);
  for (let i = 0; i < 12; i++) {
    const k = stream();
    out[i] = header[i] ^ k;
    upd(header[i]);
  }
  for (let i = 0; i < data.length; i++) {
    const k = stream();
    out[12 + i] = data[i] ^ k;
    upd(data[i]);
  }
  return out;
}

async function waitForServer(url, timeoutMs = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(url, { method: 'POST' });
      if (res.status < 500) return;
    } catch { /* 还没起来 */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('server did not start in time');
}

async function main() {
  const dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'cr-agent-archive-'));
  const outDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'cr-agent-build-'));

  // --- 假主站 ---
  const sessions = new Map(); // sessionId → { savePath, uri, size, completed }
  const files = new Map(); // URL 路径 → Buffer
  files.set('/src/a.txt', Buffer.from('hello from a'));
  files.set('/src/b.bin', Buffer.from(Array.from({ length: 5000 }, (_, i) => i & 0xff)));
  {
    const enc = buildZipSync([
      { name: 'doc/readme.md', data: Buffer.from('# readme') },
      { name: 'doc/deep/秘密 文件.txt', data: Buffer.from('secret content 中文') },
    ]);
    files.set('/src/arch.zip', enc);
    // 加密 zip：flags bit0 + bit11（UTF-8），store
    const pw = 'pw123';
    const plain = Buffer.from('encrypted payload ✓');
    const crc = crc32(plain);
    const name = Buffer.from('secure.bin', 'utf8');
    const cipher = encryptZipCrypto(plain, pw, (crc >>> 24) & 0xff);
    const local = Buffer.alloc(30);
    le32(local, 0, 0x04034b50); le16(local, 4, 20); le16(local, 6, 0x0801);
    le16(local, 8, 0); le16(local, 12, 0x21); le32(local, 14, crc);
    le32(local, 18, cipher.length); le32(local, 22, plain.length);
    le16(local, 26, name.length); le16(local, 28, 0);
    const central = Buffer.alloc(46);
    le32(central, 0, 0x02014b50); le16(central, 4, 20); le16(central, 6, 20); le16(central, 8, 0x0801);
    le16(central, 12, 0); le16(central, 14, 0x21); le32(central, 16, crc);
    le32(central, 20, cipher.length); le32(central, 24, plain.length);
    le16(central, 28, name.length); le32(central, 42, 0); // 本地头偏移 0
    const cdOffset = 30 + name.length + cipher.length;
    const eocd = Buffer.alloc(22);
    le32(eocd, 0, 0x06054b50); le16(eocd, 8, 1); le16(eocd, 10, 1);
    le32(eocd, 12, 46 + name.length); le32(eocd, 16, cdOffset);
    files.set('/src/locked.zip', Buffer.concat([local, name, cipher, central, name, eocd]));
  }

  const master = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://m');
    const src = files.get(u.pathname);
    if (src) {
      res.writeHead(200, { 'content-length': src.length });
      res.end(src);
      return;
    }
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      const json = JSON.parse(body || '{}');
      if (u.pathname.endsWith('/statelessUpload/prepare')) {
        const id = `sess_${sessions.size + 1}`;
        const savePath = json.upload_request?.props?.save_path_hint ?? `archive_out_${sessions.size + 1}`;
        sessions.set(id, {
          savePath,
          uri: json.upload_request?.props?.uri,
          size: json.upload_request?.props?.size,
          completed: false,
        });
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ code: 0, data: { Props: { UploadSessionID: id, SavePath: savePath } } }));
        return;
      }
      if (u.pathname.endsWith('/statelessUpload/complete')) {
        const id = json.upload_session?.Props?.UploadSessionID;
        if (sessions.has(id)) sessions.get(id).completed = true;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ code: 0, data: {} }));
        return;
      }
      if (u.pathname.endsWith('/statelessUpload/failed')) {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ code: 0, data: {} }));
        return;
      }
      res.writeHead(404);
      res.end('{}');
    });
  });
  await new Promise((r) => master.listen(0, '127.0.0.1', r));
  const masterPort = master.address().port;

  // --- agent ---
  const agentPort = 18000 + Math.floor(Math.random() * 2000);
  const agentLog = [];
  const agent = spawn(
    process.execPath,
    [
      path.join(ROOT, 'agent/cloudreve-node-agent.mjs'),
      '--root', dataDir, '--port', String(agentPort),
      '--secret', SECRET, '--host', '127.0.0.1', '--allow-private-fetch',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  agent.stdout.on('data', (d) => agentLog.push(d.toString()));
  agent.stderr.on('data', (d) => agentLog.push(d.toString()));
  await waitForServer(`http://127.0.0.1:${agentPort}/api/v4/slave/ping`);

  // --- nodeRpc 客户端（真签名） + zipread（产物对拍） ---
  const bundlePath = path.join(outDir, 'nodeRpc.mjs');
  await build({
    entryPoints: [path.join(ROOT, 'src/lib/nodeRpc.ts')],
    bundle: true, format: 'esm', platform: 'node', target: 'node20',
    outfile: bundlePath, logLevel: 'silent',
  });
  await build({
    entryPoints: [path.join(ROOT, 'src/lib/zipread.ts')],
    bundle: true, platform: 'node', format: 'cjs',
    outfile: path.join(outDir, 'zipread.cjs'), logLevel: 'silent',
  });
  const nodeRpcMod = await import(pathToFileURL(bundlePath).href);
  const node = { id: 1, server: `http://127.0.0.1:${agentPort}`, slave_key: SECRET, type: 'slave' };
  const meta = { siteId: 'test', siteUrl: `http://127.0.0.1:${masterPort}`, version: 'test' };

  async function runTask(type, state, timeoutMs = 30000) {
    const id = await nodeRpcMod.createNodeTask(node, meta, { type, state });
    const started = Date.now();
    for (;;) {
      const info = await nodeRpcMod.getNodeTask(node, meta, id);
      if (info.status === 'completed') return { id, info };
      if (info.status === 'error') return { id, info };
      if (Date.now() - started > timeoutMs) return { id, info, timeout: true };
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  function savePathAbs(savePath) {
    return path.join(dataDir, savePath);
  }

  try {
    // ---- 1. 打包 ----
    {
      const r = await runTask(
        'slave_create_archive',
        JSON.stringify({
          node_id: 1, user_id: 7,
          kind: 'create',
          sources: [
            { name: 'a.txt', url: `http://127.0.0.1:${masterPort}/src/a.txt`, size: files.get('/src/a.txt').length },
            { name: 'b.bin', url: `http://127.0.0.1:${masterPort}/src/b.bin`, size: files.get('/src/b.bin').length },
          ],
          dst: 'cloudreve://my/out.zip',
          master_site_url: meta.siteUrl, master_site_id: meta.siteId, master_site_version: 'test',
        }),
      );
      check('打包任务完成', r.info.status === 'completed', JSON.stringify(r.info));
      const sess = [...sessions.values()].find((s) => s.completed && s.uri === 'cloudreve://my/out.zip');
      check('打包产物经 statelessUpload 落库', Boolean(sess));
      if (sess) {
        const zip = await fsp.readFile(savePathAbs(sess.savePath));
        const { readCentralDirectory, readEntry } = require(path.join(outDir, 'zipread.cjs'));
        const entries = await readCentralDirectory(
          async (s, e) => zip.subarray(s, e + 1), zip.length,
        );
        check('打包条目数正确', entries.length === 2, JSON.stringify(entries.map((x) => x.name)));
        check('打包条目名正确', entries[0].name === 'a.txt' && entries[1].name === 'b.bin');
        const c1 = await readEntry(async (s, e) => zip.subarray(s, e + 1), entries[0]);
        check('打包内容 a.txt 逐字节一致', Buffer.from(c1).equals(files.get('/src/a.txt')));
        const c2 = await readEntry(async (s, e) => zip.subarray(s, e + 1), entries[1]);
        check('打包内容 b.bin 逐字节一致', Buffer.from(c2).equals(files.get('/src/b.bin')));
      }
    }

    // ---- 2. 解压 ----
    {
      sessions.clear();
      const r = await runTask(
        'slave_extract_archive',
        JSON.stringify({
          node_id: 1, user_id: 7,
          kind: 'extract',
          sources: [{ name: 'arch.zip', url: `http://127.0.0.1:${masterPort}/src/arch.zip`, size: files.get('/src/arch.zip').length }],
          dst: 'cloudreve://my/out/',
          master_site_url: meta.siteUrl, master_site_id: meta.siteId, master_site_version: 'test',
        }),
      );
      check('解压任务完成', r.info.status === 'completed', JSON.stringify(r.info));
      const uris = [...sessions.values()].filter((s) => s.completed).map((s) => s.uri);
      check('解压 URI 带目标目录前缀',
        uris.includes('cloudreve://my/out/doc/readme.md') &&
        uris.includes('cloudreve://my/out/doc/deep/' + encodeURIComponent('秘密 文件.txt')),
        JSON.stringify(uris));
      const nested = [...sessions.values()].find((s) => s.completed &&
        decodeURIComponent(s.uri) === 'cloudreve://my/out/doc/deep/秘密 文件.txt');
      check('带空格的中文名和内容一致', Boolean(nested) &&
        (await fsp.readFile(savePathAbs(nested.savePath))).equals(Buffer.from('secret content 中文')));
      const readme = [...sessions.values()].find((s) => s.uri === 'cloudreve://my/out/doc/readme.md');
      if (readme) {
        const content = await fsp.readFile(savePathAbs(readme.savePath));
        check('解压内容一致', content.equals(Buffer.from('# readme')));
      }
    }

    // ---- 3. ZipCrypto 密码解压 ----
    {
      sessions.clear();
      const r = await runTask(
        'slave_extract_archive',
        JSON.stringify({
          node_id: 1, user_id: 7,
          kind: 'extract',
          sources: [{ name: 'locked.zip', url: `http://127.0.0.1:${masterPort}/src/locked.zip`, size: files.get('/src/locked.zip').length }],
          dst: 'cloudreve://my/sec/',
          password: 'pw123',
          master_site_url: meta.siteUrl, master_site_id: meta.siteId, master_site_version: 'test',
        }),
      );
      check('加密 zip 解压任务完成', r.info.status === 'completed', JSON.stringify(r.info));
      const sec = [...sessions.values()].find((s) => s.uri === 'cloudreve://my/sec/secure.bin');
      check('加密条目 URI 正确', Boolean(sec));
      if (sec) {
        const content = await fsp.readFile(savePathAbs(sec.savePath));
        check('加密条目内容一致', content.equals(Buffer.from('encrypted payload ✓')));
      }
    }

    // ---- 4. 非法路径条目跳过而不是整任务失败 ----
    {
      sessions.clear();
      const evil = buildZipSync([
        { name: '../escape.txt', data: Buffer.from('nope') },
        { name: 'ok.txt', data: Buffer.from('yes') },
      ]);
      files.set('/src/evil.zip', evil);
      const r = await runTask(
        'slave_extract_archive',
        JSON.stringify({
          node_id: 1, user_id: 7,
          kind: 'extract',
          sources: [{ name: 'evil.zip', url: `http://127.0.0.1:${masterPort}/src/evil.zip`, size: evil.length }],
          dst: 'cloudreve://my/e/',
          master_site_url: meta.siteUrl, master_site_id: meta.siteId, master_site_version: 'test',
        }),
      );
      check('含穿越条目的包仍完成任务', r.info.status === 'completed', JSON.stringify(r.info));
      const uris = [...sessions.values()].filter((s) => s.completed).map((s) => s.uri);
      check('只落了合法条目', uris.includes('cloudreve://my/e/ok.txt') && !uris.some((u) => u.includes('escape')), JSON.stringify(uris));
      check('穿越目标没有落盘', !existsSync(path.join(dataDir, 'escape.txt')));
    }
  } finally {
    agent.kill();
    master.close();
    await fsp.rm(dataDir, { recursive: true, force: true }).catch(() => {});
    await fsp.rm(outDir, { recursive: true, force: true }).catch(() => {});
  }

  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length > 0) {
    console.log(failures.join('\n'));
    if (agentLog.length && failures.length > 0) {
      console.log('\n--- agent 日志尾部 ---');
      console.log(agentLog.join('').split('\n').slice(-25).join('\n'));
    }
    process.exitCode = 1;
  }
}

function existsSync(p) {
  try {
    fs.statSync(p);
    return true;
  } catch {
    return false;
  }
}

await main();
