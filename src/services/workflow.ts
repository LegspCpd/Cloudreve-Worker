/**
 * 任务流服务。对应 Cloudreve v4 的 `service/explorer/workflows.go` 与后台任务队列。
 *
 * ## 与原版最大的结构差异，先说清楚
 *
 * 原版把任务丢进后台 goroutine 池慢慢跑，前端轮询进度。Workers 是**请求作用域**的：
 * 响应一返回，这次执行的 CPU 预算就结束了，没有常驻进程能接着跑。
 *
 * 所以这里改成「**请求内同步跑完**」：
 *   - 打包（create_archive）：边打包边上传，跑完任务就是 completed；
 *   - 远程下载（remote_download）：边下边传，跑完就是 completed。
 *
 * 代价是单次能处理的体积受 Workers 的 CPU/内存上限约束，因此设了
 * `MAX_WORKFLOW_BYTES` 作为硬闸门 —— 超了就明确报「太大」，而不是
 * 建一个永远跑不完的任务给用户看。这比假装排队要诚实。
 *
 * 已经实现的任务：打包（create_archive）、解压（extract_archive）、远程下载
 * （remote_download）、从存储策略导入（import）、重建全文索引（rebuild_fts）。
 * 解压与导入跟打包一样受 `MAX_WORKFLOW_BYTES` 约束 —— 都是边读边写，跑在
 * 请求作用域里，超了直接报「太大」。
 *
 * 真正的「没实现」只有一类：需要常驻进程持续消费队列的语义（原版的 worker
 * 池、`busy_workers` 指标）。管理端那个数字在边缘版恒为 0，是如实反映。
 */
import { AppContext } from './context';
import { FileSystemService } from './fs';
import { UploadService } from './upload';
import type { EncryptMetadata, EntityRow, FileRow, TaskRow } from '../db/types';
import { EntityType, FileType, GroupPermission } from '../lib/boolset';
import { FileSystemType } from '../services/uri';
import { DownloadService, EMPTY_CONTENT_URL } from './download';
import { decryptFull, decryptStream, importCtrKey, deriveFileMasterKeys } from '../lib/encCrypto';
import { AppError, CodeFeatureNotEnabled, CodeUnsupportedArchiveType, Err } from '../lib/errors';
import { createZipStream, type ZipEntry } from '../lib/zip';
import {
  readCentralDirectory,
  readEntry,
  safeEntryPath,
  ZipIOError,
  type RangeReader,
  type ZipEntry as ZipReadEntry,
} from '../lib/zipread';
import {
  detectArchiveFormat,
  canExtractFormat,
  unsupportedMessage,
  listArchive,
  gunzip,
  type ArchiveEntry,
  type ArchiveSource,
} from '../lib/archive';
import {
  parseTar,
  readTarEntry,
  rangeByteSource,
  streamByteSource,
  walkTar,
} from '../lib/tar';
import { openSevenZip } from '../lib/sevenzip';
import { extractXz, MAX_XZ_EXTRACT_BYTES } from '../lib/xz';
import { extractBzip2, MAX_BZ2_EXTRACT_BYTES } from '../lib/bzip2';
import { joinUnder, URI, validateName } from './uri';
import { dispatchRemoteDownload, dispatchTranscode, dispatchArchiveTask, markDispatched } from './nodeTasks';
import { probeAndStore } from './media/indexer';
import { assertSafeRemoteUrl, safeFetch, UnsafeRemoteUrlError, type SsrfOptions } from '../lib/ssrf';

/**
 * 单个任务允许处理的字节上限。
 *
 * 定在 200MB：Workers 请求内可用内存 128MB，打包是按分片流式处理的
 * （内存里最多同时存在一个分片），200MB 是 CPU 时间比内存先见底的量级。
 */
export const MAX_WORKFLOW_BYTES = 200 * 1024 * 1024;

/**
 * 请求者的打包/解压组配额上限（审计 v5 #6：组设置「只存不用」接线）。
 *
 * 上游 `CompressSize` / `DecompressSize`（字节，0 = 不限）就是干这个的，
 * 之前固定 200MB、组的配额表单是摆设。 Workers 边缘执行路径是硬上限，
 * 组配额只能在它之下**收紧**：
 *   - `compress_size` 管打包（zip 产出大小）；
 *   - `decompress_size` 管解压（展开后的总字节数）；
 *   - 0 / 未配置 → 维持 MAX_WORKFLOW_BYTES。
 */
export function workflowByteLimitFor(
  groupSettings: { compress_size?: number; decompress_size?: number } | null | undefined,
  kind: 'compress' | 'decompress',
): number {
  const configured = kind === 'compress' ? groupSettings?.compress_size : groupSettings?.decompress_size;
  if (typeof configured === 'number' && configured > 0) {
    return Math.min(configured, MAX_WORKFLOW_BYTES);
  }
  return MAX_WORKFLOW_BYTES;
}

/**
 * 解压任务的 ZIP 本体大小上限。解压需要把条目按段读入内存，
 * 这个值定在 80MB —— Workers 请求内 128MB 内存，扣除中央目录与
 * 单条目解压缓冲后的安全量级。
 */
export const MAX_EXTRACT_ZIP_BYTES = 80 * 1024 * 1024;
/**
 * 加密压缩包的解压上限。
 *
 * 加密包没有可用的随机访问（AES-CTR 要靠绝对偏移算计数器），只能整段解密
 * 到内存后再走 zip 目录解析，峰值是「密文 + 明文」两份。按 32MB 封顶，
 * 给解压过程中的缓冲留出余量（Worker 是 128MB）。
 */
export const MAX_EXTRACT_ENCRYPTED_ZIP_BYTES = 32 * 1024 * 1024;

/**
 * 必须整段进内存的压缩包（xz / bz2）上限。
 *
 * 这两种格式不支持随机访问：压缩包本体和解压结果**同时**驻留内存。原来
 * 输入按 80 MiB、输出按 64 MiB 各自封顶，加起来 144 MiB，已经超过 isolate
 * 的 128 MiB —— 一个 80 MiB 的 `.tar.xz` 就能把请求打成 1102。输入收到
 * 32 MiB，输出再按剩余预算收紧（见解压分支里的 budget）。
 */
export const MAX_EXTRACT_BUFFERED_BYTES = 32 * 1024 * 1024;

/**
 * 单个条目解压后的上限（防 zip bomb 的硬闸门）。
 *
 * 100 MiB 等于「压缩数据 + 解压缓冲 + 落库 Blob 拷贝」三份贴着 128 MiB 上限，
 * 正常网盘场景里单文件超过 32 MiB 的压缩包很少，收紧到 32 MiB。
 */
const MAX_EXTRACT_ENTRY_BYTES = 32 * 1024 * 1024;

/** 单次解压请求允许占用的总内存预算（isolate 128 MiB 的保守值）。 */
const EXTRACT_MEMORY_BUDGET = 96 * 1024 * 1024;

/** 解压 / 导入任务的条目数上限（条目录、目录创建都是逐条 DB 写）。 */
const MAX_WORKFLOW_ENTRIES = 1000;

/** 导入任务的对象总大小上限（导入只建引用不搬数据，可比解压宽松）。 */
const MAX_IMPORT_BYTES = 1024 * 1024 * 1024;

/** 递归列举目录时的单页大小。 */
const LIST_PAGE_SIZE = 500;

