/**
 * 实体下载与外链服务。对应 Cloudreve v4 的
 * `pkg/filemanager/manager/entitysource/entitysource.go` + `service/explorer/entity.go`。
 *
 * URL 有两种形态：
 *   1. 驱动能给出直链（OneDrive 的 @microsoft.graph.downloadUrl、配了公共域名的 R2）
 *      → 直接返回远端地址，浏览器/客户端拿走即可；
 *   2. 驱动需要代理（未配公共域名的 R2）
 *      → 返回本站签名地址 `/api/v4/file/content/:entityId/:speed/:name?sign=...`，
 *        由 Worker 把对象流式转发出去。
 *
 * 限速：`speed` 段在铸造代理地址时编入（属主组的 `speed_limit`，字节/秒），
 * 由内容分发端点 `serveContent` 交给 `lib/throttle.ts` 执行 —— 每片读完睡
 * `size / bps` 毫秒的等价近似（上游是令牌桶），平均速率压在限值附近。
 * 直链（形态 1）不经过 Worker，限速管不到，与上游一致。
 */
import { AppContext } from './context';
import { logAudit } from './audit';
import { FileSystemService, type DirectLinkInfo } from './fs';
import { FileSystemType, URI } from './uri';
import { type EncryptMetadata, type EntityRow, type FileRow, type ShareRow, type StoragePolicyRow } from '../db/types';
import { parseSettingBool } from '../lib/settingValues';
import { FileType } from '../lib/boolset';
import {
  decryptStream,
  importCtrKey,
  incrementCounter,
  sliceCipherStream,
  deriveFileMasterKeys,
  resolveFileKey,
} from '../lib/encCrypto';
import { decryptAeadStream, aeadFrameOffset, aeadCipherLength, AEAD_CHUNK_SIZE } from '../lib/encAead';
import {
  AppError,
  CodeFileNotFound,
  CodeRateLimited,
  CodeEntityNotExist,
  CodeEncryptError,
  CodeInvalidSign,
  CodeNoPermissionErr,
  CodeOwnerOnly,
  CodeSignExpired,
  Err,
  RangeNotSatisfiable,
} from '../lib/errors';
import { GroupPermission } from '../lib/boolset';
import type { ObjectContent } from '../storage/types';
import { mimeByExt } from '../lib/mime';
import { uuidv4 } from '../lib/crypto';
import { kvFor } from '../lib/kvRouter';
import {
  EDGE_CACHE_TTL_S,
  edgeCacheMatch,
  edgeCachePut,
  objectFromCacheResponse,
} from '../lib/edgeCache';

export interface EntityUrl {
  url: string;
  stream_saver_display_name?: string;
}

export interface FileUrlResponse {
  urls: EntityUrl[];
  expires: Date | string | null;
}

/**
 * 分享下载计数的去重窗口。
 *
 * HLS/m3u8 播放器会为每个切片调一次 /file/url；若每次都算一次下载，
 * 限次分享的视频播几十秒就把配额扣光，后续切片换签失败 → 播放中断。
 * 进程内按 `${shareId}:${entityHash}` 去重 60 秒：一次播放只扣一次，
 * 隔一阵重新播放再扣。isolate 间不共享，但同一播放的切片总落在同一 isolate，
 * 足以解决主问题，且不碰 KV 写入配额。
 */
const shareCountDedup = new Map<string, number>();
const SHARE_COUNT_WINDOW_MS = 60_000;
function shouldCountShareDownload(shareId: number, entityKey: string): boolean {
  const key = `${shareId}:${entityKey}`;
  const now = Date.now();
  const last = shareCountDedup.get(key);
  if (last !== undefined && now - last < SHARE_COUNT_WINDOW_MS) return false;
  shareCountDedup.set(key, now);
  // 顺手清理过期项，避免长生命周期 isolate 内存泄漏
  if (shareCountDedup.size > 512) {
    for (const [k, t] of shareCountDedup) {
      if (now - t >= SHARE_COUNT_WINDOW_MS) shareCountDedup.delete(k);
    }
  }
  return true;
}

export interface GetUrlOptions {
  download?: boolean;
  entity?: string;
  noCache?: boolean;
  /** 直链有效期（秒），默认取站点设置 entity_url_default_ttl */
  ttlSeconds?: number;
}

export interface ServeEntityResult {
  content: ObjectContent;
  /** 直接 302 到远端时的地址 */
  redirectTo?: string;
}

/** 直链 URL 的路径前缀（原版是 /f/:id/:name，签名后可见）。 */
export const DIRECT_LINK_PREFIX = '/f';

/**
 * 「空文件」预览用的地址。
 *
 * 新建文件（`POST /file/create`）只写 files 行、不建 entity，所以这类文件在
 * 写入首个内容前没有可下载的实体。前端查看器拿到 `/file/url` 的结果后会直接
 * `fetch(url)` 取内容：这里若抛错，`MarkdownViewer` 的 catch 会立刻
 * `closeViewer()` —— 表现就是「新建的 .md 点开就没了」。返回一个空内容的
 * data URL，查看器就以空白打开；用户编辑后保存会经 `overwriteContent` 建出
 * 首个 entity。下载请求不走这条（没有内容可下，照旧报错）。
 */
export const EMPTY_CONTENT_URL = 'data:text/plain;charset=utf-8,';

// ---------------------------------------------------------------------------
// 客户端加密的解密原语见 lib/encCrypto.ts（与前端 EncryptedBlob 的 AES-256-CTR 对称）
// ---------------------------------------------------------------------------

/**
 * 解析 Range 请求头中的 start/end（闭区间）。
 * 支持三种形态：`bytes=start-end`、`bytes=start-`、`bytes=-N`（末尾 N 字节，播放器常用）。
 */
function parseRangeStartEnd(range: string, totalSize: number): { start: number; end: number } | null {
  const m = /^bytes=(\d*)-(\d*)$/i.exec(range.trim());
  if (!m) return null; // 语法不认识 → 调用方按「忽略 Range」处理，见 rangeIsUnsupported()
  const [, startStr, endStr] = m;
  if (!startStr && !endStr) return null;
  if (!startStr) {
    // suffix：最后 N 字节
    const n = Number(endStr);
    if (!Number.isFinite(n) || n <= 0) return null;
    // 空对象没有「最后 N 字节」：直接判不可满足，否则会算出 end = -1，
    // 拼出 `bytes=0--1` 这种非法 Range 交给存储驱动。
    if (totalSize <= 0) return null;
    return { start: Math.max(0, totalSize - n), end: totalSize - 1 };
  }
  const start = Number(startStr);
  const end = endStr ? Number(endStr) : totalSize - 1;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || start >= totalSize) {
    return null;
  }
  return { start, end: Math.min(end, totalSize - 1) };
}

