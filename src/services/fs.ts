/**
 * 文件系统服务。对应 Cloudreve v4 的 `pkg/filemanager/fs/dbfs/` 一族 navigator，
 * 但把 `my` / `trash` / `share` / `shared_with_me` 四种文件系统合并到一个实现里。
 *
 * 数据模型要点（回源码确认过）：
 *   - 根目录：`name = ''` 且 `file_children IS NULL`
 *   - 回收站项：`file_children IS NULL` 且 `name <> ''`
 *     （删除 = 把父指针置空但保留名字；恢复 = 把父指针指回去）
 *   - 目录内容：`file_children = 父 id`
 */
import { AppContext, AppContext as AppContextClass } from './context';
import { logAudit } from './audit';
import { SearchService } from './search';
import { FileSystemType, SearchQueryKeys, URI, validateName } from './uri';
import type { EntityRow, ExplorerView, FileRow, MetadataRow, StoragePolicyRow } from '../db/types';
import { BooleanSet, EntityType, FileType, GroupPermission, PolicyType } from '../lib/boolset';
import { walkForDelete, type DeleteNodeRow } from '../lib/deleteWalker';
import { generateSavePath } from './savepath';
import { mimeByExt } from '../lib/mime';
import { assertPolicyNameAllowed } from '../lib/policyName';
import { timingSafeEqual } from '../lib/crypto';
import {
  deriveFileMasterKey,
  deriveFileMasterKeys,
  encryptStream,
  decryptStream,
  importCtrKey,
  randomEncryptMetadata,
  wrapEncryptMetadata,
  newEncryptMetadata,
  resolveFileKey,
} from '../lib/encCrypto';
import type { EncryptMetadata } from '../db/types';
import { encryptAeadStream, decryptAeadStream, aeadCipherLength } from '../lib/encAead';

/** 转移文件时按扩展名推导一个 content-type（实体表不存 mime，旧对象读回时也只能靠文件名推）。 */
function extToMime(name: string): string {
  return mimeByExt(name) ?? 'application/octet-stream';
}


/**
 * 文件系统能力位。位序**严格对齐**上游 `pkg/filemanager/fs/dbfs/navigator.go`
 * 的 iota 顺序（与前端 `api/explorer.ts` 的 NavigatorCapability 枚举一一对应）：
 *   0 create_file, 1 rename_file, 6 upload_file, 7 download_file,
 *   8 update_metadata, 9 list_children, 10 generate_thumb, 14 delete_file,
 *   15 lock_file, 16 soft_delete, 17 restore, 18 share, 19 info,
 *   20 version_control, 23 enter_folder, 24 modify_props。
 *
 * ⚠️ 这是独立于 GroupPermission 的另一套位表 —— 两者位号完全不同，
 * 混用会让前端 `new Boolset(capability).enabled(NavigatorCapability.x)`
 * 查错位（曾因此把「新建文件夹/文件/上传」整组菜单吞掉）。
 */
export const NavigatorCapability = {
  CreateFile: 0,
  RenameFile: 1,
  UploadFile: 6,
  DownloadFile: 7,
  UpdateMetadata: 8,
  ListChildren: 9,
  GenerateThumb: 10,
  DeleteFile: 14,
  LockFile: 15,
  SoftDelete: 16,
  Restore: 17,
  Share: 18,
  Info: 19,
  VersionControl: 20,
  EnterFolder: 23,
  ModifyProps: 24,
} as const;
import {
  AppError,
  CodeAnonymouseAccessDenied,
  CodeEntityNotExist,
  CodeFileNotFound,
  CodeEncryptError,
  CodeGroupNotAllowed,
  CodeIllegalObjectName,
  CodeIncorrectPassword,
  CodeRateLimited,
  CodeNoPermissionErr,
  CodeObjectExist,
  CodeOwnerOnly,
  CodeParentNotExist,
  CodePolicyNotAllowed,
  CodePurchaseRequired,
  CodeRootProtected,
  CodeSaveOwnShare,
  CodeTooManyUris,
  Err,
} from '../lib/errors';
import { whitelist } from '../db/repo';
import {
  MetadataExpectedCollectTime,
  MetadataRestoreUri,
  MetadataSharedOwner,
  MetadataSharedRedirect,
  MetadataUploadSessionID,
} from '../lib/sysmeta';
import { getShareEpoch } from '../lib/edgeCacheAuth';
import { isShareInvalid, shareAclAllows, type ShareAcl } from './share-rules';
import { publish } from './events';
import { RATE_LIMITS, hitRateLimit } from '../lib/rateLimit';
import { CATEGORY_QUERIES, parseSearchFilters, type SearchFilters } from '../lib/searchQuery';
import { stageMark } from '../lib/timings';
import { coloCacheDelete, coloCacheGetJson, coloCachePutJson } from '../lib/coloCache';

/**
 * 目录列表的纪元表（进程内）。值每次写操作 +1，缓存的键里带着它。
 *
 * 为什么用纪元而不是删键：删键必须知道键长什么样，而列表的键由
 * 「页 × 页大小 × 排序字段 × 方向 × typeFilter」组合而成，永远枚举不完。
 * 纪元只关心「这个目录被改过」，不关心缓存里存了多少种视图。
 *
 * 进程内 Map 只是**本 isolate 的加速层**；真值在 colo 里，每次 dirEpochOf 都会读
 * （1~3ms，colo 内内存级）。这样别的 isolate 递增纪元后，本 isolate 立刻能看到，
 * 而不是等缓存 TTL 自然过期。
 */
const dirEpoch = new Map<string, number>();
import { normalizeFile } from '../db/repo';

/**
 * 拼父子路径。父路径是 `/`（根目录）时避免出现 `//name`。
 * 与 `pathOf()` 的输出格式保持一致（都以 `/` 开头）。
 */
function joinPath(parentPath: string, name: string): string {
  if (parentPath === '/' || parentPath === '') return `/${name}`;
  return `${parentPath.replace(/\/+$/, '')}/${name}`;
}

/** 向同 isolate 的 SSE 订阅者广播一条文件事件（失败静默，不影响主流程）。 */
function notifyFsEvent(
  ctx: AppContext,
  file: FileRow,
  type: 'create' | 'modify' | 'rename' | 'delete',
  from: string,
  to: string,
): void {
  try {
    publish(file.file_children ?? 0, {
      type,
      file_id: ctx.codec.encodeFileID(file.id),
      from,
      to,
    });
  } catch {
    // 事件推送失败不影响主流程
  }
}

// ---------------------------------------------------------------------------
// 响应结构。字段与 json tag 取自 `service/explorer/response.go`。
// ---------------------------------------------------------------------------

export interface FileResponse {
  type: number;
  id: string;
  name: string;
  created_at: string;
  updated_at: string;
  size: number;
  metadata: Record<string, string>;
  path?: string;
  shared?: boolean;
  capability?: string;
  owned?: boolean;
  primary_entity?: string;
  folder_summary?: FolderSummary;
  extended_info?: ExtendedInfo;
  /** 文件加密算法（有值表示启用了客户端加密，前端据此展示锁标）。 */
  encrypted_with?: string;
}

export interface FolderSummary {
  size: number;
  files: number;
  folders: number;
  completed: boolean;
  calculated_at: string;
}

export interface DirectLinkInfo {
  id: string;
  url: string;
  downloaded: number;
  created_at: string;
  /** 文件 URI（如 `file:///path/to/file`），前端直链创建接口需要。 */
  file_url?: string;
  /** 直链 URL（前端直链契约字段名是 link，非 url）。 */
  link?: string;
}

export interface StoragePolicyInfo {
  id: string;
  name: string;
  type: string;
  max_size: number;
  relay?: boolean;
  chunk_concurrency?: number;
  encryption?: boolean;
  allowed_suffix?: string[];
  denied_suffix?: string[];
  allowed_name_regexp?: string;
  denied_name_regexp?: string;
}

export interface EntityInfo {
  id: string;
  size: number;
  type: number;
  created_at: string;
  /** 该实体所在的存储策略（原版 `BuildEntity` 恒带此字段）。 */
  storage_policy?: StoragePolicyInfo;
}

export interface ExtendedInfo {
  storage_policy?: StoragePolicyInfo;
  storage_used: number;
  entities?: EntityInfo[];
  view?: ExplorerView;
  direct_links?: DirectLinkInfo[];
}

export interface PaginationResults {
  page: number;
  page_size: number;
  total_items?: number;
  next_token?: string;
  is_cursor?: boolean;
}

export interface NavigatorProps {
  capability: string;
  max_page_size: number;
  order_by_options: string[];
  order_direction_options: string[];
}

export interface ListResponse {
  files: FileResponse[];
  parent?: FileResponse;
  pagination: PaginationResults;
  props: NavigatorProps;
  mixed_type: boolean;
  recursion_limit_reached?: boolean;
  /** 单文件分享视图（上游 ListResponse.SingleFileView，response.go:257）。 */
  single_file_view?: boolean;
  /**
   * 当前目录的「首选」存储策略（上游 `ListResponse.StoragePolicy`，取父目录
   * 属主所在用户组绑定的策略，dbfs.go:669 getPreferredPolicy）。前端上传器
   * 靠它初始化 —— 缺失时点「上传」直接抛 No policy selected，文件选择器
   * 都不会打开。
   */
  storage_policy?: StoragePolicyInfo;
  /**
   * 组绑定的全部可选策略（edge 自建 Pro 功能）。多于一个时下发，
   * 前端文件页切换器据此渲染；上游开源版无此字段。
   */
  storage_policies?: StoragePolicyInfo[];
}

export interface BuildFileOptions {
  /** 附带扩展信息（存储策略、实体、直链等），仅单个文件详情时用 */
  extended?: boolean;
  /** 附带文件夹摘要（会做一次递归统计，列表接口不要开） */
  folderSummary?: boolean;
  /** 是否已被分享 */
  shared?: boolean;
  /** 当前访问者是否拥有该文件 */
  owned?: boolean;
  /**
   * 该文件在**调用方视角**下的 URI，用于填充响应里的 `path`。
   * 分享 / 指定所有者的 my 空间必须传，否则会退化成 `cloudreve://my/...`，
   * 前端后续请求就会打到自己的空间里去。
   */
  uri?: URI;
  /**
   * 覆盖响应里的 `name`。只有回收站场景会用到：那里的 `files.name` 是随机串，
   * 显示名要取 `sys:restore_uri` 的最后一段（原版 `File.DisplayName()`）。
   */
  displayName?: string;
  /**
   * 预先算好的「用户视角路径」。列表接口里同目录所有条目共享一条祖先链，
   * 由调用方算一次后传入，避免每个文件各走一次 `pathOf()`（深度 × 条目的
   * 串行数据库查询 —— 实测这是列目录最贵的一块）。
   * 不传时回退到旧的逐文件 `pathOf()`。
   */
  precomputedPath?: string;
}

const ORDER_BY_OPTIONS = ['name', 'size', 'updated_at', 'created_at'];
const ORDER_DIRECTION_OPTIONS = ['asc', 'desc'];

// ---------------------------------------------------------------------------
// 系统元数据键（回收站的 restore_uri 等）统一放在 lib/sysmeta.ts，
// 这里既本地引用、也重新导出，方便调用方就近取。
// ---------------------------------------------------------------------------

export {
  MetadataSysPrefix,
  MetadataRestoreUri,
  MetadataExpectedCollectTime,
} from '../lib/sysmeta';

// ---------------------------------------------------------------------------
// 服务
// ---------------------------------------------------------------------------


/**
 * 单轮孤儿实体回收最多翻几页（对齐上游按游标翻页，但给个上限）。
 *
 * 每页 200 个实体，每页至少 2 次 SQL + 按策略若干次对象删除。免费档 50 个子
 * 请求，5 页已经是安全上限；积压更多就等下一个 cron 周期。
 */
const STALE_RECYCLE_MAX_PAGES = 5;

/** 单轮回收站清理最多翻几页（每页 200 条）。理由同上。 */
const TRASH_COLLECT_MAX_PAGES = 5;

export class FileSystemService {
  constructor(private readonly ctx: AppContext) {}

  // -------------------------------------------------------------------------
  // 定位
  // -------------------------------------------------------------------------

  /**
   * 把 URI 解析成文件行。
   * 根目录返回根目录行；路径不存在返回 null。
   */
  async resolve(uri: URI): Promise<FileRow | null> {
    switch (uri.fsType) {
      case FileSystemType.My:
        return this.resolveMy(uri);
      case FileSystemType.Trash:
        return this.resolveTrash(uri);
      case FileSystemType.Share:
        return this.resolveShare(uri);
      case FileSystemType.SharedWithMe:
        return this.resolveSharedWithMe(uri);
      default:
        throw new AppError(CodeFileNotFound, `Unsupported file system: ${uri.fsType}`);
    }
  }

  /** 解析失败即抛 40044。 */
  async mustResolve(uri: URI): Promise<FileRow> {
    const file = await this.resolve(uri);
    if (!file) throw Err.fileNotFound();
    return file;
  }

  private async resolveMy(uri: URI): Promise<FileRow | null> {
    const user = this.ctx.requireUser();
    // 支持 `cloudreve://<userHashid>@my/...` 指定所有者，但**只允许自己**。
    // 原版 my_navigator.go:85 —— `if fsUid != n.user.ID { return ErrPermissionDenied }`，
    // 管理员也没有后门，这里保持一致。
    let ownerId = user.id;
    if (uri.id) {
      const decoded = this.ctx.codec.decodeUserID(uri.id);
      if (decoded === null) throw Err.fileNotFound();
      if (decoded !== user.id) {
        throw new AppError(CodeNoPermissionErr, 'Permission denied');
      }
      ownerId = decoded;
    }

    // 路径 → 目录行的 colo 级缓存（60s）：这个站的流量稀疏，几乎每个请求都是
    // 新 isolate，进程内缓存不命中，没有这层每次导航都要重走一遍逐段查询。
    //
    // ⚠️ 两条纪律（都是踩出来的）：
    //  1. **只缓存目录行**。文件行绝不进缓存 —— overwriteContent 一进来就会
    //     mustResolve 一次，那时 entity 还没挂上，缓存 60s 会让「PUT 完立刻
    //     GET」拿到没有 entity 的旧行：DAV GET 404、/file/url 40077，Explorer
    //     写完就读必踩。文件的解析永远走库。
    //  2. 命中校验「还挂在树上」+ 是目录：**Cache API 实测会活过声明的
    //     max-age**（删掉的目录 15 分钟后还能从缓存解析出来）。moveToTrash
    //     会把 file_children 置 NULL，校验让删除/恢复天然自愈。
    const cacheKey = `dirresolve:${ownerId}:${uri.elements.join('/')}`;
    const hit = await coloCacheGetJson<Record<string, unknown>>(cacheKey, 60);
    if (hit) {
      const row = normalizeFile(hit);
      if (row.type === FileType.Folder && row.file_children !== null) {
        if (row.is_symbolic) throw Err.symbolicFolder();
        return row;
      }
      // 文件行 / 脱离树的旧行：当 miss，顺手清掉
      void coloCacheDelete(cacheKey);
    }

    const root = await this.ctx.files.ensureRoot(ownerId);
    const target = await this.walk(root, uri.elements);
    if (target && target.type === FileType.Folder && target.file_children !== null) {
      void coloCachePutJson(cacheKey, { ...target }, 120);
    }
    return target;
  }

