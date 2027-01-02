/**
 * 上传服务。对应 Cloudreve v4 的 `service/explorer/upload.go` +
 * `pkg/filemanager/manager/upload.go`。
 *
 * 会话状态存在 KV（`upload_session:<id>`），与原版把 UploadSession 放进
 * KV 缓存的做法一致（原版用 gob 编码，这里用 JSON，只在本实现内部消费）。
 *
 * 上传流程：
 *   PUT    /api/v4/file/upload            创建会话 → 返回 chunk_size / upload_urls
 *   POST   /api/v4/file/upload/:sid/:idx  上传第 idx 片
 *   DELETE /api/v4/file/upload            取消会话
 * 最后一片到齐时**自动**完成上传（原版没有独立的 complete 端点）。
 */
import { AppContext } from './context';
import { nodeAllowsAccount } from './nodePool';
import { logAudit } from './audit';
import { FileSystemService } from './fs';
import { generateSavePath, safeDecodePath } from './savepath';
import { FileSystemType, URI, validateName } from './uri';
import {
  EncryptionCipher,
  type EncryptMetadata,
  type EntityRow,
  type FileRow,
  type StoragePolicyRow,
  type UserWithGroup,
} from '../db/types';
import { EntityType, FileType, PolicyType } from '../lib/boolset';
import { safeJsonParse } from '../lib/safeJson';
import {
  AppError,
  CodeCredentialInvalid,
  CodeFileNotFound,
  CodeFileTooLarge,
  CodeFileTypeNotAllowed,
  CodeIllegalObjectName,
  CodeInvalidChunkIndex,
  CodeInvalidContentLength,
  CodeMetaMismatch,
  CodeIncorrectPassword,
  CodeNoPermissionErr,
  CodeObjectExist,
  CodeOwnerOnly,
  CodeParamErr,
  CodePolicyNotAllowed,
  CodePurchaseRequired,
  CodeRootProtected,
  CodeShareLinkNotFound,
  CodeStaleVersion,
  CodeUploadSessionExpired,
  Err,
} from '../lib/errors';
import { randomString, timingSafeEqual, uuidv4 } from '../lib/crypto';
import {
  encryptStream, newEncryptMetadata, resolveFileKey,
  deriveFileMasterKey, wrapEncryptMetadata,
} from '../lib/encCrypto';
import { AEAD_CHUNK_SIZE, aeadCipherLength, encryptAeadStream } from '../lib/encAead';
import { extOf } from './savepath';
import { canWriteTaskOutput, isRelayEnabled, type StorageDriver, type UploadedPart, type UploadSession } from '../storage/types';
import { publish } from './events';
import { ensureAuditTables } from '../db/auditTables';
import { kvFor } from '../lib/kvRouter';
import { bumpAuthEpoch } from '../lib/edgeCacheAuth';
import { evictUserCache } from './userCache';

const SESSION_PREFIX = 'upload_session:';
/** 原版 uploadSentinelCheckMargin = 5 分钟 */
const SENTINEL_MARGIN_MS = 5 * 60 * 1000;

/** 只有从节点发起时才带 nodeId，普通上传不写这个字段。 */
function nodeOpts(params: CreateUploadSessionParams): { nodeId?: number } {
  return params.nodeId ? { nodeId: params.nodeId } : {};
}

export interface CreateUploadSessionParams {
  uri: string;
  size: number;
  lastModified?: number;
  mimeType?: string;
  policyId?: string;
  metadata?: Record<string, string>;
  entityType?: string;
  /** 前端声明的可用加密算法（对应上游 UploadSessionRequest.encryption_supported）。 */
  encryptionSupported?: string[];
  /** 由从节点发起时记录节点 id（收尾时校验，限制节点密钥泄漏的影响面）。 */
  nodeId?: number;
}

export interface UploadSessionResponse {
  session_id: string;
  upload_id?: string;
  chunk_size: number;
  expires: number;
  upload_urls?: string[];
  credential?: string;
  ak?: string;
  keyTime?: string;
  completeURL?: string;
  storage_policy?: ReturnType<FileSystemService['buildPolicyInfo']>;
  uri: string;
  callback_secret: string;
  /** 直传型驱动的收尾回调地址（原版 `fs.UploadCredential.Callback`） */
  callback?: string;
  mime_type?: string;
  upload_policy?: string;
  /** 客户端加密：前端据此用 EncryptedBlob 流式加密后再上传（对齐上游 EncryptMetadata）。 */
  encrypt_metadata?: EncryptMetadata;
}

export class UploadService {
  /**
   * 上传彻底收尾后的钩子。路由层用它把「建全文索引」这类
   * 不该阻塞响应、又必须做的工作挂到 `waitUntil` 上。
   * 收尾失败（钩子抛错）不影响上传本身 —— 索引可以重建，文件不能丢。
   */
  onUploadFinished?: (file: FileRow) => void;

  constructor(
    private readonly ctx: AppContext,
    private readonly fs: FileSystemService,
  ) {}

  // -------------------------------------------------------------------------
  // 创建会话
  // -------------------------------------------------------------------------

  async createSession(params: CreateUploadSessionParams): Promise<UploadSessionResponse> {
    if (!params.uri) throw Err.param('uri is required');
    if (!Number.isSafeInteger(params.size) || params.size < 0) throw Err.param('Invalid file size');

    const uri = URI.parse(params.uri);
    if (params.nodeId && uri.fsType !== FileSystemType.My) throw Err.noPermission();
    if (uri.fsType === FileSystemType.Share) return this.createShareSession(uri, params);
    if (uri.fsType !== FileSystemType.My) {
      throw new AppError(CodePolicyNotAllowed, 'Upload is only supported in personal file system');
    }

    const user = this.ctx.requireUser();
    const name = this.fileNameOf(uri);

    // 策略：请求指定（必须属于用户组策略集，防越权用任意策略落盘）
    //       > 用户选中/组绑定的默认策略。
    if (params.policyId) {
      const policyId = this.ctx.codec.decodePolicyID(params.policyId);
      if (policyId === null) throw new AppError(40035, 'Storage policy not found');
      const policy = await this.ctx.assertPolicyAllowed(policyId);
      return this.startSession(policy, uri, name, params, user, nodeOpts(params));
    }
    const policy = await this.ctx.preferredPolicy();
    return this.startSession(policy, uri, name, params, user, nodeOpts(params));
  }

