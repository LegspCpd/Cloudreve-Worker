/**
 * 数据库行类型。列名与 `migrations/0001_init.sql` 一一对应。
 *
 * 数值列的声明与 `normalize*()` 的产物一致：Neon HTTP 驱动会把 BIGINT 以
 * **字符串**返回，`normalize*()` 里已统一过 `toNum()`，因此这里直接写 `number`。
 */

export type UserStatus = 'active' | 'inactive' | 'manual_banned' | 'sys_banned';
export type TaskStatus =
  | 'queued'
  | 'processing'
  | 'suspending'
  | 'error'
  | 'canceled'
  | 'completed';

export interface GroupRow {
  id: number;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
  name: string;
  max_storage: number | null;
  speed_limit: number | null;
  permissions: Uint8Array;
  settings: GroupSetting | null;
  storage_policy_id: number | null;
}

export interface UserRow {
  id: number;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
  email: string;
  nick: string;
  password: string | null;
  status: UserStatus;
  storage: number;
  two_factor_secret: string | null;
  avatar: string | null;
  settings: UserSetting | null;
  group_users: number;
}

export interface UserWithGroup extends UserRow {
  group: GroupRow;
}

export interface StoragePolicyRow {
  id: number;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
  name: string;
  type: string;
  server: string | null;
  bucket_name: string | null;
  is_private: boolean | null;
  access_key: string | null;
  secret_key: string | null;
  max_size: number | null;
  dir_name_rule: string | null;
  file_name_rule: string | null;
  settings: PolicySetting | null;
  node_id: number | null;
}

/**
 * 从节点。对应上游 `ent.Node`（`application/migrator/model/node.go`）。
 *
 * `server` 是从节点的访问地址，`slave_key` 是**主→从 RPC 的 HMAC 密钥**
 * （与从节点配置文件里的 `[Slave] Secret` 是同一个值）。策略 `node_id`
 * 指向这里，存储读写就打到这台机器的磁盘上。
 */
export interface NodeRow {
  id: number;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
  name: string;
  /** `master` / `slave` */
  type: string;
  server: string | null;
  slave_key: string | null;
  /** 能力位布尔集（序列化字符串），任务分派用；存储走 policy.node_id，不看它 */
  capabilities: string | null;
  weight: number | null;
  /** `active` / `suspended` */
  status: string;
  settings: Record<string, unknown> | null;
}

export interface FileRow {
  id: number;
  created_at: Date;
  updated_at: Date;
  type: number;
  name: string;
  owner_id: number;
  size: number;
  primary_entity: number | null;
  file_children: number | null;
  is_symbolic: boolean;
  props: FileProps | null;
  storage_policy_files: number | null;
  /** 文件是否启用客户端加密（展示/下载判定用的轻量标志，密钥在 entities.enc_meta）。 */
  encrypted?: boolean;
}

export interface EntityRow {
  id: number;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
  type: number;
  source: string;
  size: number;
  reference_count: number;
  storage_policy_entities: number;
  created_by: number | null;
  upload_session_id: string | null;
  recycle_options: EntityProps | null;
  /** 该实体内容的加密元数据（base64 JSON：algorithm/key_plain_text/iv），密文密钥仅存本库。 */
  enc_meta?: string | null;
}

export interface ShareRow {
  id: number;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
  password: string | null;
  views: number;
  downloads: number;
  expires: Date | null;
  remain_downloads: number | null;
  props: ShareProps | null;
  file_shares: number | null;
  user_shares: number | null;
  /** 付费分享价格（积分）。0 表示免费分享。 */
  score: number;
}

export interface MetadataRow {
  id: number;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
  name: string;
  value: string;
  file_id: number;
  is_public: boolean;
}

export interface DirectLinkRow {
  id: number;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
  name: string;
  downloads: number;
  speed: number;
  file_id: number;
  /** 可选的短链码（/d/<slug>），空表示只有老的 /f/ 链接 */
  slug?: string | null;
}

export interface SettingRow {
  id: number;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
  name: string;
  value: string | null;
}

export interface TaskRow {
  id: number;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
  type: string;
  status: TaskStatus;
  public_state: TaskPublicState;
  private_state: string | null;
  correlation_id: string | null;
  user_tasks: number | null;
}

// ---------------------------------------------------------------------------
// JSON 列的结构。字段名与 json tag 均取自 `inventory/types/types.go`。
// ---------------------------------------------------------------------------

export interface UserSetting {
  profile_off?: boolean;
  preferred_theme?: string;
  version_retention?: boolean;
  version_retention_ext?: string[];
  version_retention_max?: number;
  pined?: { uri: string; name?: string }[];
  email_language?: string;
  disable_view_sync?: boolean;
  fs_view_map?: Record<string, ExplorerView>;
  share_links_in_profile?: string;
  /** 用户在组策略集里选中的上传策略（edge 自建 Pro 功能），存数字 ID。 */
  upload_policy_id?: number;
  /**
   * 购买的容量包（edge 自建 Pro 功能）。每个元素是一份额外容量；
   * expire_at 为空表示永久。maxStorage = 组上限 + 未过期包之和。
   */
  quota_packs?: { size: number; expire_at?: string | null }[];
  /**
   * 购买用户组（edge 自建 Pro 功能）。生效中记录当前购买组与原组，
   * expire_at 为空表示永久；过期后由请求中间件惰性回退到原组。
   */
  group_pack?: { group_id: number; prev_group_id: number; expire_at?: string | null } | null;
  /** 积分余额（edge 自建 Pro 功能）。 */
  credit?: number;
  /** 密码代际：改密码时原子递增，让已签发的所有 access/refresh token 立即失效。 */
  session_version?: string;
}