  private async resolveTrash(uri: URI): Promise<FileRow | null> {
    const user = this.ctx.requireUser();
    const elements = uri.elements;
    if (elements.length === 0) return null; // 回收站没有根节点
    if (elements.length > 1) {
      throw new AppError(CodeFileNotFound, `Invalid path ${uri.path}`);
    }
    const name = elements[0]!;
    const rows = await this.ctx.files.list({
      parentId: null,
      ownerId: user.id,
      trash: true,
      page: 0,
      pageSize: 1000,
      orderBy: 'name',
      orderDirection: 'asc',
      nameKeyword: name,
    });
    return rows.files.find((f) => f.name === name) ?? null;
  }

  /**
   * 分享空间的定位。校验顺序严格照抄原版 `share_navigator.go` 的 `Root()`：
   *   1. 解 hashid 取分享，取不到 → shareNotFound；
   *   2. `IsValidShare`：过期 / 分享者非 active / 源文件已删（回收站或根）→ shareNotFound；
   *   3. 密码：`share.password != "" && share.password != uri.password` 且非本人 → 40069；
   *   4. 非本人访问需要 `GroupPermissionShareDownload`，匿名则报 40088。
   */
  /**
   * 当前请求命中的可写分享（`share` 文件系统专用）。
   *
   * 分享链接允许访客写入时，写操作以**属主身份**执行、路径限制在该分享的
   * 子树内（share URI 的 elements 天然是相对分享根的，走不到外面）。
   * 非可写分享保持 null，写方法会显式拒绝。
   */
  private activeShare: { id: number; ownerId: number; writable: boolean } | null = null;

  /** 写操作的实际执行者：可写分享下是属主，否则是当前登录用户。 */
  private actorId(): number {
    if (this.activeShare) return this.activeShare.ownerId;
    return this.ctx.requireUser().id;
  }

  /**
   * 分享文件系统的写操作闸门。
   *
   * ⚠️ 不能只依赖前端不上传按钮：API 可以直接调。这里对每个写入口显式校验
   * 「当前 URI 属于一个已通过密码校验、且开了 writable 的分享」。
   * 返回属主 id（新身份），非分享 URI 返回 null。
   */
  private assertShareWritable(uri: URI): number | null {
    if (uri.fsType !== FileSystemType.Share) return null;
    const shareId = uri.id ? this.ctx.codec.decodeShareID(uri.id) : null;
    const active = this.activeShare;
    if (!shareId || !active || active.id !== shareId || !active.writable) {
      throw new AppError(CodeNoPermissionErr, 'This share is read-only');
    }
    return active.ownerId;
  }

  /**
   * 给上传服务用的公开闸门：返回可写分享的属主 id。
   *
   * 内部先解析一次父目录 —— `resolveShare` 是 `activeShare` 的唯一写入点，
   * 不解析就直接问闸门永远拿到 null（可写分享恒 403）。
   *
   * 调用方**已经**解析过父目录时传 `parentResolved = true` 跳过这次解析：
   * 解析要打一次库，边缘上每次往返都是几百毫秒。
   */
  async shareWriteOwner(uri: URI, parentResolved = false): Promise<number | null> {
    if (uri.fsType !== FileSystemType.Share) return null;
    if (!parentResolved) await this.resolve(uri.parent());
    return this.assertShareWritable(uri);
  }

  private async resolveShare(uri: URI): Promise<FileRow | null> {
    if (!uri.id) throw Err.shareNotFound();
    const shareId = this.ctx.codec.decodeShareID(uri.id);
    if (shareId === null) throw Err.shareNotFound();

    // 分享 / 文件 / 属主 / 属主组一次 JOIN 取齐：原来是 4 条串行查询，
    // 在「边缘在港、库在新加坡」的部署下每次分享访问白付 3 次往返。
    const bundle = await this.ctx.shares.infoBundle(shareId, await getShareEpoch(this.ctx.env));
    if (!bundle) throw Err.shareNotFound();
    const { share, file: root, owner, ownerGroup } = bundle;
    // 上游 PR #3524：属主当前所属组失去 Share 权限位时分享失效
    if (isShareInvalid(share, root, owner, ownerGroup)) throw Err.shareNotFound();

    const viewer = this.ctx.user;
    const isOwner = viewer !== undefined && viewer.id === share.user_shares;

    // 访问白名单：配了就只认名单里的用户 / 用户组。放在密码校验之前 ——
    // 名单外的人连「有没有密码」都不该探到。
    if (
      !shareAclAllows(share.props?.acl as ShareAcl | undefined, viewer
        ? { id: viewer.id, groupId: viewer.group.id }
        : null, share.user_shares)
    ) {
      throw Err.shareNotFound();
    }

    // 密码校验：所有者不受限（原版 share_navigator.go:130-132）。
    // 失败时记一次（按 分享+IP 计数）：分享密码没有其他防护，6 位纯数字几分钟
    // 就能穷举完，这里把成本抬到不现实。
    if (share.password && !isOwner && !timingSafeEqual(uri.password || '', share.password)) {
      const gate = await hitRateLimit(this.ctx.env, {
        ...RATE_LIMITS.sharePassword,
        // 分享 + IP 分桶（见 share.ts 同名注释 / clientIp.ts 设计注释）
        id: `${shareId}:${this.ctx.clientIp}`,
      });
      if (!gate.ok) {
        throw new AppError(
          CodeRateLimited,
          `Too many password attempts, retry in ${gate.retryAfter}s`,
        );
      }
      throw new AppError(CodeIncorrectPassword, 'Incorrect share password');
    }

    // 非本人访问需要「分享下载」权限（原版 share_navigator.go:159-173）
    if (!isOwner) {
      const perms = await this.ctx.viewerPermissions();
      if (!perms.enabled(GroupPermission.ShareDownload)) {
        if (this.ctx.isAnonymous) {
          throw new AppError(
            CodeAnonymouseAccessDenied,
            "You don't have permission to access share links",
          );
        }
        throw new AppError(
          CodeNoPermissionErr,
          "You don't have permission to access share links",
        );
      }
    }

    // 付费分享下载闸门：owner 免购；匿名必须先登录再购买；已登录但未购买则拒绝。
    // 注意 share.ts:info() 走独立路径（不被此处拦截），以便分享页正常展示价格与购买按钮。
    // 匿名与未购都返回 40083（而非 401），避免前端全局 401 处理把访客强制登出/跳转。
    //
    // Pro 组级设置 share_free：组内用户无需购买即可访问所有付费分享链接（官方 Pro）。
    if (share.score > 0 && !isOwner && !this.ctx.groupSettingBool('share_free', false)) {
      if (this.ctx.isAnonymous || !this.ctx.user) {
        throw new AppError(CodePurchaseRequired, 'Login required to purchase this share');
      }
      const purchased = await this.ctx.shares.hasPurchased(share.id, this.ctx.user.id);
      if (!purchased) {
        throw new AppError(
          CodePurchaseRequired,
          'Purchase required to access this share',
        );
      }
    }

    // 单文件分享的路径语义（原版 To()，share_navigator.go:194-206）：
    // 根 URI 返回文件本身；唯一一段路径 == 文件名时也返回文件（前端拿
    // `cloudreve://<hash>[@:pwd]@share/<文件名>` 请求文件信息/下载/预览），
    // 其余子路径一律不存在。
    // 记下这次请求命中的分享，供写方法的身份切换与可写校验使用。
    // 只在这里设：所有 share 类型的读写都要先过 resolveShare，等于统一入口。
    this.activeShare = {
      id: share.id,
      // 属主行在 infoBundle 里可能为空（账号已删）：那种情况分享本来就失效，
      // 这里给 -1 让后续写操作必然 assertOwner 失败，不会误用别人的身份。
      ownerId: owner?.id ?? -1,
      writable: share.props?.writable === true,
    };

    if (root!.type === FileType.File) {
      if (uri.elements.length === 0) return root!;
      if (uri.elements.length === 1 && uri.elements[0] === root!.name) return root!;
      return null;
    }
    return this.walk(root!, uri.elements);
  }

  /**
   * 「分享给我」。原版 `sharewithme_navigator.go:58-86`：
   *   - 匿名 → 401；
   *   - **只允许访问根**（`cloudreve://shared_with_me`），任何子路径都报路径不存在 ——
   *     它是一棵扁平树，子项的 URI 只是给前端展示用的（`newSharedWithMeUri(fileHashid)`）。
   */
  private async resolveSharedWithMe(uri: URI): Promise<FileRow | null> {
    const user = this.ctx.requireUser();
    if (uri.elements.length > 0) {
      throw new AppError(CodeFileNotFound, `Invalid path ${uri.path}`);
    }
    return this.ctx.files.ensureRoot(user.id);
  }

  /**
   * 沿路径分段逐级向下。
   *
   * 进入下一级之前先看当前节点是不是符号目录 —— 是就直接 403
   * （原版 `baseNavigator.walkNext` 的 `root.IsSymbolic()` 检查，navigator.go:179-183）。
   * 注意检查点在**取子节点之前**：`cloudreve://my/sym` 这种「目标自身就是符号目录」
   * 的解析是允许的，只有继续往下钻才被拒。
   */
  private async walk(start: FileRow, elements: string[]): Promise<FileRow | null> {
    // 3 段以上一次查完（逐层 CTE，一次往返）。JOIN 版每层都排除了符号目录，
    // 所以「查到」一定是可穿越的路径；查不到时再用逐段走一遍，
    // 区分「不存在」和「要报 403 的符号目录」。
    if (elements.length >= 3) {
      const fast = await this.ctx.files.resolvePathJoined(start.id, elements);
      if (fast) return fast;
    }
    let current = start;
    for (const el of elements) {
      if (current.is_symbolic) throw Err.symbolicFolder();
      const next = await this.ctx.files.childByName(current.id, el);
      if (!next) return null;
      current = next;
    }
    return current;
  }

  /** 取文件在「用户视角」下的完整路径。 */
  async pathOf(file: FileRow): Promise<string> {
    // 根目录与回收站项（父为 null）没有路径
    if (file.file_children === null) return '/';

    // 一次递归查询拿全祖先链。原来每上一级打一次库：目录越深越贵，
    // 而列表、下载、WebDAV 的 href 全都要调它。
    const names = await this.ctx.files.ancestorNames(file.id);
    if (names.length > 0) return `/${names.join('/')}`;

    const segments: string[] = [];
    let current: FileRow | null = file;
    let guard = 0;
    while (current && guard++ < 256) {
      if (current.file_children === null) break; // 根目录或回收站项
      segments.unshift(current.name);
      current = await this.ctx.files.byId(current.file_children);
    }
    return segments.length === 0 ? '/' : `/${segments.join('/')}`;
  }

  /**
   * 取**同目录兄弟节点**共用的路径前缀。
   *
   * 原实现是「每个文件各调一次 `pathOf()`」，而 `pathOf()` 每上一级都要打一次
   * 数据库。列一个 7 项的根目录就等于 7 次**串行**查询；目录层级越深越糟
   * （深度 × 条目数）。但同一目录下的所有条目共享**同一条祖先链**，
   * 所以这里只走一遍，把父路径算出来复用。
   *
   * 返回父路径（形如 `/a/b`，根目录为 `/`）；调用方自行拼上 `file.name`。
   * ⚠️ 只对「条目都是同一目录直接子节点」的文件系统有效（my / share）。
   * trash 与 sharedWithMe 是扁平列表，调用方须传 null 走逐项 pathOf。
   */
  private parentPathOf(dir: FileRow | null): Promise<string> {
    if (!dir || this.isRootFolder(dir)) return Promise.resolve('/');
    return this.pathOf(dir);
  }

  /**
   * URI 搜索参数 → 过滤器。带 `?category=<name>` 时按上游语义用分类查询串
   * 整体替换（上游 manager/operation.go:72-81 + uri.go SetQuery）：
   *   - category 必须是 image / video / audio / document，未知直接报参数错；
   *   - 查询串读设置 `explorer_category_<name>_query`（后台可自定义），
   *     没配就回落到上游默认值；
   *   - 替换是**全量**的：原 URI 上带的其他搜索条件（name/size/…）一并丢弃，
   *     与上游 `path.SetQuery(...)` 行为一致。
   * 分类查询串为空（管理员清空）时按普通列表处理，与上游 searchParams=nil 一致。
   */
  private resolveSearchFilters(uri: URI): SearchFilters | null {
    const category = uri.query.get(SearchQueryKeys.category)?.trim();
    if (!category) return parseSearchFilters(uri.query);

    if (!(category in CATEGORY_QUERIES)) {
      throw Err.param(`unknown category: ${category}`);
    }
    const queryStr =
      this.ctx.settings.get(`explorer_category_${category}_query`, '') ||
      CATEGORY_QUERIES[category as keyof typeof CATEGORY_QUERIES];
    if (!queryStr.trim()) return null;
    return parseSearchFilters(new URLSearchParams(queryStr));
  }

  /** 判断是否根目录。 */
  isRootFolder(file: FileRow): boolean {
    return file.file_children === null && file.name === '';
  }

  /** 判断是否在回收站里。 */
  isInTrash(file: FileRow): boolean {
    return file.file_children === null && file.name !== '';
  }

  /**
   * 显示名。对应原版 `dbfs.File.DisplayName()`：回收站项的 `files.name` 已被改成
   * 随机串，真实名字取自 `sys:restore_uri` 元数据的最后一段；缺这条元数据时退回
   * `files.name`（原版同样如此）。
   */
  displayNameOf(file: FileRow, meta?: MetadataRow[]): string {
    const mark = meta?.find((m) => m.name === MetadataRestoreUri);
    if (!mark) return file.name;
    const uri = URI.tryParse(mark.value);
    return uri?.name || file.name;
  }

  /** 文件的父目录行。根目录返回 null。 */
  async parentOf(file: FileRow): Promise<FileRow | null> {
    if (file.file_children === null) return null;
    return this.ctx.files.byId(file.file_children);
  }

  // -------------------------------------------------------------------------
  // 响应构造
  // -------------------------------------------------------------------------