  /**
   * 可写分享里的上传。
   *
   * 文件必须落在**属主**名下（配额、目录、策略都是属主的），所以这里先把
   * 上下文切成属主，再用属主的身份跑一遍正常建会话流程；父目录直接用
   * 访客视角解析出来的那一行，免得把 share 相对路径当成属主的绝对路径。
   *
   * 匿名访客不允许上传：写分片要登录态，而且匿名上传等于给所有人一个
   * 往别人网盘里塞东西的入口。
   */
  private async createShareSession(
    uri: URI,
    params: CreateUploadSessionParams,
  ): Promise<UploadSessionResponse> {
    const visitor = this.ctx.user;
    if (!visitor) {
      throw new AppError(CodeNoPermissionErr, 'Sign in to upload into a shared folder');
    }

    // resolveShare 会顺手填 activeShare，闸门才有东西可比
    const parent = await this.fs.resolve(uri.parent());
    if (!parent) throw new AppError(40016, 'Parent folder does not exist');
    if (parent.type !== FileType.Folder) throw new AppError(40016, 'Parent is not a folder');

    const ownerId = await this.fs.shareWriteOwner(uri, true);
    if (ownerId === null) throw new AppError(CodeNoPermissionErr, 'This share is read-only');

    const owner = await this.ctx.users.byIdWithGroup(ownerId);
    if (!owner) throw new AppError(CodeNoPermissionErr, 'Share owner is unavailable');

    const actor = this.ctx.withUser(owner);
    const service = new UploadService(actor, new FileSystemService(actor));

    // 策略按属主的组策略集解析：访客多半根本没有属主那条策略
    const name = this.fileNameOf(uri);
    let policy: StoragePolicyRow;
    if (params.policyId) {
      const policyId = actor.codec.decodePolicyID(params.policyId);
      if (policyId === null) throw new AppError(40035, 'Storage policy not found');
      policy = await actor.assertPolicyAllowed(policyId);
    } else {
      policy = await actor.preferredPolicy();
    }
    return service.startSession(policy, uri, name, params, owner, {
      parent,
      viaShare: true,
      shareUri: uri.toString(),
      visitorId: visitor.id,
    });
  }

  private fileNameOf(uri: URI): string {
    const name = uri.elements.at(-1);
    if (!name) throw new AppError(CodeRootProtected, 'Cannot upload to root as a file');
    const nameError = validateName(name);
    if (nameError) throw new AppError(CodeIllegalObjectName, nameError);
    return name;
  }

  /** 策略确定后的公共流程：约束校验 → 建会话。 */
  private async startSession(
    policy: StoragePolicyRow,
    uri: URI,
    name: string,
    params: CreateUploadSessionParams,
    user: UserWithGroup,
    opts: {
      parent?: FileRow | null;
      viaShare?: boolean;
      shareUri?: string;
      visitorId?: number;
      nodeId?: number;
    } = {},
  ): Promise<UploadSessionResponse> {

    // The preferred policy may have changed while a node was processing.
    if (opts.nodeId && !canWriteTaskOutput(policy, opts.nodeId)) {
      throw new AppError(CodePolicyNotAllowed, 'This node cannot write to the selected storage policy');
    }
    this.assertPolicyConstraints(policy, name, params.size);
    this.ctx.assertCapacity(params.size);

    const parentUri = uri.parent();
    // 分享上传的父目录已经由访客视角解析好了（share 相对路径 != 属主绝对路径），
    // 直接用那一行，不能再拿 uri.elements 去属主树里查一遍。
    let parent = opts.parent ?? (await this.ctx.files.resolvePath(user.id, parentUri.elements));
    if (!parent) {
      // 上游语义：上传会话创建时若父目录缺失会自动补齐（前端文件夹上传依赖此）。
      // 单文件上传到已存在的目录不受影响。
      parent = await this.fs.ensureFolderChain(user.id, parentUri.elements);
    }
    if (parent.type !== FileType.Folder) throw new AppError(40016, 'Parent is not a folder');
    if (parent.is_symbolic || parent.owner_id !== user.id) throw Err.noPermission();

    const existing = await this.ctx.files.childByName(parent.id, name);

    // 原版语义：目标已存在且（未指定 entity_type 或已存在的不是文件）→ 报「已存在」
    if (existing) {
      const wantsNewVersion = params.entityType === 'version';
      if (!wantsNewVersion || existing.type !== FileType.File) {
        throw Err.objectExist();
      }
    }

    // 注意：sessionId 会写进 entities.upload_session_id（Postgres UUID 列），
    // 必须是合法 UUID，不能用 randomString —— 与上游 uuid.NewV4() 语义一致
    const sessionId = uuidv4();
    const callbackSecret = randomString(32);

    const savePath = generateSavePath(policy, {
      uid: user.id,
      originName: name,
      originPath: this.dirPathOf(parentUri),
    });

    // 客户端加密：策略开启 encryption 且前端声明支持时，生成每文件随机密钥 + IV
    // 回传前端供 EncryptedBlob 流式加密（密文才落存储）；同一份密钥材料落
    // entities.enc_meta，下载时据此还原明文。
    // S11：新上传默认选 AEAD v2（分块 AES-GCM，带完整性）；前端只声明 CTR 或
    // 开关关闭时才回落 CTR。算法必须与前端能力一致，否则前端解不了/加不了。
    // ⚠️ 必须与前端触发条件一致：上游 `base.ts` 只在非 relay 策略下才把文件包成
    // EncryptedBlob（relay 走 Worker 中转，不加密）。若这里对 relay 也生成密钥并
    // 标记加密，下载端会把明文当密文解 → 乱码。所以 relay 策略一律不加密。
    const policyRelay =
      policy.settings?.relay === true ||
      policy.type === PolicyType.Upyun ||
      (policy.type === PolicyType.S3 && !policy.access_key);
    const supported = Array.isArray(params.encryptionSupported) ? params.encryptionSupported : [];
    const wantAead =
      !policyRelay &&
      policy.settings?.encryption === true &&
      this.ctx.settings.getBool('encryption_aead_v2', true) &&
      supported.includes(EncryptionCipher.Aes256GcmChunked);
    const wantCtr =
      !policyRelay &&
      policy.settings?.encryption === true &&
      supported.includes(EncryptionCipher.Aes256Ctr);
    const willEncrypt = wantAead || wantCtr;
    const useAead = wantAead;

    const driver = this.ctx.driverFor(policy);
    // 目标文件行：已存在则复用（新增版本），否则先建占位
    let fileRow: FileRow;
    let newFileCreated: boolean;
    if (existing) {
      fileRow = existing;
      newFileCreated = false;
    } else {
      // An insert conflict must follow the same create/version rules as an existing row.
      const res = await this.ctx.files.createFileIfAbsent({
        name,
        ownerId: user.id,
        parentId: parent.id,
        size: params.size,
        policyId: policy.id,
        encrypted: willEncrypt,
      });
      fileRow = res.row;
      newFileCreated = res.created;
      if (!newFileCreated && (params.entityType !== 'version' || fileRow.type !== FileType.File)) {
        throw Err.objectExist();
      }
    }

    // 元数据在文件行确定后生成：AEAD v2 的 AAD 里绑定 file_id（服务端解密按
    // 元数据里的 file_id 构造 AAD，必须与加密时一致）。
    const encryptMeta: EncryptMetadata | undefined = willEncrypt
      ? newEncryptMetadata(String(fileRow.id), useAead)
      : undefined;
    // 前端要明文密钥做客户端加密（response.encrypt_metadata 原样回传），
    // 但库里只存信封加密后的版本 —— DB 泄露不再直接得到文件密钥。
    const encMasterKey = encryptMeta
      ? await deriveFileMasterKey(this.ctx.env, this.ctx.settings.secretKey)
      : null;
    const encMetaJson = encryptMeta && encMasterKey
      ? JSON.stringify(await wrapEncryptMetadata(encryptMeta, encMasterKey))
      : null;
    // ⚠️ 上传也要让目录列表缓存失效。createSession 在**这一步**就把文件行写进
    // 库了（不是等到最后一片上传完），所以不失效的话，页面上看不到刚建的文件，
    // 要等 8s TTL —— 正是 fs.ts 里那条注释要避免的情形。
    // 这里拿得到 parent.id 与 user.id，与 fs.create 的失效口径一致。
    await this.fs.invalidateDirList(user.id, parent.id);

    // 实体：占位，等上传完成后写入真实大小并清掉 upload_session_id
    const entity = await this.ctx.entities.create({
      // 对齐上游：entity_type=live_photo 时落 LivePhoto 实体（iOS 实况照片），
      // 其余一律 Version。旧客户端不传该字段时行为不变。
      type: params.entityType === 'live_photo' ? EntityType.LivePhoto : EntityType.Version,
      source: savePath,
      size: params.size,
      policyId: policy.id,
      createdBy: user.id,
      uploadSessionId: sessionId,
      encMeta: encMetaJson,
    }).catch(async (error) => {
      if (newFileCreated) {
        await this.ctx.files.deleteEmptyUpload(fileRow.id, user.id).catch(() => {});
        await this.fs.invalidateDirList(user.id, parent.id);
      }
      throw error;
    });

    const expireAt = Date.now() + this.ctx.settings.uploadSessionTTL * 1000;

    const session: UploadSession = {
      id: sessionId,
      policy,
      uid: user.id,
      fileId: fileRow.id,
      entityId: entity.id,
      savePath,
      size: params.size,
      chunkSize: 0,
      parts: [],
      chunksReceived: [],
      callbackSecret,
      expireAt,
      newFileCreated,
      mimeType: params.mimeType ?? '',
      viaShare: opts.viaShare === true,
      ...(opts.shareUri ? { shareUri: opts.shareUri } : {}),
      ...(opts.visitorId !== undefined ? { visitorId: opts.visitorId } : {}),
      ...(useAead ? { aeadUpload: true } : {}),
      ...(opts.nodeId ? { nodeId: opts.nodeId } : {}),
    };

    const credential = await driver.token(session, {
      savePath,
      fileName: name,
      size: params.size,
      mimeType: params.mimeType ?? '',
      overwrite: !newFileCreated,
      metadata: params.metadata,
    }).catch(async (error) => {
      // Token creation may fail because an object already exists at this key.
      // Only cancel a remote upload when the driver actually opened one.
      await this.discardSession(session, !!session.uploadId).catch(() => {});
      throw error;
    });

    // driver 可能在 token 阶段决定分片大小与 uploadId，回写到会话
    session.chunkSize = credential.chunk_size;

    // 加密上传：强制分片大小为 16 的倍数。前端按 chunk_size 切片加密，
    // 只有当每片起点都落在 AES 块边界上时，其效果才等价于单流 AES-CTR；
    // 否则密文无法按单流解密。常规驱动 (5/10 MiB) 本来就对齐，这里只作兜底。
    if (encryptMeta && session.chunkSize > 0 && session.chunkSize % 16 !== 0) {
      session.chunkSize = Math.max(16, Math.floor(session.chunkSize / 16) * 16);
    }
    // AEAD v2 每帧 64KiB 明文 + 20 字节密文开销：分片必须对齐帧边界，否则
    // 前端切出来的密文片拼不回连续帧流（S11）。向上取整到 64KiB 的倍数，
    // 常见驱动（5/25/50 MiB）本来就对齐，这里只兜底自定义的非对齐值。
    if (
      encryptMeta?.algorithm === EncryptionCipher.Aes256GcmChunked &&
      session.chunkSize > 0 &&
      session.chunkSize % AEAD_CHUNK_SIZE !== 0
    ) {
      session.chunkSize =
        Math.ceil(session.chunkSize / AEAD_CHUNK_SIZE) * AEAD_CHUNK_SIZE;
    }

    try {
      await this.saveSession(session);
    } catch (error) {
      await this.discardSession(session).catch(() => {});
      throw error;
    }

    const response: UploadSessionResponse = {
      session_id: sessionId,
      chunk_size: session.chunkSize,
      expires: credential.expires,
      uri: uri.toString(),
      callback_secret: callbackSecret,
      storage_policy: this.fs.buildPolicyInfo(policy),
    };
    if (credential.uploadID) response.upload_id = credential.uploadID;
    if (credential.upload_urls) response.upload_urls = credential.upload_urls;
    if (credential.completeURL) response.completeURL = credential.completeURL;
    if (credential.ak) response.ak = credential.ak;
    if (credential.keyTime) response.keyTime = credential.keyTime;
    if (credential.credential) response.credential = credential.credential;
    if (params.mimeType) response.mime_type = params.mimeType;
    // 客户端加密：前端拿到后把文件流包成 EncryptedBlob 再分片上传
    if (encryptMeta) response.encrypt_metadata = encryptMeta;

    // OneDrive 直传的收尾回调地址。原版由驱动自己拼（`onedrive.go:167` 调
    // `routes.MasterSlaveCallbackUrl(siteURL, PolicyTypeOd, sessionID, CallbackSecret)`），
    // 路径形状是 `<site>/api/v4/callback/<driver>/<sessionID>/<secret>`。
    // 只有 OneDrive 需此字段，其余驱动不返回 —— 与原版一致。
    if (policy.type === PolicyType.OneDrive) {
      const base = this.ctx.settings.siteUrl.replace(/\/+$/, '');
      response.callback = `${base}/api/v4/callback/onedrive/${sessionId}/${callbackSecret}`;
    }

    return response;
  }