export interface GroupSetting {
  compress_size?: number;
  decompress_size?: number;
  remote_download_options?: Record<string, unknown>;
  source_batch?: number;
  aria2_batch?: number;
  max_walked_files?: number;
  trash_retention?: number;
  redirected_source?: boolean;
  /**
   * 用户组级 WebDAV 只读（对应上游 issue #3409）。
   * 账号自身的 readonly 选项之外再加一道组级闸门：组开了只读，组内所有
   * DAV 账号无论怎么建都只能读。缺省 false。
   */
  dav_readonly?: boolean;
  // ---- Pro 组级能力（对齐官方 Pro 的 GroupSetting / 前端 ShareSection 等） ----
  /** 无需购买即可访问所有付费分享链接（官方 Pro `shareFree`）。 */
  share_free?: boolean;
  /**
   * 允许向匿名访客授予写权限（官方 Pro `esclateAnonymity`）。
   * 显式设为 false 时，用户组内成员创建/编辑可写分享会被拒绝；
   * 未设置时按 false 处理（fail-closed）：要开放匿名写必须显式开启。
   */
  esclate_anonymity?: boolean;
  /** 允许目录直链（官方 Pro `folderDirectLink`）。 */
  folder_direct_link?: boolean;
  /** 允许创建存储策略转移任务（官方 Pro `migratePolicy`）。 */
  migrate_policy?: boolean;
  /** 该组可用的任务处理节点 ID 列表；空/未设置表示全部节点可用。 */
  allowed_nodes?: number[];
  /** 允许用户在创建任务前自选节点（官方 Pro `allowSelectNode`）。 */
  allow_select_node?: boolean;
  /** 默认固定分享：分享的数字 ID 列表，登录后固定展示在侧边栏。 */
  default_pinned?: number[];
}

export interface PolicySetting {
  token?: string;
  file_type?: string[];
  is_file_type_deny_list?: boolean;
  file_regexp?: string;
  is_name_regexp_deny_list?: boolean;
  od_redirect?: string;
  custom_proxy?: boolean;
  proxy_server?: string;
  internal_proxy?: boolean;
  /** OneDrive 的 drive 资源段，如 `me/drive` 或 `sites/<id>/drive` */
  od_driver?: string;
  region?: string;
  server_side_endpoint?: string;
  chunk_size?: number;
  tps_limit?: number;
  tps_limit_burst?: number;
  s3_path_style?: boolean;
  thumb_exts?: string[];
  thumb_support_all_exts?: boolean;
  thumb_max_size?: number;
  relay?: boolean;
  pre_allocate?: boolean;
  media_meta_exts?: string[];
  media_meta_generator_proxy?: boolean;
  thumb_generator_proxy?: boolean;
  native_media_processing?: boolean;
  s3_delete_batch_size?: number;
  stream_saver?: boolean;
  use_cname?: boolean;
  source_auth?: boolean;
  qiniu_upload_cdn?: boolean;
  chunk_concurrency?: number;
  encryption?: boolean;
  /** 边缘版专属：中转下载与缩略图缓存到 Cloudflare 边缘 CDN（Cache API） */
  edge_cache?: boolean;
  /** 边缘版专属（load_balance 虚拟策略）：参与负载均衡的 slave 策略 id 列表 */
  slave_policy_ids?: number[];
  /** 边缘版专属（load_balance 虚拟策略）：选路算法，默认 random */
  load_balance_mode?: 'random' | 'round_robin';
  /** 边缘版专属（load_balance 虚拟策略）：子策略权重（键=策略 id 字符串，0 不参与），对齐官方 Pro 权重语义 */
  slave_policy_weights?: Record<string, number>;
}

export interface ExplorerView {
  page_size: number;
  order?: string;
  order_direction?: string;
  view?: string;
  thumbnail?: boolean;
  gallery_width?: number;
  columns?: { type: number; width?: number; props?: Record<string, unknown> }[];
}

export interface FileProps {
  view?: ExplorerView;
  _davPlaceholder?: boolean;
}

