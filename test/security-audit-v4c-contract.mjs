// 审计 v4 剩余项（S4/S7/S11/S14/S27 + DAV P1-2/P2-3/P2-4/P2-5 + 第五节 #2/#8）
// 的源码契约。行为级部分见 test/aead-upload-contract.mjs（前端 AEAD ↔ 后端解密
// 逐字节对齐）、scripts/test-dav-locks.mjs（锁按资源域互斥）。
//
// 跑法：node test/security-audit-v4c-contract.mjs
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');

let pass = 0;
let fail = 0;
function check(name, ok, detail = '') {
  if (ok) { pass += 1; console.log('ok   ' + name); }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ` — ${detail}` : '')); }
}

const uploadSrc = read('src/services/upload.ts');
const userSrc = read('src/services/user.ts');
const repoSrc = read('src/db/repo.ts');
const fsSrc = read('src/services/fs.ts');
const shareSrc = read('src/services/share.ts');
const repoMethod = name => repoSrc.split('  async ' + name + '(')[1]?.split('\n  async ')[0] ?? '';
const davSrc = read('src/routes/dav.ts');
const locksSrc = read('src/lib/davLocks.ts');
const mig26 = read('migrations/0026_audit_v4b.sql');
const provision = read('src/db/provision.ts');
const frontBlob = read('frontend-patches/src/component/Uploader/core/uploader/encrypt/blob.ts');
const frontBase = read('frontend-patches/src/component/Uploader/core/uploader/base.ts');
const frontExplorer = read('frontend-patches/src/api/explorer.ts');
const frontOd = read('frontend-patches/src/component/Uploader/core/uploader/onedrive.ts');

// --- S11 主上传链路 AEAD v2 ---
check('S11 createSession 优先 AEAD（encryption_aead_v2 + 客户端声明 gcm-chunked）',
  uploadSrc.includes("this.ctx.settings.getBool('encryption_aead_v2', true)") &&
  uploadSrc.includes('EncryptionCipher.Aes256GcmChunked') &&
  uploadSrc.includes('newEncryptMetadata(String(fileRow.id), useAead)'));
check('S11 AEAD 会话按 64KiB 对齐 chunk_size 并校验密文分片长度',
  uploadSrc.includes('session.chunkSize % AEAD_CHUNK_SIZE !== 0') &&
  /aeadUpload \? aeadCipherLength\(expectedPlain\) : expectedPlain/.test(uploadSrc));
check('S11 AEAD 收尾按密文公式核对对象大小（实体 size 仍是明文）',
  /const expectedStoredSize = session\.aeadUpload\s*\n?\s*\? aeadCipherLength\(session\.size\)/.test(uploadSrc));
check('S11 前端声明 gcm-chunked + EncryptedBlob 支持 AES-GCM 分帧',
  frontBase.includes('EncryptionCipher.aes256gcmchunked') &&
  frontBlob.includes('aes256gcmchunked') &&
  frontBlob.includes('cloudreve-edge/aead/v2|') &&
  frontExplorer.includes('aes-256-gcm-chunked'));
check('S11 OneDrive 密文总长按 AEAD 公式（range total）',
  frontOd.includes('ciphertextSizeFor'));