  /** 对象键模板里的 `{path}`：文件所在的网盘目录，以 `/` 结尾。 */
  private dirPathOf(dirUri: URI): string {
    if (dirUri.isRoot) return '';
    // URI.path 是 URL 编码形式（URI.parse 用 new URL()，pathname 里空格等
    // 已被编码）。物理路径必须用解码后的真名，否则编码形式一路带进
    // generateSavePath，按名字寻址的驱动（OneDrive 等）读写两侧解码层数
    // 对不上 → 上传成功、打开 404。生产实测过。
    const p = safeDecodePath(dirUri.path.replace(/\/+$/, ''));
    return `${p}/`;
  }

  /** 策略级限制：单文件大小上限、扩展名黑白名单、名称正则。 */
  private assertPolicyConstraints(policy: StoragePolicyRow, name: string, size: number): void {
    const maxSize = Number(policy.max_size ?? 0);
    if (maxSize > 0 && size > maxSize) {
      throw new AppError(CodeFileTooLarge, `File size exceeds the policy limit of ${maxSize} bytes`);
    }

    const settings = policy.settings ?? {};
    const ext = extOf(name).replace(/^\./, '').toLowerCase();

    if (settings.file_type && settings.file_type.length > 0) {
      const listed = settings.file_type.map((e) => e.replace(/^\./, '').toLowerCase());
      const inList = listed.includes(ext);
      const isDenyList = settings.is_file_type_deny_list === true;
      if (isDenyList ? inList : !inList) {
        throw new AppError(CodeFileTypeNotAllowed, `File type "${ext}" is not allowed by this policy`);
      }
    }

    if (settings.file_regexp) {
      let re: RegExp;
      try {
        re = new RegExp(settings.file_regexp);
      } catch {
        re = /^$/;
      }
      const matches = re.test(name);
      if (settings.is_name_regexp_deny_list ? matches : !matches) {
        throw new AppError(CodeFileTypeNotAllowed, 'File name is not allowed by this policy');
      }
    }
  }

  // -------------------------------------------------------------------------
  // 分片上传
  // -------------------------------------------------------------------------