/**
 * 这个 Range 头是「我们根本不支持」还是「语法正确但范围不可满足」。
 *
 * RFC 7233 §3.1：服务器**可以**忽略 Range 直接回 200 + 完整内容；416 只留给
 * 「语法正确但范围不可满足」。多区间（`bytes=0-99,200-299`）我们没有实现，
 * 属于前者 —— 早期实现一律 416，多线程下载器（aria2 / IDM）的探测请求一上来
 * 就被判成文件损坏。只有形如 `bytes=a-b` 但 a/b 越界、或空对象要 suffix 的，
 * 才是真正的 416。
 */
function rangeIsUnsupported(range: string): boolean {
  const m = /^bytes=(\d*)-(\d*)$/i.exec(range.trim());
  if (!m) return true; // 多区间、其它单位、乱码
  return !m[1] && !m[2]; // `bytes=-` 空区间
}

/** 多区间 Range 单请求封顶：超过按「不支持」整体忽略（回 200 全量）。 */
const MAX_RANGES_PER_REQUEST = 16;

/**
 * 解析多区间 Range（`bytes=0-99,200-299`）。任一子区间语法非法 → null（整个
 * 头按「不支持」处理）；全部合法才返回闭区间列表。越界（start ≥ total）的
 * 子区间剔除 —— RFC 7233 §4.4：只有**全部**不可满足才 416，部分可满足时
 * 只回可满足的。剔除后为空 → 返回空数组，调用方据此抛 416。
 */
export function parseRangeList(range: string, totalSize: number): Array<{ start: number; end: number }> | null {
  const head = /^bytes=/i.exec(range.trim());
  if (!head) return null;
  const body = range.trim().slice(head[0].length);
  if (body.includes('-') === false) return null;
  const parts = body.split(',').map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0 || parts.length > MAX_RANGES_PER_REQUEST) return null;
  const out: Array<{ start: number; end: number }> = [];
  for (const part of parts) {
    // 子区间语法校验先独立做：语法错 → 整个头不支持（null）；
    // 语法对但不可满足（start ≥ total 等）→ 剔除该子区间。
    const m = /^(\d*)-(\d*)$/.exec(part);
    if (!m || (!m[1] && !m[2])) return null;
    const win = parseRangeStartEnd(`bytes=${part}`, totalSize);
    if (win) out.push(win);
  }
  return out;
}

/**
 * 把 N 个「文本前导 + 流」片段拼成一个顺序流（multipart/byteranges 响应体）。
 *
 * ⚠️ 实现约束：每次 pull 必须入队至少一个块或关闭流 —— Node 的
 * ReadableStream 对「async pull 只改内部状态、直接 return、不入队」不会
 * 再次调度 pull（消费者 read() 永远挂起）。所以这里把「先记状态再返回」
 * 的写法改成「同一轮 pull 里入队前导后继续读 body」。
 */
export function multipartStream(
  parts: Array<{ header: string; body: ReadableStream<Uint8Array> }>,
  finalText: string,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let partIndex = 0;
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  let done = false;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (done) {
        controller.close();
        return;
      }
      if (!reader) {
        // 新 part：先入队前导（保证本轮必有产出），再接着读 body。
        const part = parts[partIndex];
        controller.enqueue(encoder.encode(part.header));
        reader = part.body.getReader();
      }
      const { value, done: bodyDone } = await reader.read();
      if (!bodyDone && value) {
        controller.enqueue(value);
        return;
      }
      // 当前 part 读完：补 CRLF，推进；全部读完入队收尾并关闭。
      reader.releaseLock();
      reader = null;
      controller.enqueue(encoder.encode('\r\n'));
      partIndex++;
      if (partIndex >= parts.length) {
        controller.enqueue(encoder.encode(finalText));
        done = true;
      }
    },
    cancel() {
      reader?.cancel().catch(() => undefined);
      for (let i = partIndex; i < parts.length; i++) {
        parts[i].body.cancel().catch(() => undefined);
      }
    },
  });
}

export class DownloadService {
  constructor(
    private readonly ctx: AppContext,
    private readonly fs: FileSystemService,
  ) {}