// --- S14 上传分片状态落库 ---
check('S14 分片到达状态用 DB 主键 upsert（不再 KV 整会话回写）',
  uploadSrc.includes('INSERT INTO upload_session_chunks (session_id, chunk_index, part)') &&
  uploadSrc.includes('ON CONFLICT (session_id, chunk_index) DO UPDATE') &&
  (uploadSrc.match(/this\.saveSession\(/g) ?? []).length === 1 &&
  uploadSrc.split('async uploadChunk(')[0].includes('await this.saveSession(session)') &&
  /loadSessionChunkIndexes|loadSessionParts/.test(uploadSrc));
check('S14 会话删除顺带清分片行；迁移建表并有 cron 清理',
  uploadSrc.includes('DELETE FROM upload_session_chunks WHERE session_id') &&
  mig26.includes('CREATE TABLE IF NOT EXISTS upload_session_chunks') &&
  read('src/services/cron.ts').includes("DELETE FROM upload_session_chunks"));

// --- S27 refresh jti 原子占用 ---
check('S27 已用 jti 用 DB ON CONFLICT 原子判定（KV 只留滚动兼容）',
  userSrc.includes('ON CONFLICT (jti) DO NOTHING') &&
  userSrc.includes('refresh_token_reuse_detected') &&
  mig26.includes('CREATE TABLE IF NOT EXISTS used_refresh_tokens'));

// --- S4 关联级配额归属 ---
check('S4 file_entities 记录 quota_owner/quota_amount（迁移+回填）',
  mig26.includes('ADD COLUMN IF NOT EXISTS quota_owner') &&
  mig26.includes('quota_amount = e.size'));
const purge = repoMethod('purgeFiles');
const detach = repoMethod('detachVersion');
const save = repoMethod('saveSharedFile');
const commit = repoMethod('commitUpload');
const chargeLink = 'INSERT INTO file_entities (file_id, entity_id, quota_owner, quota_amount)';
check('S4 永久删除、版本删除和裁剪均按实际移除的关联在同一语句中退款',
  fsSrc.includes('entities.purgeFiles(ids, unlinkOnly)') &&
  purge.includes('fe.quota_owner AS uid, fe.quota_amount AS size') &&
  purge.includes('FROM removed r JOIN file_entities fe ON fe.file_id = r.id') &&
  purge.includes('sum(size)::bigint AS bytes FROM credits GROUP BY uid') &&
  purge.includes('u.storage - c.bytes') &&
  fsSrc.includes('entities.detachVersion(file.id, target.id)') &&
  uploadSrc.includes('entities.detachVersion(fileId, e.id)') &&
  detach.includes('RETURNING entity_id, quota_owner, quota_amount') &&
  detach.includes('u.storage - r.quota_amount') && detach.includes('u.id = r.quota_owner'));
check('S4 转存只为主实体关联记账（B 不为历史版本多退）',
  shareSrc.includes('files.saveSharedFile(file, user.id, dstFolder.id, share, this.ctx.maxStorage)') &&
  save.includes('UPDATE users u SET storage = u.storage + a.size') &&
  save.includes('UPDATE shares sh SET downloads = sh.downloads + 1') &&
  save.includes('fe.entity_id = s.primary_entity') && save.includes(chargeLink) &&
  save.includes('SELECT id, primary_entity, owner_id, size FROM saved WHERE primary_entity IS NOT NULL'));
check('S4 上传收尾在同一事务里写入关联记账',
  (uploadSrc.match(/entities\.commitUpload\(/g) ?? []).length === 2 &&
  commit.includes('UPDATE users SET storage = storage + ${args.size}') &&
  commit.includes('EXISTS (SELECT 1 FROM charged)') && commit.includes(chargeLink) &&
  commit.includes('SELECT ${args.fileId}, id, ${args.uid}, size FROM claimed') &&
  commit.includes('FROM claimed e JOIN linked l ON l.entity_id = e.id'));

// --- S7 授权读取直接查库，禁止复用已撤销的分享 ---
const bundle = repoMethod('infoBundle');
check('S7 文件与分享授权均读取当前未删除的分享，不缓存鉴权结果',
  !repoSrc.includes('sharebundle:') && !/\b(?:cache\w*|kv)\s*[.(]/i.test(bundle) &&
  bundle.includes('await this.sql`') && bundle.includes('WHERE s.id = ${id} AND s.deleted_at IS NULL') &&
  fsSrc.includes('await this.ctx.shares.infoBundle(shareId)') &&
  shareSrc.includes('await this.ctx.shares.infoBundle(shareId)'));

// --- S28 存量自动注册客户端剥 Admin scope ---
check('S28 provision 数据补丁剥存量 Admin scope',
  provision.includes("patchStripAutoAdminScopes") &&
  provision.includes("props->>'auto_provisioned' = 'true'") &&
  provision.includes("'Admin.Read'") && provision.includes("'Admin.Write'") &&
  provision.includes("bootstrap:done:v31"));

// --- DAV P1-2 / P2-3 / P2-4 / P2-5 ---
check('P1-2 GET/HEAD 整块缓冲上限提到 16 MiB',
  davSrc.includes('const DAV_BUFFER_MAX = 16 * 1024 * 1024'));
check('P2-3 infinity BFS 层内 4 路并发（减少串行往返）',
  davSrc.includes('queue.splice(0, 4)') && davSrc.includes('Promise.all'));
check('P2-4 LOCK 占位文件打标 + UNLOCK 回收 + cron 兜底',
  davSrc.includes('_davPlaceholder: true') &&
  davSrc.includes('createdFileId') &&
  davSrc.includes('cleanupDavPlaceholders([lock.createdFileId], false)') &&
  locksSrc.includes("_davPlaceholder' = 'true'") &&
  read('src/services/cron.ts').includes('staleDavPlaceholders(sql)') &&
  read('src/services/cron.ts').includes('cleanupDavPlaceholders(ids, true)'));
check('P2-5 锁互斥按资源域（realm），同分享跨用户共享锁',
  locksSrc.includes("COALESCE(metadata::jsonb->>'realm', '') = $8") &&
  locksSrc.includes("COALESCE(metadata::jsonb->>'realm', '') = ${scope}") &&
  davSrc.includes('function davLockRealm(c: AppRequest)') &&
  davSrc.includes("return `share:${base.id}`") &&
  davSrc.includes('loadDavLocks(ctx.sql, davLockRealm(c))'));

// --- 第五节 #2 DAV 分享密码拆出 uri ---
check('第五节 #2 dav_accounts.uri_secret：创建/更新拆密码加密封存，读取时还原',
  mig26.includes('ALTER TABLE dav_accounts ADD COLUMN IF NOT EXISTS uri_secret') &&
  repoSrc.includes('uri_secret') &&
  read('src/routes/devices.ts').includes('splitDavAccountUri(body.uri)') &&
  read('src/routes/devices.ts').includes('sealDavPassword(keyMaterial, split.password)') &&
  read('src/lib/davAccountUri.ts').includes('joinDavAccountUri') &&
  davSrc.includes('revealDavPassword(keyMaterial, cached.uriSecret)'));
check('第五节 #2 DAV 认证缓存不落分享密码明文（缓存存 uri_secret 密文）',
  davSrc.includes('uriSecret: raws.uri_secret'));

// --- 第五节 #8 DAV 密钥支持 ENCRYPTION_MASTER_KEY（v2 信封） ---
check('第五节 #8 DAV 密码 v2 信封用独立主密钥（轮换 secret_key 不失效）',
  read('src/lib/davPassword.ts').includes("PREFIX_V2 = 'enc:v2:'") &&
  read('src/lib/davPassword.ts').includes("primary !== legacy ? 'v2' : 'v1'") &&
  read('src/settings/provider.ts').includes('get davPasswordKeyMaterial') &&
  read('src/settings/provider.ts').includes('ENCRYPTION_MASTER_KEY'));

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
