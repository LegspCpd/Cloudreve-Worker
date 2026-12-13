/**
 * 主站侧接收从节点调用的接口（`/api/v4/slave/*`）。
 *
 * 对应上游 `routers/router.go` 里 `v4.Group("slave")` + `middleware.SlaveRPCSignRequired()`
 * 那一组。方向与 `lib/nodeRpc.ts` 相反：**从节点打进来**，主站验签后以
 * `user_id`（节点声明的用户）的身份执行文件操作。
 *
 * 信任模型：能签对的只有持有该节点 `slave_key` 的一方。上游把「验签通过」
 * 直接等价于「这台机器可以代表任意 user_id 操作」，这给了节点密钥过大的权限：
 * 密钥一旦泄漏（进日志、进备份、被读走），攻击者就能以任意用户身份建文件、
 * 收尾上传。这里在保持协议兼容的前提下收紧三层：
 *
 *   1. **会话绑定**：`complete` / `failed` 只接受本节点发起的会话
 *      （会话里记了 nodeId），不能替别的节点收尾；user_id 仍要求与会话属主一致。
 *   2. **用户范围**：节点必须在 capabilities 里配 `allowed_users`（JSON 数组），
 *      `prepare` / `create` 只能操作集合内的用户，越界直接拒绝。**默认拒绝**：
 *      未配置时密钥无法代表任何用户（历史行为是放行全站 + 一次性 warn，
 *      密钥泄漏即等于全站沦陷）。需要旧的全局范围时显式配 `["*"]`。
 *   3. **审计**：每次从机操作都记 audit（节点 id + 目标用户 + 端点），
 *      密钥泄漏后至少能查出被用来做了什么。
 *
 * 轮换：管理员改节点的 slave_key 后旧密钥立即失效（验签按库里当前值算）。
 *
 * 实现了四个无状态上传端点（`service/node/rpc.go`）：
 *   PUT  statelessUpload/prepare   建上传会话（建文件行 + 实体行）
 *   POST statelessUpload/complete  收尾：实体转正 + 容量记账
 *   POST statelessUpload/failed    放弃：删会话 + 删占位实体
 *   POST statelessUpload/create    只建一个空文件/目录
 *
 * 为什么需要它们：从节点跑任务（远程下载、打包）时，产物落在**节点自己的
 * 磁盘上，但文件行在主站的库里**。节点必须回头让主站建这些行，否则用户在
 * 网盘里看不到任何东西。
 *
 * 与上游 `initSlaveFileRouter` 的关系：那一组是从机（完整 Cloudreve 实例）
 * 暴露给主站的文件路由，线上用 **gob 编码**的二进制协议。边缘版的从节点不是
 * Cloudreve，而是自建节点，读写/列目录/缩略图/元数据全部走 `lib/nodeRpc.ts` +
 * `storage/nodeRelay.ts` 的 JSON 协议（功能对等，线格式不同）。两边不混用。
 *
 * `GET credential/:id` 已实现：返回本节点名下 OneDrive 策略的 access token
 * （上游 `OauthCredentialService`），细节见路由处的注释。
 */
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { AppBindings } from '../middleware/app';
import { fail, ok } from '../lib/response';
import { AppError, CodeNoPermissionErr, CodeUploadSessionExpired, Err } from '../lib/errors';
import { logAudit, logAuditByEnv } from '../services/audit';
import { PolicyRepo } from '../db/repo';
import { getSql } from '../db';
import { PolicyType } from '../lib/boolset';
import { getStorageDriver } from '../storage';
import { OneDriveDriver } from '../storage/onedrive';
import { verifyNodeSignature } from '../lib/nodeRpc';
import { readBodyLimited } from '../lib/bodyLimit';
import { loadNodeById } from '../db/nodes';
import { loadSettings } from '../settings/provider';
import { HashIDCodec } from '../lib/hashid';
import { JWTService } from '../lib/jwt';
import { AppContext } from '../services/context';
import { FileSystemService } from '../services/fs';
import { UploadService } from '../services/upload';
import { URI } from '../services/uri';