  /**
   * 为一批文件生成下载/预览地址。
   * 与原版一致：`redirect` 只对单个 uri 生效，由路由层处理。
   */
  async getUrls(uris: URI[], options: GetUrlOptions = {}): Promise<FileUrlResponse> {
    const urls: EntityUrl[] = [];
    const now = Math.floor(Date.now() / 1000);
    const ttl = options.ttlSeconds ?? this.ctx.settings.getInt('entity_url_default_ttl', 3600);
    // 永不过期的签名 URL 无法撤销（属主删分享/封禁都管不到已签发的地址）。
    // TTL 配成 0 时兜到默认 1 小时，不允许签发 expires=0 的凭证。
    const expiresAt = now + (ttl > 0 ? ttl : 3600);

    // 本次请求里**已成功预占**的分享下载配额。预占发生在发内容之前，
    // 而后面还有可能失败的步骤（策略缺失、驱动取直链失败）。任一失败都
    // 要把已预占的退回去 —— 与 share.save() 的语义保持一致：
    // 「没发出任何内容就不该扣分享者的限次」。
    const reservedShares: number[] = [];
    try {
      for (const uri of uris) {
        // 分享「禁止下载」：真下载请求直接拒。预览（download 不为 true）仍放行，
        // 因为浏览器要先拿到数据才能显示 —— 见 ShareProps.disable_download 的说明。
        // 同一次循环里下面还要查这条 share（限次预占），这里取过的行直接复用。
        let shareRow: ShareRow | null = null;
        if (options.download === true && uri.fsType === FileSystemType.Share && uri.id) {
          const shareId = this.ctx.codec.decodeShareID(uri.id);
          shareRow = shareId !== null ? await this.ctx.shares.byId(shareId) : null;
          if (shareRow?.props?.disable_download === true) {
            throw new AppError(CodeNoPermissionErr, 'Download is disabled for this share');
          }
        }
        const file = await this.fs.mustResolve(uri);
        if (file.type !== FileType.File) {
          throw new AppError(CodeFileNotFound, 'Cannot generate download URL for a folder');
        }

        let entity: EntityRow;
        try {
          entity = await this.primaryEntityOf(file, options.entity);
        } catch (e) {
          // 新建但还没写过内容的文件没有 entity（见 EMPTY_CONTENT_URL 注释）。
          // 只有「预览」需要容错；下载仍按原逻辑报错。
          if (
            options.download !== true &&
            e instanceof AppError &&
            e.code === CodeEntityNotExist
          ) {
            urls.push({ url: EMPTY_CONTENT_URL });
            continue;
          }
          throw e;
        }
        const name = file.name;

        // 分享下载配额：**先原子预占再发内容**。原版在 GetEntityUrls 时触发
        // （downloads +1 / remain -1）。去重窗口避免 HLS 逐切片换签把限次分享的
        // 配额瞬间扣光。
        //
        // 必须预占而不是事后 +1：事后写法下两个并发请求都能通过「remain > 0」
        // 的读检查、都发出内容，最后才把计数减到 0 —— 限次分享实际可被多下。
        // 预占失败说明这次是超额的，按「已用完」拒绝，不发内容。
        if (uri.fsType === FileSystemType.Share && uri.id) {
          const shareId = this.ctx.codec.decodeShareID(uri.id);
          if (shareId !== null) {
            // 属主访问自己的分享不扣限次（S6；与密码/购买闸门对属主的豁免一致，
            // 预览也计入原来会把属主自己分享的 remain_downloads 耗光）。
            const share = shareRow ?? (await this.ctx.shares.byId(shareId));
            const isShareOwner = !!share && this.ctx.user?.id === share.user_shares;
            if (!isShareOwner && shouldCountShareDownload(shareId, String(entity.id))) {
              const reserved = await this.ctx.shares.reserveShareDownload(shareId);
              if (!reserved) {
                throw new AppError(
                  CodeRateLimited,
                  'Download limit for this share has been reached',
                );
              }
              reservedShares.push(shareId);
            }
          }
        }

        const policy = await this.ctx.policies.byId(entity.storage_policy_entities);
        if (!policy) throw Err.policyNotAllowed();
        const driver = this.ctx.driverFor(policy);
        const caps = driver.capabilities();

        // 直链驱动若无法在直链上带出我们指定的文件名，一律改走站点代理。
        // OneDrive 即如此：@microsoft.graph.downloadUrl 由微软按存储对象名下发
        // Content-Disposition，而对象名是 `{uuid}_{originname}` 这类命名规则的产物，
        // 浏览器会存成「随机前缀_真名」（实测：572b8f78-..._WPS2023...exe）。
        //
        // ⚠️ 原来只在 options.download === true 时才走代理，于是「点开预览」和
        // 其它不带 download 参数的下载路径拿到直链，浏览器另存为时同样带前缀。
        // 只要驱动声明了无法覆盖直链文件名，就不管下载意图如何都走代理。
        // 策略开了「由浏览器处理下载」(stream_saver) 时文件名由浏览器侧指定，不必中转。
        const proxyForFilename =
          caps.directUrlFilename === false && driver.settings?.stream_saver !== true;

        let url: string;
        // 加密实体必须走本站代理：直链拿到的是存储里的密文，浏览器无法自行解密。
        // 按实体的 enc_meta 判断（而非文件的 encrypted 标志），这样下载历史版本时
        // 也不会因为当前主版本是明文而误发直链。
        if (!entity.enc_meta && !caps.proxyRequired && !proxyForFilename) {
          // 驱动可直链
          url = await driver.source(entity.source, {
            expire: expiresAt > 0 ? expiresAt * 1000 : undefined,
            isDownload: options.download === true,
            displayName: name,
            speed: 0,
          });
        } else {
          url = await this.buildProxyUrl(
            entity.id,
            name,
            expiresAt,
            options.download === true,
            await this.speedLimitFor(file),
          );
        }

        const item: EntityUrl = { url };
        if (driver.settings?.stream_saver) {
          item.stream_saver_display_name = name;
        }
        urls.push(item);
        logAudit(this.ctx, 'entity_downloaded', this.ctx.user?.id ?? null, { name });
      }
    } catch (e) {
      // 发内容之前失败的：把已预占的分享下载配额退回去。
      // 语义与 share.save() 一致 —— 「没发出任何内容就不该消耗分享者的限次」。
      for (const shareId of reservedShares) {
        await this.ctx.shares.refundShareDownload(shareId).catch(() => undefined);
      }
      throw e;
    }

    return { urls, expires: expiresAt > 0 ? new Date(expiresAt * 1000).toISOString() : null };
  }

  /** 取文件的主实体；`entityHashId` 指定时校验归属。 */
  private async primaryEntityOf(file: FileRow, entityHashId?: string): Promise<EntityRow> {
    if (entityHashId) {
      const id = this.ctx.codec.decodeEntityID(entityHashId);
      if (id === null) throw new AppError(CodeEntityNotExist, 'Entity not found');
      const entity = await this.ctx.entities.byId(id);
      if (!entity) throw new AppError(CodeEntityNotExist, 'Entity not found');
      // entity hashid 是公开下发的（文件列表、分享页、WOPI 头），不能凭一个
      // id 就换全库任意实体内容。必须确认它属于本次已鉴权的文件（含历史版本）。
      const owned = await this.ctx.entities.listByFile(file.id);
      if (!owned.some((e) => e.id === entity.id)) {
        throw new AppError(CodeEntityNotExist, 'Entity not found');
      }
      return entity;
    }
    if (!file.primary_entity) {
      throw new AppError(CodeEntityNotExist, 'File has no content entity');
    }
    const entity = await this.ctx.entities.byId(file.primary_entity);
    if (!entity) throw new AppError(CodeEntityNotExist, 'Entity not found');
    return entity;
  }

  /** 构造本站代理下载地址并签名。`download` 为真时响应带 attachment 头。 */
  private async buildProxyUrl(
    entityId: number,
    name: string,
    expiresAt: number,
    download: boolean,
    speed = 0,
  ): Promise<string> {
    const base = this.ctx.settings.siteUrl.replace(/\/+$/, '');
    const entityHash = this.ctx.codec.encodeEntityID(entityId);
    const path = `/api/v4/file/content/${entityHash}/${speed}/${encodeURIComponent(name)}`;
    const sign = await this.ctx.signer.sign(path, expiresAt);
    // 上游语义（pkg/cluster/routes/routes.go:15）：query 里 `download` 非空
    // 即表示强制下载；签名只覆盖 pathname，query 参数不参与签名
    const suffix = download ? '?download=true&sign=' : '?sign=';
    return `${base}${path}${suffix}${encodeURIComponent(sign)}`;
  }

  /**
   * 给从节点 agent 铸一个**签名直链**（打包/解压任务下派用，审计 v5 #3）。
   * agent 直接 GET 这条 URL 拿文件内容，不经 Worker 中转。TTL 由调用方定
   * （任务可能排队 + 下载大文件，默认 2 小时）。
   */
  async mintContentUrl(file: FileRow, ttlSeconds = 7200): Promise<string> {
    if (!file.primary_entity) {
      throw new AppError(CodeEntityNotExist, 'File has no content entity');
    }
    const expiresAt = Math.floor(Date.now() / 1000) + Math.max(60, Math.trunc(ttlSeconds));
    return this.buildProxyUrl(file.primary_entity, file.name, expiresAt, true, 0);
  }

  /**
   * 文件属主的组下载限速（字节/秒，0 = 不限）。
   * 编进代理 URL 的 `:speed` 段，由内容分发端点执行 —— 代理地址是
   * 签名给匿名用的，执行时拿不到用户上下文，所以限速必须在铸造时带上。
   *
   * 策略级 `tps_limit`（字节/秒，0 = 不限）在这里取交集（审计 v5 #6）：
   * 之前只存不用。二者都配时取较小值 —— 策略限速是对整个桶的保护上限，
   * 不能被更大的组限速绕过。
   */
  private async speedLimitFor(file: FileRow): Promise<number> {
    const user = this.ctx.user;
    let speed = 0;
    if (user && user.id === file.owner_id) speed = user.group?.speed_limit ?? 0;
    else if (file.owner_id) {
      const owner = await this.ctx.users.byId(file.owner_id);
      speed = (await this.ctx.groups.byId(owner!.group_users))?.speed_limit ?? 0;
    }
    // 策略 tps_limit：主实体所在的存储策略。查不到时忽略（不收紧）。
    if (file.primary_entity) {
      const entity = await this.ctx.entities.byId(file.primary_entity).catch(() => null);
      if (entity) {
        const policy = await this.ctx.policies.byId(entity.storage_policy_entities).catch(() => null);
        const tps = Number(policy?.settings?.tps_limit ?? 0);
        if (tps > 0) speed = speed > 0 ? Math.min(speed, tps) : tps;
      }
    }
    return speed;
  }