/**
 * 打包时允许的最深目录层数。
 *
 * `walk` 是递归的，深层嵌套会把 Worker 调用栈打爆（比 Node 更紧）。
 * 64 层远超任何正常目录结构，同时给数据损坏成环留了余量。
 */
const MAX_ARCHIVE_DEPTH = 64;

/**
 * 单个压缩包允许的最大条目数。
 *
 * 与 zip.ts 的 `MAX_ENTRIES`（0xffff）对齐，但**必须在收集阶段就拦住**：
 * createZipStream 的检查发生在全部条目已经收进内存之后，几十万文件时内存
 * 早就炸了，那条检查永远跑不到。
 */
const MAX_ARCHIVE_ENTRIES = 0xffff;

interface ArchiveItem {
  /** 包内路径；目录以 `/` 结尾 */
  name: string;
  file: FileRow;
  isDir: boolean;
}

/** 把若干 Uint8Array 拼成一个。 */
function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function bytesToStream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

/** 把整个流读进内存（仅用于受上限约束的段读取）。导出给压缩包浏览路由复用。 */
export async function drain(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    total += value.length;
  }
  return concatBytes(parts);
}

/**
 * 条目名解码器：ZIP 未标 UTF-8 的名字按指定编码解（如 gbk）。
 * 编码不受支持或解码失败时回退 UTF-8，绝不让整个任务因编码崩掉。
 * 导出给 `/file/archive` 列表路由复用。
 */
export function nameDecoder(encoding?: string): ((bytes: Uint8Array) => string) | undefined {
  if (!encoding || encoding.toLowerCase() === 'utf-8' || encoding.toLowerCase() === 'utf8') {
    return undefined;
  }
  try {
    const decoder = new TextDecoder(encoding, { fatal: false });
    return (bytes) => decoder.decode(bytes);
  } catch {
    return undefined;
  }
}

export class WorkflowService {
  constructor(
    private readonly ctx: AppContext,
    private readonly fs: FileSystemService,
  ) {}

  // -------------------------------------------------------------------------
  // 打包
  // -------------------------------------------------------------------------

  /**
   * 把一组来源 URI 展开成 zip 条目（目录递归展开，内容惰性打开）。
   * 导出给 `/file/archive/:sessionID/archive.zip` 流式打包下载复用。
   */
  async archiveEntries(sources: string[]): Promise<ZipEntry[]> {
    const items = await this.collect(sources);
    return items.map((item) => ({
      name: item.name,
      modifiedAt: item.file.updated_at,
      data: item.isDir ? null : () => this.openFileStream(item.file),
    }));
  }

  /**
   * 把 `src` 打成 zip 写到 `dst`。
   *
   * 对应上游 `explorer.ArchiveWorkflowService` + `controllers.CreateArchive`。
   * 上游是建任务后台跑；这里同步跑完，返回时任务已经是 completed（或 error）。
   */
  async createArchive(args: { src: string[]; dst: string }): Promise<TaskRow> {
    const user = this.ctx.requireUser();
    // 打包/解压/远程下载都是组权限位（RemoteDownload / ArchiveTask）控制的功能：
    // 种子在 provision 里只发给 Admin 组，但三条入口此前从不校验 —— 默认组
    // 用户可白嫖服务端压缩 CPU 与出网抓取（S29）。
    this.ctx.requireGroupPermission(GroupPermission.ArchiveTask, 'Archive task is not allowed for your group');
    if (!args.src.length) throw Err.param('src is required');
    if (!args.dst) throw Err.param('dst is required');

    const task = await this.ctx.tasks.create({
      type: 'create_archive',
      userId: user.id,
      publicState: { summary: { props: { src_multiple: args.src, dst: args.dst } } },
    });

    try {
      const items = await this.collect(args.src);
      const encoder = new TextEncoder();

      // store 模式下 zip 的最终大小可以精确算出来，上传会话一开始就要知道总长度
      let zipSize = 22;
      for (const item of items) {
        const nameLen = encoder.encode(item.name).length;
        zipSize += 30 + nameLen + (item.isDir ? 0 : item.file.size) + 16; // local + data + descriptor
        zipSize += 46 + nameLen; // central directory entry
      }
      if (zipSize > workflowByteLimitFor(user.group?.settings, 'compress')) {
        throw new AppError(
          CodeFeatureNotEnabled,
          `Archive would be ${zipSize} bytes, which exceeds the size limit configured for your group`,
        );
      }

      // 打包下派（审计 v5 #3）：有 CreateArchive 能力位的节点时交给节点跑，
      // 解掉 200MB 请求内闸门；没有节点则回落到下面的请求内同步执行。
      const output = URI.parse(args.dst);
      if (output.fsType === FileSystemType.My && items.every(item => !item.file.encrypted)) {
        const dispatched = await dispatchArchiveTask(this.ctx.env, {
          taskId: task.id,
          userId: user.id,
          policy: await this.ctx.preferredPolicy(),
          allowedNodeIds: this.ctx.groupSettingIdList('allowed_nodes'),
          kind: 'create',
          sources: async () => {
            const download = new DownloadService(this.ctx, this.fs);
            const sources = [];
            for (const item of items) {
              const size = item.isDir ? 0 : Number(item.file.size);
              const url = size ? await download.mintContentUrl(item.file) : '';
              sources.push({ name: item.name, url, size });
            }
            return sources;
          },
          dst: output.withoutCredentials(),
        });
        if (dispatched) {
          await markDispatched(this.ctx, task.id, dispatched);
          return (await this.ctx.tasks.byId(task.id))!;
        }
      }

      const entries: ZipEntry[] = items.map((item) => ({
        name: item.name,
        modifiedAt: item.file.updated_at,
        data: item.isDir ? null : () => this.openFileStream(item.file),
      }));

      await this.writeToUri(args.dst, zipSize, createZipStream(entries), 'application/zip');
      await this.ctx.tasks.updateStatus(task.id, 'completed', {
        summary: { props: { src_multiple: args.src, dst: args.dst, total: items.length } },
      });
      return (await this.ctx.tasks.byId(task.id))!;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      await this.ctx.tasks.updateStatus(task.id, 'error', {
        error: message,
        error_history: [message],
      });
      throw e;
    }
  }

  // -------------------------------------------------------------------------
  // 远程下载
  // -------------------------------------------------------------------------

  /**
   * 取节点级 URL 校验配置（上游 `nodes.settings.url_validation`）。
   *
   * 后台「节点设置」里有 disabled / allowed_hosts / allowed_cidrs 三个输入框，
   * 以前只存不读，等于骗人。这里在远程下载开始前读一次：取任一 active 节点
   * 的配置（edge 在 Worker 内执行时不区分具体节点，节点配置是站点级的）。
   * 读不到 / 解析失败就返回空对象，保持默认严格校验。
   */
  private async ssrfOptions(): Promise<SsrfOptions> {
    try {
      const rows = (await this.ctx.sql`
        SELECT settings FROM nodes
        WHERE deleted_at IS NULL AND status = 'active'
          AND settings IS NOT NULL AND settings::jsonb ? 'url_validation'
        LIMIT 1
      `) as Array<{ settings: unknown }>;
      const raw = rows[0]?.settings;
      const parsed: unknown =
        typeof raw === 'string' ? JSON.parse(raw) : raw;
      const v = (parsed as { url_validation?: SsrfOptions } | null)?.url_validation;
      if (!v || typeof v !== 'object') return {};
      return {
        disabled: v.disabled === true || v.disabled === ('true' as unknown as boolean),
        allowedHosts: Array.isArray(v.allowedHosts)
          ? v.allowedHosts.map(String)
          : Array.isArray((v as unknown as { allowed_hosts?: unknown }).allowed_hosts)
            ? ((v as unknown as { allowed_hosts: unknown[] }).allowed_hosts.map(String))
            : [],
        allowedCidrs: Array.isArray(v.allowedCidrs)
          ? v.allowedCidrs.map(String)
          : Array.isArray((v as unknown as { allowed_cidrs?: unknown }).allowed_cidrs)
            ? ((v as unknown as { allowed_cidrs: unknown[] }).allowed_cidrs.map(String))
            : [],
      };
    } catch {
      return {};
    }
  }