  async buildFileResponse(file: FileRow, options: BuildFileOptions = {}): Promise<FileResponse> {
    const user = this.ctx.user;
    // 用户视角的 URI：
    //   - 回收站项固定是 `cloudreve://trash/<随机名>`（原版 trash_navigator.go:94-95）；
    //   - 其余情况以调用方给的 `options.uri` 为准 —— 分享空间下它是
    //     `cloudreve://<shareHashid>[:<pwd>]@share/<path>`（原版 share_navigator.go:148
    //     把 root 的 pathIndexUser 设成请求 URI 的 Root()，子节点在此基础上 Join）；
    //   - 没给 uri 时才回落到 `cloudreve://my/<path>`，这时才需要算路径。
    //
    // ⚠️ 路径计算（`pathOf`）是一条向上逐级查库的链，**只在真的要用时才做**。
    // 原来无条件先算一遍，而列表接口每个条目都传了 uri → 白跑一趟（分享目录
    // 列表因此在跨区库上白付一次往返）。
    const userViewUri = this.isInTrash(file)
      ? URI.trash(file.name)
      : (options.uri ??
        URI.my(options.precomputedPath ?? (await this.pathOf(file))));

    const res: FileResponse = {
      type: file.type,
      id: this.ctx.codec.encodeFileID(file.id),
      name: options.displayName ?? file.name,
      created_at: file.created_at.toISOString(),
      updated_at: file.updated_at.toISOString(),
      size: Number(file.size),
      metadata: {},
    };

    // path 必须**始终**下发：官方 `BuildFileResponse`（service/explorer/response.go:425）
    // 无条件写 `Path: f.Uri(false).String()`，根目录同样有值（如 `cloudreve://my`）。
    // 原实现只对「非根目录」下发 path —— 这是对官方行为的偏差，且会直接噎死官方桌面
    // 同步客户端：它把 path 当**必填**字段反序列化（cloudreve-api 的 FileResponse.path:
    // String），而列表响应里的 parent 就是根目录，缺 path 会让整个 ListResponse 反序列化
    // 失败 → 目录枚举回调失败 → Windows 报「云操作不成功」（STATUS_CLOUD_FILE_UNSUCCESSFUL）。
    // 官方根 URI 是 `cloudreve://my`（dbfs/navigator.go:542 的 newMyUri + NewUriFromString
    // 会去掉路径尾斜杠），**不带**尾斜杠；本实现的 URI 恒带 path '/'，故根目录要去掉尾斜
    // 杠，与官方字节级一致（严格客户端可能对 path 做字符串比较）。
    //
    // query 也要剥掉：`path` 是文件系统路径，搜索/分类的 `?category=image` 属于
    // 本次请求的过滤条件，跟着 path 下发会让客户端把整串当成目录名。
    const pathUri = userViewUri.withQuery(new URLSearchParams());
    res.path = pathUri.isRoot
      ? pathUri.toString().replace(/\/+$/, '')
      : pathUri.toString();

    // 能力位：上游 BuildListResponse 对**每个文件和 parent** 都下发
    // navigator 能力（service/explorer/response.go:388,401），前端「新建」菜单、
    // 右键菜单、版本管理等全部依赖 `file.capability` 判位。按文件所属
    // 文件系统自动推导（子文件继承父目录能力的语义等价，上游 dbfs/file.go:345）。
    res.capability = this.navigatorCapability(userViewUri).toBase64();

    if (options.owned !== undefined) {
      res.owned = options.owned;
    } else {
      res.owned = user !== undefined && file.owner_id === user.id;
    }

    if (options.shared) {
      res.shared = true;
    }

    if (file.primary_entity && file.type === FileType.File) {
      res.primary_entity = this.ctx.codec.encodeEntityID(file.primary_entity);
    }
    if (file.encrypted) {
      // 客户端加密标志（算法固定 AES-256-CTR，密钥在实体 enc_meta，不下发前端）
      res.encrypted_with = 'aes-256-ctr';
    }

    // 目录自定义视图（`props.view`）只在 `extended_info` 里下发，与列表响应一致；
    // 列表接口不额外带，避免每条记录都塞一份。

    if (options.folderSummary && file.type === FileType.Folder) {
      const summary = await this.ctx.files.folderSummary(file.id);
      res.folder_summary = {
        size: summary.size,
        files: summary.files,
        folders: summary.folders,
        completed: true,
        calculated_at: new Date().toISOString(),
      };
    }

    if (options.extended) {
      res.extended_info = await this.buildExtendedInfo(file);
    }

    return res;
  }

  /**
   * 构造 `extended_info`。字段与可见性对齐原版 `dbfs/dbfs.go:413-437` 的
   * `LoadFileExtendedInfo` 分支：
   *   - `storage_used` = 该文件**所有实体**的大小之和（`File.SizeUsed()`）；
   *   - `direct_links` **仅属主**可见（原版 `if f.user.ID == target.OwnerID()`）；
   *   - `view` 属主或管理员可见，取自 `files.props.view`；
   *   - 每个实体附带它所在的存储策略。
   */
  private async buildExtendedInfo(file: FileRow): Promise<ExtendedInfo> {
    const requester = this.ctx.user;
    const isOwner = requester !== undefined && file.owner_id === requester.id;
    const canSeeOwnerOnly = isOwner || this.ctx.isAdmin;

    const info: ExtendedInfo = { storage_used: 0 };

    const policyId = file.storage_policy_files;
    if (policyId) {
      const policy = await this.ctx.policies.byId(policyId);
      if (policy) {
        info.storage_policy = this.buildPolicyInfo(policy);
      }
    }

    if (file.type === FileType.File) {
      const entities = await this.ctx.entities.listByFile(file.id);
      info.storage_used = entities.reduce((sum, e) => sum + Number(e.size), 0);

      const entityInfos: EntityInfo[] = [];
      for (const e of entities) {
        const entityInfo: EntityInfo = {
          id: this.ctx.codec.encodeEntityID(e.id),
          size: Number(e.size),
          type: e.type,
          created_at: e.created_at.toISOString(),
        };
        const entityPolicy = await this.ctx.policies.byId(e.storage_policy_entities);
        if (entityPolicy) entityInfo.storage_policy = this.buildPolicyInfo(entityPolicy);
        entityInfos.push(entityInfo);
      }
      info.entities = entityInfos;
    }

    if (canSeeOwnerOnly && file.props?.view) {
      info.view = file.props.view;
    }

    if (isOwner) {
      const links = await this.ctx.directLinks.listByFile(file.id);
      if (links.length > 0) {
        const base = this.ctx.settings.siteUrl.replace(/\/+$/, '');
        info.direct_links = links.map((l) => ({
          id: this.ctx.codec.encodeSourceLinkID(l.id),
          url: `${base}/f/${this.ctx.codec.encodeSourceLinkID(l.id)}/${encodeURIComponent(l.name)}`,
          downloaded: l.downloads,
          created_at: l.created_at.toISOString(),
        }));
      }
    }

    return info;
  }

  buildPolicyInfo(policy: StoragePolicyRow): StoragePolicyInfo {
    const res: StoragePolicyInfo = {
      id: this.ctx.codec.encodePolicyID(policy.id),
      name: policy.name,
      type: policy.type,
      max_size: Number(policy.max_size ?? 0),
      // R2 绑定策略（type=s3 且无 AK/SK）走 R2Driver 中转模式，不返回
      // upload_urls —— 前端上传器 factory（core/index.ts:107）只有看到
      // policy.relay 才会切到 Local 中转上传器，否则按 S3 直传流程读
      // `session.upload_urls[0]` 直接崩。这里做动态兜底，避免旧数据
      // settings 里没有 relay 标志时上传必炸。
      relay:
        policy.settings?.relay === true ||
        // 又拍云驱动无直传能力（自有 REST 协议），恒走中转
        policy.type === PolicyType.Upyun ||
        (policy.type === PolicyType.S3 && !policy.access_key),
      chunk_concurrency: policy.settings?.chunk_concurrency,
      encryption: policy.settings?.encryption,
    };
    // 后缀与文件名正则约束（对齐上游 BuildStoragePolicy，response.go:508），
    // 上传器用它设置文件选择器的 accept 属性与前端校验
    const s = policy.settings;
    if (s?.file_type && s.file_type.length > 0) {
      if (s.is_file_type_deny_list) res.denied_suffix = s.file_type;
      else res.allowed_suffix = s.file_type;
    }
    if (s?.file_regexp) {
      if (s.is_name_regexp_deny_list) res.denied_name_regexp = s.file_regexp;
      else res.allowed_name_regexp = s.file_regexp;
    }
    return res;
  }

  /** 批量读取元数据，避免逐个文件查询。 */
  private async loadMetadata(files: FileRow[], includePrivate: boolean): Promise<Map<number, MetadataRow[]>> {
    const ids = files.map((f) => f.id);
    const rows = await this.ctx.metadata.listByFiles(ids, includePrivate);
    const map = new Map<number, MetadataRow[]>();
    for (const r of rows) {
      const list = map.get(r.file_id) ?? [];
      list.push(r);
      map.set(r.file_id, list);
    }
    return map;
  }

  // -------------------------------------------------------------------------
  // 列表
  // -------------------------------------------------------------------------

  /**
   * 目录列表的 colo 级缓存（8s）。
   *
   * 为什么值得缓存：一次 list 要 2~4 次 DB 往返（files.list + metadata +
   * sharedFileIds（+ 搜索时的 ancestorPaths））。Neon HTTP 下每条都是独立
   * HTTPS 往返，冷态 350~500ms —— 用户连续翻同一个目录、或刷新页面时
   * 重复支付这笔钱。命中缓存后是 0 次往返（Cache API 是 colo 内内存级，1~3ms）。
   *
   * 三条纪律：
   *  1. **只缓存目录列表**（flatten / 搜索 / 回收站都走各自分支，不进这个缓存）——
   *     它们的分页语义与失效边界不同，混在一起容易给出越权或陈旧的结果。
   *  2. TTL 只有 8s：列表是最贴近用户写操作的数据，宁可少省一点也不能让
   *     「刚上传的文件看不见」。写路径另外主动失效（见 invalidateDirList）。
   *  3. 键里带 ownerId + 分页 + 排序 + 类型过滤：不同参数是不同的结果集，
   *     漏掉任何一个都会串味。
   */
  /**
   * 让某个目录的列表缓存立刻失效。
   *
   * ⚠️ 必须显式调用，不能只靠 8s TTL：用户上传完立刻刷新，等 8 秒看不到新
   * 文件是不能接受的。TTL 只是兜底（跨 colo 节点时别的节点仍靠它）。
   *
   * coloCacheDelete 只删当前 colo 的键 —— 这是 Cache API 的固有边界：其它节点
   * 的副本靠 TTL 自然过期。对「列表」这种 8s 容忍度的数据是可接受的。
   */
  /** 公开：上传路径（UploadService）在 createSession 里建好文件行后也要失效。 */
  invalidateDirList(ownerId: number | null, dirId: number | null): void {
    // ⚠️ 用**纪元号**而不是枚举键。
    //
    // 原来按「页 × 页大小 × 排序字段 × 方向 × typeFilter」穷举删除，但组合永远
    // 不可能是完备的：`typeFilter` 有 0/1/null 三种、页大小是用户可控的、排序
    // 字段也能扩展。漏掉的那一格就会在写完之后继续返回旧列表，直到 TTL。
    //
    // 改成：每个目录一个单调递增的版本号，缓存键把它带上。写操作只递增版本号，
    // 所有历史键（任何分页/排序/过滤组合）立刻不再被查找 —— 不需要知道它们长
    // 什么样。旧键靠物理 TTL 自然回收，不占额外删除成本。
    const key = this.dirEpochKey(ownerId, dirId);
    const next = (dirEpoch.get(key) ?? 0) + 1;
    dirEpoch.set(key, next);
    // 写进 colo 让同节点内其它 isolate 也能看到（Cache API 跨 isolate 共享）。
    // 失败无所谓：本 isolate 的 dirEpoch 已经递增，最坏情况是别的 isolate
    // 继续命中旧键直到 TTL —— 与之前的行为相同，不会更差。
    void coloCachePutJson(key, next, 60);
  }

  /** 目录列表缓存的纪元键（与数据键分开，避免前缀冲突）。 */
  private dirEpochKey(ownerId: number | null, dirId: number | null): string {
    return `direpoch:${ownerId ?? '-'}:${dirId ?? '-'}`;
  }