  /**
   * 40044：账本（DB）里有这行实体，但存储后端里对应对象不在（存储层 404）。
   * 正常上传收尾会先 HEAD 校验对象存在再提交实体（见 upload.ts finishUpload），
   * 所以「有行没对象」基本都是**事后**丢的：bucket 里被手动/生命周期删除、
   * 存储策略的 bucket/server 配置改过（旧对象在旧桶里）、或对象被别的工具清掉。
   * 把定位三要素（实体 id / 策略 / 对象键）带进错误，拿到这条就能直接去桶里核对。
   */
  private objectMissingError(entity: EntityRow, policy: StoragePolicyRow | null): AppError {
    const detail = [
      `entity=${entity.id}`,
      `policy=${policy ? `${policy.name}#${policy.id}` : String(entity.storage_policy_entities)}`,
      `key=${entity.source}`,
    ].join(', ');
    return new AppError(CodeFileNotFound, `Object not found in storage backend (${detail})`);
  }

  /**
   * 代理下载：把实体内容以流的形式返回。
   * 支持 Range 透传，便于视频拖动与断点续传。
   *
   * **边缘 CDN 缓存**（`policy.settings.edge_cache === true` 且非 Range 请求时）：
   * 先查 Cloudflare 边缘缓存（规范化键不含签名 query），未命中回源后经
   * waitUntil 把完整响应写入缓存。同文件重复下载直接边缘命中，
   * 不再回源存储。Range（206）与限速不参与缓存 —— 限速在路由层施加，
   * 缓存里始终是未限速的原始流。
   */
  async serveEntity(
    entityHashId: string,
    name: string,
    range?: string | null,
    edgeCache?: { origin: string; waitUntil?: (p: Promise<unknown>) => void },
    /**
     * 只回元信息（对应 HEAD 请求）。走驱动自己的 HEAD（S3 HeadObject /
     * OneDrive 元信息），不把整个对象拉回 Worker —— 播放器探测一个 4GB 视频
     * 时，原来会把整个文件流式读过一遍再丢掉。
     */
    head = false,
  ): Promise<ObjectContent> {
    const entityId = this.ctx.codec.decodeEntityID(entityHashId);
    if (entityId === null) throw new AppError(CodeEntityNotExist, 'Entity not found');

    const entity = await this.ctx.entities.byId(entityId);
    if (!entity) throw new AppError(CodeEntityNotExist, 'Entity not found');

    const policy = await this.ctx.policies.byId(entity.storage_policy_entities);
    if (!policy) throw Err.policyNotAllowed();
    const driver = this.ctx.driverFor(policy);

    // 加密实体不解密后写边缘缓存：缓存里必须是密文，明文不能落在 CDN。
    const cacheable =
      !!edgeCache && !range && policy.settings?.edge_cache === true && !entity.enc_meta;
    const cacheKey = `/__edge_cache__/content/${entityHashId}/${encodeURIComponent(name)}`;

    if (cacheable) {
      const hit = await edgeCacheMatch(edgeCache!.origin, cacheKey);
      if (hit) return objectFromCacheResponse(hit, entity.size ?? 0);
    }

    // 只回元信息（HEAD）：加密实体也一样，密文与明文等长，size 直接可用，
    // 不必把对象拉回来解密。
    if (head) {
      const meta = await driver.meta(entity.source);
      if (!meta) throw this.objectMissingError(entity, policy);
      // 空 body：调用方（serveContent）遇到 HEAD 本来就不回响应体。
      return { body: new Response(null).body as ReadableStream, size: meta.size };
    }

    // 多区间 Range（`bytes=0-99,200-299`，多线程下载器的分段探测）：RFC 7233
    // §4.1 multipart/byteranges。每个子区间独立走一次单区间取流（加密实体
    // 各自带解密窗口），拼成一个 multipart 流；总长精确可算，Content-Length
    // 照常下发。全部子区间越界 → 416；语法错 / 超上限 → parseRangeList 返回
    // null，落回下面 rangeIsUnsupported 的「忽略 → 200 全量」语义。
    const plainSize = Number(entity.size ?? 0);
    if (range && plainSize > 0) {
      const ranges = parseRangeList(range, plainSize);
      if (ranges && ranges.length > 1) {
        return this.serveEntityMultipart(entity, name, ranges);
      }
      if (ranges && ranges.length === 0) throw new RangeNotSatisfiable(plainSize);
    }

    // 客户端加密实体：存储里是密文，这里还原成明文再返回（下载/预览无感）。
    if (entity.enc_meta) {
      let meta: EncryptMetadata;
      try {
        meta = JSON.parse(entity.enc_meta) as EncryptMetadata;
      } catch {
        throw new AppError(CodeEncryptError, 'Corrupted encryption metadata');
      }
      // JSON.parse 能返回 null / 数组 / 字符串，后面取字段会抛 TypeError（→ 500）
      if (!meta || typeof meta !== 'object') {
        throw new AppError(CodeEncryptError, 'Corrupted encryption metadata');
      }
      let fileKey: Awaited<ReturnType<typeof resolveFileKey>>;
      try {
        const masterKeys = await deriveFileMasterKeys(this.ctx.env, this.ctx.settings.secretKey);
        fileKey = await resolveFileKey(meta, 'decrypt', masterKeys);
      } catch (e) {
        throw new AppError(
          CodeEncryptError,
          e instanceof Error ? e.message : 'Corrupted encryption metadata',
        );
      }

      // 实体 size 是明文大小。v1 CTR 密文与明文等长；v2 AEAD 每块多 20 字节，
      // 但对外仍然用明文 size，Range 按明文偏移计算。
      const totalSize = Number(entity.size ?? 0);

      if (!range) {
        const content = await driver.get(entity.source, null);
        if (!content) throw this.objectMissingError(entity, policy);
        if (!content.body) return content;
        return {
          ...content,
          body: fileKey.kind === 'aead'
            ? decryptAeadStream(content.body as ReadableStream<Uint8Array>, fileKey.key, fileKey.meta, undefined, totalSize)
            : decryptStream(content.body as ReadableStream<Uint8Array>, fileKey.key, fileKey.iv),
          size: totalSize,
        };
      }

      // Range 请求：AES-CTR 的计数器按**绝对块偏移**推进，所以只需取
      // 「起始块对齐位置 → end」这一段密文，解密后丢掉前导字节即可。
      // 这样大文件的拖动播放不会把整个对象拉进内存（旧实现是整段解密再切片）。
      const win = parseRangeStartEnd(range, totalSize);
      if (!win) {
        // 不认识的 Range（多区间等）→ 按 RFC 7233 §3.1 忽略它，回 200 + 完整内容。
        // 只有「语法对但范围不可满足」才是 416。
        if (rangeIsUnsupported(range)) {
          const content = await driver.get(entity.source, null);
          if (!content) throw this.objectMissingError(entity, policy);
          if (!content.body) return content;
          return {
            ...content,
            body: fileKey.kind === 'aead'
              ? decryptAeadStream(content.body as ReadableStream<Uint8Array>, fileKey.key, fileKey.meta, undefined, totalSize)
              : decryptStream(content.body as ReadableStream<Uint8Array>, fileKey.key, fileKey.iv),
            size: totalSize,
          };
        }
        throw new RangeNotSatisfiable(totalSize);
      }

      if (fileKey.kind === 'aead') {
        // 分块 AEAD：密文帧每块多 20 字节，**存 Range 必须用帧偏移算**，
        // 不能用明文偏移（否则第二块起就错位、必然验签失败）。
        const firstBlock = Math.floor(win.start / AEAD_CHUNK_SIZE);
        const lastBlock = Math.floor(win.end / AEAD_CHUNK_SIZE);
        const from = aeadFrameOffset(firstBlock);
        const to = Math.min(
          aeadFrameOffset(lastBlock + 1) - 1,
          aeadCipherLength(totalSize) - 1,
        );
        const part = await driver.get(entity.source, `bytes=${from}-${to}`);
        if (!part?.body) throw new RangeNotSatisfiable(totalSize);
        const body = decryptAeadStream(part.body as ReadableStream<Uint8Array>, fileKey.key, fileKey.meta, {
          firstBlock,
          skip: win.start - firstBlock * AEAD_CHUNK_SIZE,
          take: win.end - win.start + 1,
        });
        return {
          body,
          size: totalSize,
          contentType: part.contentType,
          contentRange: `bytes ${win.start}-${win.end}/${totalSize}`,
        };
      }
      const { key, iv } = fileKey;
      const alignedStart = win.start - (win.start % 16);
      // 覆盖窗口所需密文 = 从块边界到窗口终点；解密后先丢 win.start 落在
      // 首块内的前导明文，再取 wanted 字节。旧实现是「整段解密再 slice」，
      // 这两步截取在流式化时缺一不可（缺了就是长度对、字节错位）。
      const cipherLen = win.end - alignedStart + 1;
      const wanted = win.end - win.start + 1;
      const skipPlain = win.start - alignedStart;
      const part = await driver.get(entity.source, `bytes=${alignedStart}-${win.end}`);
      if (!part?.body) throw new RangeNotSatisfiable(totalSize);

      // 流式解密：整段 arrayBuffer 会把「4GB 视频的 Range 拖动」变成 OOM
      // （isolate 内存上限 128MB）。AES-CTR 是独立计数器流，从块边界起
      // 逐块解密即可；预先把 counter 推进到 alignedStart/16。
      const cipherBody = sliceCipherStream(
        part.body as ReadableStream<Uint8Array>,
        part.contentRange ? 0 : alignedStart,
        cipherLen,
      );
      const plainStream = decryptStream(cipherBody, key, incrementCounter(iv, alignedStart / 16));
      const body = sliceCipherStream(plainStream, skipPlain, wanted);

      return {
        body,
        size: totalSize,
        contentType: part.contentType,
        contentRange: `bytes ${win.start}-${win.end}/${totalSize}`,
      };
    }

    const content = await driver.get(entity.source, range ?? null);
    if (!content) throw this.objectMissingError(entity, policy);
    void name;

    // 回源成功且是完整 200 内容 → 后台写入边缘缓存（tee 出一路流，不影响本次响应）
    if (cacheable && !content.contentRange && content.body) {
      const [toClient, toCache] = (content.body as ReadableStream).tee();
      const headers = new Headers();
      headers.set('Content-Type', content.contentType ?? 'application/octet-stream');
      headers.set('Content-Length', String(content.size));
      const cacheRes = new Response(toCache, { status: 200, headers });
      edgeCachePut(edgeCache!.waitUntil, edgeCache!.origin, cacheKey, cacheRes, EDGE_CACHE_TTL_S);
      return { ...content, body: toClient };
    }

    return content;
  }