  /**
   * 把一个 HTTP(S) 地址的内容存到 `dst`。
   *
   * 对应上游 `explorer.DownloadWorkflowService` + `controllers.CreateRemoteDownload`。
   * 上游支持种子/磁力（走 aria2 从节点），边缘版只支持**直链** HTTP(S)。
   */
  async createRemoteDownload(args: { url: string; dst: string; nodeId?: number }): Promise<TaskRow> {
    const user = this.ctx.requireUser();
    this.ctx.requireGroupPermission(GroupPermission.RemoteDownload, 'Remote download is not allowed for your group');
    if (!args.url) throw Err.param('url is required');
    if (!args.dst) throw Err.param('dst is required');
    // Pro 组级设置 allowed_nodes / allow_select_node：按组允许节点过滤，
    // 只有组开启 allow_select_node 时才接受用户指定的 node_id。
    const allowedNodeIds = this.ctx.groupSettingIdList('allowed_nodes');
    const preferredNodeId = this.ctx.groupSettingBool('allow_select_node', false) ? args.nodeId : undefined;

    // 服务端替用户去抓 URL，必须挡住内网/回环/云元数据（SSRF）。
    // 这里用的是带 CVE-2026-79913 修复的版本：会先拆开 NAT64 / 6to4 /
    // Teredo / IPv4-compatible 这些「IPv4 藏在 IPv6 里」的封装再判断。
    //
    // 只接受 HTTP(S) 直链。磁力/种子等非直链协议直接拒绝。
    const rawUrl = args.url.trim();
    if (/^magnet:/i.test(rawUrl)) {
      throw new AppError(CodeFeatureNotEnabled, 'Only HTTP(S) direct links are supported');
    }
    const ssrf = await this.ssrfOptions();
    let parsed: URL;
    try {
      parsed = assertSafeRemoteUrl(rawUrl, ssrf);
    } catch (e) {
      if (e instanceof UnsafeRemoteUrlError) {
        if (e.message === 'Only HTTP(S) links are supported') {
          throw new AppError(CodeFeatureNotEnabled, 'Only HTTP(S) direct links are supported');
        }
        throw Err.param(e.message);
      }
      throw Err.param('Invalid URL');
    }
    // 校验结果不能丢：从节点在真实网络里下载，只认 URL 字符串。
    // 必须用规范化后的地址（new URL 会把十进制/八进制 IP 等还原成字面量），
    // 否则「校验通过的字符串」和「实际请求的地址」不是同一个东西。
    const safeUrl = parsed.toString();

    const task = await this.ctx.tasks.create({
      type: 'remote_download',
      userId: user.id,
      publicState: { summary: { props: { src: args.url, dst: args.dst } } },
    });

    // 有具备 remoteDownload 能力的从节点就分派过去：文件大小不受
    // MAX_WORKFLOW_BYTES 限制，也不占 Worker 的 CPU 预算。
    // 分派失败（节点不可达等）不阻断任务 —— 回落到请求内执行。
    // 从节点在真实网络里按域名重新解析，Worker 侧拿不到连接时的 IP、没法
    // pin，DNS rebinding 能把它引到内网。默认只把 IP 字面量 URL 分派出去；
    // 域名一律回落到 Worker 内的 safeFetch（CF 出口本身禁止私网）。
    // 确实需要大文件走从节点的部署，显式配 REMOTE_DOWNLOAD_ALLOW_SLAVE_DOMAIN=1。
    // ⚠️ 打开后 Worker 侧这道防线对域名 URL 失效：节点在自己的网络里重新解析，
    //    它能访问的内网资源就都能被下载进来。打开前必须确认节点侧的防护
    //    （出网策略、DNS、容器网络隔离）至少与 Worker 侧相当。
    const dispatchHost = parsed.hostname;
    const isIpLiteral =
      /^\d{1,3}(?:\.\d{1,3}){3}$/.test(dispatchHost) ||
      dispatchHost.includes(':');
    const canDispatch =
      isIpLiteral || this.ctx.env.REMOTE_DOWNLOAD_ALLOW_SLAVE_DOMAIN === '1';
    let dispatch: Awaited<ReturnType<typeof dispatchRemoteDownload>> = null;
    try {
      dispatch = canDispatch && URI.tryParse(args.dst)?.fsType === FileSystemType.My
        ? await dispatchRemoteDownload(this.ctx.env, {
            taskId: task.id,
            userId: user.id,
            policy: await this.ctx.preferredPolicy(),
            url: safeUrl,
            dst: args.dst,
            allowedNodeIds,
            ...(preferredNodeId ? { preferredNodeId } : {}),
          })
        : null;
    } catch (e) {
      if (e instanceof AppError) {
        await this.ctx.tasks.updateStatus(task.id, 'error', { error: e.message });
        throw e;
      }
      console.error(
        `remote download dispatch failed, falling back to in-request execution: ${
          e instanceof Error ? e.message : e
        }`,
      );
    }

    // Once accepted, a recording failure must never start a second download.
    if (dispatch) return this.recordDispatch(task.id, dispatch);

    try {
      // 先 HEAD 拿长度；拿不到就按流式未知长度处理（上传会话必须要一个确定长度，
      // 所以这里退化为「先取到内存上限内」——超过上限直接报太大）
      const head = await safeFetch(safeUrl, { method: 'HEAD' }, ssrf).catch(() => null);
      let declared = Number(head?.headers.get('content-length') ?? 0);
      // HEAD 拿不到长度时（常见，尤其 CDN/对象存储不回 content-length）再用一次
      // Range 探测 GET 取总大小；仍拿不到就明确报错 —— Worker 上传需要明确大小，
      // 不能默默以 0 字节落地成空文件，也绝不能绕过 MAX_WORKFLOW_BYTES 上限拉取超大文件。
      if (!declared) {
        const probe = await safeFetch(safeUrl, { method: 'GET', headers: { Range: 'bytes=0-0' } }, ssrf).catch(() => null);
        const rangeTotal = probe?.headers.get('Content-Range')?.split('/')[1];
        declared = Number(rangeTotal ?? probe?.headers.get('content-length') ?? 0);
      }
      if (!declared || Number.isNaN(declared)) {
        throw new AppError(
          CodeFeatureNotEnabled,
          'Remote file size is unknown and cannot be downloaded',
        );
      }
      if (declared > MAX_WORKFLOW_BYTES) {
        throw new AppError(
          CodeFeatureNotEnabled,
          `Remote file is ${declared} bytes, which exceeds the ${MAX_WORKFLOW_BYTES} byte limit`,
        );
      }

      const res = await safeFetch(safeUrl, {}, ssrf);
      if (!res.ok || !res.body) {
        throw new AppError(CodeFeatureNotEnabled, `Failed to fetch remote file: HTTP ${res.status}`);
      }

      await this.writeToUri(
        args.dst,
        declared,
        res.body as ReadableStream<Uint8Array>,
        res.headers.get('content-type') ?? undefined,
      );
      await this.ctx.tasks.updateStatus(task.id, 'completed', {
        summary: { props: { src: args.url, dst: args.dst, total: declared } },
      });
      return (await this.ctx.tasks.byId(task.id))!;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      await this.ctx.tasks.updateStatus(task.id, 'error', {
        error: message,
        error_history: [message],
      });
      throw e;
    }
  }