  /**
   * 读当前纪元。
   *
   * ⚠️ **每次都读 colo**，不能「本地有值就直接返回」。
   *
   * 之前那样写有个真实缺陷（reviewer 指出）：纪元是 per-directory 的，写操作发生在
   * 某个 isolate 里。如果本 isolate 缓存了纪元 N，而另一个 isolate 把该目录改成
   * N+1，本 isolate 仍会返回 N —— 于是它继续命中纪元 N 下的旧数据键，直到 8s TTL。
   * 也就是说 colo 里的那份只有「冷 isolate」会读到，注释里「让同节点其它 isolate
   * 也能感知」的说法对热 isolate 并不成立。
   *
   * 现在：先读 colo（1~3ms，colo 内内存级），和本地取较大值。写入路径的本地
   * 递增不会因为 colo 里还是旧值而回退（取 max），跨 isolate 的递增也能立刻被
   * 看到。读失败就当 0 —— 最坏退化成「只能看到本地递增」，不比之前更差。
   */
  private async dirEpochOf(ownerId: number | null, dirId: number | null): Promise<number> {
    const key = this.dirEpochKey(ownerId, dirId);
    const local = dirEpoch.get(key) ?? 0;
    const remote = await coloCacheGetJson<number>(key, 60);
    const remoteValue =
      typeof remote === 'number' && Number.isFinite(remote) ? remote : 0;
    // 取较大值：本 isolate 刚递增过而 colo 还没写回时，不能因为读到旧值就回退。
    const value = Math.max(local, remoteValue);
    if (value !== local) dirEpoch.set(key, value);
    return value;
  }
  private async cachedList(
    ownerId: number | null,
    dirId: number | null,
    params: { page: number; pageSize: number; orderBy: string; orderDirection: string; typeFilter: number | null },
  ): Promise<{ files: FileRow[]; total: number }> {
    // 键里带纪元号：写操作递增纪元后，任何分页/排序/过滤组合的历史键自动作废。
    const epoch = await this.dirEpochOf(ownerId, dirId);
    const key = `dirlist:${ownerId ?? '-'}:${dirId ?? '-'}:${epoch}:${params.page}:${params.pageSize}:${params.orderBy}:${params.orderDirection}:${params.typeFilter ?? '-'}`;
    const hit = await coloCacheGetJson<{ files: unknown[]; total: number }>(key, 8);
    if (hit) {
      // Date 经 JSON 往返变成字符串，还原成 FileRow 的原形状
      return {
        files: hit.files.map((f) => normalizeFile(f as Record<string, unknown>)),
        total: hit.total,
      };
    }
    const fresh = await this.ctx.files.list({
      parentId: dirId,
      ownerId,
      page: params.page,
      pageSize: params.pageSize,
      orderBy: params.orderBy,
      orderDirection: params.orderDirection,
      typeFilter: params.typeFilter,
    });
    void coloCachePutJson(key, { files: fresh.files, total: fresh.total }, 30);
    return fresh;
  }
  async list(
    uri: URI,
    params: {
      page: number;
      pageSize: number;
      orderBy: string;
      orderDirection: string;
      typeFilter?: number | null;
    },
  ): Promise<ListResponse> {
    // 这里**不能**直接用 requireUser()：匿名访问分享是合法路径（原版靠匿名用户组放行）。
    // my / trash 的登录要求由 resolveMy / resolveTrash 内部保证。
    const viewer = this.ctx.user;
    let t0 = performance.now();
    const dir = await this.resolve(uri);
    stageMark(this.ctx, 'resolve', t0);

    const isTrashRoot = uri.fsType === FileSystemType.Trash && uri.elements.length === 0;
    // 目录不存在时，如果目标是根目录就按空目录处理（首次登录还没建根）
    if (!dir && !(uri.fsType === FileSystemType.My && uri.isRoot) && !isTrashRoot) {
      throw Err.fileNotFound();
    }

    // 符号目录的内容在另一个文件系统里，不允许直接列（原版 navigator.go:241-243）
    if (dir?.is_symbolic) throw Err.symbolicFolder();

    const pageSize = Math.min(
      params.pageSize > 0 ? params.pageSize : 100,
      this.ctx.settings.maxPageSize,
    );

    // 单文件分享：源是文件时，上游 `share_navigator.go:229-244` 的 Children
    // 无论 parent 是什么都返回「[那个文件] + SingleFileView=true」，前端
    // Explorer（Explorer.tsx:78）据此渲染单文件分享页。此前把文件行当目录
    // 列子节点 → 恒为空列表，分享页永远显示「什么都没有找到」。
    if (uri.fsType === FileSystemType.Share && dir?.type === FileType.File) {
      const res = await this.buildFileResponse(dir, {
        shared: true,
        owned: viewer !== undefined && dir.owner_id === viewer.id,
        uri: this.childUri(uri, dir),
      });
      for (const m of await this.ctx.metadata.listByFile(dir.id, true)) {
        res.metadata[m.name] = m.value;
      }
      return {
        files: [res],
        pagination: { page: params.page, page_size: pageSize, total_items: 1 },
        props: {
          capability: this.navigatorCapability(uri).toBase64(),
          max_page_size: this.ctx.settings.maxPageSize,
          order_by_options: ORDER_BY_OPTIONS,
          order_direction_options: ORDER_DIRECTION_OPTIONS,
        },
        mixed_type: true,
        single_file_view: true,
      };
    }

    const ownerId =
      uri.fsType === FileSystemType.My || uri.fsType === FileSystemType.Trash
        ? this.ctx.requireUser().id
        : dir
          ? dir.owner_id
          : null;

    // 高级搜索：URI 带搜索条件时走递归子树查询（上游 navigator.search()）。
    // 回收站整体不支持搜索（上游 trash_navigator 同样没有 search 能力）：
    // 根是「file_children IS NULL」的孤立行，CTE 够不着；回收站里的文件夹行
    // 虽然能被递归，但结果 URI 会拼成 trash 形态的错路 —— 全部拒绝。
    // 单文件分享的目录行也不是目录，同样跳过。找不到目录（my 根未建）也不搜。
    //
    // 资源分类（侧栏 图片/视频/音乐/文档）：URI 只带 `?category=image` 这类
    // 参数，上游 manager.List（operation.go:72-81）会用设置
    // `explorer_category_<name>_query` 的值**整体替换** URI 搜索参数
    // （默认值就是一串 type=file&name=*.png…），再按替换后的参数搜索。
    // 之前我们不认 category，点分类就退化成普通列表，整个分类入口是死的。
    const searchFilters = this.resolveSearchFilters(uri);
    const searchDir =
      searchFilters !== null &&
      uri.fsType !== FileSystemType.Trash &&
      uri.fsType !== FileSystemType.SharedWithMe &&
      dir !== null &&
      dir.type === FileType.Folder
        ? dir
        : null;
    const canSearch = searchDir !== null;

    // 只有「普通目录、非回收站、非分享给我、非搜索、非扁平」这一种形态进缓存
    const isPlainDirList =
      !canSearch &&
      !isTrashRoot &&
      uri.fsType !== FileSystemType.SharedWithMe &&
      dir !== null &&
      dir.type === FileType.Folder;

    // 父路径只依赖 dir（已解析出来），和列目录彼此无关 —— 并行发，省掉
    // 一整次跨区往返。扁平列表（trash / sharedWithMe）不适用，见下面注释。
    const flatList =
      isTrashRoot || uri.fsType === FileSystemType.SharedWithMe;

    t0 = performance.now();
    // metadata 条件要跨库：`metadata` 可能落在独立域库（DATABASE_URL_3），
    // 而 files 在主库 —— 跨库没法 JOIN。配了分域时先在域库上把候选 file_id
    // 查出来，再交给 searchUnder 做 `f.id = ANY(...)` 过滤。
    // 未分域时传 undefined，searchUnder 沿用主库内的 EXISTS，行为完全不变。
    const metaFileIds =
      canSearch && searchFilters!.metas.length > 0 && this.ctx.metadataDomainSeparated
        ? await this.ctx.metadata.fileIdsMatching(searchFilters!.metas)
        : undefined;
    const [listed, parentPath] = canSearch
      ? await Promise.all([
          this.ctx.files.searchUnder({
            rootId: searchDir.id,
            // my / trash 空间绑属主；分享子树靠 rootId 圈范围
            ownerId:
              uri.fsType === FileSystemType.My
                ? this.ctx.requireUser().id
                : null,
            filters: searchFilters!,
            page: params.page,
            pageSize,
            orderBy: params.orderBy,
            orderDirection: params.orderDirection,
            metaFileIds,
          }),
          this.parentPathOf(dir),
        ])
      : await Promise.all([
          // 普通目录列表走 colo 缓存（8s）；回收站 / 分享给我 / 扁平列表的各
          // 自分页语义不同，继续走直查，避免缓存键或失效边界写错。
          isPlainDirList
            ? this.cachedList(ownerId, dir ? dir.id : null, {
                page: params.page,
                pageSize,
                orderBy: whitelist(params.orderBy, ORDER_BY_OPTIONS, 'name'),
                orderDirection: whitelist(params.orderDirection, ORDER_DIRECTION_OPTIONS, 'asc'),
                typeFilter: params.typeFilter ?? null,
              })
            : this.ctx.files.list({
                parentId: dir ? dir.id : null,
                ownerId,
                trash: isTrashRoot,
                sharedWithMe: uri.fsType === FileSystemType.SharedWithMe,
                page: params.page,
                pageSize,
                orderBy: whitelist(params.orderBy, ORDER_BY_OPTIONS, 'name'),
                orderDirection: whitelist(params.orderDirection, ORDER_DIRECTION_OPTIONS, 'asc'),
                typeFilter: params.typeFilter ?? null,
              }),
          flatList ? Promise.resolve(null) : this.parentPathOf(dir),
        ]);
    stageMark(this.ctx, 'list+path', t0);
    const files = listed.files;
    const total = listed.total;

    // 这三个查询都依赖上面的 files，彼此独立 —— 并行发出，省掉一次串行等待
    // （Neon HTTP 驱动每次查询是一次 fetch，串行会线性叠加延迟）。
    // 搜索分支额外要每个结果文件的**真实全路径**：searchUnder 返回子树任意
    // 深度的行，而列表响应的 path / 操作 URI 必须按真实深度拼 —— 以前拿
    // 「搜索目录 + 文件名」拼，深层文件点开/下载/改名全部 404。
    t0 = performance.now();
    const [metadataMap, sharedIds, searchPaths] = await Promise.all([
      this.loadMetadata(files, uri.fsType === FileSystemType.My),
      this.ctx.shares.sharedFileIds(files.map((f) => f.id)),
      canSearch
        ? this.ctx.files.ancestorPaths(files.map((f) => f.id))
        : Promise.resolve(null as Map<number, string> | null),
    ]);
    stageMark(this.ctx, 'meta+share', t0);

    // 逐项构造响应。这里可以并行：buildFileResponse 在传了 precomputedPath
    // 之后不再打数据库（除非开了 extended/folderSummary，列表接口都不开）。
    const fileResponses: FileResponse[] = await Promise.all(
      files.map(async (f) => {
        // 搜索结果的 URI 按真实深度构造：
        //   - my：URI.my(全路径)，干净无 query；
        //   - share：分享根 + 相对段 join（保留 share hashid / 密码），
        //     并**清掉 query** —— 搜索 URI 上的 category 等是过滤条件，
        //     不是路径属性，带下去会污染后续操作。
        let itemUri: URI | undefined;
        let prePath: string | undefined;
        if (searchPaths) {
          const full = searchPaths.get(f.id) ?? '/';
          if (uri.fsType === FileSystemType.My) {
            itemUri = URI.my(full);
          } else {
            const prefix = parentPath === '/' ? '/' : `${parentPath}/`;
            const rel = full.startsWith(prefix) ? full.slice(prefix.length) : full;
            const segs = rel.split('/').filter(Boolean);
            itemUri = (segs.length > 0 ? uri.join(...segs) : uri).withQuery(
              new URLSearchParams(),
            );
          }
        } else {
          itemUri = this.childUri(uri, f);
          prePath = parentPath === null ? undefined : joinPath(parentPath, f.name);
        }
        const meta = metadataMap.get(f.id);
        const res = await this.buildFileResponse(f, {
          shared: sharedIds.has(f.id),
          owned: viewer !== undefined && f.owner_id === viewer.id,
          // 子节点在调用方视角下的 URI —— 分享空间下要带上 share hashid 与密码
          uri: itemUri,
          // 回收站里的 name 是随机串，显示名要回落到 sys:restore_uri 的最后一段
          displayName: isTrashRoot ? this.displayNameOf(f, meta) : undefined,
          // 有公共父路径时直接拼；否则交给 pathOf 逐项算（trash / sharedWithMe）
          precomputedPath: prePath,
        });
        if (meta) {
          for (const m of meta) res.metadata[m.name] = m.value;
        }
        return res;
      }),
    );

    const response: ListResponse = {
      files: fileResponses,
      pagination: {
        page: params.page,
        page_size: pageSize,
        total_items: total,
      },
      props: {
        capability: this.navigatorCapability(uri).toBase64(),
        max_page_size: this.ctx.settings.maxPageSize,
        order_by_options: ORDER_BY_OPTIONS,
        order_direction_options: ORDER_DIRECTION_OPTIONS,
      },
      mixed_type: params.typeFilter === null || params.typeFilter === undefined,
    };

    // parent 必须**始终**有（官方 dbfs.go:206 对根目录也解析 parent）：桌面
    // 客户端把 parent 当作同步根的元信息来源，缺了它整条 ListResponse 的
    // 反序列化就不完整。`dir` 为空只发生在「my 根还没建」的冷启动窗口，
    // 这里补一次 ensureRoot，别让首个同步请求撞上那个窗口。
    const parentDir =
      dir ??
      (uri.fsType === FileSystemType.My && viewer
        ? await this.ctx.files.ensureRoot(viewer.id)
        : null);
    if (parentDir) {
      response.parent = await this.buildFileResponse(parentDir, {
        owned: viewer !== undefined && parentDir.owner_id === viewer.id,
        uri,
      });
    }

    // 上游 getPreferredPolicy（dbfs.go:669-682）：取**目录属主**所在用户组
    // 绑定的存储策略下发给前端上传器。注意不能放进 `if (dir)` 里 ——
    // My 根目录（首次登录还没建根 / 根即当前路径）时 dir 为 null，而上游
    // 根目录的 parent 就是根文件夹、照常解析（dbfs.go:206）。缺失时前端
    // 点「上传」直接抛 No policy selected 且文件选择器不打开。获取失败
    // 仅降级为缺字段，不影响列表本身（上游也只 Warning 不阻断）。
    const policyOwnerId =
      dir?.owner_id ?? (uri.fsType === FileSystemType.My ? viewer?.id : undefined);
    if (policyOwnerId != null) {
      const tPolicy = performance.now();
      try {
        // my / trash 的属主就是当前用户 —— 上下文里已经有完整行了，省一次查询。
        const owner =
          viewer && viewer.id === policyOwnerId
            ? viewer
            : await this.ctx.users.byId(policyOwnerId);
        if (owner) {
          // edge 自建 Pro 功能：组多策略。取属主所在组的全部可用策略，
          // 选中的（属主偏好 upload_policy_id，未选取第一个）作为
          // storage_policy 下发给上传器；全部可选集放 storage_policies
          // 供前端切换器渲染。只有一个策略时与上游行为完全一致。
          const all = await this.ctx.groupPolicies(owner);
          if (all.length > 0) {
            // 用已取到的 all 直接挑，不再调 preferredPolicy() —— 后者会
            // 把 groupPolicies 再查一遍（列表接口每请求都要走这里）。
            const preferred = this.ctx.pickPreferredPolicy(all, owner.settings);
            response.storage_policy = this.buildPolicyInfo(preferred);
            if (all.length > 1) {
              response.storage_policies = all.map((p) => this.buildPolicyInfo(p));
            }
          }
        }
      } catch {
        // 降级：无策略时前端上传器保持 No policy selected 行为
      }
      stageMark(this.ctx, 'policy', tPolicy);
    }

    return response;
  }

  /**
   * 子节点在**调用方视角**下的 URI。各文件系统的规则不一样（对照原版各家 navigator）：
   *   - my / share：父 URI 直接 Join 文件名（`share_navigator.go:148` 把 root 的
   *     user-view 设为请求 URI 的 Root()，子项在其上 Join）；
   *   - trash：`cloudreve://trash/<随机名>`（`trash_navigator.go:112`）；
   *   - shared_with_me：`cloudreve://shared_with_me/<fileHashid>`
   *     （`sharewithme_navigator.go:97`）—— 注意这只是展示用，该路径本身不可访问。
   */
  private childUri(uri: URI, file: FileRow): URI | undefined {
    switch (uri.fsType) {
      case FileSystemType.My:
      case FileSystemType.Share:
        return uri.child(file.name);
      case FileSystemType.Trash:
        return undefined; // buildFileResponse 内部走 URI.trash(file.name)
      case FileSystemType.SharedWithMe:
        return URI.sharedWithMeFile(this.ctx.codec.encodeFileID(file.id));
      default:
        return uri.child(file.name);
    }
  }