  /**
   * 多区间 Range 响应（multipart/byteranges）。每个子区间递归走一次单区间
   * `serveEntity`（加密实体复用同一套解密窗口逻辑，Driver Range 也各取各的），
   * 代价是每区间多一次实体/策略读取 —— 区间数有 MAX_RANGES_PER_REQUEST 封顶，
   * 可接受。Content-Length 是「全部前导 + 各段字节 + 收尾」的精确值。
   */
  private async serveEntityMultipart(
    entity: EntityRow,
    name: string,
    ranges: Array<{ start: number; end: number }>,
  ): Promise<ObjectContent> {
    const total = Number(entity.size ?? 0);
    const entityHash = this.ctx.codec.encodeEntityID(entity.id);
    const fallbackType = mimeByExt(name) ?? 'application/octet-stream';
    const boundary = `cmb${uuidv4().replace(/-/g, '')}`;
    const parts: Array<{ header: string; body: ReadableStream<Uint8Array>; length: number }> = [];
    for (const { start, end } of ranges) {
      const single = await this.serveEntity(entityHash, name, `bytes=${start}-${end}`);
      const header =
        `--${boundary}\r\n` +
        `Content-Type: ${single.contentType ?? fallbackType}\r\n` +
        `Content-Range: bytes ${start}-${end}/${total}\r\n\r\n`;
      // 前导只有 ASCII（boundary/字段名/数字），字符串长度即字节长度。
      parts.push({ header, body: single.body as ReadableStream<Uint8Array>, length: end - start + 1 });
    }
    const finalText = `--${boundary}--\r\n`;
    const totalLength =
      parts.reduce((acc, p) => acc + p.header.length + p.length + 2, 0) + finalText.length;
    return {
      body: multipartStream(parts, finalText),
      size: totalLength,
      contentType: `multipart/byteranges; boundary=${boundary}`,
      contentRange: null,
      multipart: true,
    };
  }

