/**
 * 种子网关（magnet → HTTP）适配层。
 *
 * ## 为什么需要它
 *
 * Workers 没有原始 TCP/UDP socket，BitTorrent 的 peer 线路协议（二进制握手、
 * DHT/UDP tracker）在运行时层面就走不通 —— 这不是适配能绕过的，是平台没有
 * 这个原语。所以磁力/种子下载走「网关」：一个种子缓存服务替我们加入 swarm，
 * 完成后给出 HTTP 直链，Worker 再用普通的 fetch 把文件流式写进用户空间
 * （复用 writeChunk 那套分片上传，配额、实体、审计全都在既有链路上）。
 *
 * 网关全部是**免费注册、不用绑卡**的公开服务，管理员按喜好选一个填凭据即可，
 * 什么都不用装：
 *
 *   - `seedr`    免费档 2GB，账号密码认证
 *   - `torbox`   免费档可用（限速/限量），API Key 认证
 *   - `offcloud` 免费注册（种子转存对免费档可能受限，报错会带原因），API Key
 *
 * provider 枚举留了口子，以后加新服务只需实现 TorrentGateway 接口。
 *
 * ## 与上游的对齐
 *
 * 上游（4.19+）的磁力下载 = 真实 BT 引擎（aria2/qBittorrent 节点）。本服务是
 * 边缘版在「无 socket」约束下的等价物：任务类型仍是 `remote_download`，
 * 前端任务列表 / 进度 / 取消语义与上游一致。
 */
import type { Env } from '../env';
import type { AppContext } from './context';
import { AppError, CodeFeatureNotEnabled, Err } from '../lib/errors';

/** 网关侧的一个文件（ready 阶段给出）。 */
export interface GatewayFile {
  /** 网关侧文件标识（fetchFile 用） */
  fileId: string;
  /** 展示名（不含路径，会做安全归一化） */
  name: string;
  /** 字节数；未知为 0 */
  size: number;
}

export interface GatewayStatus {
  state: 'pending' | 'downloading' | 'ready' | 'error';
  /** 0-100；未知为 undefined */
  progress?: number;
  /** 总字节数；未知为 undefined */
  total?: number;
  /** 种子名（进度展示用） */
  name?: string;
  error?: string;
  /** state=ready 时给出完整文件清单 */
  files?: GatewayFile[];
}

export interface TorrentGateway {
  readonly name: string;
  /** 提交一个 magnet: 或 .torrent URL，返回网关侧任务 id。 */
  add(url: string): Promise<string>;
  /** 查询状态。`hint.name` 是之前记录的种子名，用于完成后匹配文件夹。 */
  status(jobId: string, hint?: { name?: string }): Promise<GatewayStatus>;
  /** 取消并删除网关侧的数据。尽力而为，失败不抛（后台清理即可）。 */
  cancel(jobId: string): Promise<void>;
  /** 从网关取一个文件的字节流（调用方负责读完/取消）。 */
  fetchFile(fileId: string): Promise<Response>;
  /** 网关账号的剩余空间；拿不到返回 null。 */
  account?(): Promise<{ used: number; total: number } | null>;
}

const HTTP_TIMEOUT_MS = 30_000;