export const slaveRoutes = new Hono<AppBindings>();

/**
 * 验签前能读的正文上限。四个端点只传 JSON 控制消息（prepare / complete /
 * failed / create），1 MiB 足够。限制必须在验签之前 —— 上游 issue #3628。
 */
const MAX_SLAVE_BODY = 1024 * 1024;

// ---------------------------------------------------------------------------
// 验签中间件
// ---------------------------------------------------------------------------

slaveRoutes.use('*', async (c, next) => {
  const nodeId = Number(c.req.header('X-Cr-Node-Id') ?? 0);
  if (!nodeId) return fail(c, Err.param('Unknown node ID'));

  const node = await loadNodeById(c.env, nodeId);
  if (!node || node.type !== 'slave') return fail(c, Err.param('Unknown node ID'));
  if (node.status !== 'active') return fail(c, Err.param(`Node "${node.name}" is suspended`));

  // 正文在这里一次性读走（验签要原文），处理函数从 c.var.slaveBody 取。
  // 上限校验在验签之前，未认证的大请求不能先吃内存（issue #3628）。
  const raw = await readBodyLimited(c.req.raw, MAX_SLAVE_BODY);
  const check = await verifyNodeSignature({
    slaveKey: node.slave_key ?? '',
    method: c.req.method,
    url: c.req.url,
    headers: c.req.raw.headers,
    body: raw,
  });
  if (!check.ok) {
    return fail(c, new AppError(40001, `Node signature check failed: ${check.reason}`));
  }

  c.set('slaveNode', node);
  c.set('slaveBody', raw);
  await next();
});

// ---------------------------------------------------------------------------
// 公共工具
// ---------------------------------------------------------------------------

function bodyOf<T = Record<string, unknown>>(c: Context<AppBindings>): T {
  const raw = c.get('slaveBody') ?? '{}';
  return JSON.parse(raw) as T;
}

/**
 * 节点可操作的用户范围，默认拒绝。
 *
 * 未配 `capabilities.allowed_users` 时一律 403：这条规则以前是「未配 = 全站
 * 放行 + 一次性 warn」，密钥一旦泄漏就等于替任意用户建上传会话、落文件。
 * 要保留旧的全局范围必须在数组里显式写 `"*"`。
 */
function assertUserInNodeScope(c: Context<AppBindings>, userId: number): void {
  const node = c.get('slaveNode');
  const raw = (node?.capabilities ?? '') as string;
  let allowed: unknown = null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    allowed = parsed?.allowed_users ?? null;
  } catch {
    // capabilities 不是 JSON（上游某些版本是别的格式）：同样视为未配置
    allowed = null;
  }
  // Default-deny: a node key without capabilities.allowed_users used to be able
  // to operate on ANY user, so a leaked key compromised every account the
  // protocol can reach. Operators must opt in explicitly - list user ids, or
  // put "*" in the array to accept the old global scope knowingly.
  const list = Array.isArray(allowed) ? allowed : [];
  if (list.map(String).includes('*')) return;
  const ids = list.map((v) => Number(v)).filter((v) => Number.isInteger(v) && v > 0);
  if (ids.length === 0) {
    throw new AppError(
      CodeNoPermissionErr,
      'Node capabilities contain no usable allowed_users - set it to a user id list (or ["*"] to knowingly accept the global scope) before this key can act on behalf of users',
    );
  }
  if (!ids.includes(userId)) {
    throw new AppError(
      CodeNoPermissionErr,
      `Node is not allowed to operate on user ${userId} (node.allowed_users)`,
    );
  }
}

/**
 * 以「节点声明的用户」的身份建一个 AppContext。
 *
 * 用户不存在 / 被软删时抛参数错误 —— 节点拿一个不存在的 user_id 来建文件，
 * 只会造出孤儿行。
 */
