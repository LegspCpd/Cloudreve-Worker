/**
 * Cloudflare R2 驱动。
 *
 * 走 Worker 的 R2 绑定，**不需要** S3 的 AK/SK。上传默认中转模式：
 * 客户端把分片打到 `/api/v4/file/upload/:sessionId/:index`，Worker 用绑定的
 * multipart API 写入 R2。这样避免了在 KV 里存二进制，也不需要把 R2 的
 * 长期密钥下发到客户端。
 *
 * 已知取舍（见 README「已知差异」）：
 *   - 预签名直传（审计 v5 #6）：配置 R2_S3_ACCESS_KEY/R2_S3_SECRET_KEY +
 *     R2_S3_API_BASE（或策略 server/bucket_name）后，上传凭据改发 upload_urls
 *     直传 R2 的 S3 API，解掉 Workers 请求体上限；未配置则维持中转。
 *   - 未配置 R2_PUBLIC_BASE 时，下载经 Worker 代理（`proxyRequired = true`）。
 */
import { S3CompatibleDriver } from './s3';
import type { Env } from '../env';
import type { StoragePolicyRow } from '../db/types';
import {
  resolveChunkSize,
  type DriverCapabilities,
  type GetSourceArgs,
  type ObjectContent,
  type StorageDriver,
  type UploadCredential,
  type UploadRequest,
  type UploadSession,
  type UploadedPart,
  alignChunkSize,
} from './types';