async function gatewayFetch(url: string, init: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });
  } catch (e) {
    throw new AppError(
      CodeFeatureNotEnabled,
      `Torrent gateway unreachable: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new AppError(
      CodeFeatureNotEnabled,
      `Torrent gateway returned HTTP ${res.status}: ${text.slice(0, 200)}`,
    );
  }
  return res;
}

/**
 * 在任意嵌套的 JSON 里找第一个任务 id（字段名在 candidates 里的）。
 * 数字或非空字符串都认 —— OffCloud 的 requestId 是字母数字串，Seedr 的是数字。
 */
function findId(obj: unknown, candidates: string[]): string | null {
  const visit = (node: unknown): string | null => {
    if (node === null || typeof node !== 'object') return null;
    if (Array.isArray(node)) {
      for (const item of node) {
        const hit = visit(item);
        if (hit !== null) return hit;
      }
      return null;
    }
    const rec = node as Record<string, unknown>;
    for (const key of candidates) {
      const v = rec[key];
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) return String(v);
      if (typeof v === 'string' && v.trim().length > 0 && v.length <= 128) return v.trim();
    }
    for (const v of Object.values(rec)) {
      const hit = visit(v);
      if (hit !== null) return hit;
    }
    return null;
  };
  return visit(obj);
}

// ---------------------------------------------------------------------------
// Seedr（www.seedr.cc，REST API v1，HTTP Basic 认证）
// ---------------------------------------------------------------------------

const SEEDR_BASE = 'https://www.seedr.cc/rest';

interface SeedrTorrentEntry {
  id: number;
  name?: string;
  size?: number;
  progress?: number;
  folder_id?: number;
}

interface SeedrFolderListing {
  space_used?: number;
  space_max?: number;
  folders?: SeedrTorrentEntry[];
  files?: Array<{ id: number; name: string; size: number }>;
  torrents?: SeedrTorrentEntry[];
}

class SeedrGateway implements TorrentGateway {
  readonly name = 'seedr';

  constructor(
    private readonly username: string,
    private readonly password: string,
  ) {}

  private auth(): string {
    // btoa 在 Workers/Node18+ 都可用；Basic 认证按官方文档
    return `Basic ${btoa(`${this.username}:${this.password}`)}`;
  }

  private async getJson(path: string): Promise<unknown> {
    const res = await gatewayFetch(`${SEEDR_BASE}/${path.replace(/^\/+/, '')}`, {
      headers: { Authorization: this.auth() },
    });
    const text = await res.text();
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new AppError(
        CodeFeatureNotEnabled,
        `Torrent gateway returned non-JSON response: ${text.slice(0, 200)}`,
      );
    }
  }

  async add(url: string): Promise<string> {
    const isMagnet = url.toLowerCase().startsWith('magnet:');
    const path = isMagnet ? 'transfer/magnet' : 'transfer/url';
    const body = new URLSearchParams(isMagnet ? { magnet: url } : { url });
    const res = await gatewayFetch(`${SEEDR_BASE}/${path}`, {
      method: 'POST',
      headers: {
        Authorization: this.auth(),
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
      },
      body: body.toString(),
    });
    const text = await res.text();
    let json: unknown = null;
    try {
      json = JSON.parse(text) as unknown;
    } catch {
      /* 有些成功响应可能是空体 */
    }
    const id = findId(json, ['folder_id', 'torrent_id', 'user_torrent_id', 'id']);
    if (id === null) {
      throw new AppError(
        CodeFeatureNotEnabled,
        `Torrent gateway did not return a task id: ${text.slice(0, 200)}`,
      );
    }
    return id;
  }

  async status(jobId: string, hint?: { name?: string }): Promise<GatewayStatus> {
    const root = (await this.getJson('folder')) as SeedrFolderListing;

    const torrent = (root.torrents ?? []).find((t) => String(t.id) === jobId);
    if (torrent) {
      // 元数据已拿到且网关给出了内容目录 → 直接取文件清单
      if (torrent.folder_id) {
        const files = await this.listFolderFiles(torrent.folder_id, 0);
        if (files.length > 0) {
          return {
            state: 'ready',
            name: torrent.name,
            files,
            total: files.reduce((sum, f) => sum + (f.size || 0), 0),
          };
        }
      }
      const rawProgress = typeof torrent.progress === 'number' ? torrent.progress : undefined;
      // 兼容 0-1 与 0-100 两种进度形态
      const progress =
        rawProgress === undefined ? undefined : rawProgress <= 1 ? rawProgress * 100 : rawProgress;
      return {
        state: progress !== undefined && progress >= 99.5 ? 'ready' : 'downloading',
        progress,
        total: torrent.size,
        name: torrent.name,
      };
    }

    // 不在活动列表 → 要么已完成（变成文件夹），要么已被删。
    // 文件夹匹配只认 id 或之前记下的种子名，**绝不**拿第一个文件夹凑数 ——
    // 那会把别人的文件写进用户的网盘。
    const folders = root.folders ?? [];
    const folder =
      folders.find((f) => String(f.id) === jobId) ??
      (hint?.name ? folders.find((f) => f.name === hint.name) : undefined);
    if (!folder || folder.id === undefined) {
      return { state: 'pending', name: hint?.name };
    }
    const files = await this.listFolderFiles(folder.id, 0);
    if (files.length === 0) return { state: 'pending', name: hint?.name };
    return {
      state: 'ready',
      name: folder.name ?? hint?.name,
      files,
      total: files.reduce((sum, f) => sum + (f.size || 0), 0),
    };
  }

  /** 递归收集一个文件夹下的全部文件（深度上限 4，防环形/超深目录）。 */
  private async listFolderFiles(folderId: number, depth: number): Promise<GatewayFile[]> {
    if (depth > 4) return [];
    const listing = (await this.getJson(`folder/${folderId}`)) as SeedrFolderListing;
    const out: GatewayFile[] = [];
    for (const file of listing.files ?? []) {
      out.push({
        fileId: String(file.id),
        name: sanitizeFileName(file.name),
        size: Number(file.size ?? 0),
      });
    }
    for (const sub of listing.folders ?? []) {
      if (sub.id === undefined) continue;
      out.push(...(await this.listFolderFiles(sub.id, depth + 1)));
    }
    return out;
  }

  async cancel(jobId: string): Promise<void> {
    // 官方文档给了 DELETE /transfer/{id} 与 POST /transfer/{id}/delete 两种，
    // 依次尝试；失败不抛（后台清理路径，不该影响主流程）。
    for (const attempt of [
      () =>
        gatewayFetch(`${SEEDR_BASE}/transfer/${jobId}`, {
          method: 'DELETE',
          headers: { Authorization: this.auth() },
        }),
      () =>
        gatewayFetch(`${SEEDR_BASE}/transfer/${jobId}/delete`, {
          method: 'POST',
          headers: { Authorization: this.auth() },
        }),
    ]) {
      try {
        await attempt();
        return;
      } catch {
        /* 试下一个 */
      }
    }
  }

  async fetchFile(fileId: string): Promise<Response> {
    return gatewayFetch(`${SEEDR_BASE}/file/${fileId}`, {
      headers: { Authorization: this.auth() },
    });
  }

  async account(): Promise<{ used: number; total: number } | null> {
    const root = (await this.getJson('folder')) as SeedrFolderListing;
    if (typeof root.space_used !== 'number' || typeof root.space_max !== 'number') return null;
    return { used: root.space_used, total: root.space_max };
  }
}

/**
 * 文件名安全归一化：只留最后一段路径、剥掉控制字符、限长 180。
 * 名字来自外部种子，绝不能当路径用（`../` 逃逸、隐藏文件、超长名）。
 */
export function sanitizeFileName(raw: string): string {
  const base = String(raw ?? '')
    // 取最后一段（网关可能给 "dir/sub/file.ext"）
    .split(/[/\\]/)
    .pop() ?? '';
  const cleaned = base.replace(/[\u0000-\u001f<>:"|?*]/g, '_').trim();
  return (cleaned || 'unnamed').slice(0, 180);
}

// ---------------------------------------------------------------------------
// TorBox（torbox.app，免费档可用，API Key 认证）
//
// API：https://api.torbox.app/v1/api（官方 OpenAPI 见 api-docs.torbox.app）。
//   POST /torrents/createtorrent   magnet 或 .torrent 文件（Bearer 认证）
//   GET  /torrents/mylist          任务列表（id/name/size/progress/download_state/files）
//   POST /torrents/controltorrent  删除等控制
//   GET  /torrents/requestdl?token=&torrent_id=&file_id=&redirect=true
//                                  3 小时有效的 CDN 直链（redirect=true 永久链接）
// ---------------------------------------------------------------------------

const TORBOX_BASE = 'https://api.torbox.app/v1/api';

class TorboxGateway implements TorrentGateway {
  readonly name = 'torbox';

  constructor(private readonly apiKey: string) {}

  async add(url: string): Promise<string> {
    const isMagnet = url.toLowerCase().startsWith('magnet:');
    let body: BodyInit;
    let jsonHeaders: Record<string, string> | undefined;
    if (isMagnet) {
      body = JSON.stringify({ magnet: url });
      jsonHeaders = { 'Content-Type': 'application/json' };
    } else {
      // TorBox 只收 .torrent 文件不收链接：先把种子文件抓回来再传
      const res = await gatewayFetch(url, {});
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length === 0 || bytes.length > 4 * 1024 * 1024) {
        throw new AppError(CodeFeatureNotEnabled, 'Torrent file is empty or too large');
      }
      const fd = new FormData();
      fd.append(
        'file',
        new Blob([bytes.buffer as ArrayBuffer], { type: 'application/x-bittorrent' }),
        'torrent.torrent',
      );
      body = fd;
    }

    const res = await gatewayFetch(`${TORBOX_BASE}/torrents/createtorrent`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.apiKey}`, ...(jsonHeaders ?? {}) },
      body,
    });
    const json = (await res.json().catch(() => ({}))) as {
      success?: boolean;
      error?: string | null;
      detail?: string;
      data?: { torrent_id?: number };
    };
    if (json.success === false || !json.data?.torrent_id) {
      throw new AppError(
        CodeFeatureNotEnabled,
        `Torrent gateway rejected the task: ${json.error ?? json.detail ?? 'unknown error'}`,
      );
    }
    return String(json.data.torrent_id);
  }

  async status(jobId: string, hint?: { name?: string }): Promise<GatewayStatus> {
    const res = await gatewayFetch(`${TORBOX_BASE}/torrents/mylist`, {
      headers: { Authorization: `Bearer ${this.apiKey}` },
    });
    const json = (await res.json().catch(() => ({}))) as {
      data?: Array<{
        id?: number;
        name?: string;
        size?: number;
        progress?: number;
        download_state?: string;
        files?: Array<{ id?: number; name?: string; size?: number }>;
      }>;
    };
    const torrent = (json.data ?? []).find((t) => String(t.id) === jobId);
    if (!torrent) return { state: 'pending', name: hint?.name };

    const done = torrent.download_state === 'completed' || torrent.download_state === 'seeding';
    if (done && Array.isArray(torrent.files) && torrent.files.length > 0) {
      const files = torrent.files.map((f, index) => ({
        // requestdl 要 torrent_id + file_id 两个参数；打包成复合 id
        fileId: `${jobId}:${f.id ?? index}`,
        name: sanitizeFileName(f.name ?? `file-${index}`),
        size: Number(f.size ?? 0),
      }));
      return {
        state: 'ready',
        name: torrent.name,
        files,
        total: files.reduce((sum, f) => sum + (f.size || 0), 0) || torrent.size,
      };
    }
    return {
      state: 'downloading',
      progress: typeof torrent.progress === 'number' ? torrent.progress : undefined,
      total: torrent.size,
      name: torrent.name,
    };
  }

  async cancel(jobId: string): Promise<void> {
    try {
      await gatewayFetch(`${TORBOX_BASE}/torrents/controltorrent`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ torrent_id: Number(jobId), operation: 'delete' }),
      });
    } catch {
      /* 后台清理路径 */
    }
  }

  async fetchFile(fileId: string): Promise<Response> {
    const [torrentId, partId] = fileId.split(':');
    if (!torrentId || partId === undefined) {
      throw new AppError(CodeFeatureNotEnabled, 'Malformed gateway file reference');
    }
    return gatewayFetch(
      `${TORBOX_BASE}/torrents/requestdl?token=${encodeURIComponent(this.apiKey)}` +
        `&torrent_id=${encodeURIComponent(torrentId)}&file_id=${encodeURIComponent(partId)}&redirect=true`,
      {},
    );
  }
}

