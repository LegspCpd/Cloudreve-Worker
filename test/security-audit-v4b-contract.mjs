// 第三方安全审计（v4）剩余项修复的契约 / 行为测试（第二批）。
//
// 行为级（编译真实模块）：
//   S16 backupCrypto v2：CBE2 + 随机 salt + PBKDF2，往返/错密码/错日期
//   S17 AEAD 帧边界截断：传 expectedSize 后必须抛 IntegrityError
//   P2-6 davHref：单文件分享根（isDir=false）不带尾斜杠
// 源码级：
//   S34 开启 2FA 需当前密码（后端 + Enable2FADialog 补丁）
//   S15 分享上传会话：回调密钥 + 访客本人 + 分享仍可写；complete/delete 同款
//   S28 AUTO_SCOPES 去掉 Admin.* + 匿名 app 查询限速
//   S16 备份桶隔离（BACKUP_R2 / R2_PUBLIC_BASE fail-closed）
//   S18 缩略图签名覆盖 src|w|h
//   S19 分享 epoch 随机后缀 + KV 读失败 fail-closed
//   S5  回收站 → 网盘还原原名并清 sys 元数据
//   S6  属主访问自己的限次分享不扣 remain_downloads
//   DAV P2-1/2-6/2-7/2-9/2-10 + 第五节 #1/#4/#6
// 跑法：node test/security-audit-v4b-contract.mjs
import { readFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

let pass = 0;
let fail = 0;
function check(name, ok, detail = '') {
  if (ok) { pass += 1; console.log('ok   ' + name); }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ` — ${detail}` : '')); }
}

const fsSrc = read('src/services/fs.ts');
const dlSrc = read('src/services/download.ts');
const uploadSrc = read('src/services/upload.ts');
const userSrc = read('src/services/user.ts');
const davSrc = read('src/routes/dav.ts');
const fileSrc = read('src/routes/file.ts');
const oauthSrc = read('src/services/oauth.ts');
const backupSrc = read('src/services/backup.ts');

// ---------------------------------------------------------------------------
// 行为级：backupCrypto
// ---------------------------------------------------------------------------
{
  const outDir = path.join(ROOT, 'node_modules', '.cache', 'auditv4b');
  mkdirSync(outDir, { recursive: true });

  const bk = path.join(outDir, 'backupCrypto.mjs');
  await build({
    entryPoints: [path.join(ROOT, 'src/lib/backupCrypto.ts')],
    bundle: true, format: 'esm', platform: 'node', target: 'node20', outfile: bk, logLevel: 'silent',
  });
  const { encryptBackup, decryptBackup } = await import(`file://${bk}`);
  const secret = 'v4b-backup-secret';
  const plain = new TextEncoder().encode('{"hello":"world"}').buffer;
  const a = await encryptBackup(plain, secret, '2026-12-18');
  const b = await encryptBackup(plain, secret, '2026-12-18');
  const aBytes = new Uint8Array(a);
  const bBytes = new Uint8Array(b);
  check('S16 新快照头是 CBE2', aBytes[0] === 0x43 && aBytes[1] === 0x42 && aBytes[2] === 0x45 && aBytes[3] === 0x32);
  check('S16 每次加密随机 salt/iv（密文不同）', aBytes.length !== 0 && !aBytes.every((v, i) => v === bBytes[i]));
  const back = new Uint8Array(await decryptBackup(a, secret, '2026-12-18'));
  check('S16 v2 往返解密一致', new TextDecoder().decode(back) === '{"hello":"world"}');
  let wrongDay = false;
  try { await decryptBackup(a, secret, '2026-12-19'); } catch { wrongDay = true; }
  check('S16 v2 错日期/篡改 AAD 解不开', wrongDay);
  let wrongKey = false;
  try { await decryptBackup(a, 'other-secret', '2026-12-18'); } catch { wrongKey = true; }
  check('S16 v2 错密钥解不开', wrongKey);

  // 旧 v1 快照仍可读（读取兼容）
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('cloudreve-edge/backup/v1:' + secret));
  const v1key = await crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, tagLength: 128, additionalData: new TextEncoder().encode('cloudreve-edge/backup/v1|2026-12-18') },
    v1key, plain,
  );
  const v1 = new Uint8Array(4 + 12 + ct.byteLength);
  v1.set(new TextEncoder().encode('CBE1'), 0); v1.set(iv, 4); v1.set(new Uint8Array(ct), 16);
  const v1back = new Uint8Array(await decryptBackup(v1.buffer, secret, '2026-12-18'));
  check('S16 旧 CBE1 快照仍可解密（兼容）', new TextDecoder().decode(v1back) === '{"hello":"world"}');
}