  // -------------------------------------------------------------------------
  // 视频转码（edge 自建，跑在从节点上）
  // -------------------------------------------------------------------------

  /** 允许转码的源扩展名。转码输出统一为 H.264 + AAC 的 MP4。 */
  static readonly TRANSCODE_SOURCE_EXTS = ['mp4', 'mkv', 'avi', 'mov', 'flv', 'webm', 'ts', 'm4v', 'wmv'];

  /** 画质档 → FFmpeg 缩放参数（agent 端直接消费）。 */
  static readonly TRANSCODE_PRESETS: Record<string, string> = {
    '480p': '480',
    '720p': '720',
    '1080p': '1080',
  };

  /**
   * 创建视频转码任务。
   *
   * 转码**只能跑在从节点上**：FFmpeg 是原生二进制，Workers 无法执行，也
   * 没有请求内回落 —— 没有具备 `transcode` 能力位的节点时直接明确报错，
   * 而不是建一个永远跑不完的任务。
   *
   * 数据流（产物最终进存储桶，不在节点磁盘驻留）：
   *   1. Worker 签发源文件的**带签名下载直链**（TTL 24h，任务可能跑很久）；
   *   2. 节点下载源 → FFmpeg 转码（H.264 + AAC + faststart，产物 ≤5GB）；
   *   3. 节点按 `dst` 调 statelessUpload/prepare 拿**S3 系预签名 PUT URL**，
   *      产物直接 PUT 进对象存储桶；
   *   4. 节点调既有回调端点转正实体 + 记账（浏览器直传同款链路）。
   */
  async createTranscode(args: { uri: string; preset?: string; nodeId?: number }): Promise<TaskRow> {
    const user = this.ctx.requireUser();
    const preset = args.preset && Object.hasOwn(WorkflowService.TRANSCODE_PRESETS, args.preset)
      ? args.preset
      : '720p';

    const uri = URI.parse(args.uri);
    if (uri.fsType !== FileSystemType.My) {
      throw Err.param('Transcode is only supported for files in your own drive');
    }
    const file = await this.fs.mustResolve(uri);
    if (file.type !== FileType.File) throw Err.param('Only files can be transcoded');
    const ext = (file.name.split('.').pop() ?? '').toLowerCase();
    if (!WorkflowService.TRANSCODE_SOURCE_EXTS.includes(ext)) {
      throw Err.param(`Unsupported source format "${ext}"`);
    }

    // 源 URL：下载直链，TTL 24h。getUrls 走完整鉴权（属主才到得了这里），
    // 返回的是驱动的真实可下载地址（对象存储直链或 Worker 代理端点）。
    const urls = await new DownloadService(this.ctx, this.fs).getUrls([uri], {
      download: true,
      ttlSeconds: 24 * 3600,
    });
    const srcUrl = urls.urls[0]?.url;
    if (!srcUrl || srcUrl === EMPTY_CONTENT_URL) {
      throw Err.param('Source file has no downloadable content');
    }

    // 产物落点：与源文件同目录，`<名>_<档位>.mp4`。目录名从源 uri 推，
    // 不让调用方自由指定（省掉一整套 dst 越权校验面）。
    const parentUri = uri.parent();
    const name = `${file.name.slice(0, file.name.length - ext.length - 1)}_${preset}.mp4`;
    const nameError = validateName(name);
    if (nameError) throw Err.param(nameError);
    const dst = parentUri.withQuery(new URLSearchParams()).child(name).toString();

    const task = await this.ctx.tasks.create({
      type: 'transcode',
      userId: user.id,
      publicState: { summary: { props: { src: file.name, dst, preset } } },
    });

    let dispatch: Awaited<ReturnType<typeof dispatchTranscode>> = null;
    try {
      dispatch = await dispatchTranscode(this.ctx.env, {
        taskId: task.id,
        userId: user.id,
        srcUrl,
        policy: await this.ctx.preferredPolicy(),
        dst,
        preset,
        fileName: file.name,
        allowedNodeIds: this.ctx.groupSettingIdList('allowed_nodes'),
        ...(this.ctx.groupSettingBool('allow_select_node', false) && args.nodeId
          ? { preferredNodeId: args.nodeId }
          : {}),
      });
    } catch (e) {
      await this.ctx.tasks.updateStatus(task.id, 'error', {
        error: e instanceof Error ? e.message : String(e),
      });
      throw e;
    }
    if (!dispatch) {
      await this.ctx.tasks.updateStatus(task.id, 'error', {
        error: 'No eligible transcode node. Check the capability, allowed_users and destination storage policy.',
      });
      throw new AppError(
        CodeFeatureNotEnabled,
        'Video transcoding requires a slave node with FFmpeg, user permission and access to the destination storage policy',
      );
    }
    return this.recordDispatch(task.id, dispatch);
  }

  private async recordDispatch(taskId: number, dispatch: { nodeId: number; nodeTaskId: number }): Promise<TaskRow> {
    try {
      await markDispatched(this.ctx, taskId, dispatch);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      await this.ctx.tasks.updateStatus(taskId, 'error', {
        error: `Dispatched to node ${dispatch.nodeId} but failed to record it: ${message}`,
      });
      throw e;
    }
    return (await this.ctx.tasks.byId(taskId))!;
  }

  // -------------------------------------------------------------------------
  // 解压
  // -------------------------------------------------------------------------