async function ctxForNode(c: Context<AppBindings>, userId: number): Promise<AppContext> {
  assertUserInNodeScope(c, userId);
  const settings = await loadSettings(c.env);
  const base = new AppContext(
    c.env,
    settings,
    new HashIDCodec(settings.hashIdSalt),
    new JWTService(settings.secretKey),
  );
  const user = await base.users.byIdWithGroup(userId);
  if (!user) throw Err.param(`User ${userId} not found`);
  return new AppContext(
    c.env,
    settings,
    base.codec,
    base.jwt,
    user,
    undefined,
    base.db,
    base.kv,
  );
}

/** 从请求体里取用户 id；缺省按参数错误处理。 */
function requireUserId(body: Record<string, unknown>): number {
  const id = Number(body.user_id ?? 0);
  if (!Number.isInteger(id) || id <= 0) throw Err.param('user_id is required');
  return id;
}

/**
 * 目标 URI。上游 `UploadRequest.Props.Uri` 是 `*URI`（内部包 `*url.URL`），
 * 序列化出来是个对象；`StatelessCreateFileService.Path` 则是字符串。
 * 两种都接，取到字符串即可。
 */
function uriStringOf(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const inner = obj.U;
    if (typeof inner === 'string') return inner;
    if (inner && typeof inner === 'object') {
      const u = inner as Record<string, unknown>;
      if (typeof u.Scheme === 'string' && typeof u.Path === 'string') {
        return `${u.Scheme}://${String(u.Host ?? '')}${u.Path}`;
      }
    }
    if (typeof obj.path === 'string') return obj.path;
  }
  throw Err.param('uri is required');
}

// ---------------------------------------------------------------------------
// 无状态上传
// ---------------------------------------------------------------------------

/**
 * 建上传会话。对应 `node.StatelessPrepareUpload`。
 *
 * 请求体（上游 `fs.StatelessPrepareUploadService`）：
 *   { upload_request: { props: { uri, size, mime_type, save_path } }, user_id }
 *
 * 响应：上传会话（Go 字段名，节点按同样形状回传 complete）。
 */
slaveRoutes.put('/statelessUpload/prepare', async (c) => {
  try {
    const body = bodyOf<{ upload_request?: Record<string, unknown>; user_id?: number }>(c);
    const userId = requireUserId(body as Record<string, unknown>);
    const req = body.upload_request ?? {};
    const props = (req.props as Record<string, unknown>) ?? {};
    const uri = uriStringOf(props.uri ?? req.uri);
    const size = Number(props.size ?? req.size ?? 0);

    const ctx = await ctxForNode(c, userId);
    const upload = new UploadService(ctx, new FileSystemService(ctx));
    const node = c.get('slaveNode');
    // createSession 的响应里带 S3 系直传凭据（upload_urls / ak / keyTime /
    // completeURL），内部会话对象带 SavePath / ChunkSize。转码任务要直接把
    // 产物 PUT 进对象存储桶（不落节点磁盘），所以两类字段都要透传。
    const credential = await upload.createSession({
      uri,
      size,
      ...(node?.id ? { nodeId: node.id } : {}),
      ...(props.mime_type !== undefined ? { mimeType: String(props.mime_type) } : {}),
      ...(props.last_modified !== undefined ? { lastModified: Number(props.last_modified) } : {}),
      ...(props.policy_id !== undefined ? { policyId: String(props.policy_id) } : {}),
    });
    const session = await upload.loadSession(credential.session_id);
    if (!session) {
      throw new AppError(CodeUploadSessionExpired, 'Upload session was not persisted');
    }

    logAudit(ctx, 'slave_upload_prepare', userId, {
      node_id: node?.id ?? 0, uri, size, session_id: session.id,
    });

    // 回给节点的形状与我们从主站发给从节点的一致（Go 字段名），节点照抄回传即可。
    // `Props.SavePath` 是关键：节点要把字节写到自己磁盘的这个位置。
    // `Props.UploadUrls` 等直传凭据只在 S3 系直传策略上有值 —— 节点把它们
    // 当普通预签名 URL 用（PUT 一个文件），写完照常走 complete 或回调端点。
    return ok(c, {
      UID: session.uid,
      FileID: session.fileId,
      EntityID: session.entityId,
      CallbackSecret: session.callbackSecret,
      ChunkSize: session.chunkSize,
      NewFileCreated: session.newFileCreated,
      Props: {
        Uri: uri,
        Size: session.size,
        UploadSessionID: session.id,
        SavePath: session.savePath,
        MimeType: session.mimeType,
        ExpireAt: new Date(session.expireAt).toISOString(),
        ClientSideEncrypted: false,
        ...(credential.upload_urls?.length ? { UploadUrls: credential.upload_urls } : {}),
        ...(credential.credential ? { Credential: credential.credential } : {}),
        ...(credential.ak ? { Ak: credential.ak } : {}),
        ...(credential.keyTime ? { KeyTime: credential.keyTime } : {}),
        ...(credential.completeURL ? { CompleteURL: credential.completeURL } : {}),
        ...(credential.callback ? { Callback: credential.callback } : {}),
        // 策略类型（local/s3/oss/...）：节点据此选收尾路径 —— 直传型 PUT 后
        // 调 /callback/<driver>/...，中转型写 SavePath 后调 statelessUpload/complete。
        Driver: credential.storage_policy?.type ?? '',
      },
    });
  } catch (e) {
    return fail(c, e);
  }
});