// ---------------------------------------------------------------------------
// 行为级：S17 AEAD 帧边界截断 + P2-6 davHref 根文件
// ---------------------------------------------------------------------------
{
  const outDir = path.join(ROOT, 'node_modules', '.cache', 'auditv4b');
  const enc = path.join(outDir, 'encAead.mjs');
  await build({
    entryPoints: [path.join(ROOT, 'src/lib/encAead.ts')],
    bundle: true, format: 'esm', platform: 'node', target: 'node20', outfile: enc, logLevel: 'silent',
  });
  const M = await import(`file://${enc}`);
  const drain = async (s) => new Uint8Array(await new Response(s).arrayBuffer());
  const streamOf = (u8) => new Response(u8).body;
  const plain = new Uint8Array(M.AEAD_CHUNK_SIZE + 100);
  for (let i = 0; i < plain.length; i += 1) plain[i] = i & 0xff;
  const meta = M.randomAeadMetadata('f1');
  const key = await M.importAeadKey(meta, 'encrypt');
  const dkey = await M.importAeadKey(meta, 'decrypt');
  const cipher = await drain(M.encryptAeadStream(streamOf(plain), key, meta));
  // 恰好砍掉第二帧（第一帧整帧：4 字节头 + 64KiB + 16 字节 tag）
  const boundary = 4 + M.AEAD_CHUNK_SIZE + 16;
  const cut = cipher.slice(0, boundary);
  let okFull = false;
  try {
    const got = await drain(M.decryptAeadStream(streamOf(cipher), dkey, meta, undefined, plain.length));
    okFull = got.length === plain.length;
  } catch { okFull = false; }
  check('S17 传 expectedSize 时正常整文件仍解密成功', okFull);
  let truncated = false;
  try {
    await drain(M.decryptAeadStream(streamOf(cut), dkey, meta, undefined, plain.length));
  } catch (e) {
    truncated = e instanceof M.IntegrityError;
  }
  check('S17 帧边界截断 + expectedSize 抛 IntegrityError', truncated);

  const davPath = path.join(outDir, 'davPath.mjs');
  await build({
    entryPoints: [path.join(ROOT, 'src/lib/davPath.ts')],
    bundle: true, format: 'esm', platform: 'node', target: 'node20', outfile: davPath, logLevel: 'silent',
  });
  const D = await import(`file://${davPath}`);
  check('P2-6 单文件分享根 href 是 /dav（不带尾斜杠）', D.davHref('/', false) === '/dav');
  check('P2-6 目录根 href 仍是 /dav/', D.davHref('/', true) === '/dav/');
}