  /**
   * 各文件系统暴露的能力位集。**静态对齐上游 `dbfs/navigator.go` 的 init()**：
   *   - my：            全量（含 create/upload/rename/delete/soft_delete…）；
   *   - share：         只读浏览 + 下载 + 缩略图 + 信息；
   *   - trash：         列出 + 删除 + 还原；
   *   - shared_with_me：列出 + 下载 + 进入。
   * 上游不按用户组权限裁剪这份上报（组权限由前端 GroupPermission 位和
   * 服务端操作时校验把关），这里保持一致 —— 自行裁剪会让前端菜单/按钮
   * 与原版行为不一致。
   */
  private navigatorCapability(uri: URI): BooleanSet {
    const NC = NavigatorCapability;
    switch (uri.fsType) {
      case FileSystemType.My:
        return BooleanSet.fromFlags(
          NC.CreateFile,
          NC.RenameFile,
          NC.UploadFile,
          NC.DownloadFile,
          NC.UpdateMetadata,
          NC.ListChildren,
          NC.GenerateThumb,
          NC.DeleteFile,
          NC.LockFile,
          NC.SoftDelete,
          NC.Share,
          NC.Info,
          NC.VersionControl,
          NC.EnterFolder,
          NC.ModifyProps,
        );
      case FileSystemType.Share: {
        const flags: number[] = [
          NC.DownloadFile,
          NC.ListChildren,
          NC.GenerateThumb,
          NC.LockFile,
          NC.Info,
          NC.VersionControl,
          NC.EnterFolder,
          NC.ModifyProps,
        ];
        // 可写分享：前端**完全**靠 capability 位决定按钮显隐（右键菜单的
        // `canUpdate` 查的就是 upload_file，新建目录查 create_file），所以这里
        // 补上写位，分享页自己就会冒出「上传 / 新建文件夹 / 重命名 / 删除」，
        // 一行前端代码都不用改。
        //
        // `activeShare` 由 resolveShare 填 —— 列目录、buildFileResponse 之前都
        // 解析过父目录，不额外打库。真没解析到（单文件分享直取 file/info）就
        // 退化成只读，前端少几个按钮而已，写接口那边仍会再闸一次。
        if (this.activeShare?.writable) {
          flags.push(NC.CreateFile, NC.RenameFile, NC.UploadFile, NC.DeleteFile, NC.SoftDelete);
        }
        return BooleanSet.fromFlags(...flags);
      }
      case FileSystemType.Trash:
        return BooleanSet.fromFlags(
          NC.ListChildren,
          NC.DeleteFile,
          NC.LockFile,
          NC.Restore,
          NC.Info,
        );
      case FileSystemType.SharedWithMe:
        return BooleanSet.fromFlags(NC.ListChildren, NC.DownloadFile, NC.EnterFolder);
      default:
        return new BooleanSet();
    }
  }

  // -------------------------------------------------------------------------
  // 创建
  // -------------------------------------------------------------------------

  async create(
    uri: URI,
    type: 'file' | 'folder',
    options: {
      metadata?: Record<string, string>;
      errOnConflict?: boolean;
      /** 显式指定上传策略（属主在组策略集内自选）。不传则继承父目录绑定的策略，再回落组默认。 */
      policyId?: number;
    } = {},
  ): Promise<FileResponse> {
    // 可写分享：访客建目录时以分享属主身份落盘（与 rename/delete 同一套闸门）。
    // 先 resolve 父目录，它会走 resolveShare 填好 activeShare；单文件分享的
    // URI 没有子路径，父目录解析失败会自然拒绝。
    // 策略校验/默认策略都按 ctx.user 的组来取，所以可写分享必须先切到属主
    // 身份；否则访客自己的组策略里没有属主的策略，会误报 40035，或者更糟
    // ——用访客的落点建了一个属主名下的文件。
    let actor = this.ctx;
    // share 分支的 exist / parent 必须走**分享导航器**（this.resolve，按分享 root
    // 相对路径解析）。原来用 `this.ctx.files.resolvePath(ownerId, uri.elements)`
    // ——那从属主网盘**根**开始下钻，两套锚点完全不同：访客在分享 `/Public` 里
    // 建 `Documents/evil` 会落到属主真实的 `/Documents/evil`（出分享子树），
    // 撞名时还把属主现有行当结果回给访客（泄露属主目录树）。
    let shareMode = false;
    let shareParent: FileRow | null = null;
    if (uri.fsType === FileSystemType.Share) {
      shareMode = true;
      shareParent = await this.resolve(uri.parent());
      const ownerId = this.assertShareWritable(uri)!; // share 下不会返回 null
      if (ownerId !== this.ctx.user?.id) {
        const owner = await this.ctx.users.byIdWithGroup(ownerId);
        if (!owner) throw new AppError(CodeNoPermissionErr, 'Share owner is unavailable');
        actor = new AppContextClass(
          this.ctx.env,
          this.ctx.settings,
          this.ctx.codec,
          this.ctx.jwt,
          owner,
        );
      }
    } else if (uri.fsType !== FileSystemType.My) {
      throw new AppError(CodePolicyNotAllowed, 'Creation is not supported in this file system');
    }
    const ownerId = actor.requireUser().id;

    const name = uri.elements.at(-1);
    if (!name) throw new AppError(CodeRootProtected, 'Cannot create at root');

    const nameError = validateName(name);
    if (nameError) throw new AppError(CodeIllegalObjectName, nameError);

    // `sys:` 是内部保留前缀（restore_uri / expected_collect_time / upload_session_id）。
    // PATCH /file/metadata 一直禁写它，create 这条入口原来只查键长 —— 用户可在
    // 自己行上种内部键。唯一合法的客户端写入是 `sys:shared_redirect`（「保存到
    // 我的网盘」用 create 建符号目录，见下方 isSymbolic）。在建行之前校验，
    // 避免抛错时留下半成品文件行。
    if (options.metadata) {
      const hasRedirect = Object.prototype.hasOwnProperty.call(options.metadata, MetadataSharedRedirect);
      for (const k of Object.keys(options.metadata)) {
        if (!k.startsWith('sys:')) continue;
        // 官方前端的「创建分享快捷方式」同时写入 sys:shared_redirect 与
        // sys:shared_owner（owner hashid，用于图标/跳转）；两者成对出现才放行。
        if (k === MetadataSharedRedirect) continue;
        if (k === MetadataSharedOwner && hasRedirect) continue;
        throw Err.param('Reserved metadata keys cannot be modified');
      }
    }

    const existing = shareMode
      ? await this.resolve(uri)
      : await this.ctx.files.resolvePath(ownerId, uri.elements);
    // 回收站里的同名旧节点（已脱离树）不算「已存在」—— 删了再建同名是合法操作，
    // 拿回收站行当结果会把后续写操作全部带到废节点上（外键 500 的根源之一）。
    if (existing && !this.isInTrash(existing)) {
      if (options.errOnConflict) throw Err.objectExist();
      return this.buildFileResponse(existing, { owned: true });
    }

    const parent = shareMode
      ? shareParent
      : await this.ctx.files.resolvePath(ownerId, uri.parent().elements);
    if (!parent) throw new AppError(40016, 'Parent folder does not exist');
    if (parent.type !== FileType.Folder) {
      throw new AppError(40016, 'Parent is not a folder');
    }

    // 策略选择优先级：① 用户显式指定（必须属组策略集）② 父目录绑定的策略（Pro 目录级策略）
    // ③ 组默认/用户偏好。前两者都需通过组策略集校验，越界回落到默认链。
    let policy: StoragePolicyRow;
    if (options.policyId != null) {
      policy = await actor.assertPolicyAllowed(options.policyId);
    } else if (parent.storage_policy_files != null) {
      try {
        policy = await actor.assertPolicyAllowed(parent.storage_policy_files);
      } catch {
        policy = await actor.resolvePolicy(null);
      }
    } else {
      policy = await actor.resolvePolicy(null);
    }

    // 文件名约束（扩展名黑白名单 / 名称正则）必须在建行**之前**过：
    // WebDAV PUT 是「fs.create 建空行 → overwriteContent 再校验」，晚一步校验
    // 会留下 0 字节的空文件行，还把 40050 变成 500。
    if (type === 'file') assertPolicyNameAllowed(policy, name);

    // 「保存到我的网盘」的落点：前端用 `POST /file/create` 建一个目录，并在 metadata 里
    // 带 `sys:shared_redirect` 指向分享 URI；服务端据此把它标成**符号目录**
    // （原版 `manager.Create` 的 operation.go:116-135 → `dbfs.WithSymbolicLink()`）。
    // 符号目录本身不可遍历，前端读 metadata 里的那个键自己跳转到分享。
    const isSymbolic = Boolean(
      options.metadata && Object.prototype.hasOwnProperty.call(options.metadata, MetadataSharedRedirect),
    );

    const file = await actor.files.create({
      type: type === 'folder' ? FileType.Folder : FileType.File,
      name,
      ownerId: ownerId,
      parentId: parent.id,
      size: 0,
      policyId: policy.id,
      isSymbolic,
    });

    if (options.metadata) {
      for (const [k, v] of Object.entries(options.metadata)) {
        // 元数据键有长度上限（原版 MaxMetadataLen = 65535）
        if (k.length > 1024) continue;
        await this.ctx.metadata.upsert(file.id, k, v, false);
      }
    }

    notifyFsEvent(this.ctx, file, 'create', '', file.name);
    logAudit(this.ctx, 'file_create', ownerId, {
      name: file.name,
      kind: file.type === FileType.Folder ? 'folder' : 'file',
    });
    // 新建后立刻让父目录列表失效 —— 用户上传完马上刷新必须看得见
    this.invalidateDirList(ownerId, parent.id);
    return this.buildFileResponse(file, { owned: true });
  }

  /**
   * 沿路径逐段确保目录存在（上游 `dbfs.Create` 的链式建目录语义：
   * 上传会话创建时若父目录缺失会自动补齐，前端文件夹上传依赖此行为）。
   * 返回最深的目录行；`elements` 为空时返回根目录。
   * 路径上某个分段的同名项是文件而非目录 → 抛 40016。
   */
  async ensureFolderChain(ownerId: number, elements: string[]): Promise<FileRow> {
    let current = await this.ctx.files.ensureRoot(ownerId);
    for (const name of elements) {
      const nameError = validateName(name);
      if (nameError) throw new AppError(CodeIllegalObjectName, nameError);

      const next = await this.ctx.files.childByName(current.id, name);
      if (next) {
        if (next.type !== FileType.Folder || next.file_children === null) {
          throw new AppError(40016, 'Path segment is not a folder');
        }
        current = next;
        continue;
      }

      // 缺失的目录：策略继承父目录绑定，回落组默认链
      let policy: StoragePolicyRow;
      if (current.storage_policy_files != null) {
        try {
          policy = await this.ctx.assertPolicyAllowed(current.storage_policy_files);
        } catch {
          policy = await this.ctx.resolvePolicy(null);
        }
      } else {
        policy = await this.ctx.resolvePolicy(null);
      }

      // 并发安全：文件夹上传时多个上传会话并行补齐同一批父目录，用
      // ON CONFLICT DO NOTHING 让第一个插入成功、其余落到已存在的行，
      // 避免 (file_children, name) 唯一约束冲突（否则整个文件夹上传失败）。
      current = await this.ctx.files.createFolderIfAbsent({
        parentId: current.id,
        ownerId,
        name,
        policyId: policy.id,
      });
    }
    return current;
  }

  // -------------------------------------------------------------------------
  // 重命名
  // -------------------------------------------------------------------------

  async rename(uri: URI, newName: string, expectedId?: number | null): Promise<FileResponse> {
    // ⚠️ 顺序：先 mustResolve（它会走 resolveShare 把 activeShare 填好），
    // 再 assertShareWritable。反过来永远读到 null → 可写分享恒 403。
    const file = await this.mustResolve(uri);
    const shareOwnerId = this.assertShareWritable(uri);
    const userId = shareOwnerId ?? this.ctx.requireUser().id;
    // 上游 issue #3565：客户端超时重试时，旧请求可能打到「后来占用同一路径的
    // 新文件」上。调用方若带了发起时的文件 id，就必须一致才动手。
    if (expectedId != null && expectedId !== file.id) {
      throw Err.param('Source file changed since the request was made');
    }
    if (this.isRootFolder(file)) throw new AppError(CodeRootProtected, 'Cannot rename root folder');
    this.assertOwner(file, userId);

    const nameError = validateName(newName);
    if (nameError) throw new AppError(CodeIllegalObjectName, nameError);

    // 改名同样受策略约束：先传成 `a.txt` 再改名成 `a.exe` 能直接绕开扩展名
    // 黑名单 / 名称正则（上传路径的校验管不到这里）。策略行查不到（已删除的
    // 策略、历史脏数据）时不拦，避免把改名整体锁死。
    if (file.type === FileType.File) {
      const policy =
        file.storage_policy_files != null
          ? await this.ctx.policies.byId(file.storage_policy_files)
          : null;
      assertPolicyNameAllowed(policy, newName);
    }

    // 目标目录下不能已有同名节点
    const sibling = await this.ctx.files.childByName(file.file_children, newName);
    if (sibling && sibling.id !== file.id) throw Err.objectExist();

    await this.ctx.files.rename(file.id, newName);
    const updated = await this.ctx.files.byId(file.id);

    // 同步全文索引里的文件名（失败不影响改名本身）
    if (updated && updated.primary_entity) {
      await new SearchService(this.ctx).rename(
        updated.id,
        updated.primary_entity,
        updated.name,
      );
    }
    notifyFsEvent(this.ctx, updated ?? file, 'rename', file.name, updated?.name ?? newName);
    logAudit(this.ctx, 'file_rename', userId, { from: file.name, to: updated?.name ?? newName });
    // 改名/移动位置都会改变父目录列表内容
    this.invalidateDirList(userId, file.file_children);
    return this.buildFileResponse(updated!, { owned: true });
  }

  // -------------------------------------------------------------------------
  // 移动 / 复制
  // -------------------------------------------------------------------------