  /** A storage callback has no login middleware. Authorize the visitor recorded
   * when the share session was created, never the anonymous callback context. */
  private async shareSessionFileSystem(session: UploadSession, refresh: boolean): Promise<FileSystemService> {
    if (!session.visitorId) throw Err.noPermission();
    if (!refresh && this.ctx.user?.id === session.visitorId) return this.fs;
    const visitor = await this.ctx.users.byIdWithGroup(session.visitorId);
    if (!visitor || visitor.status !== 'active') throw Err.noPermission();
    return new FileSystemService(this.ctx.withUser(visitor));
  }

  /**
   * 分享上传会话的状态复验（S15）。
   *
   * 「会话 ID + 回调密钥」只证明会话是这条链路发出的，不证明分享此刻仍然
   * 可写：会话有效期（默认 24h）内分享可能被撤销、改成只读、改密码、加白名单。
   * 重新走一遍 `resolveShare`（存在性 / 属主组权限位 / 白名单 / 密码）再查
   * writable 位，任何一项不满足就拒绝继续写。
   */
  private async assertShareSessionWritable(session: UploadSession, refresh = false) {
    if (!session.shareUri) {
      throw new AppError(CodeUploadSessionExpired, 'Upload session does not carry a share reference');
    }
    let shareUri: URI;
    try {
      shareUri = URI.parse(session.shareUri);
    } catch {
      throw new AppError(CodeUploadSessionExpired, 'Upload session reference is invalid');
    }
    const fs = await this.shareSessionFileSystem(session, refresh);
    const target = await fs.resolve(shareUri);
    const ownerId = await fs.shareWriteOwner(shareUri, true);
    if (
      ownerId !== session.uid || !target || target.id !== session.fileId ||
      target.type !== FileType.File || target.owner_id !== ownerId || target.file_children === null
    ) {
      throw new AppError(CodeNoPermissionErr, 'This share is no longer writable');
    }
    return { parentId: target.file_children, name: target.name };
  }

  /** Once storage has finished, retire a rejected object only on definite
   * loss of access. Failed lookups and rate limits must remain retryable. */
  private async storedShareLocation(session: UploadSession, driver: StorageDriver) {
    try {
      return await this.assertShareSessionWritable(session, true);
    } catch (error) {
      if (error instanceof AppError && [
        CodeNoPermissionErr, CodeShareLinkNotFound, CodeIncorrectPassword, CodePurchaseRequired,
      ].includes(error.code)) {
        await this.discardUploadedSession(session, driver);
      }
      throw error;
    }
  }

  async uploadChunk(
    sessionId: string,
    index: number,
    body: ReadableStream,
    contentLength: number,
    callbackSecret?: string,
  ): Promise<void> {
    const session = await this.loadSession(sessionId);
    if (!session) throw new AppError(CodeUploadSessionExpired, 'Upload session expired');
    // 分享上传的会话 uid 是属主，上传者是访客 —— 这种会话只能靠「会话 ID +
    // 回调密钥」这对随机值来认，别再比对 uid（否则访客传第一片就 403）。
    //
    // S15：原来 viaShare 分支**什么也没校验**，会话 ID 就是能往属主存储写字节
    // 的 bearer 票据；分享被撤销/改成只读后也照写不误。现在每个分片都重验：
    //   1. 回调密钥（创建会话时下发给前端，经 X-Upload-Callback-Secret 传回）；
    //   2. 发起访客与当前登录用户一致；
    //   3. 分享仍有效、仍可写、访客仍能通过访问校验（白名单/密码）。
    if (session.viaShare) {
      if (!callbackSecret || !timingSafeEqual(session.callbackSecret, callbackSecret)) {
        throw new AppError(CodeCredentialInvalid, 'Invalid upload session credential');
      }
      if (!this.ctx.user || session.visitorId !== this.ctx.user.id) {
        throw Err.noPermission();
      }
      await this.assertShareSessionWritable(session);
    } else if (session.uid !== this.ctx.requireUser().id) {
      throw Err.noPermission();
    }

    // 已完成上传的重试（#3648）：提交成功但响应丢失时，客户端会重发最后一片。
    // 此时 multipart 已经 complete，再 writeChunk 会失败或重复写入；直接按
    // 成功收尾并清理会话记录，而不是让重试一路错到底。
    if (await this.isUploadDone(session.id)) {
      await this.deleteSessionRecord(session.id).catch(() => undefined);
      return;
    }

    if (!Number.isInteger(index) || index < 0) {
      throw new AppError(CodeInvalidChunkIndex, 'Invalid chunk index');
    }

    const expectedPlain = this.expectedChunkLength(session, index);
    // AEAD v2 分片存的是密文（每 64KiB 明文多 20 字节帧开销）；分片起点按
    // chunk_size 对齐到 64KiB 帧边界，所以每片密文长度 = aeadCipherLength(明文)。
    const expected =
      expectedPlain !== null && session.aeadUpload ? aeadCipherLength(expectedPlain) : expectedPlain;
    if (expected !== null && contentLength !== expected) {
      throw new AppError(
        CodeInvalidContentLength,
        `Invalid content length: expected ${expected}, got ${contentLength}`,
      );
    }

    const driver = this.ctx.driverFor(session.policy);
    const part = await driver.writeChunk(session, index, body, contentLength);

    // S14：分片到达状态落库（主键 (session_id, chunk_index) 原子 upsert），
    // 不再对 KV 里的整份会话 JSON 做「读 → 改 parts/chunksReceived → 整份写回」。
    // 并发分片各写各的行，不会互相覆盖丢失完成度，也不会丢 multipart 的 part etag。
    await this.recordSessionChunk(session.id, index, part);

    if (await this.isUploadComplete(session)) {
      await this.finishUpload(session);
      // 上传成功后**只清 KV 会话**，绝不能走 `discardSession` ——
      // 那会把刚转正的实体和文件行一起删掉（见该方法注释）。
      await this.deleteSessionRecord(sessionId);
      return;
    }
    // 会话本体（策略、savePath、过期时间等）建会话时写一次即只读，这里不再写回。
  }

  /**
   * OneDrive 直传完成后的回调。对应原版
   * `routers/router.go:497-505` 的 `POST /api/v4/callback/onedrive/:sessionID/:key`
   * → `middleware.UseUploadSession(types.PolicyTypeOd)` → `callback.ProcessCallback`
   * → `manager.CompleteUpload`。
   *
   * 直传模式下字节不经过 Worker，`uploadChunk` 永远收不到最后一片，所以
   * 「实体转正 + 容量记账」只能由客户端打完最后一字节后回调这个端点触发。
   * 授权凭据就是 URL 里的 `key`（等于会话的 `callbackSecret`），
   * 与原版一样做常量时间比较（`middleware/auth.go:208-213`）。
   */
  async completeByCallback(sessionId: string, key: string): Promise<void> {
    const session = await this.loadSession(sessionId);
    if (!session) {
      throw new AppError(CodeUploadSessionExpired, 'Upload session does not exist or expired');
    }
    if (!key || !timingSafeEqual(session.callbackSecret, key)) {
      throw new AppError(CodeCredentialInvalid, 'Invalid callback secret');
    }
    // 分享上传会话：收尾同样重验分享仍可写（S15），撤销/只读后不再转正实体。
    if (session.viaShare) await this.assertShareSessionWritable(session);
    // 原版 `middleware/auth.go:216-218`：策略类型不符报 CodePolicyNotAllowed。
    // S3 系直传（s3/oss/cos/obs/qiniu/ks3）与 OneDrive 一样需要客户端回调转正：
    // 字节不经过 Worker，CompleteMultipartUpload 由前端用预签名 completeURL 完成。
    const S3_FAMILY: string[] = [PolicyType.S3, PolicyType.Oss, PolicyType.Cos, PolicyType.Obs, PolicyType.Qiniu, PolicyType.Ks3];
    if (session.policy.type !== PolicyType.OneDrive && !S3_FAMILY.includes(session.policy.type)) {
      throw new AppError(CodePolicyNotAllowed, 'Policy type mismatch');
    }

    await this.finishUpload(session, true);
    await this.deleteSessionRecord(sessionId);
  }