  /**
   * 把一个 ZIP 解到 `dst` 目录。
   *
   * 对应上游 `ArchiveWorkflowService.CreateExtractTask`。ZIP 通过驱动 Range
   * 分段读取（EOCD / 中央目录 / 逐条目），不整包载内存；解压用运行时原生
   * `DecompressionStream('deflate-raw')`，store/deflate 之外的压缩方法、
   * 加密条目、ZIP64 明确报错。同步跑完，返回时任务已是 completed（或 error）。
   */
  async extractArchive(args: {
    src: string[];
    dst: string;
    encoding?: string;
    password?: string;
  }): Promise<TaskRow> {
    const user = this.ctx.requireUser();
    this.ctx.requireGroupPermission(GroupPermission.ArchiveTask, 'Archive task is not allowed for your group');
    if (!args.src?.length) throw Err.param('src is required');
    if (!args.dst) throw Err.param('dst is required');
    // ZipCrypto（传统加密 ZIP）现在支持密码（审计 v5 #7）；7z AES 仍不支持。

    const task = await this.ctx.tasks.create({
      type: 'extract_archive',
      userId: user.id,
      publicState: { summary: { props: { src: args.src[0], dst: args.dst } } },
    });

    try {
      const srcUri = URI.parse(args.src[0]!);
      const file = await this.fs.mustResolve(srcUri);
      if (file.type === FileType.Folder) throw Err.param('Cannot extract a folder');
      // 能开放「解压」菜单的格式（前端 Wte 列表）在这里逐一对表：
      // 7z / rar 只做了文件表解析（浏览），数据区解码器搬不进边缘包体；
      // bz2 / xz 没有可用的解压实现。都明确报出来，别让用户去猜。
      const fmt = detectArchiveFormat(file.name);
      if (!canExtractFormat(fmt)) {
        throw new AppError(CodeUnsupportedArchiveType, unsupportedMessage(fmt));
      }
      if (!file.primary_entity) {
        throw new AppError(CodeFeatureNotEnabled, `File "${file.name}" has no entity`);
      }
      const entity = await this.ctx.entities.byId(file.primary_entity);
      if (!entity) throw new AppError(CodeFeatureNotEnabled, 'Entity is missing');
      const policy = await this.ctx.policies.byId(entity.storage_policy_entities);
      if (!policy) throw Err.policyNotAllowed();

      // 解压下派（审计 v5 #3）：有 ExtractArchive 能力位的节点时交给节点跑，
      // 解掉边缘请求内的压缩包大小闸门；没有节点则回落到请求内同步执行。
      // The agent reads UTF-8 ZIP entries only. Other formats and encodings
      // use the same in-request readers as installations without a node.
      const dstUri = URI.parse(args.dst);
      if (fmt === 'zip' && !entity.enc_meta && dstUri.fsType === FileSystemType.My &&
          (!args.encoding || /^utf-?8$/i.test(args.encoding))) {
        const dispatched = await dispatchArchiveTask(this.ctx.env, {
          taskId: task.id,
          userId: user.id,
          policy: await this.ctx.preferredPolicy(),
          allowedNodeIds: this.ctx.groupSettingIdList('allowed_nodes'),
          kind: 'extract',
          maxExpandedBytes: user.group?.settings?.decompress_size,
          sources: async () => [
            {
              name: file.name,
              url: await new DownloadService(this.ctx, this.fs).mintContentUrl(file),
              size: Number(entity.size),
            },
          ],
          dst: dstUri.withoutCredentials().replace(/\/?$/, '/'),
          ...(args.password ? { password: args.password } : {}),
        });
        if (dispatched) {
          await markDispatched(this.ctx, task.id, dispatched);
          return (await this.ctx.tasks.byId(task.id))!;
        }
      }

      // 加密压缩包要先把整段密文解成明文才能随机读 central directory，
      // 内存峰值是「密文 + 明文」两份，所以上限比明文包低一档；xz / bz2 同样
      // 整段进内存（输入 + 输出并存），也按低档算。
      const buffered = fmt === 'tar.xz' || fmt === 'xz' || fmt === 'tar.bz2' || fmt === 'bz2';
      const limit = entity.enc_meta
        ? MAX_EXTRACT_ENCRYPTED_ZIP_BYTES
        : buffered
          ? MAX_EXTRACT_BUFFERED_BYTES
          : MAX_EXTRACT_ZIP_BYTES;
      if (entity.size > limit) {
        throw new AppError(
          CodeFeatureNotEnabled,
          `Archive is ${entity.size} bytes, which exceeds the ${limit} byte limit of a single edge request`,
        );
      }

      const driver = this.ctx.driverFor(policy);
      let plainCache: Uint8Array<ArrayBuffer> | null = null;
      // 加密包要先把整段密文解成明文才能随机读，解密一次后复用
      const ensurePlain = async (): Promise<Uint8Array<ArrayBuffer>> => {
        if (plainCache) return plainCache;
        const masterKeys = await deriveFileMasterKeys(this.ctx.env, this.ctx.settings.secretKey);
        const { key, iv } = await importCtrKey(
          JSON.parse(entity.enc_meta!) as EncryptMetadata,
          'decrypt',
          masterKeys,
        );
        const full = await driver.get(entity.source, null);
        if (!full?.body) throw new ZipIOError('Failed to read encrypted archive');
        plainCache = await decryptFull(full.body as ReadableStream<Uint8Array>, key, iv);
        return plainCache;
      };

      const read: RangeReader = async (start, end) => {
        if (entity.enc_meta) return (await ensurePlain()).slice(start, end + 1);
        const content = await driver.get(entity.source, `bytes=${start}-${end}`);
        if (!content) throw new ZipIOError(`Failed to read range ${start}-${end}`);
        return drain(content.body as ReadableStream<Uint8Array>);
      };

      const source: ArchiveSource = {
        read,
        size: entity.size,
        // gzip 只能顺序解压，拿不到整段就没法解析；加密文件走明文缓存
        openFull: async () => {
          if (entity.enc_meta) {
            const plain = await ensurePlain();
            return new Blob([plain as BlobPart]).stream() as ReadableStream<Uint8Array>;
          }
          const full = await driver.get(entity.source, null);
          if (!full?.body) throw new ZipIOError('Failed to read archive');
          return full.body as ReadableStream<Uint8Array>;
        },
      };

      const madeDirs = new Set<string>();
      const ensureDir = async (segs: string[]): Promise<void> => {
        for (let i = 1; i <= segs.length; i += 1) {
          const partial = segs.slice(0, i);
          const key = partial.join('/');
          if (madeDirs.has(key)) continue;
          // 二级断言：normalizePath 的 `..` pop 不能把目录建到 dst 之外
          const target = joinUnder(dstUri, partial);
          if (!target) continue;
          await this.fs.create(target, 'folder');
          madeDirs.add(key);
        }
      };

      let extracted = 0;
      let skipped = 0;
      let total = 0;

      /** 目录先建，再逐条落盘。zip / tar 共用（tar 的条目也能按偏移随机读）。 */
      const extractEntries = async (
        entries: ArchiveEntry[],
        load: (entry: ArchiveEntry) => Promise<Uint8Array>,
      ): Promise<void> => {
        total = entries.length;
        if (total > MAX_WORKFLOW_ENTRIES) {
          throw new AppError(
            CodeFeatureNotEnabled,
            `Archive has ${total} entries, which exceeds the ${MAX_WORKFLOW_ENTRIES} entry limit`,
          );
        }
        const totalBytes = entries.reduce((n, e) => n + (e.isDir ? 0 : e.size), 0);
        if (totalBytes > workflowByteLimitFor(this.ctx.user?.group?.settings, 'decompress')) {
          throw new AppError(
            CodeFeatureNotEnabled,
            `Archive expands to ${totalBytes} bytes, which exceeds the size limit configured for your group`,
          );
        }

        // 目录条目先建，保证空目录也不丢
        for (const entry of entries) {
          if (!entry.isDir) continue;
          const segs = safeEntryPath(entry.name, true);
          if (!segs) continue; // 非法路径（穿越/绝对路径），跳过
          await ensureDir(segs);
        }

        for (const entry of entries) {
          if (entry.isDir) continue;
          const segs = safeEntryPath(entry.name, true);
          if (!segs) {
            skipped += 1;
            continue;
          }
          if (entry.size > MAX_EXTRACT_ENTRY_BYTES) {
            throw new AppError(
              CodeFeatureNotEnabled,
              `Entry "${entry.name}" is ${entry.size} bytes, exceeding the ${MAX_EXTRACT_ENTRY_BYTES} byte per-entry limit`,
            );
          }
          const target = joinUnder(dstUri, segs);
          if (!target) {
            skipped += 1;
            continue;
          }
          await ensureDir(segs.slice(0, -1));
          const data = entry.size === 0 ? new Uint8Array(0) : await load(entry);
          await this.writeToUri(target.toString(), entry.size, bytesToStream(data));
          extracted += 1;
        }
      };

      if (fmt === 'zip') {
        const entries = await readCentralDirectory(read, entity.size, nameDecoder(args.encoding));
        await extractEntries(entries, (e) => readEntry(read, e as ZipReadEntry, { password: args.password }));
      } else if (fmt === '7z') {
        // 7z 的数据按 folder 组织：一个 folder 是一段压缩流，里面可能装多个
        // 文件。openSevenZip 内部缓存最近解压的那个 folder，按文件表顺序取
        // 时同一 folder 的条目连续，只解一次。
        const archive = await openSevenZip(read, entity.size);
        await extractEntries(archive.entries, (e) => archive.readEntry(e.name));
      } else if (fmt === 'tar') {
        const entries = await parseTar(rangeByteSource(read, entity.size));
        await extractEntries(entries, (e) => readTarEntry(read, e as Parameters<typeof readTarEntry>[1]));
      } else if (fmt === 'tar.xz' || fmt === 'xz' || fmt === 'tar.bz2' || fmt === 'bz2') {
        // xz / bz2 不支持随机访问：整包读进来解一层。解出来的 tar / 文件都在
        // 内存，所以输出上限必须从**剩余**预算里算，不能各自按 64 MiB 给 ——
        // 那样输入 32 MiB + 输出 64 MiB 又顶到 96 MiB，叠上 tar 解析缓冲
        // 与落库拷贝就会超 128 MiB。
        const compressed = await drain(await source.openFull());
        const outBudget = Math.max(0, EXTRACT_MEMORY_BUDGET - compressed.length);
        const plain =
          fmt === 'tar.xz' || fmt === 'xz'
            ? extractXz(compressed, Math.min(MAX_XZ_EXTRACT_BYTES, outBudget))
            : extractBzip2(compressed, Math.min(MAX_BZ2_EXTRACT_BYTES, outBudget));
        const memRead = async (s: number, e: number) => plain.slice(s, e + 1);

        if (fmt === 'xz' || fmt === 'bz2') {
          const suffix = fmt === 'xz' ? /\.xz$/i : /\.bz2$/i;
          const segs =
            safeEntryPath(file.name.replace(suffix, ''), true) ??
            safeEntryPath(`${file.name}.out`, true);
          if (!segs) throw Err.param('Archive entry has an unsafe path');
          const target = joinUnder(dstUri, segs);
          if (!target) throw Err.param('Archive entry has an unsafe path');
          if (plain.length > MAX_EXTRACT_ENTRY_BYTES) {
            throw new AppError(
              CodeFeatureNotEnabled,
              `Entry is ${plain.length} bytes, exceeding the ${MAX_EXTRACT_ENTRY_BYTES} byte per-entry limit`,
            );
          }
          total = 1;
          await this.writeToUri(target.toString(), plain.length, bytesToStream(plain));
          extracted = 1;
        } else {
          const entries = await parseTar(rangeByteSource(memRead, plain.length));
          await extractEntries(entries, (e) =>
            readTarEntry(memRead, e as Parameters<typeof readTarEntry>[1]),
          );
        }
      } else {
        // gzip 家族（.tar.gz / .tgz / .gz）：gzip 不能随机访问，分两遍。
        // 第一遍流式读文件表（只占几百字节的窗口），校验条目数与展开大小；
        // 第二遍重新解压，条目数据边读边写，内存里只有 64KB 的块。
        const entries = await listArchive(fmt, source, { displayName: file.name });
        total = entries.length;
        if (total > MAX_WORKFLOW_ENTRIES) {
          throw new AppError(
            CodeFeatureNotEnabled,
            `Archive has ${total} entries, which exceeds the ${MAX_WORKFLOW_ENTRIES} entry limit`,
          );
        }
        const totalBytes = entries.reduce((n, e) => n + (e.isDir ? 0 : e.size), 0);
        if (totalBytes > workflowByteLimitFor(this.ctx.user?.group?.settings, 'decompress')) {
          throw new AppError(
            CodeFeatureNotEnabled,
            `Archive expands to ${totalBytes} bytes, which exceeds the size limit configured for your group`,
          );
        }

        if (fmt === 'gz') {
          // 单文件：解压流就是文件内容，直接落盘
          const entry = entries[0]!;
          if (entry.size > MAX_EXTRACT_ENTRY_BYTES) {
            throw new AppError(
              CodeFeatureNotEnabled,
              `Entry "${entry.name}" is ${entry.size} bytes, exceeding the ${MAX_EXTRACT_ENTRY_BYTES} byte per-entry limit`,
            );
          }
          const segs =
            safeEntryPath(entry.name, true) ??
            safeEntryPath(file.name.replace(/\.gz$/i, ''), true);
          const target = !segs ? null : joinUnder(dstUri, segs);
          if (!target) throw Err.param('Archive entry has an unsafe path');
          await ensureDir(segs!.slice(0, -1));
          await this.writeToUri(
            target.toString(),
            entry.size,
            gunzip(await source.openFull()),
          );
          extracted = 1;
        } else {
          for (const entry of entries) {
            if (!entry.isDir) continue;
            const segs = safeEntryPath(entry.name, true);
            if (segs) await ensureDir(segs);
          }
          const walker = streamByteSource(gunzip(await source.openFull()));
          await walkTar(walker, async (entry, data) => {
            if (entry.isDir) {
              const segs = safeEntryPath(entry.name, true);
              if (segs) await ensureDir(segs);
              return;
            }
            const segs = safeEntryPath(entry.name, true);
            if (!segs) {
              skipped += 1;
              return; // 没读的数据由 walkTar 补跳
            }
            if (entry.size > MAX_EXTRACT_ENTRY_BYTES) {
              throw new AppError(
                CodeFeatureNotEnabled,
                `Entry "${entry.name}" is ${entry.size} bytes, exceeding the ${MAX_EXTRACT_ENTRY_BYTES} byte per-entry limit`,
              );
            }
            const target = joinUnder(dstUri, segs);
            if (!target) {
              skipped += 1;
              return; // 没读的数据由 walkTar 补跳
            }
            await ensureDir(segs.slice(0, -1));
            await this.writeToUri(
              target.toString(),
              entry.size,
              entry.size === 0 ? bytesToStream(new Uint8Array(0)) : data.stream(),
            );
            extracted += 1;
          });
        }
      }

      await this.ctx.tasks.updateStatus(task.id, 'completed', {
        summary: {
          props: { src: args.src[0], dst: args.dst, total, extracted, skipped },
        },
      });
      return (await this.ctx.tasks.byId(task.id))!;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      await this.ctx.tasks.updateStatus(task.id, 'error', {
        error: message,
        error_history: [message],
      });
      throw e;
    }
  }