  /**
   * 移动 / 复制到目标目录。
   *
   * `destName` 用于「复制/移动的同时改名」（WebDAV 的 COPY/MOVE 会这样用：
   * Destination 最后一段与源名不同）。不传则沿用源文件名。
   */
  async moveOrCopy(
    uris: URI[],
    dstUri: URI,
    copy: boolean,
    destName?: string,
    expectedIds?: Array<number | null>,
  ): Promise<void> {
    const user = this.ctx.requireUser();

    // 可写分享的 MOVE：只允许「同一分享内」，且必须开了 writable。
    // 不做 share→my / my→share / share→别的分享，避免所属关系与配额混乱。
    let shareOwnerId: number | null = null;
    if (dstUri.fsType === FileSystemType.Share) {
      await this.mustResolve(dstUri); // 填 activeShare
      shareOwnerId = this.assertShareWritable(dstUri);
      if (shareOwnerId === null) {
        throw new AppError(CodeNoPermissionErr, 'This share is read-only');
      }
      for (const uri of uris) {
        if (uri.fsType !== FileSystemType.Share || uri.id !== dstUri.id) {
          throw new AppError(CodeGroupNotAllowed, 'Cross-share move is not allowed');
        }
      }
    }

    // 原版的约束（dbfs.canMoveOrCopyTo）：
    //   copy=true  仅允许 my → my
    //   copy=false 允许 my → my / my → trash / trash → my / share → share
    const dstFs = dstUri.fsType;
    if (copy) {
      if (dstFs !== FileSystemType.My) {
        throw new AppError(CodeGroupNotAllowed, 'Copy is only allowed within personal file system');
      }
    } else if (shareOwnerId === null) {
      const allowed =
        (dstFs === FileSystemType.My || dstFs === FileSystemType.Trash);
      if (!allowed) {
        throw new AppError(CodeGroupNotAllowed, 'Move is not allowed to this location');
      }
    }

    const dstFolder = dstFs === FileSystemType.Trash ? null : await this.mustResolve(dstUri);
    if (dstFolder && dstFolder.type !== FileType.Folder) {
      throw new AppError(CodeObjectExist, 'Destination is not a folder');
    }

    for (let i = 0; i < uris.length; i += 1) {
      const uri = uris[i]!;
      const src = await this.mustResolve(uri);
      // 上游 issue #3565：超时重试时按路径重解析可能命中后来创建的同名文件。
      // 调用方带了发起时的 id 就必须一致，否则整批拒绝（部分执行更糟）。
      const expected = expectedIds?.[i];
      if (expected != null && expected !== src.id) {
        throw Err.param('Source file changed since the request was made');
      }
      if (this.isRootFolder(src)) throw new AppError(CodeRootProtected, 'Cannot move root folder');
      this.assertOwner(src, shareOwnerId ?? user.id);

      // 回收站 → 我的网盘（S5）：回收站里的 `files.name` 是随机 UUID，真实名字
      // 存在 `sys:restore_uri` 元数据里。原来这条移动路径直接拿 UUID 当文件名
      // 把文件放到目标目录，还残留 sys 元数据 —— 必须还原原名并清掉标记。
      const fromTrash = this.isInTrash(src);
      let restoredFromTrash = false;
      let finalName = destName ?? src.name;
      if (!copy && fromTrash && dstFs !== FileSystemType.Trash && destName === undefined) {
        const marks = await this.ctx.metadata.listByFile(src.id, false).catch(() => []);
        const mark = marks.find((m) => m.name === MetadataRestoreUri);
        const original = mark ? URI.tryParse(mark.value) : null;
        if (original?.name) finalName = original.name;
        restoredFromTrash = true;
      }
      const nameError = validateName(finalName);
      if (nameError) throw new AppError(CodeIllegalObjectName, nameError);

      // COPY / MOVE 带改名（WebDAV 的 Destination 换了名字）是第三条改名入口：
      // 只校验语法不管策略的话，`a.txt` 复制/移动成 `a.exe` 同样绕开黑名单。
      // 用文件当前所在策略判定（与 rename 一致）；整盘搬家不改名时不动，
      // 免得把「把已有文件挪个目录」变成策略错误。
      if (finalName !== src.name && src.type === FileType.File) {
        const srcPolicy =
          src.storage_policy_files != null
            ? await this.ctx.policies.byId(src.storage_policy_files)
            : null;
        assertPolicyNameAllowed(srcPolicy, finalName);
      }

      if (copy) {
        // 防止把目录复制到自己内部（与 move 分支一致），否则 copyRecursive 会无限
        // 递归复制子树直到打爆配额 / 内存。
        if (dstFolder && (await this.isDescendant(dstFolder.id, src.id))) {
          throw new AppError(CodeGroupNotAllowed, 'Cannot copy a folder into itself');
        }
        // files 表有 (file_children, name) 唯一索引，不预检同名会把原始
        // DB 冲突裸抛成 500（move 分支同样道理，见下方 conflict 检查）
        const conflict = await this.ctx.files.childByName(dstFolder!.id, finalName);
        if (conflict) throw Err.objectExist();
        await this.copyRecursive(src, dstFolder!.id, user.id, finalName);
        logAudit(this.ctx, 'copy_from', user.id, { name: src.name });
        logAudit(this.ctx, 'copy_to', user.id, { name: finalName, dst: dstFolder!.name });
      } else if (dstFs === FileSystemType.Trash) {
        await this.softDeleteFile(src);
        logAudit(this.ctx, 'move_to_trash', user.id, { name: src.name });
      } else {
        // 防止把目录移动到自己内部
        if (dstFolder && (await this.isDescendant(dstFolder.id, src.id))) {
          throw new AppError(CodeGroupNotAllowed, 'Cannot move a folder into itself');
        }
        const conflict = await this.ctx.files.childByName(dstFolder!.id, finalName);
        if (conflict) throw Err.objectExist();
        await this.ctx.files.updateParent(src.id, dstFolder!.id);
        // 改名要单独走一次（`updateParent` 只换父目录）；跨目录 MOVE 同时改名
        // 在 WebDAV 里很常见（Destination 最后一段不同）。
        if (finalName !== src.name) await this.ctx.files.rename(src.id, finalName);
        if (restoredFromTrash) {
          // 清掉回收站标记（否则残留的 expected_collect_time 会让定时任务把
          // 已移回网盘的文件当过期垃圾二次销毁）并重建全文索引。
          await this.ctx.metadata.remove(src.id, MetadataRestoreUri).catch(() => undefined);
          await this.ctx.metadata.remove(src.id, MetadataExpectedCollectTime).catch(() => undefined);
          const restored = await this.ctx.files.byId(src.id);
          if (restored) {
            await new SearchService(this.ctx).indexFile(restored).catch(() => undefined);
          }
        }
        logAudit(this.ctx, 'move_to', user.id, { name: finalName, dst: dstFolder!.name });
        // 目标目录列表要立刻反映这次移动/复制
        this.invalidateDirList(user.id, dstFolder?.id ?? null);
      }
    }
  }

  /** 目标是否是源的后代。 */
  private async isDescendant(candidateId: number, ancestorId: number): Promise<boolean> {
    let current: FileRow | null = await this.ctx.files.byId(candidateId);
    let guard = 0;
    while (current && current.file_children !== null && guard++ < 256) {
      if (current.file_children === ancestorId) return true;
      current = await this.ctx.files.byId(current.file_children);
    }
    return false;
  }

  /**
   * 递归复制。文件共享实体（引用计数 +1），目录递归下去。
   * 这与原版的行为一致：复制不产生新的物理对象，只增加实体引用。
   */
  /**
   * 分页遍历目录下的**全部**子项。
   *
   * 原来复制/转移都是 `list({ pageSize: 10000 })` 一次取完 —— 超过一万个子项
   * 的部分被静默丢掉，用户以为复制完了，实际少了一半。
   *
   * 单次边缘请求注定跑不完超大目录，所以设了总量上限并显式报错：
   * 报错让用户分批操作，比默默漏文件强。
   */
  private async eachChild(
    parentId: number,
    fn: (child: FileRow) => Promise<void>,
    max = 5000,
  ): Promise<void> {
    const PAGE = 500;
    let page = 0;
    let seen = 0;
    for (;;) {
      const children = await this.ctx.files.list({
        parentId,
        ownerId: null,
        page,
        pageSize: PAGE,
        orderBy: 'name',
        orderDirection: 'asc',
      });
      for (const child of children.files) {
        seen += 1;
        if (seen > max) {
          throw new AppError(
            CodeTooManyUris,
            `目录子项超过 ${max} 个，单次操作无法完成，请分批处理`,
          );
        }
        await fn(child);
      }
      if (children.files.length < PAGE) break;
      page += 1;
    }
  }

  private async copyRecursive(
    src: FileRow,
    dstParentId: number,
    ownerId: number,
    destName?: string,
  ): Promise<FileRow> {
    const policy = await this.ctx.resolvePolicy(src.storage_policy_files);
    const created = await this.ctx.files.create({
      type: src.type,
      name: destName ?? src.name,
      ownerId,
      parentId: dstParentId,
      size: src.size,
      policyId: policy.id,
      primaryEntity: null,
      props: src.props ?? {},
      // 复制复用同一批实体（enc_meta 跟着实体走），加密标志也要一起继承，
      // 否则副本会被当成未加密文件，下载时可能直接给存储直链（拿到密文）。
      encrypted: src.encrypted,
    });

    if (src.type === FileType.File && src.primary_entity) {
      const entities = await this.ctx.entities.listByFile(src.id);
      for (const e of entities) {
        await this.ctx.entities.retain([e.id]);
        await this.ctx.entities.linkFile(created.id, e.id);
      }
      await this.ctx.files.updatePrimaryEntity(created.id, src.primary_entity);
      // 复制复用同一实体，但全文索引是按 file_id 存的 —— 不补一条的话副本
      // 永远搜不到（上游 fulltextindex.go:498-507 的 IndexToCopy）。
      await new SearchService(this.ctx).copy({
        srcFileId: src.id,
        dstFileId: created.id,
        dstOwnerId: ownerId,
        dstEntityId: src.primary_entity,
      });
    }

    if (src.type === FileType.Folder) {
      // 分页遍历：一次 pageSize:10000 会把超出部分静默漏掉
      await this.eachChild(src.id, async (child) => {
        await this.copyRecursive(child, created.id, ownerId);
      });
    }

    return created;
  }

  // -------------------------------------------------------------------------
  // 策略间转移文件（Pro：在不同存储策略之间搬动物理对象）
  // -------------------------------------------------------------------------

  /**
   * 把文件/目录的物理对象从当前策略搬到目标策略（Pro 功能）。
   *
   * 与 `updateStoragePolicy`（只改 DB 列、不搬 blob）不同，这里是**真实转移**：
   * 从旧后端 `get` 对象 → `generateSavePath` 生成新键 → 往新后端 `put` → 更新实体
   * `source` + 策略归属、文件 `storage_policy_files` → 删除旧对象。文件夹递归处理其子项。
   *
   * 目标策略必须属于当前用户组的策略集（`assertPolicyAllowed`），越界抛 40035。
   */
  async transferPolicy(uris: URI[], policyId: number): Promise<void> {
    const user = this.ctx.requireUser();
    // Pro 组级设置 migrate_policy：是否允许该组用户创建存储策略转移任务。
    // 未设置时按允许处理，保持既有行为；管理员在用户组里显式关掉即生效。
    if (!this.ctx.groupSettingBool('migrate_policy', true)) {
      throw new AppError(CodeGroupNotAllowed, 'Storage policy migration is not allowed for your group');
    }
    const newPolicy = await this.ctx.assertPolicyAllowed(policyId);

    for (const uri of uris) {
      const file = await this.mustResolve(uri);
      if (this.isRootFolder(file)) throw new AppError(CodeRootProtected, 'Cannot transfer root folder');
      this.assertOwner(file, user.id);
      await this.transferOne(file, newPolicy, user.id);
    }
  }

  /**
   * Pro：绑定文件/目录的存储策略（只改 `storage_policy_files` 归属，不搬动已有对象）。
   * 目录绑定后即成为其「默认策略」，新建子项会继承（见 `create`）。
   */
  async bindPolicy(uris: URI[], policyId: number): Promise<number> {
    const user = this.ctx.requireUser();
    const policy = await this.ctx.assertPolicyAllowed(policyId);
    let n = 0;
    for (const uri of uris) {
      const file = await this.mustResolve(uri);
      if (this.isRootFolder(file)) throw new AppError(CodeRootProtected, 'Cannot bind policy to root folder');
      this.assertOwner(file, user.id);
      await this.ctx.files.updateStoragePolicy(file.id, policy.id);
      n++;
    }
    return n;
  }