  /**
   * 缩略图地址。
   *
   * 优先用驱动自带的原生缩略图（OneDrive 等）；R2/S3 等无原生缩略图的驱动，
   * 对图片走 Cloudflare Image Resizing 实时缩放——把原始对象签名地址交给新增的
   * `/api/v4/file/thumbimg` 端点，由 Worker 在取图时实时缩放后回传。视频/Office
   * 文档缩略图仍依赖驱动原生能力（OneDrive 可用）。
   */
  async thumb(uri: URI): Promise<{ url: string; expires: string | null }> {
    const file = await this.fs.mustResolve(uri);
    if (file.type !== FileType.File || !file.primary_entity) {
      return { url: '', expires: null };
    }
    const entity = await this.ctx.entities.byId(file.primary_entity);
    if (!entity) return { url: '', expires: null };

    // 用户主动禁用缩略图（前端「重置/禁用缩略图」写 `thumb:disabled` 元数据，
    // 上游 thumbnail.go:97 同款语义）：禁用后一律回空 —— 前端据 metadata
    // 直接走图标，`GET /file/thumb` 返回空 url 等于「该文件没有缩略图」。
    // 顺带把 video-cover 的读取合并成一次，别查两遍。
    const fileMeta = await this.ctx.metadata.listByFile(file.id, true).catch(() => []);
    if (fileMeta.some((m) => m.name === 'thumb:disabled')) {
      return { url: '', expires: null };
    }

    const policy = await this.ctx.policies.byId(entity.storage_policy_entities);
    if (!policy) return { url: '', expires: null };
    const driver = this.ctx.driverFor(policy);
    const ext = file.name.split('.').pop()?.toLowerCase() ?? '';

    // 策略缩略图能力位（thumb_exts / thumb_support_all_exts / thumb_max_size）：
    // 上游按这些位决定「这个文件有没有缩略图」（policy.go + thumbnail.go）。
    // 后台表单一直能配，这里却不检查、直接铸 URL —— 现在补上。只在策略真的
    // 声明了配置时启用，避免把「没配过」的存量部署一夜之间全变成无缩略图。
    const thumbExts = policy.settings?.thumb_exts ?? [];
    const supportAll = policy.settings?.thumb_support_all_exts === true;
    const maxSizeLimit = policy.settings?.thumb_max_size ?? 0;
    if (supportAll || thumbExts.length > 0 || maxSizeLimit > 0) {
      const inExtList = supportAll || thumbExts.includes(ext);
      const withinSize =
        maxSizeLimit <= 0 || Number(entity.size ?? 0) <= Number(maxSizeLimit);
      if (!inExtList || !withinSize) return { url: '', expires: null };
    }

    // 驱动自带的原生缩略图（OneDrive 等）优先；加密实体后端看到的是密文，跳过原生缩略图。
    const native = entity.enc_meta
      ? null
      : await driver.thumb(entity.source, 'large').catch(() => null);
    if (native) return { url: native, expires: null };

    const clampDim = (n: number): number =>
      Number.isFinite(n) ? Math.max(1, Math.min(2048, Math.trunc(n))) : 512;
    const w = clampDim(this.ctx.settings.getInt('thumb_width', 512));
    const h = clampDim(this.ctx.settings.getInt('thumb_height', 512));
    const base = this.ctx.settings.siteUrl.replace(/\/+$/, '');
    const expires = Math.floor(Date.now() / 1000) + 3600;

    // 音乐封面（music_cover 生成器）：内嵌 APIC/covr 由 /thumbcover 实时提取，
    // 端点内带边缘缓存，避免每首都回源解析。 Workers 跑不了 ffprobe，
    // 但读内嵌图片字节不需要任何原生程序。
    const isMusic = ['mp3', 'm4a', 'aac', 'alac', 'flac'].includes(ext);
    if (isMusic && this.ctx.settings.getBool('thumb_music_cover_enabled', false)) {
      const size = Number(entity.size ?? 0);
      const maxSize = this.ctx.settings.getInt('thumb_music_cover_max_size', 1073741824);
      if (size > 0 && size <= maxSize) {
        const entityHash = this.ctx.codec.encodeEntityID(entity.id);
        const path = `/api/v4/file/thumbcover/${entityHash}/${encodeURIComponent(file.name)}`;
        const sign = await this.ctx.signer.sign(path, expires);
        return {
          url: `${base}${path}?w=${w}&h=${h}&sign=${encodeURIComponent(sign)}`,
          expires: null,
        };
      }
    }

    // 视频封面：服务端没有解码器，封面由前端在播放时截首帧回传
    // （POST /file/videocover），存在 metadata 的 thumb:cover 里。
    // 取过封面就直接用，没取过就退回到默认图标（不影响列表渲染）。
    const isVideo = ['mp4', 'm4v', 'mov', '3gp', '3g2'].includes(ext);
    if (isVideo && this.ctx.settings.getBool('thumb_video_cover_enabled', true)) {
      const meta = fileMeta;
      if (meta.some((m) => m.name === 'thumb:cover')) {
        const entityHash = this.ctx.codec.encodeEntityID(entity.id);
        const path = `/api/v4/file/videocover/${entityHash}/${encodeURIComponent(file.name)}`;
        const sign = await this.ctx.signer.sign(path, expires);
        return {
          url: `${base}${path}?w=${w}&h=${h}&sign=${encodeURIComponent(sign)}`,
          expires: null,
        };
      }
    }

    // R2/S3 等无原生缩略图：对图片走 Cloudflare Image Resizing 实时缩放
    const isImage = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'avif', 'tif', 'tiff'].includes(
      ext,
    );
    if (!isImage) return { url: '', expires: null };

    const ttl = this.ctx.settings.getInt('entity_url_default_ttl', 3600);
    // 加密实体：用带签名的解密代理地址作为缩略图源，Image Resizing 拿到的是明文；
    // 否则直接交给驱动签发原始对象地址。
    const src = entity.enc_meta
      ? await this.buildProxyUrl(entity.id, file.name, expires, false, 0).catch(() => null)
      : await driver
          .source(entity.source, {
            expire: Date.now() + ttl * 1000,
            isDownload: false,
            displayName: file.name,
            speed: 0,
          })
          .catch(() => null);
    if (!src) return { url: '', expires: null };