  // -------------------------------------------------------------------------
  // 导入
  // -------------------------------------------------------------------------

  /**
   * 从存储策略批量导入已有对象：只建文件/实体引用，**不搬数据**，
   * 对象留在原位继续由同一策略服务。
   *
   * 对应上游 `ImportWorkflowService`（管理后台的「导入文件」）。要求驱动
   * 支持 ListObjectsV2（S3 兼容家族）；`recursive=false` 时只导前缀下
   * 第一层对象。管理员可用 `targetUserId` 导入到任意用户盘，普通用户
   * 只能导给自己。
   */
  async createImport(args: {
    src: string;
    dst: string;
    policyId: number;
    targetUserId?: number | null;
    recursive?: boolean;
    /** 上游 workflows/import.go：随导入抽取媒体元数据。 */
    extractMediaMeta?: boolean;
  }): Promise<TaskRow> {
    const actor = this.ctx.requireUser();
    if (!args.src) throw Err.param('src is required');
    if (!args.dst) throw Err.param('dst is required');

    const targetId =
      this.ctx.isAdmin && args.targetUserId ? args.targetUserId : actor.id;
    const target = await this.ctx.users.byIdWithGroup(targetId);
    if (!target) throw new AppError(404, 'Target user not found');

    // ⚠️ 必须走「当前用户组允许的策略集」，不能只按 id 捞。
    // 只查 policies.byId 的话，任何登录用户传一个别人的策略 id（含 OneDrive
    // 等「列表即读」的策略）就能把别人的真实目录列出来 —— 跨租户读。
    // 管理员做整站运维时用 targetUserId 指定目标用户，其可管理范围由 isAdmin 限。
    const policy = this.ctx.isAdmin
      ? await this.ctx.policies.byId(args.policyId)
      : await this.ctx.assertPolicyAllowed(args.policyId);
    if (!policy) throw Err.policyNotAllowed();
    const driver = this.ctx.driverFor(policy);
    if (typeof driver.list !== 'function') {
      throw new AppError(
        CodeFeatureNotEnabled,
        `Storage policy type "${policy.type}" does not support listing objects`,
      );
    }

    const task = await this.ctx.tasks.create({
      type: 'import',
      userId: actor.id,
      publicState: {
        summary: { props: { src: args.src, dst: args.dst, policy_id: policy.id } },
      },
    });

    try {
      // 列举对象（分页拉全量，受条目数 / 总大小双重上限约束）
      const effectivePrefix = args.src.endsWith('/') || args.src === '' ? args.src : `${args.src}/`;
      const objects: { key: string; size: number }[] = [];
      let continuation: string | null = null;
      let truncated = false;
      do {
        const page = await driver.list(effectivePrefix, {
          continuation: continuation ?? undefined,
          limit: 1000,
        });
        for (const obj of page.keys) {
          if (obj.key.endsWith('/')) continue; // 目录占位对象
          let rel = effectivePrefix ? obj.key.slice(effectivePrefix.length) : obj.key;
          if (!rel || rel.startsWith('/')) continue;
          if (!args.recursive && rel.includes('/')) continue;
          objects.push({ key: obj.key, size: obj.size });
          if (objects.length >= MAX_WORKFLOW_ENTRIES) {
            truncated = true;
            break;
          }
        }
        continuation = truncated ? null : page.continuation;
      } while (continuation);
      if (!objects.length) {
        throw new AppError(CodeFeatureNotEnabled, 'No objects found under the given path');
      }

      const totalBytes = objects.reduce((n, o) => n + o.size, 0);
      if (totalBytes > MAX_IMPORT_BYTES) {
        throw new AppError(
          CodeFeatureNotEnabled,
          `Import totals ${totalBytes} bytes, exceeding the ${MAX_IMPORT_BYTES} byte limit`,
        );
      }

      // 容量预检（与上传同一语义：max_storage 0 = 不限）
      const maxStorage = target.group?.max_storage ?? 0;
      if (maxStorage > 0 && target.storage + totalBytes > maxStorage) {
        throw new AppError(
          CodeFeatureNotEnabled,
          `Import needs ${totalBytes} bytes but only ${Math.max(0, maxStorage - target.storage)} are available`,
        );
      }

      // 逐条建目录 + 文件 + 实体引用
      const dstUri = URI.parse(args.dst);
      const base = await this.ctx.files.resolvePath(target.id, dstUri.elements);
      if (!base) throw new AppError(40016, 'Destination folder does not exist');

      const dirIds = new Map<string, number>();
      const ensureDir = async (segs: string[]): Promise<number> => {
        let parent = base;
        let key = '';
        for (let i = 0; i < segs.length; i += 1) {
          const seg = segs[i]!;
          key = key ? `${key}/${seg}` : seg;
          const cached = dirIds.get(key);
          if (cached) {
            parent = (await this.ctx.files.byId(cached)) ?? parent;
            continue;
          }
          const existing = await this.ctx.files.resolvePath(target.id, [
            ...dstUri.elements,
            ...segs.slice(0, i + 1),
          ]);
          const row =
            existing ??
            (await this.ctx.files.create({
              type: FileType.Folder,
              name: seg,
              ownerId: target.id,
              parentId: parent.id,
              policyId: policy.id,
            }));
          dirIds.set(key, row.id);
          parent = row;
        }
        return parent.id;
      };

      let imported = 0;
      for (const obj of objects) {
        // 存储桶的 object key 是外部数据：sanitize 把云盘禁止的字符换掉，
        // 再过 validateName，免得脏 key 变成 DB 里的非法文件名。
        const segs = safeEntryPath(obj.key.slice(effectivePrefix.length), true) ?? [];
        if (!segs.length || segs.some((s) => validateName(s) !== null)) continue;
        const parentId = segs.length > 1 ? await ensureDir(segs.slice(0, -1)) : base.id;
        // 同一个外部对象导入到多个位置时共用实体并增加引用计数（#3131）。
        // 各建一个独立实体的话，删掉任一处都会让它的引用归零、物理对象被删，
        // 另一处就成了指向空对象的文件行 —— 真数据丢失。
        let entity = await this.ctx.entities.bySource(policy.id, obj.key);
        if (entity) {
          await this.ctx.entities.retain([entity.id]);
        } else {
          entity = await this.ctx.entities.create({
            type: EntityType.Version,
            source: obj.key,
            size: obj.size,
            policyId: policy.id,
            createdBy: target.id,
          });
        }
        const file = await this.ctx.files.create({
          type: FileType.File,
          name: segs[segs.length - 1]!,
          ownerId: target.id,
          parentId,
          size: obj.size,
          policyId: policy.id,
          primaryEntity: entity.id,
        });
        await this.ctx.entities.linkFile(file.id, entity.id, {
          ownerId: target.id,
          amount: Number(obj.size),
        });
        if (args.extractMediaMeta) {
          // 导入时按设置抽取媒体元数据（失败不影响导入主流程）。
          await probeAndStore(this.ctx.withUser(target), file).catch(() => 0);
        }
        imported += 1;
      }

      // 容量记账：导入的对象同样占用目标用户配额。
      // 走数据库原子预占 —— 导入是批量写，先查后记在并发导入下会一起突破上限。
      const quotaLimit = target.group?.max_storage ?? 0;
      const reserved = await this.ctx.users.reserveStorage(
        target.id,
        totalBytes,
        quotaLimit > 0 ? quotaLimit : null,
      );
      if (!reserved) {
        throw new AppError(
          CodeFeatureNotEnabled,
          `Import needs ${totalBytes} bytes but the destination quota is insufficient`,
        );
      }

      await this.ctx.tasks.updateStatus(task.id, 'completed', {
        summary: {
          props: {
            src: args.src,
            dst: args.dst,
            policy_id: policy.id,
            imported,
            total: objects.length,
            truncated,
          },
        },
      });
      return (await this.ctx.tasks.byId(task.id))!;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      await this.ctx.tasks.updateStatus(task.id, 'error', {
        error: message,
        error_history: [message],
      });
      throw e;
    }
  }