  private async transferOne(file: FileRow, newPolicy: StoragePolicyRow, uid: number): Promise<void> {
    if (file.type === FileType.Folder) {
      // 分页遍历：一次 pageSize:10000 会把超出部分静默漏掉
      await this.eachChild(file.id, (child) => this.transferOne(child, newPolicy, uid));
      // 目录本身只改「默认策略绑定」，不持有物理对象
      await this.ctx.files.updateStoragePolicy(file.id, newPolicy.id);
      return;
    }

    const entityId = file.primary_entity;
    if (!entityId) {
      // 没有内容实体（异常态）只改策略归属
      await this.ctx.files.updateStoragePolicy(file.id, newPolicy.id);
      return;
    }

    const entity = await this.ctx.entities.byId(entityId);
    if (!entity) {
      await this.ctx.files.updateStoragePolicy(file.id, newPolicy.id);
      return;
    }

    const oldPolicy = await this.ctx.policies.byId(file.storage_policy_files ?? newPolicy.id);
    if (!oldPolicy || oldPolicy.id === newPolicy.id) {
      // 源策略未知或与目标相同：只改归属，不搬对象
      await this.ctx.files.updateStoragePolicy(file.id, newPolicy.id);
      return;
    }

    const oldDriver = this.ctx.driverFor(oldPolicy);
    const newDriver = this.ctx.driverFor(newPolicy);

    // ⚠️ 实体可能被**多个文件共享**（复制/转存只加 file_entities 引用，不复制
    // 物理对象）。原地搬移会出事：updateSource 改的是共享实体的 source，而
    // storage_policy_files 只改了当前这一个文件；随后 oldDriver.delete 又把旧
    // 对象删了 —— 于是其它引用者的「策略列」仍指向旧策略、对象却已在新区且旧
    // 位置被删，它们下载时必然 404。
    //
    // 所以共享实体必须**脱钩成独立实体**：复制一行实体归当前文件独占，再搬。
    const sharedWithOthers = Number(entity.reference_count) > 1;
    let workingEntity = entity;
    if (sharedWithOthers && file.primary_entity === entity.id) {
      const split = await this.ctx.entities.create({
        type: entity.type,
        // 新实体先指向旧对象；搬移成功后 updateSource 会改成新键。
        source: entity.source,
        size: Number(entity.size),
        policyId: entity.storage_policy_entities,
        createdBy: uid,
        encMeta: entity.enc_meta ?? null,
      });
      // 当前文件改成独占新实体，并从共享实体上摘掉引用。
      await this.ctx.entities.unlinkFile(file.id, entity.id);
      await this.ctx.entities.linkFile(file.id, split.id);
      await this.ctx.files.updatePrimaryEntity(file.id, split.id);
      // 引用数 1 → 0 才有资格删旧对象；这里不动它，交给 release 流程。
      await this.ctx.entities.release([entity.id]);
      workingEntity = split;
    }

    const content = await oldDriver.get(workingEntity.source, null);
    if (!content) {
      // 旧对象读不到（已丢失/驱动不支持）：仍把归属切到新策略，避免卡死
      await this.ctx.entities.updateSource(workingEntity.id, workingEntity.source, newPolicy.id);
      await this.ctx.files.updateStoragePolicy(file.id, newPolicy.id);
      return;
    }

    const savePath = generateSavePath(newPolicy, {
      uid,
      originName: file.name,
      originPath: '',
    });

    const mime = extToMime(file.name);

    // 策略转移必须尊重目标的加密设置（上游 issue #3518）。
    // 原来只是把对象流原样复制过去、enc_meta 不动，于是「开加密的策略里
    // 躺着明文」或「不开加密的策略里躺着解不开的密文」。客户端加密用的
    // AES-CTR 是流加密、密文与明文等长，所以可以在传输过程中直接转流，
    // size 不变。
    const sourceEncrypted = Boolean(workingEntity.enc_meta);
    const targetRelay =
      newPolicy.settings?.relay === true ||
      newPolicy.type === PolicyType.Upyun ||
      (newPolicy.type === PolicyType.S3 && !newPolicy.access_key);
    const targetEncrypted = !targetRelay && newPolicy.settings?.encryption === true;

    let body = content.body as ReadableStream<Uint8Array>;
    let nextEncMeta: string | null | undefined; // undefined = 不变
    let nextEncrypted = sourceEncrypted;
    // 落盘的字节数 —— 与实体的 size 不是一回事，必须分开算。
    //
    // 语义对照（容易搞混，这里是唯一权威）：
    //   - `entity.size`        **明文**大小。下载端据此算 Range 与 Content-Length。
    //   - `content.size`       存储对象的**实际字节数**（AEAD 密文比明文大）。
    //
    // 三个分支各自的落盘长度：
    //   密文 → 明文：解密后的流是明文，长度 == entity.size
    //   明文 → 密文：加密后每 64KiB 多 20 字节，长度 == aeadCipherLength(entity.size)
    //   同态搬运  ：流没变，长度 == content.size
    //
    // 只把 content.size 一路传下去会出现：S3 的 content-length 与流不符、
    // OneDrive/又拍云的长度校验抛 "upload incomplete"、Range 按错长度算帧偏移。
    let storedSize = content.size;

    if (sourceEncrypted && !targetEncrypted) {
      // 密文 → 明文策略：边搬边解密，清掉 enc_meta，否则下载端会拿不存在的
      // 元数据当密文解（或干脆没密钥）。
      const meta = JSON.parse(workingEntity.enc_meta!) as EncryptMetadata;
      if (!meta || typeof meta !== 'object') {
        throw new AppError(CodeEncryptError, 'Corrupted encryption metadata');
      }
      const keys = await deriveFileMasterKeys(this.ctx.env, this.ctx.settings.secretKey);
      const resolved = await resolveFileKey(meta, 'decrypt', keys);
      body = resolved.kind === 'aead'
        ? decryptAeadStream(body, resolved.key, resolved.meta)
        : decryptStream(body, resolved.key, resolved.iv);
      // 解密后落盘的是明文：长度按实体记录的明文大小算，不是 content.size
      // （后者是密文对象的字节数，AEAD 下更大）。
      storedSize = Number(workingEntity.size);
      nextEncMeta = null;
      nextEncrypted = false;
    } else if (!sourceEncrypted && targetEncrypted) {
      // 明文 → 加密策略：生成每文件新密钥，边搬边加密，落信封化的元数据
      const entityId = String(file.id ?? 'transfer');
      const meta = newEncryptMetadata(entityId, this.ctx.settings.getBool('encryption_aead_v2', true));
      const master = await deriveFileMasterKey(this.ctx.env, this.ctx.settings.secretKey);
      const resolved = await resolveFileKey(meta, 'encrypt', master);
      if (resolved.kind === 'aead') {
        body = encryptAeadStream(body, resolved.key, resolved.meta);
        // AEAD 每帧多 20 字节，密度对象比明文长 —— 必须按公式声明实际长度。
        storedSize = aeadCipherLength(Number(workingEntity.size));
      } else {
        body = encryptStream(body, resolved.key, resolved.iv);
        // CTR 是流加密，密文与明文等长。
      }
      nextEncMeta = JSON.stringify(await wrapEncryptMetadata(meta, master));
      nextEncrypted = true;
    }
    // 两边都加密：密文原样搬，enc_meta 里的文件密钥继续有效，不必重新加密

    await newDriver.put(
      // size 传存储对象的字节数（加密后可能与明文不同），驱动据此声明
      // Content-Length / 校验完整性；实体 size 仍是明文大小，另存。
      { savePath, fileName: file.name, size: storedSize, mimeType: mime, overwrite: false },
      body,
      storedSize,
    );

    // 先在新后端落盘成功，再切实体指针与文件归属，最后删旧的
    await this.ctx.entities.updateSource(workingEntity.id, savePath, newPolicy.id, nextEncMeta);
    await this.ctx.files.updateStoragePolicy(file.id, newPolicy.id);
    if (nextEncrypted !== sourceEncrypted) {
      await this.ctx.files.setEncrypted(file.id, nextEncrypted);
    }
    await oldDriver.delete([workingEntity.source]).catch(() => {});

    logAudit(this.ctx, 'file_transfer', uid, {
      name: file.name,
      from: oldPolicy.id,
      to: newPolicy.id,
    });
    notifyFsEvent(this.ctx, file, 'modify', file.name, file.name);
  }

  // -------------------------------------------------------------------------
  // 删除 / 恢复 / 清空
  // -------------------------------------------------------------------------

  async delete(uris: URI[], options: { unlinkOnly?: boolean; skipSoftDelete?: boolean } = {}): Promise<void> {
    // 分享删除走属主身份，且**只允许进回收站**：彻底删除是不可逆的破坏性操作，
    // 不能通过一条分享链接触发（属主自己删的才走 purge 分支）。
    const anyShare = uris.some((u) => u.fsType === FileSystemType.Share);

    // 永久删除（跳过回收站）与 unlink 同样需要 AdvanceDelete：原实现只闸了
    // unlinkOnly，`skip_soft_delete:true` 直接走 purge(file)（销毁实体引用 +
    // 删物理对象 + 退配额，不可逆），且 `anyShare` 会把整批请求的闸门一起
    // 带过。这里统一闸门、不再按批次豁免。
    if (options.unlinkOnly || options.skipSoftDelete) {
      this.ctx.requireGroupPermission(GroupPermission.AdvanceDelete, 'Advanced delete is not allowed');
    }
    void anyShare;

    const errors: string[] = [];

    for (const uri of uris) {
      try {
        // 同 rename：先解析（填 activeShare）再判可写
        const file = await this.mustResolve(uri);
        const shareOwnerId = this.assertShareWritable(uri);
        const userId = shareOwnerId ?? this.ctx.requireUser().id;
        if (this.isRootFolder(file)) throw new AppError(CodeRootProtected, 'Cannot delete root folder');
        this.assertOwner(file, userId);
        // 删除会改变父目录列表：逐个失效（同一批里同目录的重复调用是廉价的本地 Cache API 操作）
        this.invalidateDirList(userId, file.file_children);

        if (shareOwnerId != null) {
          // 分享入口：已进回收站的、或显式要求彻底删除的，一律拒绝
          if (this.isInTrash(file) || options.skipSoftDelete || options.unlinkOnly) {
            throw new AppError(CodeNoPermissionErr, 'Permanent deletion is not allowed via share link');
          }
          await this.softDeleteFile(file);
          logAudit(this.ctx, 'move_to_trash', userId, { name: file.name, via_share: true });
          notifyFsEvent(this.ctx, file, 'delete', file.name, '');
          continue;
        }

        if (this.isInTrash(file)) {
          // 已在回收站中的再删一次 = 彻底删除
          await this.purge(file);
          logAudit(this.ctx, 'delete_file', userId, { name: file.name, purge: true });
          continue;
        }

        if (options.skipSoftDelete) {
          await this.purge(file);
          logAudit(this.ctx, 'delete_file', userId, { name: file.name, purge: true });
        } else {
          await this.softDeleteFile(file);
          logAudit(this.ctx, 'move_to_trash', userId, { name: file.name });
        }
        notifyFsEvent(this.ctx, file, 'delete', file.name, '');
      } catch (e) {
        // 记「URI + 真实原因」而不是只记 URI。原来只 push uri.toString()，
        // 批量删除部分失败时用户看到的是「One or more operation(s) failed:
        // cloudreve://my/a.txt」—— 完全没说为什么失败；而真正的错误（权限
        // 不足 / 文件不存在 / 策略不允许）在单个删除时能抛出、批量时却被
        // 整个丢掉，线上排查只能靠猜。
        const reason = e instanceof AppError ? e.message : e instanceof Error ? e.message : String(e);
        errors.push(`${uri.toString()}: ${reason}`);
        if (uris.length === 1) throw e;
      }
    }

    if (errors.length > 0) {
      throw new AppError(40081, `One or more operation(s) failed: ${errors.join('; ')}`);
    }
  }

  /**
   * 软删除到回收站。对应原版 `dbfs.SoftDelete`：
   *   1. 先把**当前完整路径**（含文件名）算出来，写进 `sys:restore_uri` 元数据；
   *      回收站列表里的显示名取自它的最后一段（`File.DisplayName()`），
   *      恢复时也靠它定位原目录。
   *   2. 按属主用户组的 `trash_retention`（秒）写 `sys:expected_collect_time`，
   *      供定时任务自动清理；未配置（0）则不写。
   *   3. 最后才改名并清空父指针 —— 顺序反了路径就算不出来了。
   *
   * 两个键都是**公开**元数据：原版 `UpsertMetadata` 的 privateMask 传 nil，
   * 于是 `is_public = true`，列表接口（只带公开元数据）才能读到。
   */
  private async softDeleteFile(file: FileRow): Promise<void> {
    const path = await this.pathOf(file);
    const restoreUri = URI.my(path).toString();

    // 先写 restore_uri（最早做）。进回收站的文件必须有它，否则后续任一步
    // 抛错都会留下「在回收站却无法还原」的孤儿；一旦先 moveToTrash 再在索引
    // 删除那步失败，恢复标记就没机会写，还原时会 403 卡死。
    await this.ctx.metadata.upsert(file.id, MetadataRestoreUri, restoreUri, true);

    await this.ctx.files.moveToTrash([file.id]);

    // 进回收站的文件不该再被搜到：从全文索引剔除，恢复时重建。
    // 索引服务异常（如 Meilisearch 抖动）绝不应阻断回收站逻辑，吞掉即可。
    await new SearchService(this.ctx).deleteByFileIds([file.id]).catch(() => undefined);

    // 保留期必须按**文件属主**的组取，不能按当前请求者。
    // 管理员替别人删文件（后台/分享链接触发的清理）时，请求者是管理员，
    // 拿他的组设置算保留期就等于「用管理员的策略决定用户文件的回收站寿命」，
    // 通常还比用户组更宽松，结果用户的文件被留得远比预期久（或反过来被
    // 提前清掉）。属主查不到（已删）时退回 0 = 不自动清理，宁可留着。
    let retention = 0;
    if (file.owner_id) {
      const ownerGroup = await this.ctx.users.byId(file.owner_id).then((u) =>
        u?.group_users ? this.ctx.groups.byId(u.group_users) : null,
      );
      retention = ownerGroup?.settings?.trash_retention ?? 0;
    }
    if (retention > 0) {
      const collectAt = Math.floor(Date.now() / 1000) + retention;
      await this.ctx.metadata.upsert(
        file.id,
        MetadataExpectedCollectTime,
        String(collectAt),
        true,
      );
    }
  }

  /**
   * 彻底删除一批顶层文件/目录：自底向上、分批删除（对齐上游 e31fb54f）。
   *
   * 旧实现是「一次 collectDescendants 拿全整棵子树的 id，然后几条大语句删完」。
   * 三个问题：
   *   1. 一棵几万文件的目录树会把全部 id 和实体行一次性塞进 Worker 内存；
   *   2. 中途被回收（CPU 时间/子请求用尽）时，目录已经进了回收站、子文件还在，
   *      留下永远清不掉的孤儿；
   *   3. 单条 `ANY(几万 id)` 语句在免费档 Postgres 上很容易超时。
   *
   * 现在按 2000 条一批：先把叶子文件攒批，目录按 500 个一组压栈、按 id 游标
   * 翻页找子节点，一帧的子树处理完才轮到这一帧自己的目录行 —— 保证任何时刻
   * 中断，库里剩下的都是一棵结构完整的子树，下次重试能接着删。
   */
  private async purgeMany(rootIds: number[]): Promise<void> {
    if (rootIds.length === 0) return;

    const rows = await this.ctx.files.byIds(rootIds);
    const roots: DeleteNodeRow[] = [];
    for (const id of rootIds) {
      const file = rows.get(id);
      // 行已经不在了（并发删过）：没什么可删的
      if (!file) continue;
      roots.push({ id: file.id, type: file.type, is_symbolic: file.is_symbolic });
    }

    for await (const batch of walkForDelete(
      (parentIds, afterId, limit) => this.ctx.files.listChildrenForDelete(parentIds, afterId, limit),
      roots,
    )) {
      await this.purgeBatch(batch);
    }
  }

  /**
   * 删除一批已经确定可以删的文件（不含它们的子节点，调用方按自底向上保证顺序）。
   *
   * 列表、元数据、引用释放全是批量语句：无论多少文件都各只 1 次往返。物理对象
   * 按存储策略分组批量删（原版 `lo.GroupBy` + `lo.Chunk(..., 100)`），容量回冲
   * 按用户合并 —— 逐实体删会直接把子请求预算烧穿。
   */
  private async purgeBatch(ids: number[]): Promise<void> {
    if (ids.length === 0) return;

    const entities = await this.ctx.entities.listByFiles(ids);
    // 容量退款按**每条 文件↔实体 关联**上记录的付款人退（S4）：共享实体
    // 被多份文件引用时，各自删除时各自退自己的预占，不再只在实体引用归零时
    // 按 entity.created_by 退一份（转存方永远退不回来、原件属主可能多退）。
    const linkQuotas = await this.ctx.entities.linkQuotasByFiles(ids);
    const refundByUser = new Map<number, number>();
    for (const q of linkQuotas) {
      if (q.ownerId != null && q.amount > 0) {
        refundByUser.set(q.ownerId, (refundByUser.get(q.ownerId) ?? 0) + q.amount);
      }
    }
    await this.ctx.metadata.removeAllForFiles(ids);
    const garbage = await this.ctx.entities.release(entities.map((e) => e.id));

    if (garbage.length > 0) {
      // 按策略分组取一次策略行（byIds 走 L1、批量 SQL），再按策略批量删对象。
      const policyIds = Array.from(new Set(garbage.map((e) => e.storage_policy_entities)));
      const policies = await this.ctx.policies.byIds(policyIds);
      const policyById = new Map(policies.map((p) => [p.id, p]));
      const sourcesByPolicy = new Map<number, string[]>();
      for (const entity of garbage) {
        const sources = sourcesByPolicy.get(entity.storage_policy_entities) ?? [];
        sources.push(entity.source);
        sourcesByPolicy.set(entity.storage_policy_entities, sources);
      }
      for (const [policyId, sources] of sourcesByPolicy) {
        const policy = policyById.get(policyId);
        if (!policy) continue;
        try {
          // 与上游一致，100 个一批：驱动要么走 S3 DeleteObjects，要么逐键删，
          // 分批避免一次请求的签名/查询串过大。
          for (let i = 0; i < sources.length; i += 100) {
            await this.ctx.driverFor(policy).delete(sources.slice(i, i + 100));
          }
        } catch {
          // 物理删除失败不回滚数据库，留待人工清理（原版同样容忍）
        }
      }
      await this.ctx.entities.hardDelete(garbage.map((e) => e.id));
    }
    for (const [uid, delta] of refundByUser) {
      await this.ctx.users.addStorage(uid, -delta);
    }

    // 先删直链（外键约束：direct_links.file_id → files.id）
    await this.ctx.directLinks.deleteByFileIds(ids);
    // 软删这些文件关联的分享（shares.file_shares → files.id 是 ON DELETE SET NULL：
    // 不删会留下 file_shares=NULL 的孤儿分享，用户点开即 500）
    await this.ctx.shares.softDeleteByFileIds(ids);
    await this.ctx.files.deleteMany(ids);

    // 彻底删除的文件从全文索引剔除
    await new SearchService(this.ctx).deleteByFileIds(ids);
  }

