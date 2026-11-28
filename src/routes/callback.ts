/**
 * 上传回调路由。对应 Cloudreve v4 `routers/router.go:472-546` 的 callback 分组。
 *
 * 所有「字节不经过 Worker」的直传驱动都要这里收尾：S3 系
 * （s3/oss/cos/obs/qiniu/ks3）由前端自己打完 CompleteMultipartUpload 后
 * 用 GET 调这里，OneDrive 打完最后一个分片后用 POST 调这里，又拍云/远程
 * 策略同理。回调做的是「占位对象转正 + 容量记账 + 送索引」。
 *
 * 注意：上游 OSS/OBS 驱动还会在预签名 completeURL 上挂 `callback` 参数，
 * 让对象存储自己回源通知。我们这条链路用不到 —— 前端会显式请求本路由，
 * 再挂参数就会变成「对象存储 + 前端」各回调一次（重复转正/重复扣容量）。
 *
 * 鉴权：URL 里的 `:key` 必须等于上传会话的 `callbackSecret`。原版在
 * `middleware/auth.go:194-219` 做常量时间比较，不匹配报 `CodeCredentialInvalid`；
 * 会话不存在或过期报 `CodeUploadSessionExpired`。这三条都在服务层实现。
 */
import { Hono } from 'hono';
import type { AppBindings, AppRequest } from '../middleware/app';
import { ctxOf } from '../middleware/app';
import { fail, ok } from '../lib/response';
import { AppError, CodeFeatureNotEnabled } from '../lib/errors';
import { FileSystemService } from '../services/fs';
import { UploadService } from '../services/upload';
import { SearchService } from '../services/search';
import { hookMediaMeta } from '../services/media/indexer';

export const callbackRoutes = new Hono<AppBindings>();

/** OneDrive 直传完成回调（POST）。 */
callbackRoutes.post('/onedrive/:sessionID/:key', handleCallback);

/**
 * S3 系直传完成回调（GET，前端 sendS3LikeCompleteUpload）。
 * 对齐上游 routers/router.go：`/api/v4/callback/:driver/:sessionID/:key`，
 * driver ∈ s3/oss/cos/obs/qiniu/ks3。客户端已自行用 completeURL 完成
 * CompleteMultipartUpload，这里只负责实体转正 + 容量记账。
 */
for (const driver of ['s3', 'oss', 'cos', 'obs', 'qiniu', 'ks3', 'upyun', 'remote'] as const) {
  callbackRoutes.get(`/${driver}/:sessionID/:key`, handleCallback);
  // 又拍云与远程策略的上游回调是 POST（routers/router.go:482-497），两种
  // 方法都收，前端用哪种都不会 40019。鉴权仍靠 sessionID + key 这对随机值。
  callbackRoutes.post(`/${driver}/:sessionID/:key`, handleCallback);
}

async function handleCallback(c: AppRequest) {
  const ctx = ctxOf(c);
  try {
    const service = new FileSystemService(ctx);
    const upload = new UploadService(ctx, service);
    // 直传收尾后送全文索引 + 媒体元数据（waitUntil 不阻塞回调响应）
    const search = new SearchService(ctx);
    upload.onUploadFinished = (file) => {
      if (search.available) {
        c.executionCtx.waitUntil(
          search.indexFile(file).catch((e) => console.error('FTS index after upload failed', e)),
        );
      }
      hookMediaMeta(ctx, file);
    };
    await upload.completeByCallback(c.req.param('sessionID') ?? '', c.req.param('key') ?? '');
    return ok(c);
  } catch (e) {
    return fail(c, e);
  }
}

callbackRoutes.all('/*', (c) =>
  fail(
      c,
      new AppError(
        CodeFeatureNotEnabled,
        'Unsupported upload callback driver',
      ),
    ),
);