/** R2 的 public 域名不需要编码整段路径，逐段编码即可。 */
function encodeKeyPath(key: string): string {
  return key
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

/** 解析 `bytes=start-end` 形式的 Range 头。 */
function parseRange(
  range: string | null | undefined,
  size: number,
): { offset: number; length: number } | null {
  if (!range) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  if (!m) return null;
  const [, startRaw, endRaw] = m;
  if (startRaw === '' && endRaw === '') return null;
  if (startRaw === '') {
    // 后缀范围：bytes=-500 → 最后 500 字节
    const suffix = Number(endRaw);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    const offset = Math.max(0, size - suffix);
    return { offset, length: size - offset };
  }
  const offset = Number(startRaw);
  const end = endRaw === '' ? size - 1 : Number(endRaw);
  if (!Number.isFinite(offset) || !Number.isFinite(end) || end < offset) return null;
  return { offset, length: Math.min(end, size - 1) - offset + 1 };
}

export class R2Driver implements StorageDriver {
  // R2 兼容 S3 API；策略类型按上游词表呈现为 's3'（前端枚举无 'r2'）。
  readonly type = 's3';
  readonly chunkSize: number;
  readonly settings;

  constructor(
    private readonly env: Env,
    readonly policy: StoragePolicyRow,
  ) {
    this.settings = policy.settings ?? {};
    // R2 multipart 要求除最后一片外每片不小于 5MB，默认取 25MB（与原版 S3 驱动一致）。
    this.chunkSize = alignChunkSize(Math.max(5 * 1024 * 1024, resolveChunkSize(policy.settings, 25 << 20)));
  }

  private get bucket(): R2Bucket {
    if (!this.env.R2) {
      throw new Error('R2 binding is not configured');
    }
    return this.env.R2;
  }

  capabilities(): DriverCapabilities {
    return {
      // 没有公共域名时只能经 Worker 代理下载
      proxyRequired: !this.env.R2_PUBLIC_BASE,
      uploadSentinelRequired: true,
      maxSourceExpire: 0,
      thumbSupportedExts: [],
      thumbSupportAllExts: false,
      thumbMaxSize: 0,
    };
  }

  /**
   * 预签名直传的委托（审计 v5 #6）。
   *
   * R2 的 Workers 绑定**没有** `createPresignedUrl`（社区已证实是讹传），
   * SigV4 预签名必须有 R2 API token 的 AK/SK。所以这里的做法是：当
   * 「AK/SK + S3 端点 + 桶名」齐全时，直接构造一个 S3CompatibleDriver
   * （复用它的 SigV4 presign / multipart 全套）下发 upload_urls + completeURL；
   * 缺任何一项 → null，调用方退回 Worker 中转（现状行为，不破坏存量部署）。
   *
   * 凭据来源（优先级从高到低）：
   *   - 环境变量 `R2_S3_ACCESS_KEY` / `R2_S3_SECRET_KEY`（R2 API token）；
   *   - 策略里直接填 access_key/secret_key（那样根本不会路由到本驱动）。
   * 端点来源：策略 `server` / `settings.server_side_endpoint` →
   * `R2_S3_API_BASE`（形如 `https://<accountid>.r2.cloudflarestorage.com`）。
   * 桶名：策略 `bucket_name`（wrangler.toml 绑定里的同一个桶）。
   */
  private presignDelegate(): S3CompatibleDriver | null {
    const accessKey = String(this.env.R2_S3_ACCESS_KEY ?? this.policy.access_key ?? '').trim();
    const secretKey = String(this.env.R2_S3_SECRET_KEY ?? this.policy.secret_key ?? '').trim();
    const endpoint = String(
      this.settings.server_side_endpoint || this.policy.server || this.env.R2_S3_API_BASE || '',
    ).trim();
    const bucket = String(this.policy.bucket_name ?? '').trim();
    if (!accessKey || !secretKey || !endpoint || !bucket) return null;
    let u: URL;
    try {
      u = new URL(endpoint.includes('://') ? endpoint : `https://${endpoint}`);
    } catch {
      return null;
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return new S3CompatibleDriver({
      ...this.policy,
      server: u.toString().replace(/\/+$/, ''),
      bucket_name: bucket,
      access_key: accessKey,
      secret_key: secretKey,
    });
  }

  async token(session: UploadSession, file: UploadRequest): Promise<UploadCredential> {
    const expires = Math.floor(session.expireAt / 1000);

    // 直传模式（审计 v5 #6）：委托 S3CompatibleDriver 走标准 S3 直传流程
    // （一律 multipart → upload_urls 逐片 PUT → completeURL 合并 →
    // /callback/s3/:session/:key 转正）。解掉 Workers 中转的请求体上限
    // （免费 100MB / 付费 200-500MB）。会话的 uploadId 与绑定共用同一个桶，
    // cancelToken / meta 走绑定照样生效。
    const delegate = this.presignDelegate();
    if (delegate) {
      return delegate.token(session, file);
    }

    // 中转模式（无凭据配置时的现状）：小文件单次写入，不必开 multipart。
    if (file.size <= this.chunkSize) {
      return {
        session_id: session.id,
        chunk_size: 0, // 0 表示客户端只发一个分片（index=0，长度等于文件大小）
        expires,
      };
    }

    const mpu = await this.bucket.createMultipartUpload(file.savePath, {
      httpMetadata: file.mimeType ? { contentType: file.mimeType } : undefined,
    });
    session.uploadId = mpu.uploadId;

    return {
      session_id: session.id,
      chunk_size: this.chunkSize,
      expires,
      uploadID: mpu.uploadId,
    };
  }

  async writeChunk(
    session: UploadSession,
    index: number,
    body: ReadableStream,
    _length: number,
  ): Promise<UploadedPart | null> {
    if (!session.uploadId) {
      // 单次写入路径
      await this.bucket.put(session.savePath, body, {
        httpMetadata: session.mimeType ? { contentType: session.mimeType } : undefined,
      });
      return null;
    }

    const mpu = this.bucket.resumeMultipartUpload(session.savePath, session.uploadId);
    const part = await mpu.uploadPart(index + 1, body);
    return { partNumber: part.partNumber, etag: part.etag };
  }

  async completeUpload(session: UploadSession): Promise<void> {
    if (!session.uploadId) return; // 单次写入已在 writeChunk 内完成
    const parts = [...(session.parts ?? [])].sort((a, b) => a.partNumber - b.partNumber);
    if (parts.length === 0) return;
    const mpu = this.bucket.resumeMultipartUpload(session.savePath, session.uploadId);
    await mpu.complete(parts);
  }

  async cancelToken(session: UploadSession): Promise<void> {
    if (session.uploadId) {
      try {
        const mpu = this.bucket.resumeMultipartUpload(session.savePath, session.uploadId);
        await mpu.abort();
      } catch {
        // 会话可能已过期，忽略
      }
    }
    // 无论是不是覆盖上传，savePath 都是本次会话新生成的占位对象键
    // （generateSavePath 每次都出新键，不会等于原文件的实体源）。取消时必须
    // 清掉它，否则会留下孤立对象、永久占用存储。
    try {
      await this.bucket.delete(session.savePath);
    } catch {
      // ignore
    }
  }

  async delete(sources: string[]): Promise<string[]> {
    if (sources.length === 0) return [];
    // R2 绑定单次 delete 支持数组，超过 1000 个时分批
    const failed: string[] = [];
    for (let i = 0; i < sources.length; i += 1000) {
      const batch = sources.slice(i, i + 1000);
      try {
        await this.bucket.delete(batch);
      } catch {
        failed.push(...batch);
      }
    }
    return failed;
  }

  async put(file: UploadRequest, body: ReadableStream, _contentLength: number): Promise<void> {
    if (!file.overwrite) {
      const head = await this.bucket.head(file.savePath);
      if (head) throw new Error('Object existed');
    }
    await this.bucket.put(file.savePath, body, {
      httpMetadata: file.mimeType ? { contentType: file.mimeType } : undefined,
    });
  }

  async get(source: string, range?: string | null): Promise<ObjectContent | null> {
    const head = await this.bucket.head(source);
    if (!head) return null;
    const parsed = parseRange(range, head.size);
    const obj = await this.bucket.get(source, parsed ? { range: parsed } : undefined);
    if (!obj) return null;
    return {
      body: obj.body,
      size: obj.size,
      contentType: obj.httpMetadata?.contentType,
      contentRange: parsed ? `bytes ${parsed.offset}-${parsed.offset + parsed.length - 1}/${head.size}` : null,
    };
  }

  /**
   * R2 绑定原生支持分页列举（导入任务用）。`continuation` 对应 R2 的 cursor。
   */
  async list(
    prefix: string,
    options: { continuation?: string; afterKey?: string; limit?: number } = {},
  ): Promise<{ keys: { key: string; size: number; lastModified: Date }[]; continuation: string | null }> {
    const res = await this.bucket.list({
      prefix: prefix || undefined,
      cursor: options.continuation || undefined,
      limit: Math.min(1000, Math.max(1, options.limit ?? 1000)),
    });
    const keys = res.objects
      .map((o) => ({ key: o.key, size: o.size, lastModified: o.uploaded }))
      .filter((k) => !options.afterKey || k.key > options.afterKey);
    return { keys, continuation: res.truncated ? (res.cursor ?? null) : null };
  }

  async meta(source: string): Promise<{ size: number } | null> {
    const head = await this.bucket.head(source);
    return head ? { size: head.size } : null;
  }

  async source(source: string, _args: GetSourceArgs): Promise<string> {
    const base = this.env.R2_PUBLIC_BASE;
    if (!base) {
      // 没有公共域名，调用方应改用站点代理（capabilities().proxyRequired 为 true）
      throw new Error('R2 public base is not configured, use proxy instead');
    }
    return `${base.replace(/\/+$/, '')}/${encodeKeyPath(source)}`;
  }

  async thumb(): Promise<string | null> {
    return null;
  }
}