  /**
   * 期望的分片长度。
   * chunkSize 为 0 表示整文件单次上传，此时只有 index 0 合法，长度等于文件大小。
   */
  private expectedChunkLength(session: UploadSession, index: number): number | null {
    if (session.chunkSize <= 0) {
      if (index !== 0) {
        throw new AppError(CodeInvalidChunkIndex, 'Chunk index cannot be greater than 0');
      }
      return session.size;
    }
    const totalChunks = Math.max(1, Math.ceil(session.size / session.chunkSize));
    if (index >= totalChunks) {
      throw new AppError(CodeInvalidChunkIndex, 'Invalid chunk index');
    }
    const isLast = index === totalChunks - 1;
    return isLast ? session.size - index * session.chunkSize : session.chunkSize;
  }

  private isUploadCompleteTotal(session: UploadSession): number {
    return session.chunkSize <= 0 ? 1 : Math.max(1, Math.ceil(session.size / session.chunkSize));
  }

  /** 该会话是否已经收尾成功（KV 标记，10 分钟窗口，覆盖客户端重试）。 */
  private async isUploadDone(sessionId: string): Promise<boolean> {
    try {
      return Boolean(await kvFor(this.ctx.env, 'upload').get(`upload:done:${sessionId}`));
    } catch {
      return false;
    }
  }

  private async isUploadComplete(session: UploadSession): Promise<boolean> {
    const total = this.isUploadCompleteTotal(session);
    const received = new Set(await this.loadSessionChunkIndexes(session.id));
    for (let i = 0; i < total; i++) {
      if (!received.has(i)) return false;
    }
    return true;
  }

  /** 记一片到达（part 为 multipart 驱动返回的 etag；单块/中转驱动为 null）。 */
  private async recordSessionChunk(
    sessionId: string,
    index: number,
    part: UploadedPart | null,
  ): Promise<void> {
    // R2：缺表部署的运行时兜底（幂等、按 isolate 记忆），保证并发分片进度
    // 落库不会因跳过迁移而整体失败。
    await ensureAuditTables(this.ctx.sql).catch(() => undefined);
    await this.ctx.sql`
      INSERT INTO upload_session_chunks (session_id, chunk_index, part)
      VALUES (${sessionId}, ${index}, ${part ? JSON.stringify(part) : null}::jsonb)
      ON CONFLICT (session_id, chunk_index) DO UPDATE SET
        part = COALESCE(EXCLUDED.part, upload_session_chunks.part)
    `;
  }

  private async loadSessionChunkIndexes(sessionId: string): Promise<number[]> {
    const rows = (await this.ctx.sql`
      SELECT chunk_index FROM upload_session_chunks WHERE session_id = ${sessionId}
    `) as Array<{ chunk_index: number | string }>;
    return rows.map((r) => Number(r.chunk_index));
  }

  private async loadSessionParts(sessionId: string): Promise<UploadedPart[]> {
    const rows = (await this.ctx.sql`
      SELECT part FROM upload_session_chunks
      WHERE session_id = ${sessionId} AND part IS NOT NULL
      ORDER BY chunk_index ASC
    `) as Array<{ part: unknown }>;
    return rows.map((r) =>
      (typeof r.part === 'string' ? JSON.parse(r.part) : r.part) as UploadedPart,
    );
  }

  // -------------------------------------------------------------------------
  // 收尾
  // -------------------------------------------------------------------------

  /** Direct storage callbacks bypass the slave route. A lookup failure must
   * leave the upload retryable. Only a definite denial may retire it. */
  private async checkNodeUpload(
    session: UploadSession, driver: StorageDriver, alreadyStored: boolean,
  ): Promise<UserWithGroup> {
    const [owner, node] = await Promise.all([
      this.ctx.users.byIdWithGroup(session.uid),
      this.ctx.nodes.byId(session.nodeId!),
    ]);
    if (owner && nodeAllowsAccount(node, this.ctx.withUser(owner))) return owner;
    if (alreadyStored) await this.discardUploadedSession(session, driver);
    else await this.discardSession(session);
    throw Err.noPermission();
  }