  // -------------------------------------------------------------------------
  // 内部实现
  // -------------------------------------------------------------------------

  /** 把来源 URI 展开成扁平的条目列表（目录递归展开）。 */
  private async collect(sources: string[]): Promise<ArchiveItem[]> {
    const items: ArchiveItem[] = [];
    for (const raw of sources) {
      const uri = URI.parse(raw);
      const file = await this.fs.mustResolve(uri);
      if (file.type === FileType.Folder) {
        items.push({ name: `${file.name}/`, file, isDir: true });
        await this.walk(file.id, file.name, items, 0);
      } else {
        items.push({ name: file.name, file, isDir: false });
      }
    }
    return items;
  }

  /**
   * 递归收集目录。
   *
   * ⚠️ 两个上限都不能省：
   *   - **深度**：这是**递归**函数，一个深层嵌套目录（用户可以先建 1000 层）
   *     会把调用栈打爆；Workers 的栈空间比 Node 更紧。
   *   - **条目数**：zip.ts 里 MAX_ENTRIES = 0xffff 的检查发生在
   *     createZipStream 里，也就是 collect() **已经把全部条目收进内存之后**。
   *     打包一个几十万文件的目录时，内存先炸，那条检查根本来不及跑。
   *
   * 两个超限都明确报错（而不是静默截断成"少几个文件"的包）。
   */
  private async walk(
    folderId: number,
    prefix: string,
    out: ArchiveItem[],
    depth = 0,
  ): Promise<void> {
    if (depth > MAX_ARCHIVE_DEPTH) {
      throw new AppError(
        CodeFeatureNotEnabled,
        `Archive path exceeds the ${MAX_ARCHIVE_DEPTH} level depth limit at "${prefix}"`,
      );
    }
    const ownerId = this.ctx.requireUser().id;
    let page = 0;
    for (;;) {
      const { files, total } = await this.ctx.files.list({
        parentId: folderId,
        ownerId,
        page,
        pageSize: LIST_PAGE_SIZE,
        orderBy: 'name',
        orderDirection: 'asc',
      });
      for (const file of files) {
        const childPath = `${prefix}/${file.name}`;
        if (file.type === FileType.Folder) {
          out.push({ name: `${childPath}/`, file, isDir: true });
          await this.walk(file.id, childPath, out, depth + 1);
        } else {
          out.push({ name: childPath, file, isDir: false });
        }
        // 条目数上限：与 zip.ts 的 MAX_ENTRIES 对齐，但必须在**收集阶段**就拦住。
        // createZipStream 的那条检查发生在全部条目已进内存之后，几十万文件时
        // 内存早就炸了，检查永远跑不到。
        if (out.length > MAX_ARCHIVE_ENTRIES) {
          throw new AppError(
            CodeFeatureNotEnabled,
            `Archive would contain more than ${MAX_ARCHIVE_ENTRIES} entries`,
          );
        }
      }
      if ((page + 1) * LIST_PAGE_SIZE >= total) break;
      page += 1;
    }
  }