// ---------------------------------------------------------------------------
// 源码契约
// ---------------------------------------------------------------------------
check('S34 开启 2FA 校验当前密码后才读待确认密钥',
  /if \(patch\.two_fa_enabled\) \{[\s\S]{0,500}checkPassword\(user\.password, patch\.current_password/.test(userSrc) &&
  /checkPassword\(user\.password, patch\.current_password[\s\S]{0,800}2fa_init_/.test(userSrc));
check('S34 前端 Enable2FADialog 补丁提交 current_password',
  (() => { try {
    const p = read('frontend-patches/src/component/Pages/Setting/Security/Enable2FADialog.tsx');
    return p.includes('current_password: password') && p.includes('sendUpdateUserSetting');
  } catch { return false; } })());

check('S15 分享分片校验 callbackSecret + 访客本人 + 分享仍可写',
  /if \(session\.viaShare\) \{[\s\S]{0,400}timingSafeEqual\(session\.callbackSecret, callbackSecret\)[\s\S]{0,400}session\.visitorId !== this\.ctx\.user\.id[\s\S]{0,200}assertShareSessionWritable\(session\)/.test(uploadSrc) &&
  /assertShareSessionWritable[\s\S]{0,900}shareWriteOwner\(shareUri, true\)/.test(uploadSrc));
check('S15 completeByCallback / deleteSession 对 viaShare 同款复验',
  /if \(session\.viaShare\) await this\.assertShareSessionWritable\(session\)/.test(uploadSrc) &&
  /if \(session\.viaShare\) \{[\s\S]{0,200}session\.visitorId !== this\.ctx\.user\.id/.test(uploadSrc));
check('S15 创建分享会话记录 shareUri/visitorId；路由透传密钥头',
  uploadSrc.includes('shareUri: uri.toString()') && uploadSrc.includes('visitorId: visitor.id') &&
  fileSrc.includes("X-Upload-Callback-Secret"));
check('S15 前端分片请求带上 callback_secret',
  read('frontend-patches/src/api/api.ts').includes('"X-Upload-Callback-Secret": callbackSecret') &&
  read('frontend-patches/src/component/Uploader/core/uploader/local.ts').includes('callback_secret'));

check('S28 自动注册客户端不再带 Admin.Read/Write',
  /const AUTO_SCOPES = \[[\s\S]*?\]/.test(oauthSrc) &&
  !/const AUTO_SCOPES = \[[\s\S]*?'Admin\.(Read|Write)'/.test(oauthSrc));
check('S28 匿名 OAuth app 查询按 IP 限速',
  read('src/routes/session.ts').includes("RATE_LIMITS.oauthAppByIp") &&
  read('src/lib/rateLimit.ts').includes("oauthAppByIp: { bucket: 'oauth:app:ip'"));

check('S16 备份桶隔离：BACKUP_R2 优先，公开主桶时 fail-closed',
  backupSrc.includes('env.BACKUP_R2 ?? env.R2') &&
  /!env\.BACKUP_R2 && env\.R2_PUBLIC_BASE\?\.trim\(\)[\s\S]{0,300}return;/.test(backupSrc) &&
  read('src/env.ts').includes('BACKUP_R2?: R2Bucket') &&
  read('src/routes/admin-content.ts').includes('backup_destination'));

check('S17 decryptAeadStream expectedSize 校验 + download 传明文总长',
  /expectedSize\?: number/.test(read('src/lib/encAead.ts')) &&
  /emitted !== expectedSize/.test(read('src/lib/encAead.ts')) &&
  /decryptAeadStream\(content\.body as ReadableStream<Uint8Array>, fileKey\.key, fileKey\.meta, undefined, totalSize\)/.test(dlSrc));

check('S18 缩略图签名覆盖 src|w|h（签发与校验同串）',
  dlSrc.includes('this.ctx.signer.sign(`${src}|${w}|${h}`, expires)') &&
  fileSrc.includes('await ctx.signer.check(`${src}|${w}|${h}`, sign)'));

check('S19 分享 epoch 随机后缀 + KV 失败 fail-closed',
  /bumpShareEpoch[\s\S]{0,400}crypto\.randomUUID\(\)/.test(read('src/lib/edgeCacheAuth.ts')) &&
  /getShareEpoch[\s\S]{0,500}return `err-/.test(read('src/lib/edgeCacheAuth.ts')));

check('S5 回收站 → 网盘还原原名并清 sys 元数据',
  fsSrc.includes('fromTrash') &&
  /MetadataRestoreUri[\s\S]{0,300}finalName = original\.name/.test(fsSrc) &&
  /restoredFromTrash[\s\S]{0,600}metadata\.remove\(src\.id, MetadataExpectedCollectTime\)/.test(fsSrc));

check('S6 属主访问自己的限次分享不扣 remain_downloads',
  /isShareOwner = !!share && this\.ctx\.user\?\.id === share\.user_shares/.test(dlSrc) &&
  /!isShareOwner && shouldCountShareDownload/.test(dlSrc));

check('P2-1 disable_sys_files 阻止写入点文件（PUT + MKCOL）',
  (davSrc.match(/DAV_OPT_DISABLE_SYS_FILES\) &&\s*\n\s*uri\.name\.startsWith\('\.'\)/g) || []).length >= 2);
check('第五节 #4 POST/REPORT/SEARCH 未实现方法回 405（KNOWN_METHODS 不含 POST）',
  /const KNOWN_METHODS = new Set\(\[[\s\S]*?\]\)/.test(davSrc) &&
  !/const KNOWN_METHODS = new Set\(\[[\s\S]*?'POST'/.test(davSrc));
check('P2-10 Overwrite: F 且目标已存在（含目录）→ 412',
  /if \(dstExists && !overwrite\) return c\.body\(null, 412\)/.test(davSrc));
check('P2-9 DELETE 映射 507/409/500 而非一律 404',
  /webdav delete failed/.test(davSrc) && /return c\.body\(null, 507\)/.test(davSrc));
check('第五节 #6 allprop 含 Win32 扩展',
  /const DAV_DEFAULT_PROPS = \[[\s\S]*?'win32lastmodifiedtime'/.test(davSrc));
check('第五节 #1 DAV 密码加密失败/缺密钥不再退化为明文',
  (() => {
    const p = read('src/lib/davPassword.ts');
    return p.includes("if (!secretKey) throw new Error(") && !/catch \{\s*return plain;/.test(p);
  })());

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