/**
 * 收尾。对应 `node.StatelessCompleteUpload`：节点把字节写完后调这个，
 * 主站做实体转正 + 容量记账。
 */
slaveRoutes.post('/statelessUpload/complete', async (c) => {
  try {
    const body = bodyOf<{ upload_session?: Record<string, unknown>; user_id?: number }>(c);
    const userId = requireUserId(body as Record<string, unknown>);
    const raw = body.upload_session ?? {};
    const sessionId = String((raw.Props as Record<string, unknown> | undefined)?.UploadSessionID ?? '');
    if (!sessionId) throw Err.param('upload_session is required');

    const ctx = await ctxForNode(c, userId);
    const upload = new UploadService(ctx, new FileSystemService(ctx));
    const session = await upload.loadSession(sessionId);
    if (!session) throw Err.param('Upload session not found or expired');
    if (session.uid !== userId) throw Err.noPermission();
    // 会话绑定：只认本节点发起的会话。节点密钥泄漏也不能替别的节点收尾，
    // 影响面被限制在「它自己能 prepare 的范围」内。
    const node = c.get('slaveNode');
    // 必须是本节点发起的会话。`!session.nodeId` 也要拒绝：那是浏览器直接发起的
    // 上传会话，允许节点替它收尾等于把「任何拿到 session id 的节点」变成通用写入端。
    if (!session.nodeId || session.nodeId !== node?.id) {
      logAudit(ctx, 'slave_scope_denied', userId, {
        node_id: node?.id ?? 0, session_id: sessionId, session_node: session.nodeId ?? 0,
      });
      throw new AppError(CodeNoPermissionErr, 'Upload session belongs to another node');
    }

    await upload.completeStatelessSession(session);
    logAudit(ctx, 'slave_upload_complete', userId, {
      node_id: node?.id ?? 0, session_id: sessionId, file_id: session.fileId,
    });
    return ok(c, { id: session.fileId });
  } catch (e) {
    return fail(c, e);
  }
});