  private async finishUpload(session: UploadSession, external = false): Promise<void> {
    // 快速重试拦截：已完成过的会话直接跳过（省掉一次远端 completeUpload）。
    // 注意 KV 写是弱一致、且这里是 check-then-set，单独靠它挡不住真并发 ——
    // 防重复容量记账由下面「记账前的 DB 原子抢占」兜底。
    const doneKey = `upload:done:${session.id}`;
    const uploadKv = kvFor(this.ctx.env, 'upload');
    try {
      if (await uploadKv.get(doneKey)) return;
    } catch {
      // 标记读不到就当没完成，照常收尾（不阻断上传）
    }

    const driver = this.ctx.driverFor(session.policy);

    // The pre-commit snapshot distinguishes create from modify events.
    const prev = session.fileId ? await this.ctx.files.byId(session.fileId) : null;
    const hadContent = prev?.primary_entity != null;

    // 分片状态不在 KV 会话里（S14），收尾前从 DB 取回 multipart 的 part 列表。
    const storedParts = await this.loadSessionParts(session.id);
    if (storedParts.length > 0) session.parts = storedParts;

    // A direct or stateless callback reports bytes already written by the
    // client. A revoked node must never trigger server-side completion.
    if (session.nodeId) await this.checkNodeUpload(session, driver, external);
    await driver.completeUpload(session);

    // Direct and node uploads never pass through the Worker. Verify their
    // stored size exactly before publishing, including empty and framed files.
    const isOneDrive = session.policy?.type === PolicyType.OneDrive;
    const expectedStoredSize = session.aeadUpload
      ? aeadCipherLength(session.size)
      : session.size;
    try {
      const meta = await driver.meta(session.savePath);
      if (meta === null) {
        throw new AppError(CodeMetaMismatch, 'Uploaded object is missing at the storage backend');
      }
      if (meta.size !== expectedStoredSize) {
        const mismatch = new AppError(
          CodeMetaMismatch,
          `File size mismatch: expected ${expectedStoredSize}, got ${meta.size}`,
        );
        if (external || !session.size || !Number.isSafeInteger(meta.size) || meta.size < 0) throw mismatch;
        // Keep the existing OneDrive tolerance only for relayed uploads.
        if (!isOneDrive || Math.abs(meta.size - expectedStoredSize) > 1024 * 1024) {
          throw mismatch;
        }
      }
    } catch (e) {
      if (external || e instanceof AppError) {
        throw e;
      }
    }

    // 配额上限按**文件归属人**算。普通上传时就是当前用户（零额外查询）；
    // 分享上传时属主 != 上传者，甚至可能没有登录态（直传回调），必须回查属主。
    // The account or node may change while storage completes the upload.
    const storageOwner = session.nodeId
      ? await this.checkNodeUpload(session, driver, true)
      : session.uid === this.ctx.user?.id
        ? this.ctx.user
        : await this.ctx.users.byIdWithGroup(session.uid);
    if (!storageOwner) throw Err.noPermission();
    const maxStorage = this.ctx.maxStorageFor(storageOwner);

    // A share can change during the final chunk or the storage round trip.
    // Bind the last path check to the same row lock that publishes the file.
    const location = session.viaShare ? await this.storedShareLocation(session, driver) : undefined;
    const result = await this.ctx.entities.commitUpload(session, maxStorage, undefined, location);
    if (result === 'ok' || result === 'duplicate') {
      // 提交成功就立刻打完成标记（不只等到整个收尾结束）：之后的版本裁剪 /
      // 索引 / 通知任何一步失败，客户端重试也会在 uploadChunk 入口快退，
      // 不会再次 completeUpload（已提交的 multipart 会报错）—— #3648。
      try {
        await uploadKv.put(doneKey, '1', { expirationTtl: 600 });
      } catch {
        /* 标记写失败不阻断 */
      }
    }
    if (result === 'duplicate') return;
    if (result === 'stale') {
      if (session.viaShare) await this.discardUploadedSession(session, driver);
      throw new AppError(CodeUploadSessionExpired, 'Upload session is stale');
    }
    if (result === 'quota') {
      await this.discardUploadedSession(session, driver);
      this.ctx.throwCapacity();
    }
    await evictUserCache(session.uid).catch(() => {});
    // 按版本保留策略裁剪历史版本（原版 `dbfs/upload.go:305-351` 的 CapEntities）
    const target = await this.ctx.files.byId(session.fileId);
    if (target) await this.fs.invalidateDirList(session.uid, target.file_children);
    await this.capVersionEntities(session.fileId, session.uid, target?.name ?? null);

    logAudit(this.ctx, 'entity_uploaded', session.uid, {
      name: target?.name,
      size: session.size,
    });

    if (target && this.onUploadFinished) {
      // 钩子抛错不影响上传结果（收尾已经完成，这里只是附加工作）
      try {
        this.onUploadFinished(target);
      } catch (e) {
        console.error('onUploadFinished hook failed', e);
      }
    }

    // 让登录态列目录缓存立刻失效。前端上传完隔 1 秒重拉 GET /file，若缓存
    // 还活着就会拿到旧列表，表现为「上传完要手动刷新整页才看得到新文件」。
    // 必须在这里 bump 而不是只靠 cacheAuthed 的写失效中间件：S3/OSS 等直传的
    // 完成回调是 GET 且没有用户 Authorization，那条中间件够不着。按 uid 而非
    // token hash，是因为回调里没有 Authorization 可算 hash。
    await bumpAuthEpoch(this.ctx.env, String(session.uid));

    // 通知同 isolate 内的 SSE 订阅者（前端文件列表实时刷新）
    if (target) {
      try {
        publish(target.file_children ?? 0, {
          type: hadContent ? 'modify' : 'create',
          file_id: this.ctx.codec.encodeFileID(target.id),
          from: '',
          to: target.name,
        });
      } catch {
        // 事件推送失败不影响上传结果
      }
    }

    // 收尾成功，打上完成标记（后续重复请求可快速跳过）。TTL 10 分钟足够覆盖一次上传的并发窗口。
    try {
      await uploadKv.put(doneKey, '1', { expirationTtl: 600 });
    } catch {
      // 标记写失败不阻断上传
    }
  }

  /**
   * 裁剪文件的历史版本实体。对应原版 `inventory/file.go:856-883` 的 `CapEntities`：
   * 只看 `type = Version` 的实体，按 ID 倒序保留前 `max` 个，其余解除引用。
   * 引用归零的实体同时删除物理对象并回冲用户容量。
   *
   * `max` 的取值照抄原版 `dbfs/upload.go:308-318`：
   *   - 默认 1；
   *   - 用户打开了 `version_retention`、且（`version_retention_ext` 为空或当前文件
   *     扩展名在名单里）时，取 `version_retention_max`，为 0 表示不限制。
   *   注意这两个开关在**用户**的 `settings` 上，不在用户组上。
   */
  private async capVersionEntities(
    fileId: number,
    ownerId: number,
    fileName: string | null,
  ): Promise<void> {
    const owner = await this.ctx.users.byId(ownerId);
    const userSetting = owner?.settings ?? null;

    let max = 1;
    if (userSetting?.version_retention) {
      const extList = userSetting.version_retention_ext ?? [];
      const ext = fileName ? extOf(fileName).slice(1).toLowerCase() : '';
      if (extList.length === 0 || (ext && extList.includes(ext))) {
        const configured = userSetting.version_retention_max ?? 0;
        max = configured === 0 ? Number.MAX_SAFE_INTEGER : configured;
      }
    }

    // Completion order can differ from creation order. Retain the actual primary
    // even when its id is lower than the other versions.
    const file = await this.ctx.files.byId(fileId);
    if (!file?.primary_entity) return;
    const versions = (await this.ctx.entities.listByFile(fileId))
      .filter((e) => e.type === EntityType.Version && e.id !== file.primary_entity && !e.upload_session_id)
      .sort((a, b) => b.id - a.id);
    const detached: number[] = [];
    for (const e of versions.slice(Math.max(0, max - 1))) {
      if (await this.ctx.entities.detachVersion(fileId, e.id)) detached.push(e.id);
    }
    if (!detached.length) return;
    const garbage = await this.ctx.entities.release(detached);
    await this.fs.recycleEntities(garbage.map(e => e.id));
  }

  // -------------------------------------------------------------------------
  // 覆盖内容（PUT /api/v4/file/content）
  // -------------------------------------------------------------------------