// ---------------------------------------------------------------------------
// OffCloud（offcloud.com，免费注册；种子转存对免费档可能受限，报错带原因）
//
// API（官方文档 github.com/Offcloud/offcloud-api，?key= 认证）：
//   POST /api/cloud?url=…                 提交磁力/种子 URL → requestId
//   POST /api/cloud/status  requestId=…   状态（created/downloading/downloaded/error）
//   GET  /api/cloud/explore/[requestId]   完成后的逐文件下载链接数组
// 没有公开的删除端点，cancel 是空操作（网关侧残留由服务自身 GC）。
// ---------------------------------------------------------------------------

const OFFCLOUD_BASE = 'https://offcloud.com/api';

class OffcloudGateway implements TorrentGateway {
  readonly name = 'offcloud';

  constructor(private readonly apiKey: string) {}

  private keyed(path: string): string {
    return `${OFFCLOUD_BASE}/${path}?key=${encodeURIComponent(this.apiKey)}`;
  }

  private async postForm(path: string, fields: Record<string, string>): Promise<unknown> {
    const res = await gatewayFetch(this.keyed(path), {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: new URLSearchParams(fields).toString(),
    });
    const text = await res.text();
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new AppError(
        CodeFeatureNotEnabled,
        `Torrent gateway returned non-JSON response: ${text.slice(0, 200)}`,
      );
    }
  }

  async add(url: string): Promise<string> {
    const json = (await this.postForm('cloud', { url })) as {
      requestId?: string;
      not_available?: unknown;
      error?: string;
    };
    if (json.not_available !== undefined) {
      const reason = typeof json.not_available === 'string' ? json.not_available : 'plan restriction';
      throw new AppError(
        CodeFeatureNotEnabled,
        `Torrent gateway rejected the task: not_available (${reason}) —— 免费档可能不含种子转存，需要升级网关账号`,
      );
    }
    if (json.error) {
      throw new AppError(CodeFeatureNotEnabled, `Torrent gateway error: ${json.error}`);
    }
    const id = findId(json, ['requestId', 'id']);
    if (id === null) {
      throw new AppError(CodeFeatureNotEnabled, 'Torrent gateway did not return a request id');
    }
    return String(id);
  }

  async status(jobId: string, hint?: { name?: string }): Promise<GatewayStatus> {
    const json = (await this.postForm('cloud/status', { requestId: jobId })) as {
      status?: string;
      url?: string;
      fileName?: string;
      error?: string;
    };
    const state = String(json.status ?? '').toLowerCase();
    if (state === 'error') {
      return { state: 'error', error: json.error ?? 'gateway reported error' };
    }
    if (state !== 'downloaded' && state !== 'finished' && state !== 'done') {
      return {
        state: 'downloading',
        name: json.fileName ?? hint?.name,
        // OffCloud 状态接口不带进度百分比
      };
    }

    // 完成：explore 给逐文件直链数组；单文件种子可能直接给 url
    const res = await fetch(this.keyed(`cloud/explore/${jobId}`), {
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    let links: string[] = [];
    if (res.ok) {
      const text = await res.text();
      try {
        const parsed: unknown = JSON.parse(text);
        if (Array.isArray(parsed)) links = parsed.filter((x): x is string => typeof x === 'string');
        else if (parsed && typeof parsed === 'object') {
          const arr = (parsed as { data?: unknown }).data;
          if (Array.isArray(arr)) links = arr.filter((x): x is string => typeof x === 'string');
        }
      } catch {
        // /cloud/list 形态：一行一个链接
        links = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      }
    }
    if (links.length === 0 && json.url) links = [json.url];
    if (links.length === 0) return { state: 'pending', name: hint?.name };

    return {
      state: 'ready',
      name: json.fileName ?? hint?.name,
      files: links.map((link, index) => {
        // 链接最后一段就是文件名；size 未知（0），容量校验由写入时的上传会话兜底
        let name = `file-${index}`;
        try {
          name = decodeURIComponent(new URL(link).pathname.split('/').pop() ?? name);
        } catch {
          /* 非 URL 形态，保持占位名 */
        }
        return { fileId: link, name: sanitizeFileName(name), size: 0 };
      }),
      total: 0,
    };
  }

  async cancel(): Promise<void> {
    // 无公开删除端点：不做任何事（残留数据由网关账号自身管理）
  }

  async fetchFile(fileId: string): Promise<Response> {
    // fileId 就是网关给的下载直链
    return gatewayFetch(fileId, {});
  }
}

// ---------------------------------------------------------------------------
// 工厂
// ---------------------------------------------------------------------------

export const GATEWAY_PROVIDERS = ['seedr', 'torbox', 'offcloud'] as const;
export type GatewayProvider = (typeof GATEWAY_PROVIDERS)[number];

export function isGatewayConfigured(settings: {
  get: (key: string, fallback: string) => string;
  getBool: (key: string, fallback: boolean) => boolean;
}): boolean {
  if (!settings.getBool('torrent_gateway_enabled', false)) return false;
  const provider = settings.get('torrent_gateway_provider', 'seedr');
  if (provider === 'seedr') {
    return (
      settings.get('torrent_gateway_username', '').trim().length > 0 &&
      settings.get('torrent_gateway_password', '').trim().length > 0
    );
  }
  // key 型网关：API key 填在 torrent_gateway_api_key
  return settings.get('torrent_gateway_api_key', '').trim().length > 0;
}

/** 从站点设置构造网关；未配置时抛带指引的错误。 */
export function gatewayFromSettings(ctx: AppContext): TorrentGateway {
  const s = ctx.settings;
  const provider = s.get('torrent_gateway_provider', 'seedr');
  if (!isGatewayConfigured(s)) {
    const hint =
      provider === 'seedr'
        ? 'torrent_gateway_username / torrent_gateway_password'
        : 'torrent_gateway_api_key';
    throw new AppError(
      CodeFeatureNotEnabled,
      `Torrent gateway is not configured. 管理后台设置 torrent_gateway_enabled=1 并填写网关凭据（${provider} → ${hint}）。`,
    );
  }
  switch (provider) {
    case 'seedr':
      return new SeedrGateway(
        s.get('torrent_gateway_username', '').trim(),
        s.get('torrent_gateway_password', '').trim(),
      );
    case 'torbox':
      return new TorboxGateway(s.get('torrent_gateway_api_key', '').trim());
    case 'offcloud':
      return new OffcloudGateway(s.get('torrent_gateway_api_key', '').trim());
    default:
      throw Err.param(`Unknown torrent gateway provider: ${provider}`);
  }
}

/** 供测试注入：直接构造一个 Seedr 网关。 */
export function newSeedrGateway(username: string, password: string): TorrentGateway {
  return new SeedrGateway(username, password);
}
/** 供测试注入。 */
export function newTorboxGateway(apiKey: string): TorrentGateway {
  return new TorboxGateway(apiKey);
}
/** 供测试注入。 */
export function newOffcloudGateway(apiKey: string): TorrentGateway {
  return new OffcloudGateway(apiKey);
}