/** 放弃上传。对应 `node.StatelessOnUploadFailed`。 */
slaveRoutes.post('/statelessUpload/failed', async (c) => {
  try {
    const body = bodyOf<{ upload_session?: Record<string, unknown>; user_id?: number }>(c);
    const userId = requireUserId(body as Record<string, unknown>);
    const raw = body.upload_session ?? {};
    const sessionId = String((raw.Props as Record<string, unknown> | undefined)?.UploadSessionID ?? '');
    if (!sessionId) throw Err.param('upload_session is required');

    const ctx = await ctxForNode(c, userId);
    const upload = new UploadService(ctx, new FileSystemService(ctx));
    const session = await upload.loadSession(sessionId);
    if (!session) return ok(c);
    if (session.uid !== userId) throw Err.noPermission();
    const node = c.get('slaveNode');
    if (!session.nodeId || session.nodeId !== node?.id) {
      logAudit(ctx, 'slave_scope_denied', userId, {
        node_id: node?.id ?? 0, session_id: sessionId, session_node: session.nodeId ?? 0,
      });
      throw new AppError(CodeNoPermissionErr, 'Upload session belongs to another node');
    }
    await upload.discardSession(session);
    logAudit(ctx, 'slave_upload_failed', userId, {
      node_id: node?.id ?? 0, session_id: sessionId,
    });
    return ok(c);
  } catch (e) {
    return fail(c, e);
  }
});

/**
 * 只建一个空文件/目录。对应 `node.StatelessCreateFile`。
 */
slaveRoutes.post('/statelessUpload/create', async (c) => {
  try {
    const body = bodyOf<{ path?: string; type?: number; user_id?: number }>(c);
    const userId = requireUserId(body as Record<string, unknown>);
    const path = String(body.path ?? '');
    if (!path) throw Err.param('path is required');

    const ctx = await ctxForNode(c, userId);
    const fs = new FileSystemService(ctx);
    await fs.create(URI.parse(path), body.type === 1 ? 'folder' : 'file');
    logAudit(ctx, 'slave_file_create', userId, {
      node_id: c.get('slaveNode')?.id ?? 0, path, type: body.type === 1 ? 'folder' : 'file',
    });
    return ok(c);
  } catch (e) {
    return fail(c, e);
  }
});

/**
 * 从节点获取主站存储策略的 OAuth 凭据（上游 `GET slave/credential/:id`，
 * 对应 `node.OauthCredentialService`）。
 *
 * 语义：从节点跑远程下载 / 打包任务时要**直连第三方云盘**，而刷新令牌只有
 * 主站库里有，所以主站把当前有效的 access token 递过去。返回形状与上游
 * `CredentialResponse` 一致：`{ token, expire_at }`（expire_at 是 Unix 秒）。
 *
 * 比上游多一道闸：**只发本节点名下的策略**（`storage_policies.node_id`）。
 * 上游验签通过就发任意 id 的 token —— 一次节点密钥泄漏等于交出全站云盘授权，
 * 而节点本来也用不到别人的策略。把策略绑到节点（策略编辑页的「从机节点」）
 * 即可，判定与 `driverFor` 里 local/remote 同源。
 */
slaveRoutes.get('/credential/:id', async (c) => {
  try {
    const node = c.get('slaveNode');
    const id = Number(c.req.param('id'));
    if (!Number.isInteger(id) || id <= 0) throw Err.param('Invalid policy ID');

    const policies = new PolicyRepo(getSql(c.env));
    const policy = await policies.byId(id);
    if (!policy) throw Err.notFound('Credential not found');
    if (policy.node_id !== node?.id) {
      throw new AppError(CodeNoPermissionErr, `Policy ${id} does not belong to this node`);
    }
    if (policy.type !== PolicyType.OneDrive) {
      // S3 系是 AK/SK，本来就在策略行里，节点自己读同一行就行，不需要这个 RPC。
      throw Err.param('Credential is only available for OneDrive policies');
    }

    const driver = getStorageDriver(c.env, policy);
    if (!(driver instanceof OneDriveDriver)) {
      throw Err.param('Credential is only available for OneDrive policies');
    }
    const cred = await driver.obtainCredential();

    logAuditByEnv(c.env, (p) => c.executionCtx?.waitUntil?.(p), 'slave_credential_issued', null, {
      node_id: node?.id ?? 0,
      policy_id: id,
    });
    return ok(c, cred);
  } catch (e) {
    return fail(c, e);
  }
});