  /**
   * 覆盖已有文件的内容。对应原版 `FileUpdateService.PutContent` → `manager.Update`。
   *
   * 原版的语义是**新增一个版本实体**，而不是就地改写：
   *   - 先按 `maxEditSize`（默认 50MB）挡掉超大请求；
   *   - 容量按**新文件全量**预留（旧实体作为历史版本继续占空间）；
   *   - 之后由 `CapEntities` 按用户的版本保留策略裁剪旧版本（见 `capVersionEntities`）。
   *   - 新实体写到**全新的对象键**（`generateSavePath`），旧对象原地不动 ——
   *     否则旧版本行会指向被覆盖后的内容，历史版本就失真了。
   */
  async overwriteContent(
    uri: URI,
    body: ReadableStream,
    length: number,
    mimeType: string,
    options: { ignoreMaxEdit?: boolean; previous?: string } = {},
  ): Promise<void> {
    const user = this.ctx.requireUser();
    const file = await this.fs.mustResolve(uri);
    if (file.type !== FileType.File) {
      throw new AppError(CodeFileNotFound, 'Target is not a file');
    }
    // 可写分享：访客覆盖写与 create 走同一套闸门 —— 以属主身份落盘。原来这里
    // 直接比 `file.owner_id !== user.id`，WebDAV 挂载别人开的可写分享后保存
    // 恒定 40025（文件在属主名下、写的人是访客），网页端能改、DAV 不能改。
    const shareOwner = await this.fs.shareWriteOwner(uri, true);
    if (file.owner_id !== (shareOwner ?? user.id) && !this.ctx.isAdmin) {
      throw new AppError(CodeOwnerOnly, 'Only owner or administrator can perform this action');
    }
    const actorId = file.owner_id;
    const quotaOwner = actorId === user.id ? user : await this.ctx.users.byIdWithGroup(actorId);
    if (!quotaOwner) throw Err.noPermission();
    const maxStorage = this.ctx.maxStorageFor(quotaOwner);
    if (!Number.isSafeInteger(length) || length < 0) throw Err.param('Invalid file size');
    // 乐观锁（原版 UpdateContent 的 previous 参数）：编辑器保存时带上打开时的
    // 实体 hashid，与当前 primary_entity 不一致说明文件已被别人/别的窗口改过
    // → StaleVersion(40076)，前端据此弹「文件已被修改」冲突对话框。
    // 没有这一步，两处同时编辑会静默互相覆盖（后保存者赢）。
    if (options.previous) {
      const prevId = this.ctx.codec.decodeEntityID(options.previous);
      if (prevId === null || prevId !== file.primary_entity) {
        throw new AppError(CodeStaleVersion, 'File has been modified by others');
      }
    }

    // WebDAV 的 PUT 也是覆盖写，但它不该受「在线编辑」的体积限制（上游 WebDAV
    // 直接走 fm.Upload，同样没有 maxEditSize 一说）
    if (!options.ignoreMaxEdit) {
      const maxEdit = this.ctx.settings.getInt('maxEditSize', 52428800);
      if (maxEdit > 0 && length > maxEdit) {
        throw new AppError(
          CodeFileTooLarge,
          `File size exceeds the online edit limit of ${maxEdit} bytes`,
        );
      }
    }

    const policy = await this.ctx.resolvePolicy(file.storage_policy_files);
    // 覆盖写是另一条上传入口（WebDAV PUT、在线编辑），必须过与 createSession
    // 相同的策略约束。原来只有新建会话校验，这里能上传策略禁止的扩展名、
    // 超过 max_size 的文件。WebDAV 因 ignoreMaxEdit 跳过的是「在线编辑体积
    // 上限」，不是策略的 max_size —— 后者由这一行兜住。
    this.assertPolicyConstraints(policy, file.name, length);
    const driver = this.ctx.driverFor(policy);

    // 原版 `Update` 走 `ModeOverwrite`：建**新**实体，旧实体留作历史版本。
    // 容量按新文件全量记账，历史版本的去留交给 `maxEditSize` 之后的 CapEntities。
    if (actorId === user.id) this.ctx.assertCapacity(length);

    const savePath = generateSavePath(policy, {
      uid: actorId,
      originName: file.name,
      originPath: this.dirPathOf(uri.parent()),
    });

    // 覆盖写要保持加密，两种情形都要覆盖到：
    //   1. 原文件已是加密实体（prevEntity.enc_meta）—— 不能编辑一次就降级成明文；
    //   2. 策略开启了 encryption（但非 relay）—— 在加密策略上新建的空文件
    //      （POST /file/create 无实体）首次保存时也要加密。
    // 做法：为本次新版本生成新密钥，把编辑器 / WebDAV 送来的明文流在 Worker 内
    // 加密后再落存储，密钥记到新实体上。
    const prevEntity = file.primary_entity
      ? await this.ctx.entities.byId(file.primary_entity)
      : null;
    const editPolicyRelay =
      policy.settings?.relay === true ||
      policy.type === PolicyType.Upyun ||
      (policy.type === PolicyType.S3 && !policy.access_key);
    const shouldEncrypt =
      !!prevEntity?.enc_meta || (policy.settings?.encryption === true && !editPolicyRelay);
    let encMetaJson: string | null = null;
    let putBody = exactLengthStream(body, length);
    let storedSize = length;
    if (shouldEncrypt) {
      // New content follows the deployment's preference (encryption_aead_v2,
      // default on = chunked AES-256-GCM). CTR stays readable for everything
      // written before the switch; it is only used here when v2 is turned off
      // explicitly, because it is a stream cipher with no integrity at all -
      // anyone who can rewrite storage bytes can flip plaintext bits silently.
      const master = await deriveFileMasterKey(this.ctx.env, this.ctx.settings.secretKey);
      const meta = newEncryptMetadata(String(file.id), this.ctx.settings.getBool('encryption_aead_v2', true));
      const resolved = await resolveFileKey(meta, 'encrypt', master);
      encMetaJson = JSON.stringify(await wrapEncryptMetadata(meta, master));
      if (resolved.kind === 'aead') {
        putBody = encryptAeadStream(putBody, resolved.key, resolved.meta);
        // AEAD frames carry 20 bytes of overhead per 64KiB block, so the stored
        // object is longer than the plaintext the client declared.
        storedSize = aeadCipherLength(length);
      } else {
        putBody = encryptStream(putBody, resolved.key, resolved.iv);
      }
    }

    const sessionId = uuidv4();
    const entity = await this.ctx.entities.create({
      type: EntityType.Version,
      uploadSessionId: sessionId,
      source: savePath,
      size: length,
      policyId: policy.id,
      createdBy: actorId,
      encMeta: encMetaJson,
    });

    // Content-Length 是客户端说的，不能信：声明小值、实际发大流，就能
    // 绕过配额记账（容量按 length 预占，实际写入却是整条流）。长度断言包在
    // 加密之前（plaintext 已被 exactLengthStream 包住），否则 AEAD 的帧开销
    // 会让「收到多少字节」永远对不上声明值。
    try {
      await driver.put(
        { savePath, fileName: file.name, size: storedSize, mimeType, overwrite: false },
        putBody,
        storedSize,
      );
    } catch (error) {
      // A failed PUT can mean that the key already existed. Never delete it.
      await this.ctx.entities.discardPending(entity.id, sessionId).catch(() => {});
      throw error;
    }

    let result;
    try {
      result = await this.ctx.entities.commitUpload({
        fileId: file.id, entityId: entity.id, uid: actorId, id: sessionId, size: length,
      }, maxStorage, options.previous ? file.primary_entity : undefined);
      if (result === 'stale') throw new AppError(CodeStaleVersion, 'File has been modified by others');
    } catch (error) {
      // An ambiguous DB error must not remove an object that actually committed.
      await this.ctx.entities.markRecyclable(entity.id, sessionId).catch(() => {});
      throw error;
    }
    if (result === 'quota') {
      await this.removeRejectedObject(entity.id, sessionId, driver);
      this.ctx.throwCapacity();
    }
    await evictUserCache(actorId).catch(() => {});
    await this.fs.invalidateDirList(actorId, file.file_children);
    // 新旧实体同在一张 file_entities 里，按版本保留策略裁剪（与上传提交同一条路径）
    await this.capVersionEntities(file.id, file.owner_id, file.name);

    // 覆盖写改了文件大小/元数据，登录态列目录缓存同样要失效（DAV PUT 是写请求，
    // cacheAuthed 的写失效能覆盖；但编辑保存等路径统一在这里 bump 更可靠）。
    await bumpAuthEpoch(this.ctx.env, String(file.owner_id));
  }

  // -------------------------------------------------------------------------
  // 取消
  // -------------------------------------------------------------------------