    // 缩略图 URL 原来漏传 expires，sign() 默认 0 = 永久可重放。
    // S18：签名必须覆盖 src + w + h —— 原来只签 src，而缓存键含 w/h，
    // 一张签名图可派生任意多缓存条目（每条都要回源 + resize）。
    const sign = await this.ctx.signer.sign(`${src}|${w}|${h}`, expires);
    const url = `${base}/api/v4/file/thumbimg?src=${encodeURIComponent(src)}&w=${w}&h=${h}&sign=${encodeURIComponent(sign)}`;
    return { url, expires: null };
  }

  // -------------------------------------------------------------------------
  // 外链（直链）
  // -------------------------------------------------------------------------

  async createDirectLink(uris: URI[], speed = 0): Promise<DirectLinkInfo[]> {
    const user = this.ctx.requireUser();
    const base = this.ctx.settings.siteUrl.replace(/\/+$/, '');
    const results: DirectLinkInfo[] = [];
    for (const uri of uris) {
      const file = await this.fs.mustResolve(uri);
      if (file.owner_id !== user.id && !this.ctx.isAdmin) {
        throw new AppError(CodeOwnerOnly, 'Only owner or administrator can perform this action');
      }
      // Pro 组级设置 folder_direct_link：允许为目录生成直链。
      if (file.type === FileType.Folder && !this.ctx.groupSettingBool('folder_direct_link', false)) {
        throw new AppError(
          CodeNoPermissionErr,
          'Folder direct links are not enabled for your group',
        );
      }
      const link = await this.ctx.directLinks.create(file.id, file.name, speed);
      logAudit(this.ctx, 'get_direct_link', user.id, { name: file.name });
      const id = this.ctx.codec.encodeSourceLinkID(link.id);
      results.push({
        id,
        // 字段名对齐前端直链契约：link = 直链 URL，file_url = 文件 URI
        link: `${base}${DIRECT_LINK_PREFIX}/${id}/${encodeURIComponent(file.name)}`,
        url: `${base}${DIRECT_LINK_PREFIX}/${id}/${encodeURIComponent(file.name)}`,
        downloaded: link.downloads,
        created_at: link.created_at.toISOString(),
        file_url: uri.toString(),
      });
    }
    return results;
  }

  async deleteDirectLink(linkHashId: string): Promise<void> {
    const id = this.ctx.codec.decodeSourceLinkID(linkHashId);
    if (id === null) throw new AppError(404, 'Direct link not found');
    const link = await this.ctx.directLinks.byId(id);
    if (!link) throw new AppError(404, 'Direct link not found');
    const user = this.ctx.requireUser();
    const file = await this.ctx.files.byId(link.file_id);
    if (!file || (file.owner_id !== user.id && !this.ctx.isAdmin)) {
      throw new AppError(CodeOwnerOnly, 'Only owner or administrator can perform this action');
    }
    await this.ctx.directLinks.softDelete(id);
    logAudit(this.ctx, 'delete_direct_link', user.id, { name: file.name });
  }

  /**
   * 访问短链 `/d/<slug>`：校验后返回文件直链地址。
   *
   * 与 visitDirectLink 共用后半段权限校验，只把入口从 hashid 换成 slug。
   */
  async visitShortLink(slug: string, method: 'GET' | 'HEAD' = 'GET'): Promise<string> {
    const link = await this.ctx.directLinks.bySlug(slug);
    if (!link) throw new AppError(404, 'Direct link not found');
    return this.resolveDirectLinkTarget(link.id, link.file_id, link.speed, method);
  }

  /** 访问直链：返回远端地址（由路由层 302）。 */
  async visitDirectLink(linkHashId: string, method: 'GET' | 'HEAD' = 'GET'): Promise<string> {
    const id = this.ctx.codec.decodeSourceLinkID(linkHashId);
    if (id === null) throw new AppError(404, 'Direct link not found');
    const link = await this.ctx.directLinks.byId(id);
    if (!link) throw new AppError(404, 'Direct link not found');
    return this.resolveDirectLinkTarget(link.id, link.file_id, link.speed, method);
  }

  /**
   * Pro 目录直链：返回目录浏览 HTML（null = 目标不是目录，调用方按普通文件直链处理）。
   *
   * 目录直链忽略文件权限设置（官方 Pro `folderDirectLink`），但属主状态、属主组
   * `source_batch` 与 `folder_direct_link` 开关仍会校验；子路径用 `?p=a/b` 传递，
   * 逐段按名字解析，拒绝 `..` / `.` / 路径穿越。
   */
  async tryFolderDirectLink(
    linkHashId: string,
    relPath = '',
    method: 'GET' | 'HEAD' = 'GET',
  ): Promise<string | null> {
    const id = this.ctx.codec.decodeSourceLinkID(linkHashId);
    if (id === null) return null;
    const link = await this.ctx.directLinks.byId(id);
    if (!link) return null;
    const root = await this.ctx.files.byId(link.file_id);
    if (!root) return null;
    if (root.type !== FileType.Folder) return null;
    if (root.file_children === null && root.name !== '') {
      throw new AppError(404, 'Direct link not found');
    }
    const owner = root.owner_id ? await this.ctx.users.byId(root.owner_id) : null;
    if (!owner || owner.status !== 'active') {
      throw new AppError(404, 'Direct link not found');
    }
    const ownerGroup = owner.group_users ? await this.ctx.groups.byId(owner.group_users) : null;
    // 与创建直链时 ctx.groupSettingBool 同一套解析（'true'/1/'yes' 都算开），
    // 之前这里要求严格 === true，管理员写成字符串时创建成功、浏览却 404。
    if (
      !ownerGroup ||
      !ownerGroup.settings ||
      (ownerGroup.settings.source_batch ?? 0) <= 0 ||
      !parseSettingBool(ownerGroup.settings.folder_direct_link, false)
    ) {
      throw new AppError(404, 'Direct link not found');
    }

    // 解析子目录路径（逐段按名字向下，拒绝 .. / . / 空段）
    let current = root;
    if (relPath) {
      const segments = relPath.split('/').filter((s) => s.length > 0);
      for (const seg of segments) {
        if (seg === '.' || seg === '..') throw new AppError(404, 'Direct link not found');
        const next = await this.ctx.files.childByName(current.id, seg);
        if (!next || next.type !== FileType.Folder) {
          throw new AppError(404, 'Direct link not found');
        }
        current = next;
      }
    }

    // 目录浏览不消耗下载次数：只有下面签发的真实文件直链被访问时才会计数。
    // 之前每次打开目录都 +1，刷一下页面就能把直链的下载统计灌水。
    const PAGE_SIZE = 1000;
    const MAX_LISTED = 10000; // 目录浏览页硬上限，超过要明确提示而不是静默截断
    const listedFiles: FileRow[] = [];
    let total = 0;
    for (let page = 0; listedFiles.length < MAX_LISTED; page++) {
      const listed = await this.ctx.files.list({
        parentId: current.id,
        ownerId: root.owner_id,
        page,
        pageSize: PAGE_SIZE,
        orderBy: 'name',
        orderDirection: 'asc',
      });
      total = listed.total;
      listedFiles.push(...listed.files);
      if (listed.files.length < PAGE_SIZE || listedFiles.length >= total || total === 0) break;
    }

    const esc = (s: string): string =>
      s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const base = this.ctx.settings.siteUrl.replace(/\/+$/, '');
    const expiresAt = Math.floor(Date.now() / 1000) + 3600;
    const rows: string[] = [];
      // 批量取实体：原来每个子文件一次 entities.byId 串行往返，1000 个文件
      // 的目录就是 1000 次跨区查询，浏览页要等好几秒。
      const entityIds = [
        ...new Set(
          listedFiles
            .filter((c) => c.type !== FileType.Folder && c.primary_entity)
            .map((c) => c.primary_entity!),
        ),
      ];
      const entityMap = new Map<number, EntityRow>();
      if (entityIds.length > 0) {
        for (const e of await this.ctx.entities.byIds(entityIds)) entityMap.set(e.id, e);
      }
      for (const child of listedFiles) {
        const childPath = relPath ? `${relPath}/${child.name}` : child.name;
        if (child.type === FileType.Folder) {
          rows.push(
            `<li><a href="/f/${encodeURIComponent(linkHashId)}/${encodeURIComponent(child.name)}?p=${encodeURIComponent(childPath)}">${esc(child.name)}/</a></li>`,
          );
          continue;
        }
        if (!child.primary_entity) {
          rows.push(`<li>${esc(child.name)}</li>`);
          continue;
        }
        const entity = entityMap.get(child.primary_entity);
        if (!entity) {
          rows.push(`<li>${esc(child.name)}</li>`);
          continue;
        }
        const proxy = await this.buildProxyUrl(entity.id, child.name, expiresAt, true, 0);
        rows.push(
          `<li><a href="${esc(proxy.replace(base, ''))}">${esc(child.name)}</a> (${Number(child.size ?? 0)} bytes)</li>`,
        );
      }
    const overflow = total > listedFiles.length
      ? `<li class="truncated">…… 仅显示前 ${listedFiles.length} / ${total} 项</li>`
      : '';
    return (
      `<!doctype html><html><head><meta charset="utf-8"><title>${esc(current.name || '/')}</title></head>` +
      `<body><h1>${esc(current.name || '/')}</h1><ul>${rows.join('')}${overflow}</ul></body></html>`
    );
  }

  /**
   * 直链共用的属主/组权限校验 + 签发目标地址。
   *
   * `method` 决定预签名用哪个 HTTP 方法：HEAD 请求跟到 GET 预签名地址上会被
   * 对象存储判签名不符（SigV4 把方法写进了待签名串），必须先按 HEAD 签
   * （对齐上游 39824e89）。HEAD 不计下载次数 —— 播放器/网盘的探测请求不该
   * 消耗分享配额。
   */
  private async resolveDirectLinkTarget(
    id: number,
    fileId: number,
    speed: number,
    method: 'GET' | 'HEAD' = 'GET',
  ): Promise<string> {

    const file = await this.ctx.files.byId(fileId);
    if (!file || !file.primary_entity) throw Err.fileNotFound();

    // 进了回收站的文件必须立刻断链。
    //
    // 回收站项的判定是「file_children IS NULL 且 name != ''」（进回收站时
    // moveToTrash 把 name 改成随机 uuid、file_children 置 NULL，行本身还在）。
    // 而 direct_links 只在**彻底删除**（purgeBatch）时才 deleteByFileIds ——
    // 软删除路径不清直链。于是「把文件删进回收站」之后，原来的 /f/<hashid>
    // 与 /d/<slug> 仍然能 302 到真实对象：用户以为删掉了，别人手里的链接
    // 还能继续下载。这里补上判断。
    if (file.file_children === null && file.name !== '') {
      throw new AppError(404, 'Direct link not found');
    }

    // 上游 PR #3524（GetFileFromDirectLink）：属主被封禁/删除，或其当前
    // 所在组已无源流能力（source_batch <= 0）时，直链立即失效。
    const owner = file.owner_id ? await this.ctx.users.byId(file.owner_id) : null;
    if (!owner || owner.status !== 'active') {
      throw new AppError(404, 'Direct link not found');
    }
    const ownerGroup = owner.group_users ? await this.ctx.groups.byId(owner.group_users) : null;
    if (!ownerGroup || !ownerGroup.settings || (ownerGroup.settings.source_batch ?? 0) <= 0) {
      throw new AppError(404, 'Direct link not found');
    }

    const entity = await this.ctx.entities.byId(file.primary_entity);
    if (!entity) throw new AppError(CodeEntityNotExist, 'Entity not found');

    const policy = await this.ctx.policies.byId(entity.storage_policy_entities);
    if (!policy) throw Err.policyNotAllowed();
    const driver = this.ctx.driverFor(policy);
    const caps = driver.capabilities();

    // 下载计数是统计性质：写失败不该把下载一起打断（与 info() 里
    // incrementViews 的 waitUntil 容错同一取舍）。
    if (method !== 'HEAD') await this.ctx.directLinks.incrementDownloads(id).catch(() => undefined);

    if (!entity.enc_meta && !caps.proxyRequired) {
      return driver.source(entity.source, {
        isDownload: true,
        displayName: file.name,
        speed,
        method,
      });
    }

    // 需要代理时返回本站签名地址（带上属主组限速）
    // TTL 配 0 会签出永不过期的地址（check 现在会拒绝，下载立刻坏）。
    const ttl = Math.max(60, this.ctx.settings.getInt('entity_url_default_ttl', 3600));
    const expiresAt = Math.floor(Date.now() / 1000) + ttl;
    return this.buildProxyUrl(entity.id, file.name, expiresAt, true, await this.speedLimitFor(file));
  }

  /**
   * 打包下载：创建一个带签名的临时归档会话，返回 archive.zip 直链。
   *
   * 对应上游 `FileURLService.GetArchiveDownloadSession`（service/explorer/file.go:387）：
   * KV 里存 `{uris, requester_id}`（键前缀 `archive_`，TTL 取站点设置
   * `archive_timeout`），随后对 `/api/v4/file/archive/:sessionID/archive.zip`
   * 签名。取包端点（routes/file.ts）按签名放行，并恢复请求者身份跑打包。
   */
  async archiveDownload(uris: URI[]): Promise<FileUrlResponse> {
    this.ctx.requireGroupPermission(
      GroupPermission.ArchiveDownload,
      'Archive download is not allowed for your group',
    );
    // 分享「禁止下载」与 getUrls 同一道闸门：取包端点会在后续 collect 时
    // 逐个 mustResolve（付费/密码/白名单在那里复验），但 resolveShare 不看
    // disable_download —— 不在这里拦，就能用打包下载把「禁止下载」分享的
    // 完整内容打包拿走（S3）。
    for (const uri of uris) {
      if (uri.fsType === FileSystemType.Share && uri.id) {
        const shareId = this.ctx.codec.decodeShareID(uri.id);
        const share = shareId !== null ? await this.ctx.shares.byId(shareId) : null;
        if (share?.props?.disable_download === true) {
          throw new AppError(CodeNoPermissionErr, 'Download is disabled for this share');
        }
      }
    }
    const user = this.ctx.requireUser();
    const sessionId = crypto.randomUUID();
    // 上游默认 20 秒（archive_timeout）；边缘版默认放宽到 600，下限 60（KV 最低 TTL）
    const ttl = Math.max(60, this.ctx.settings.getInt('archive_timeout', 600));
    const now = Math.floor(Date.now() / 1000);
    const expiresAt = now + ttl;

    await kvFor(this.ctx.env, 'upload').put(
      `archive_${sessionId}`,
      JSON.stringify({ uris: uris.map((u) => u.toString()), requester_id: user.id }),
      { expirationTtl: ttl },
    );

    const base = this.ctx.settings.siteUrl.replace(/\/+$/, '');
    const path = `/api/v4/file/archive/${sessionId}/archive.zip`;
    const sign = await this.ctx.signer.sign(path, expiresAt);
    return {
      urls: [{ url: `${base}${path}?sign=${encodeURIComponent(sign)}` }],
      expires: new Date(expiresAt * 1000).toISOString(),
    };
  }
}

export { CodeInvalidSign, CodeSignExpired, FileSystemType };
