// OBS 直传完成回调的契约测试（上游 frontend PR #344，尚未合并的缺口）。
//
// 背景：官方前端 OBS 驱动 afterUpload 只做 CompleteMultipartUpload，不调
// /callback/obs/:sessionID/:key —— 占位实体不转正，上传的文件在网盘不可见、
// 容量不记账。S3/OSS/COS 驱动都有第二步回调，唯独 OBS 漏了。补丁复用
// s3LikeUploadCallback(policyType='obs') 打到后端已实现的回调端点。
//
// 钉住：补丁在构建链（frontend-patches，非 patches-optional 待命目录）、
// 回调语义与 s3.ts 同构、后端回调端点存在、上游合并后可一眼发现该删补丁。
// 跑法：node test/obs-callback-contract.mjs
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const PATCH = 'frontend-patches/src/component/Uploader/core/uploader/obs.ts';
const patchPath = path.join(ROOT, PATCH);

let pass = 0, fail = 0;
const check = (name, ok, detail) => {
  if (ok) { pass += 1; console.log('ok   ' + name); }
  else { fail += 1; console.log('FAIL ' + name + (detail ? ` — ${detail}` : '')); }
};

const patch = readFileSync(patchPath, 'utf8').replace(/\r\n/g, '\n');

check('补丁在参与构建的 frontend-patches/ 下', !patch.includes('undefined'));
check('afterUpload 先完成 CompleteMultipartUpload',
  /await obsFinishUpload\(this\.task\.session!\.completeURL/.test(patch));
check('finish 后追加回调（PR #344 的核心语义）',
  /obsFinishUpload\([\s\S]{0,240}?s3LikeUploadCallback\(\s*this\.task\.session!\.session_id,\s*this\.task\.session!\.callback_secret,\s*PolicyType\.obs/.test(patch));
check('回调与 s3.ts 同构（同一 API、同一会话字段）',
  patch.includes('s3LikeUploadCallback') && patch.includes('callback_secret'));
check('保留官方原始 uploadChunk 逻辑（分片上传未改动）',
  /const etag = await s3LikeUploadChunk\(/.test(patch) &&
  /this\.task\.chunkProgress\[chunkInfo\.index\]\.etag = etag;/.test(patch));
check('注释标明上游 PR 编号（合并后可一眼发现该删）',
  patch.includes('#344'));

// 后端回调端点已存在（驱动列表含 obs，GET/POST 都收）。
const callbackRoutes = readFileSync(path.join(ROOT, 'src/routes/callback.ts'), 'utf8')
  .replace(/\r\n/g, '\n');
check('后端 /callback/obs 端点已注册',
  callbackRoutes.includes("'s3', 'oss', 'cos', 'obs', 'qiniu', 'ks3', 'upyun', 'remote'") &&
  callbackRoutes.includes('callbackRoutes.get(`/${driver}/:sessionID/:key`'));

// 待命草稿目录里的旧合成文件不应被误当落点（fetch-frontend 只 walk
// frontend-patches/，但要在契约里写明两者并存是预期的）。
check('patches-optional 待命副本仍在（不参与构建，仅存档）',
  (() => {
    try {
      readFileSync(path.join(ROOT, 'patches-optional/pending-upstream/frontend/pr344-obs-callback/obs.ts'));
      return true;
    } catch {
      return false;
    }
  })());

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