  /**
   * 用户主动取消上传（`DELETE /api/v4/file/upload`，对应原版 `DeleteUploadSession`）。
   *
   * ⚠️ 这个方法会**销毁**会话关联的实体，必要时连文件行一起删 —— 只适用于
   * 「上传没成功、要把半成品清掉」的场景。上传成功后**必须**改用
   * `deleteSessionRecord`，否则会把刚上传好的文件删掉。
   */
  async deleteSession(sessionId: string): Promise<void> {
    const session = await this.loadSession(sessionId);
    // An expired session is not proof of ownership of a client-provided path.
    if (!session) throw new AppError(CodeUploadSessionExpired, 'Upload session expired');
    if (session.viaShare) {
      if (!this.ctx.user || session.visitorId !== this.ctx.user.id) throw Err.noPermission();
    } else if (session.uid !== this.ctx.requireUser().id) {
      throw Err.noPermission();
    }
    await this.discardSession(session);
  }
  /**
   * 丢弃一个上传会话：撤销远端会话、回收占位实体（必要时连文件行）。
   * 公开给从节点回调（`/api/v4/slave/statelessUpload/failed`）用。
   */
  async discardSession(session: UploadSession, cancelRemote = true): Promise<void> {
    // KV can return a stale record after a successful callback. Let the DB
    // arbitrate cancellation before touching the object or its file.
    if (!await this.ctx.entities.discardPending(session.entityId, session.id)) return;
    if (cancelRemote) await this.ctx.driverFor(session.policy).cancelToken(session).catch(() => {});
    await this.clearDiscardedSession(session);
  }

  /** Aborting a token cannot remove a completed OneDrive upload or simple PUT.
   * Retire the pending entity first. If storage is unavailable, its source
   * stays on the zero-reference row for the scheduled collector to retry. */
  private async removeRejectedObject(entityId: number, sessionId: string, driver: StorageDriver): Promise<boolean> {
    const retired = await this.ctx.entities.markRecyclable(entityId, sessionId);
    if (!retired) return false;
    // Retiring this session does not establish exclusive ownership of its
    // storage key. Leave shared or unconfirmed keys for the collector.
    const [candidate] = await this.ctx.entities.recyclableByIds([entityId]).catch(() => []);
    if (!candidate || candidate.source !== retired.source) return true;
    const failed = await driver.delete([retired.source]).catch(() => [retired.source]);
    if (Array.isArray(failed) && !failed.length) await this.ctx.entities.hardDelete([entityId]);
    return true;
  }

  private async discardUploadedSession(session: UploadSession, driver: StorageDriver): Promise<void> {
    if (await this.removeRejectedObject(session.entityId, session.id, driver)) {
      await this.clearDiscardedSession(session);
    }
  }

  private async clearDiscardedSession(session: UploadSession): Promise<void> {
    const parentId = (await this.ctx.files.byId(session.fileId))?.file_children;
    if (session.newFileCreated) {
      await this.ctx.files.deleteEmptyUpload(session.fileId, session.uid);
    }
    if (parentId != null) await this.fs.invalidateDirList(session.uid, parentId);
    await this.deleteSessionRecord(session.id);
  }

  /** 当前用户的上传会话数量（用于后台/调试）。 */
  async listOwnSessionIds(userId: number): Promise<string[]> {
    const list = await kvFor(this.ctx.env, 'upload').list({ prefix: SESSION_PREFIX, limit: 1000 });
    const out: string[] = [];
    for (const key of list.keys) {
      const session = safeJsonParse<UploadSession>(await kvFor(this.ctx.env, 'upload').get(key.name));
      if (session?.uid === userId) out.push(session.id);
    }
    return out;
  }

  // -------------------------------------------------------------------------
  // KV 存取
  // -------------------------------------------------------------------------

  private async saveSession(session: UploadSession): Promise<void> {
    const ttl = Math.max(60, Math.floor((session.expireAt - Date.now()) / 1000) + SENTINEL_MARGIN_MS / 1000);
    await kvFor(this.ctx.env, 'upload').put(`${SESSION_PREFIX}${session.id}`, JSON.stringify(session), {
      expirationTtl: ttl,
    });
  }

  /**
   * 给从节点建上传会话：走与客户端完全相同的约束校验（策略、配额、命名），
   * 但返回**完整会话**而不是客户端响应 —— 节点需要 `save_path`（它要把字节
   * 写到自己磁盘的这个位置）、`chunk_size` 和 `entity_id`。
   */
  async prepareStatelessUpload(params: CreateUploadSessionParams): Promise<UploadSession> {
    const res = await this.createSession(params);
    const session = await this.loadSession(res.session_id);
    if (!session) {
      throw new AppError(CodeUploadSessionExpired, 'Upload session was not persisted');
    }
    return session;
  }

  /**
   * 取上传会话。公开是因为从节点回调（`/api/v4/slave/statelessUpload/complete`）
   * 也要按 id 读会话 —— 那条路的「用户」由节点在 user_id 里声明，鉴权靠节点的
   * HMAC 密钥，所以不能再走 requireUser 的属主校验。
   */
  async loadSession(sessionId: string): Promise<UploadSession | null> {
    // `get(key, 'json')` 对非法 JSON 会抛，脏值应该按「会话不存在」处理
    const raw = await kvFor(this.ctx.env, 'upload').get(`${SESSION_PREFIX}${sessionId}`);
    const session = safeJsonParse<UploadSession>(raw);
    return session && session.expireAt > Date.now() ? session : null;
  }

  /**
   * 从节点回调用的收尾（`POST /api/v4/slave/statelessUpload/complete`）。
   *
   * 与客户端分片上传的收尾是同一条路：实体转正、容量原子预占、清理遗留占位。
   * 区别只在于「字节是谁写的」—— 从节点把文件写在自己的磁盘上，所以这里
   * 不再有分片进度可校验，由调用方保证内容已就位（哨兵校验仍会跑一次
   * `driver.meta` 比对大小）。
   */
  async completeStatelessSession(session: UploadSession): Promise<void> {
    await this.finishUpload(session, true);
    await this.deleteSessionRecord(session.id);
  }

  private async deleteSessionRecord(sessionId: string): Promise<void> {
    await kvFor(this.ctx.env, 'upload').delete(`${SESSION_PREFIX}${sessionId}`);
    // 分片进度行跟着会话一起清（失败不阻断取消/收尾；过期行由 cron 兜底清）。
    await this.ctx.sql`
      DELETE FROM upload_session_chunks WHERE session_id = ${sessionId}
    `.catch(() => undefined);
  }
}

export { SESSION_PREFIX as UPLOAD_SESSION_PREFIX };

/** 「中转上传」判定：策略开了 relay，或驱动不支持直传。 */
export function shouldRelayByPolicy(policy: StoragePolicyRow): boolean {
  return isRelayEnabled(policy.settings);
}

export type { EntityRow, FileRow };
export type { UploadedPart };

/**
 * 把流包成「必须正好 expected 字节」的流。
 *
 * 用途见 `overwriteContent`：写入长度直接决定容量记账，而 `Content-Length`
 * 完全由客户端控制。少了整条失败，多了立刻中断（并 cancel 上游，避免继续读）。
 * AES-CTR 密文与明文等长，所以加密后再包一层不影响长度断言。
 */
function exactLengthStream(
  body: ReadableStream<Uint8Array>,
  expected: number,
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  let seen = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) {
        if (seen !== expected) {
          controller.error(
            new AppError(
              CodeParamErr,
              `Request body length mismatch: declared ${expected}, received ${seen}`,
            ),
          );
          return;
        }
        controller.close();
        return;
      }
      seen += value.byteLength;
      if (seen > expected) {
        await reader.cancel().catch(() => undefined);
        controller.error(
          new AppError(CodeParamErr, 'Request body exceeds the declared Content-Length'),
        );
        return;
      }
      controller.enqueue(value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
}