  private async purge(file: FileRow): Promise<void> {
    await this.purgeMany([file.id]);
  }

  /**
   * 后台「批量删除文件」用：按 id 直接彻底删除（不走属主校验、不进回收站）。
   *
   * 原来那条路径自己拉一遍后代然后 `release + deleteMany` —— 释放回来的
   * 实体没人管，物理对象永远留在桶里。这里统一走 purgeMany：自底向上分批、
   * 实体归零后连对象一起删、容量按属主回冲。管理员本来就有根权限，不再校验归属。
   */
  async purgeByIds(ids: number[]): Promise<void> {
    await this.purgeMany(ids);
  }

  /**
   * 定时任务用：清掉引用已归零却还留在库里的实体行。
   *
   * 正常路径（purgeMany / capVersions / admin 强制回收）都是
   * `release → 删对象 → 回冲容量 → hardDelete` 一条龙，引用归零的行不该存在；
   * 能留下来的只有中间某一步崩了（Worker 被回收、DB 超时）的残留。这里只补
   * 「删行 + 尽力删对象」，**不做容量回冲** —— 那些路径在崩之前多半已经回冲过，
   * 再冲一次就是凭空给人加容量。24 小时宽限期避开还在跑的上传会话。
   * 对应上游 `cron_entity_collect`（pkg/filemanager/manager/recycle.go:46）。
   */
  async collectStaleEntities(limit = 200): Promise<number> {
    // 游标翻页（对齐上游 `ListStaleEntitiesBatch`）：积压很多时一轮能清多批，
    // 但**有上限** —— 定时任务同样吃 Workers 的子请求预算，翻不完的下一轮接着来。
    let afterId = 0;
    let removed = 0;
    for (let page = 0; page < STALE_RECYCLE_MAX_PAGES; page++) {
      const stale = await this.ctx.entities.listStale(limit, afterId);
      if (stale.length === 0) break;
      afterId = stale[stale.length - 1]!.id;
      await this.recycleStaleBatch(stale);
      removed += stale.length;
      if (stale.length < limit) break;
    }
    return removed;
  }

  /** 回收一批孤儿实体：删物理对象 + 删行。失败不抛，留到下一轮。 */
  private async recycleStaleBatch(stale: EntityRow[]): Promise<void> {
    const policyIds = Array.from(new Set(stale.map((e) => e.storage_policy_entities)));
    const policies = await this.ctx.policies.byIds(policyIds);
    const policyById = new Map(policies.map((p) => [p.id, p]));
    const sourcesByPolicy = new Map<number, string[]>();
    for (const entity of stale) {
      const sources = sourcesByPolicy.get(entity.storage_policy_entities) ?? [];
      sources.push(entity.source);
      sourcesByPolicy.set(entity.storage_policy_entities, sources);
    }
    for (const [policyId, sources] of sourcesByPolicy) {
      const policy = policyById.get(policyId);
      if (!policy) continue;
      try {
        for (let i = 0; i < sources.length; i += 100) {
          await this.ctx.driverFor(policy).delete(sources.slice(i, i + 100));
        }
      } catch {
        // 对象还在桶里：不阻塞删行，容量已按 0 计
      }
    }
    await this.ctx.entities.hardDelete(stale.map((e) => e.id));
  }

  // -------------------------------------------------------------------------
  // 版本管理。对应原版 `DBFS.VersionControl`（`dbfs/manage.go:415-478`），
  // 两个服务分别以 `delete=false` / `delete=true` 调用同一段逻辑。
  // -------------------------------------------------------------------------

  /**
   * 把文件的当前版本切换成指定的历史版本。
   * 对齐 `dbfs/manage.go:785-821` 的 `setCurrentVersion`。
   */
  async setCurrentVersion(uri: URI, versionId: number): Promise<void> {
    const file = await this.resolveVersionTarget(uri);
    if (file.primary_entity === versionId) return;

    // 原版要求：实体存在、类型为 version、且不是未完成上传的占位实体
    // （`upload_session_id == nil`），否则报 `fs.ErrEntityNotExist`。
    const entities = await this.ctx.entities.listByFile(file.id);
    const target = entities.find(
      (e) => e.id === versionId && e.type === EntityType.Version && e.upload_session_id === null,
    );
    if (!target) throw new AppError(CodeEntityNotExist, 'Entity not exist');

    await this.ctx.files.updatePrimaryEntity(file.id, versionId);
  }

  /**
   * 删除文件的某个历史版本。
   * 对齐 `dbfs/manage.go:757-783` 的 `deleteEntity`。原版这里只按 ID 找实体、
   * **不校验类型**，所以缩略图实体也能从这条路径删掉 —— 保持一致。
   */
  async deleteVersion(uri: URI, versionId: number): Promise<void> {
    const file = await this.resolveVersionTarget(uri);

    // 原版不允许删当前版本，报 `fs.ErrNotSupportedAction`（403 Not supported action）
    if (file.primary_entity === versionId) {
      throw new AppError(CodeNoPermissionErr, 'Not supported action');
    }

    const entities = await this.ctx.entities.listByFile(file.id);
    const target = entities.find((e) => e.id === versionId);
    if (!target) throw new AppError(CodeEntityNotExist, 'Entity not exist');

    // 版本删除按关联的容量归属退款（S4），不再按 entity.created_by。
    const quota = await this.ctx.entities.unlinkFile(file.id, target.id);
    // 原版在实体仍是「未完成上传」状态时，会顺带清掉文件上的上传会话标记
    if (target.upload_session_id !== null) {
      await this.ctx.metadata.remove(file.id, MetadataUploadSessionID);
    }

    const garbage = await this.ctx.entities.release([target.id]);
    for (const entity of garbage) {
      try {
        const policy = await this.ctx.policies.byId(entity.storage_policy_entities);
        if (policy) await this.ctx.driverFor(policy).delete([entity.source]);
      } catch {
        // 物理删除失败不回滚数据库（与原版一致，留待人工清理）
      }
    }
    if (quota?.ownerId && quota.amount > 0) {
      await this.ctx.users.addStorage(quota.ownerId, -quota.amount);
    }
    await this.ctx.entities.hardDelete(garbage.map((e) => e.id));
  }

  /**
   * 版本管理的目标解析与前置校验，对齐 `dbfs/manage.go:415-439`。
   *
   * 顺序与原版一致：**先查属主、再查类型**。属主判定放在这里（而不是复用
   * `assertOwner`）是因为原版此处没有管理员后门 —— `ByPassOwnerCheckCtxKey`
   * 只在内部调用链里注入，HTTP 路径永远拿不到它。
   */
  private async resolveVersionTarget(uri: URI): Promise<FileRow> {
    const user = this.ctx.requireUser();
    const file = await this.mustResolve(uri);

    if (file.owner_id !== user.id) {
      throw new AppError(CodeOwnerOnly, 'Only owner or administrator can perform this action');
    }
    if (file.type !== FileType.File) {
      throw new AppError(CodeNoPermissionErr, 'Not supported action');
    }
    return file;
  }

  async restore(uris: URI[]): Promise<void> {
    const user = this.ctx.requireUser();
    for (const uri of uris) {
      const file = await this.mustResolve(uri);
      if (!this.isInTrash(file)) {
        throw new AppError(CodeFileNotFound, 'File is not in trash bin');
      }
      this.assertOwner(file, user.id);

      // 原版要求必须带 sys:restore_uri 标记，否则拒绝恢复 —— 没有它就不知道该还原到哪
      const marks = await this.ctx.metadata.listByFile(file.id, false);
      const mark = marks.find((m) => m.name === MetadataRestoreUri);
      const original = mark ? URI.tryParse(mark.value) : null;
      if (!original) {
        // 兜底：兼容早期版本 / 异常遗留的脏数据 —— 没有 restore_uri 也能还原
        // （落到根目录），避免用户被 403 永远卡在回收站里。正常路径不会走到这里。
        const root = await this.ctx.files.ensureRoot(user.id);
        await this.ctx.files.rename(file.id, file.name);
        await this.ctx.files.updateParent(file.id, root.id);
        await this.ctx.metadata.remove(file.id, MetadataRestoreUri).catch(() => undefined);
        await this.ctx.metadata.remove(file.id, MetadataExpectedCollectTime).catch(() => undefined);
        const restored = await this.ctx.files.byId(file.id);
        if (restored) {
          await new SearchService(this.ctx).indexFile(restored).catch(() => undefined);
        }
        continue;
      }

      // 目标目录 = 原路径的父目录。原目录也已被删的话，兜底还原到根目录，
      // 而不是把文件永久卡在回收站里。
      let dstDir = await this.resolve(original.parent());
      if (!dstDir) {
        dstDir = await this.ctx.files.ensureRoot(user.id);
      }

      // 回收站里 name 是随机串，恢复时还原成原始文件名
      const originalName = original.name;
      const conflict = await this.ctx.files.childByName(dstDir.id, originalName);
      if (conflict && conflict.id !== file.id) throw Err.objectExist();

      await this.ctx.files.rename(file.id, originalName);
      await this.ctx.files.updateParent(file.id, dstDir.id);
      await this.ctx.metadata.remove(file.id, MetadataRestoreUri);
      await this.ctx.metadata.remove(file.id, MetadataExpectedCollectTime);

      // 恢复后重建全文索引（软删时剔除过）
      const restored = await this.ctx.files.byId(file.id);
      if (restored) {
        await new SearchService(this.ctx).indexFile(restored).catch(() => undefined);
      }
    }
  }

  /**
   * 清空回收站。对齐上游 `manager.EmptyTrash`：分页列回收站，每页一批删，
   * 直到列空为止。原来一次拉 100000 行进内存再逐条 purge（每条约 10 次
   * 串行往返），大回收站必然撞边缘执行时限、删一半留一半脏数据。
   * 每页 100 条，purgeMany 内部再把这一页按策略/用户合并成个位数往返。
   */
  async emptyTrash(): Promise<void> {
    const user = this.ctx.requireUser();
    const PAGE = 100;
    // 每轮都读第 0 页：删掉一批后后面的项前移，始终从头部取下一批。
    // 上限只是防止 purge 异常没删干净时死循环（正常靠空页退出）。
    for (let round = 0; round < 10000; round++) {
      const { files } = await this.ctx.files.list({
        parentId: null,
        ownerId: user.id,
        trash: true,
        page: 0,
        pageSize: PAGE,
        orderBy: 'name',
        orderDirection: 'asc',
      });
      if (files.length === 0) break;
      await this.purgeMany(files.map((f) => f.id));
    }
  }

  /**
   * 回收站到期清理。原版由队列任务 `trash_collector` 定期跑；边缘版挂在
   * Worker 的 `scheduled()` 上。只处理 `sys:expected_collect_time` 已到的项，
   * 每轮上限 200 条，返回实际清理的数量。
   */
  async purgeExpiredTrash(): Promise<number> {
    const now = Math.floor(Date.now() / 1000);
    // expected_collect_time 元数据落在元数据域（可能不在主库），由 metadata 仓储按所在域
    // 查询，避免跨库 JOIN（原 listExpiredTrash 的 files JOIN metadata 在分域部署下恒为空，
    // 回收站永不自动清理）。
    //
    // 游标翻页（对齐上游 CronCollectTrashBin 的 cursor 分页）：一次 tick 最多清
    // TRASH_COLLECT_MAX_PAGES 页，积压再多也留给下一轮 —— 清理本身是幂等的，
    // 翻不完不会有副作用，而单轮烧光子请求预算会让后面的定时任务全挂。
    let afterId = 0;
    let removed = 0;
    for (let page = 0; page < TRASH_COLLECT_MAX_PAGES; page++) {
      const expiredIds = await this.ctx.metadata.listExpiredCollectTime(now, 200, afterId);
      if (expiredIds.length === 0) break;
      afterId = expiredIds[expiredIds.length - 1]!;

      // 一次批量取行（原来每 id 一次 byId，200 条就是 200 次串行往返）。
      const rows = await this.ctx.files.byIds(expiredIds);
      const roots: number[] = [];
      for (const id of expiredIds) {
        const file = rows.get(id);
        // 只处理叶子文件（file_children IS NULL）且非根占位（name <> ''），与原 SQL 选择一致
        if (!file || file.file_children !== null || file.name === '') continue;
        roots.push(id);
      }
      if (roots.length > 0) {
        await this.purgeMany(roots);
        removed += roots.length;
      }
      if (expiredIds.length < 200) break;
    }
    return removed;
  }

  /** 容量校验。 */
  assertCapacity(size: number): void {
    this.ctx.assertCapacity(size);
  }

  /** 所有权校验：非本人所有则需要管理员/忽略归属权限。 */
  /**
   * 路由层可用的属主校验（元数据/视图这类不经过 fs 写方法的入口）。
   *
   * ⚠️ 分享的 `mustResolve` 只保证「分享有效、密码对、有 ShareDownload」，
   * **不保证属主**。只读分享下拿到分享 URI 就能改属主文件的 metadata/view，
   * 是实打实的写越权 —— 这些入口必须自己再判一次。
   */
  assertOwnerAccess(file: FileRow): void {
    this.assertOwner(file, this.ctx.requireUser().id);
  }

  private assertOwner(file: FileRow, userId: number): void {
    if (file.owner_id === userId) return;
    if (this.ctx.isAdmin) return;
    if (this.ctx.groupPermissions.enabled(GroupPermission.IgnoreFileOwnership)) return;
    throw new AppError(CodeOwnerOnly, 'Only owner or administrator can perform this action');
  }

  /** 复制到自己的空间时禁止转存自己的分享（原版 CodeSaveOwnShare）。 */
  assertNotOwnShare(sourceOwnerId: number, userId: number): void {
    if (sourceOwnerId === userId) {
      throw new AppError(CodeSaveOwnShare, 'Cannot save your own share');
    }
  }
}

export { FileType, EntityType };