export interface ShareProps {
  share_view?: boolean;
  show_read_me?: boolean;
  /**
   * 禁止下载（官方 Pro「preview only」）。开启后分享页不再提供下载入口，
   * 下载接口直接拒绝。
   *
   * ⚠️ 这不是真正的 DRM：浏览器能预览就说明数据已经到客户端，抓包/开发者
   * 工具仍可保存（官方 issue #2675 也是这个结论）。它的作用是「不给下载按钮、
   * 拒绝下载请求」，防的是普通用户的顺手保存，不是防技术手段。
   */
  disable_download?: boolean;
  /**
   * 允许访客写入（官方 Pro「Modify and delete files via share link」）。
   * 开启后拿到分享链接的人可以上传/新建目录/删除/重命名。
   * 写入以分享属主身份执行，路径严格限制在分享子树内。
   */
  writable?: boolean;
  /** 属主私人备注（4.20 / e6f73d5b）：仅属主可见，用于自己识别这条分享链接。 */
  note?: string;
  /**
   * 访问白名单（官方 Pro「仅指定用户/组可访问」）。
   * 为空或未设置 = 公开；设置后只有列表里的用户/用户组（以及属主本人）
   * 能通过 `share/info` 与文件导航，其他人一律按「分享不存在」处理。
   */
  acl?: ShareAcl;
}

/** 分享访问白名单。两组都是**用户 id / 组 id**，不是邮箱或组名。 */
export interface ShareAcl {
  users?: number[];
  groups?: number[];
}

export interface EntityProps {
  unlink_only?: boolean;
  encrypt_metadata?: {
    algorithm: string;
    key: number[] | string;
    key_plain_text?: number[] | string;
    iv: number[] | string;
  };
}

/** 客户端加密所用算法（对齐上游前端 EncryptionCipher）。 */
export enum EncryptionCipher {
  /** v1：上游前端的 AES-256-CTR，无密文完整性；存量只读兼容 */
  Aes256Ctr = 'aes-256-ctr',
  /** v2：分块 AES-256-GCM，块序号 + 文件 ID 进 AAD，带完整性标签 */
  Aes256GcmChunked = 'aes-256-gcm-chunked',
}

/**
 * 单文件加密元数据。服务端生成后：
 *   - 原样回传前端 `EncryptedBlob` 用于客户端加密上传；
 *   - 落库到 entities.enc_meta（base64 字符串），下载时用来还原明文。
 * key_plain_text / iv 仅存于本仓库数据库，存储后端只看到密文。
 */
export interface EncryptMetadata {
  algorithm: EncryptionCipher;
  /** 明文文件密钥：只用于回传前端做客户端加密，以及读取历史记录。 */
  key_plain_text?: string; // base64
  iv: string; // base64
  /** 落库形态：用部署级主密钥 AES-GCM 信封加密后的文件密钥。 */
  key_wrapped?: string; // base64
  wrap_iv?: string; // base64, 12 bytes
  wrap_version?: number;
  /** 2 = 分块 AEAD；缺省/1 = 历史 CTR（只读兼容） */
  version?: number;
  /** AEAD 认证数据用的文件标识（落库文件 ID 或稳定 slug） */
  file_id?: string;
}

export interface TaskPublicState {
  error?: string;
  error_history?: string[];
  executed_duration?: number;
  retry_count?: number;
  resume_time?: number;
  /**
   * 任务摘要。对应上游 `types.TaskPublicState.Summary`
   * （`inventory/types/types.go`），前端 `TaskSummary` 读的就是这个字段。
   */
  summary?: {
    phase?: string;
    props?: {
      src?: string;
      src_str?: string;
      dst?: string;
      src_multiple?: string[];
      dst_policy_id?: string;
      failed?: number;
      total?: number;
      /** 重建索引任务的进度游标 */
      indexed?: number;
      download?: unknown;
    };
  };
}

// ---------------------------------------------------------------------------
// 支付体系（edge 自建 Pro 功能，migrations/0005_payment.sql）
// ---------------------------------------------------------------------------

export type OrderStatus =
  | 'pending'
  | 'paid'
  | 'fulfilling'
  | 'fulfilled'
  | 'fulfillment_failed'
  | 'failed'
  | 'canceled';
export type VasProductType = 'storage' | 'group' | 'credit';

export interface OrderRow {
  id: number;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
  user_id: number;
  order_no: string;
  product_type: VasProductType;
  product_snapshot: Record<string, unknown> | null;
  amount: number;
  status: OrderStatus;
  provider: string;
  provider_trade_no: string | null;
  paid_at: Date | null;
  fulfilled_at: Date | null;
  error: string | null;
  /** 幂等键：成功通知的网关交易号，重复回调不会重复发货 */
  fulfillment_key: string | null;
  fulfill_attempts: number;
  next_retry_at: Date | null;
  /** 本次履行权的令牌：只有持有者能标记完成/失败（防止被回收后旧执行者覆盖结果） */
  fulfill_token: string | null;
  /** 租约到期时间：过期且仍是 fulfilling，说明执行者已死，可安全回收 */
  fulfill_lease_until: Date | null;
}

export interface GiftCodeRow {
  id: number;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
  code: string;
  product_type: VasProductType;
  product_payload: Record<string, unknown> | null;
  batch: string | null;
  used_by: number | null;
  used_at: Date | null;
}

// ---------------------------------------------------------------------------
// 审计日志（edge 自建 Pro 功能，migrations/0006_audit_log.sql）
// ---------------------------------------------------------------------------

export interface AuditLogRow {
  id: number;
  created_at: Date;
  user_id: number | null;
  type: number;
  meta: Record<string, unknown> | null;
}