  /** 打开文件的实体内容流。惰性调用 —— 只有轮到这个条目时才真的去对象存储取。 */
  private async openFileStream(file: FileRow): Promise<ReadableStream<Uint8Array>> {
    if (!file.primary_entity) {
      throw new AppError(CodeFeatureNotEnabled, `File "${file.name}" has no entity`);
    }
    const entity = await this.ctx.entities.byId(file.primary_entity);
    if (!entity) throw new AppError(CodeFeatureNotEnabled, `Entity of "${file.name}" is missing`);
    const policy = await this.ctx.policies.byId(entity.storage_policy_entities);
    if (!policy) throw Err.policyNotAllowed();
    const content = await this.ctx.driverFor(policy).get(entity.source, null);
    if (!content) {
      throw new AppError(CodeFeatureNotEnabled, `Object of "${file.name}" is missing in storage`);
    }
    // 加密实体：打包/压缩进 zip 前先还原明文，否则用户拿到的是密文。
    if (entity.enc_meta) {
      let meta: EncryptMetadata;
      try {
        meta = JSON.parse(entity.enc_meta) as EncryptMetadata;
      } catch {
        throw new AppError(50002, 'Corrupted encryption metadata');
      }
      const masterKeys = await deriveFileMasterKeys(this.ctx.env, this.ctx.settings.secretKey);
      const { key, iv } = await importCtrKey(meta, 'decrypt', masterKeys);
      return decryptStream(content.body as ReadableStream<Uint8Array>, key, iv);
    }
    return content.body as ReadableStream<Uint8Array>;
  }

  /**
   * 把一段已知长度的字节流写进用户的文件系统。
   *
   * 走的是正规上传链路（`UploadService`），所以容量校验、策略约束、实体转正、
   * 版本保留这些都和客户端上传完全一致 —— 不做绕过这些检查的「直写」。
   *
   * 分片大小必须和上传会话声明的一致（`expectedChunkLength` 会严格校验），
   * 所以这里按会话给的 `chunk_size` 切分后再逐片提交。
   */
  private async writeToUri(
    uri: string,
    size: number,
    source: ReadableStream<Uint8Array>,
    mimeType?: string,
  ): Promise<void> {
    const upload = new UploadService(this.ctx, this.fs);
    const session = await upload.createSession({ uri, size, mimeType });

    const chunkSize = session.chunk_size > 0 ? session.chunk_size : size;
    const totalChunks = chunkSize > 0 ? Math.max(1, Math.ceil(size / chunkSize)) : 1;
    const expectedFor = (index: number): number =>
      chunkSize > 0 ? (index === totalChunks - 1 ? size - index * chunkSize : chunkSize) : size;

    const reader = source.getReader();
    // 跨分片边界的剩余字节
    let carry: Uint8Array[] = [];
    let carryLen = 0;

    try {
      for (let index = 0; index < totalChunks; index += 1) {
        const want = expectedFor(index);

        while (carryLen < want) {
          const { done, value } = await reader.read();
          if (done) {
            throw new AppError(
              CodeFeatureNotEnabled,
              `Source stream ended early: expected ${size} bytes, got ${carryLen}`,
            );
          }
          carry.push(value as Uint8Array);
          carryLen += (value as Uint8Array).length;
        }

        // 精确取 want 个字节，多出来的留到下一片
        const parts: Uint8Array[] = [];
        let taken = 0;
        while (taken < want) {
          const first = carry[0]!;
          if (first.length <= want - taken) {
            parts.push(carry.shift()!);
            taken += first.length;
          } else {
            const need = want - taken;
            parts.push(first.subarray(0, need));
            carry[0] = first.subarray(need);
            taken = want;
          }
        }
        carryLen -= want;

        // 最后一片之前确认源流**真的**到此为止。
        //
        // 只按声明大小切片、切完就收尾的话，一个错误的 Content-Length 会让
        // 多余字节被静默丢掉 —— 结果「下载成功」但内容与源站不一致，而且
        // 没有任何报错。宁可整体失败并清掉占位实体。
        if (index === totalChunks - 1) {
          let extra = carryLen;
          if (extra === 0) {
            const probe = await reader.read();
            if (!probe.done) extra += (probe.value as Uint8Array).length;
          }
          if (extra > 0) {
            throw new AppError(
              CodeFeatureNotEnabled,
              `Source stream has more bytes than declared (declared ${size}, got at least ${size + extra})`,
            );
          }
        }

        await upload.uploadChunk(
          session.session_id,
          index,
          bytesToStream(concatBytes(parts)) as ReadableStream,
          want,
        );
      }
    } catch (e) {
      // 失败要把占位实体清掉，否则用户目录里会留下一个 0 字节的幽灵文件
      await upload.deleteSession(session.session_id).catch(() => undefined);
      throw e;
    }
  }
}
