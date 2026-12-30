/**
 * 请求级应用上下文：把 env、设置、仓储、当前用户打包在一起，
 * 服务层通过它访问一切依赖（相当于原版的 dependency.Dep）。
 */
import type { Env } from '../env';
import type { SettingsProvider } from '../settings/provider';
import type { HashIDCodec } from '../lib/hashid';
import type { JWTService } from '../lib/jwt';
import { checkScope } from '../lib/jwt';
import { parseSettingBool } from '../lib/settingValues';
import { Signer } from '../lib/sign';
import {
  DirectLinkRepo,
  EntityRepo,
  FileRepo,
  GroupRepo,
  MetadataRepo,
  PolicyRepo,
  ShareRepo,
  TaskRepo,
  NodeRepo,
  UserRepo,
  DavAccountRepo,
  PasskeyRepo,
} from '../db/repo';
import { resolveDb, resolveDomainHandle, noteDomainFailure, noteDomainSuccess, type DbHandle } from '../db/shard';
import type { Sql } from '../db/index';
import { toBytes } from '../db/index';
import { defaultKvBundle, type KvBundle } from '../lib/kvRouter';
import type { GroupRow, StoragePolicyRow, UserRow, UserWithGroup } from '../db/types';
import { AppError, CodeGroupNotAllowed, CodeNoPermissionErr } from '../lib/errors';
import { BooleanSet, GroupPermission } from '../lib/boolset';
import { getStorageDriver, isPolicyTypeSupported } from '../storage';
import { isLoadBalancePolicy, pickSlavePolicy } from '../storage/loadBalance';
import { normalizePolicy } from '../db/repo';
import { coloCacheGetJson, coloCachePutJson } from '../lib/coloCache';
import { beginRefill } from '../lib/cacheFence';
import type { StorageDriver } from '../storage/types';

/**
 * 匿名用户组 ID。取自原版 `inventory/group.go:19`（`AnonymousGroupID = 3`）。
 * 未登录访问分享时，权限判定用的是这个组的位集。
 */
export const AnonymousGroupID = 3;

/** 把用户组的 `permissions` 列（bytea：Buffer / Uint8Array / 缓存 JSON 形态）转成位集。 */
export function permissionsOf(group: GroupRow): BooleanSet {
  return new BooleanSet(toBytes(group.permissions));
}

export class AppContext {
  readonly users: UserRepo;
  readonly groups: GroupRepo;
  /**
   * `metadata` 表是否落在独立的域库（配置了 `DATABASE_URL_3` 且健康）。
   * 跨库没法 JOIN，搜索时要先用 `metadata.fileIdsMatching` 预解析候选 id。
   */
  readonly metadataDomainSeparated: boolean;
  readonly policies: PolicyRepo;
  readonly files: FileRepo;
  readonly entities: EntityRepo;
  readonly shares: ShareRepo;
  readonly metadata: MetadataRepo;
  readonly directLinks: DirectLinkRepo;
  readonly tasks: TaskRepo;
  readonly nodes: NodeRepo;
  readonly davAccounts: DavAccountRepo;
  readonly passkeys: PasskeyRepo;
  /** URL / 请求签名器，密钥与 JWT 共用站点 secret */
  readonly signer: Signer;

  /**
   * 本次请求的客户端 IP。路由中间件在构造后写入（服务层拿不到 Request）。
   * 目前只用于分享密码的失败计数限速。
   */
  clientIp = 'unknown';

  constructor(
    readonly env: Env,
    readonly settings: SettingsProvider,
    readonly codec: HashIDCodec,
    readonly jwt: JWTService,
    readonly user?: UserWithGroup,
    /**
     * OAuth 客户端 token 的 scopes（内置登录 token 没有，视为不限）。
     * 对应上游 `auth.GetScopesFromContext`。
     */
    readonly scopes?: string[],
    /**
     * 本次请求绑定的数据库。缺省（单库部署 / 老调用点）自动解析主库。
     *
     * 显式传入的意义在于**同一个 ctx 一定只打一个库**：11 个 repo 共享
     * 同一个 `Sql` 实例，任何一处都无法偷偷切库。多库同步、故障切换
     * 这些需要指定库的场景也靠这个入口注入。
     */
    readonly db: DbHandle = resolveDb(env),
    /** 已解析的 KV 角色（见 lib/kvRouter.ts）。缺省走主库那套。 */
    readonly kv: KvBundle = defaultKvBundle(env),
  ) {
    const sql = db.sql;
    this.users = new UserRepo(sql);
    this.groups = new GroupRepo(sql);
    this.policies = new PolicyRepo(sql);
    this.files = new FileRepo(sql);
    this.entities = new EntityRepo(sql);
    this.shares = new ShareRepo(sql);
    // 元数据域：配了 DATABASE_URL_3 时 metadata 落在独立库（分摊主库读写，
    // 见 db/shard.ts resolveDomainHandle）；未配置回退主库，零行为差异。
    // 查询失败且当前在域库上 → 记 30s 降级（本 isolate 后续直接走主库），
    // 并**立即落主库重跑一次**：主库的 metadata 表 schema 永远保留（迁移
    // 只搬数据不删表），搬迁未完成时主库仍有全量数据；即使搬迁已完成、
    // 主库侧被清空，回退也只是「元数据不显示」，而不是让用户看到一个 500。
    const metaHandle = resolveDomainHandle(env, 'metadata');
    // 是否真的分域（`index === 0` 表示回退主库）。跨库搜索要靠它决定走哪条路。
    this.metadataDomainSeparated = metaHandle.index !== 0;
    const metadataRepo = new MetadataRepo(metaHandle.sql);
    const primaryMetadata = new MetadataRepo(sql);
    this.metadata = new Proxy(metadataRepo, {
      get(target, prop) {
        const value = Reflect.get(target, prop);
        if (typeof value !== 'function' || metaHandle.degraded) return value;
        return async (...args: unknown[]) => {
          try {
            const out = await (value as (...a: unknown[]) => unknown).apply(target, args);
            // Clear a previous 30s degrade window as soon as the domain answers again.
            noteDomainSuccess('metadata');
            return out;
          } catch (e) {
            noteDomainFailure('metadata');
            console.error('metadata domain query failed, falling back to primary:', e instanceof Error ? e.message : String(e));
            const fallback = Reflect.get(primaryMetadata, prop);
            if (typeof fallback === 'function') {
              return await (fallback as (...a: unknown[]) => unknown).apply(primaryMetadata, args);
            }
            throw e;
          }
        };
      },
    });
    this.directLinks = new DirectLinkRepo(sql);
    this.tasks = new TaskRepo(sql);
    this.nodes = new NodeRepo(sql);
    this.davAccounts = new DavAccountRepo(sql);
    this.passkeys = new PasskeyRepo(sql);
    this.signer = new Signer(settings.secretKey);
  }

  /** 当前绑定的数据库客户端。需要写裸 SQL 的服务从这里取，不要自己 getSql(env)。 */
  get sql(): Sql {
    return this.db.sql;
  }

  /** 当前用户必须存在，否则抛 401。 */
  requireUser(): UserWithGroup {
    if (!this.user) {
      throw new AppError(401, 'Unauthorized action');
    }
    return this.user;
  }

  /**
   * 以指定用户身份派生一个上下文（共享全部 repo/绑定，仅替换 user）。
   * 用于「签名 URL 匿名访问但要按原请求者权限执行」的场景，
   * 例如打包下载：会话里存了 requester_id，取包时恢复其身份。
   * 对应上游 `GetLoginUserByID`（service/explorer/file.go:66）。
   */
  withUser(user: UserWithGroup): AppContext {
    const clone = Object.create(AppContext.prototype) as AppContext;
    Object.assign(clone, this, { user });
    return clone;
  }

  /** 当前用户所属组的权限位集。 */
  get groupPermissions(): BooleanSet {
    return permissionsOf(this.requireUser().group);
  }

  /**
   * 读取当前用户所属组的原生设置对象（未登录返回 null）。
   *
   * 组级 Pro 设置（share_free / esclate_anonymity / folder_direct_link /
   * migrate_policy / allowed_nodes / allow_select_node / default_pinned 等）
   * 存在 `groups.settings` JSON 里，读取时兼容布尔、数字、字符串三种写法。
   */
  get groupSettings(): Record<string, unknown> | null {
    const raw = this.user?.group?.settings;
    return raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  }

  /** 组级布尔设置；键不存在或值不可解析时返回 `fallback`。 */
  groupSettingBool(key: string, fallback = false): boolean {
    return parseSettingBool(this.groupSettings?.[key], fallback);
  }

  /** 组级整数设置；键不存在 / NaN 时返回 `fallback`。 */
  groupSettingInt(key: string, fallback = 0): number {
    const raw = this.groupSettings?.[key];
    if (raw === undefined || raw === null || raw === '') return fallback;
    const n = Number(raw);
    return Number.isFinite(n) ? n : fallback;
  }

  /** 组级数字数组设置（如 allowed_nodes / default_pinned）；解析失败返回空数组。 */
  groupSettingIdList(key: string): number[] {
    const raw = this.groupSettings?.[key];
    if (!Array.isArray(raw)) return [];
    return raw
      .map((v) => Number(v))
      .filter((v) => Number.isInteger(v) && v > 0);
  }

  /** 是否匿名（未登录）请求。 */
  get isAnonymous(): boolean {
    return !this.user;
  }

  /**
   * 匿名组的权限位集。同一请求内只查一次库。
   * 对应原版 `userClient.AnonymousUser()` 拿到的那个组的权限。
   */
  anonymousPermissions(): Promise<BooleanSet> {
    if (!this.anonymousPermissionsPromise) {
      this.anonymousPermissionsPromise = this.groups
        .byId(AnonymousGroupID)
        .then((group) => (group ? permissionsOf(group) : new BooleanSet()));
    }
    return this.anonymousPermissionsPromise;
  }

  /**
   * 当前访问者的权限位集：登录用户取所属组，未登录取匿名组。
   * share navigator 的 `GroupPermissionShareDownload` 判定用它。
   */
  viewerPermissions(): Promise<BooleanSet> {
    return this.user ? Promise.resolve(permissionsOf(this.user.group)) : this.anonymousPermissions();
  }

  private anonymousPermissionsPromise?: Promise<BooleanSet>;

  requireGroupPermission(flag: number, msg = 'Group not allowed to perform this action'): void {
    if (!this.groupPermissions.enabled(flag)) {
      throw new AppError(CodeGroupNotAllowed, msg);
    }
  }

  requireAdmin(): void {
    if (!this.groupPermissions.enabled(GroupPermission.IsAdmin)) {
      throw new AppError(CodeNoPermissionErr, 'Admin required');
    }
  }

  get isAdmin(): boolean {
    if (!this.user) return false;
    return permissionsOf(this.user.group).enabled(GroupPermission.IsAdmin);
  }

  /** 当前用户可用的存储策略：优先取用户组绑定的，否则取默认策略。 */
  async resolvePolicy(policyId?: number | null): Promise<StoragePolicyRow> {
    if (policyId) {
      const policy = await this.policies.byId(policyId);
      if (!policy) {
        throw new AppError(40035, 'Storage policy not found');
      }
      // 负载均衡虚拟策略：展开并按算法挑一个实际 slave，落盘记录 slave。
      if (isLoadBalancePolicy(policy)) return pickSlavePolicy(this, policy);
      if (!isPolicyTypeSupported(policy.type)) {
        throw new AppError(40006, `Storage policy type "${policy.type}" is not supported`);
      }
      return policy;
    }

    const user = this.requireUser();
    const groupPolicyId = user.group.storage_policy_id;
    if (groupPolicyId) {
      const policy = await this.policies.byId(groupPolicyId);
      if (policy) {
        if (isLoadBalancePolicy(policy)) return pickSlavePolicy(this, policy);
        if (isPolicyTypeSupported(policy.type)) return policy;
      }
    }

    const fallback = await this.policies.defaultPolicy();
    if (!fallback) {
      throw new AppError(40035, 'No storage policy is configured');
    }
    if (isLoadBalancePolicy(fallback)) return pickSlavePolicy(this, fallback);
    if (!isPolicyTypeSupported(fallback.type)) {
      throw new AppError(40006, `Storage policy type "${fallback.type}" is not supported`);
    }
    return fallback;
  }

  /**
   * 用户组的全部可用策略（edge 自建 Pro 功能：组多策略）。
   * 按组关联表取全量并过滤掉类型不支持的驱动；组没绑任何策略时
   * 回落到 resolvePolicy 的默认链。user 缺省时取当前请求用户
   * （列表下发策略跟随**目录属主**，所以要显式传属主）。
   *
   * 策略行按 id 批量取（1 次查询），不再逐个 `byId` —— 列表接口对每个
   * 请求都要走这条路，组绑 N 个策略时原来要 N+1 次往返（每次 ~300ms）。
   */
  async groupPolicies(user?: UserRow): Promise<StoragePolicyRow[]> {
    const u = user ?? this.requireUser();
    // 见函数尾部的写入点：300s colo 缓存，命中零往返。
    const cached = await coloCacheGetJson<Record<string, unknown>[]>(`grouppol:${u.group_users}`, 300);
    if (cached) return cached.map((r) => normalizePolicy(r));
    // 回填栅栏：拼装期间若有人改了组绑定或策略并失效，别把旧视图写回 colo。
    // 用 DB 代际栅栏（不只是进程内）：Vercel Runtime Cache 是区域内跨实例
    // 共享的，别的实例的失效只有 DB 版本号能让本实例的在途回填自我否决。
    // 域名必须与 repo.ts 的 GROUP_POLICY_FENCE 一致。
    const fence = await beginRefill(this.sql, 'group-policy');
    const ids = await this.groups.listPolicyIds(u.group_users);
    const rows = (await this.policies.byIds(ids)) as StoragePolicyRow[];
    // 负载均衡虚拟策略不下发：展开成 slave 并集（去重、过滤无驱动的类型），
    // 用户上传器看到的永远是具体策略；assertPolicyAllowed 基于本方法，
    // 所以 slave id 也被自动放行。
    const out = new Map<number, StoragePolicyRow>();
    for (const p of rows) {
      if (isLoadBalancePolicy(p)) {
        const slaves = await this.policies.byIds(
          p.settings?.slave_policy_ids?.map(Number).filter((n) => Number.isInteger(n) && n > 0) ?? [],
        );
        for (const s of slaves) {
          if (isPolicyTypeSupported(s.type)) out.set(s.id, s);
        }
      } else if (isPolicyTypeSupported(p.type)) {
        out.set(p.id, p);
      }
    }
    const policies = Array.from(out.values());
    // 组→策略集的 colo 级缓存（300s，管理端改绑定时主动清）：列目录、上传、
    // assertPolicyAllowed 每个请求都要走这里，没有缓存就是每请求一跳跨区查询。
    // 存原始行 JSON，读出来重新 normalize（Date 字段要从字符串复原）。
    if (policies.length > 0) {
      // await：void 的写会与紧随其后的失效删除竞争，谁后落地谁赢。
      // 跨实例栅栏在写前再确认一次（读库期间别的节点可能刚改过绑定/策略）。
      if (fence.valid() && (await fence.validDb(this.sql))) {
        await coloCachePutJson(`grouppol:${u.group_users}`, policies, 600);
      }
      return policies;
    }
    // 组没绑任何策略（或绑的全被删了）。这里要和 resolvePolicy 的默认链保持
    // 一致：站点存在默认策略时，组内的上传也该走它 —— 原来这里直接返回空集，
    // 于是「后台明明有策略、组没显式绑定」的部署连文件都传不了（40035），
    // 与 resolvePolicy 的行为互相矛盾。
    try {
      return [await this.resolvePolicy(null)];
    } catch (e) {
      // 只吞「没有策略」这一种；登录态等其它错误照旧往上抛。
      if (e instanceof AppError && e.code === 40035) return [];
      throw e;
    }
  }

  /** 校验 policyId 属于当前用户组的策略集；不属于抛 40035。 */
  async assertPolicyAllowed(policyId: number): Promise<StoragePolicyRow> {
    // 必须基于**当前用户**的策略集，不能无参调用 —— 无参会落到匿名兜底分支，
    // 让组未绑定策略的用户意外获得默认策略的上传权限。
    const allowed = await this.groupPolicies(this.requireUser());
    const hit = allowed.find((p) => p.id === policyId);
    if (!hit) throw new AppError(40035, 'Storage policy not allowed for this group');
    return hit;
  }

  /**
   * 从**已取到的**策略集里挑出用户当前选中的上传策略（未选/失效时取第一个）。
   *
   * 纯函数版本 —— 调用方已经拿到 `groupPolicies()` 结果时用它，避免
   * `preferredPolicy()` 内部再查一次组策略（列表接口原来就重复查了）。
   * `ListResponse.storage_policy` 的取法必须与 `preferredPolicy()` 完全一致，
   * 否则前端展示的策略与实际落盘策略会对不上。
   */
  pickPreferredPolicy(
    allowed: StoragePolicyRow[],
    settings?: UserRow['settings'],
  ): StoragePolicyRow {
    const want = settings?.upload_policy_id;
    if (want != null) {
      const hit = allowed.find((p) => p.id === Number(want));
      if (hit) return hit;
    }
    // 组没绑任何存储策略（或绑定的全被删了）：必须抛明确业务错误，
    // 否则调用方拿到 undefined 再读 policy.max_size 会 50001 内部错误。
    if (!allowed.length) {
      // 文案要覆盖两种完全不同的现场：①站点一条策略都没有（管理员还没配）；
      // ②站点有策略，但当前用户组没绑（也是管理员要动的）。只说「组没策略」
      // 会让①的管理员去翻组设置，找不到问题在哪。
      throw new AppError(
        40035,
        'No storage policy is available for this account: the site has no usable storage policy, or your group has none bound. ' +
          'Ask an administrator to add a storage policy and assign it to your group',
      );
    }
    return allowed[0]!;
  }

  /** 用户在组策略集里当前选中的上传策略（未选/失效时取第一个）。 */
  async preferredPolicy(user?: UserRow): Promise<StoragePolicyRow> {
    const u = user ?? this.requireUser();
    const allowed = await this.groupPolicies(u);
    return this.pickPreferredPolicy(allowed, u.settings);
  }

  driverFor(policy: StoragePolicyRow): StorageDriver {
    return getStorageDriver(this.env, policy);
  }

  /** 用户容量上限；返回 null 表示不限量。含购买容量包（未过期部分）。 */
  get maxStorage(): number | null {
    return this.maxStorageFor(this.requireUser());
  }

  /**
   * 指定用户的容量上限。
   *
   * 拆出来是因为收尾回调、分享上传这些路径上「上传者」和「文件归属人」不是
   * 同一个人：可写分享里访客上传的文件记在属主名下，配额也得按属主算，
   * 否则会拿访客（甚至匿名）的上限去卡属主的空间。
   */
  maxStorageFor(user: UserWithGroup): number | null {
    const base =
      user.group.max_storage === null || user.group.max_storage === undefined
        ? null
        : Number(user.group.max_storage);
    // 购买的容量包（edge 自建 Pro 功能）：叠加在组上限之上；
    // 过期包在读时直接过滤，不需要后台清理任务。
    const packs = Array.isArray(user.settings?.quota_packs) ? user.settings!.quota_packs! : [];
    const now = Date.now();
    const bonus = packs
      .filter((p) => p && (!p.expire_at || new Date(p.expire_at).getTime() > now))
      .reduce((sum, p) => sum + Math.max(0, Number(p.size ?? 0)), 0);
    if (base === null) return null; // 组不限量时叠加无意义
    return base + bonus;
  }

  /** 已用容量。 */
  get usedStorage(): number {
    return Number(this.requireUser().storage ?? 0);
  }

  /**
   * 容量预检：超出上限抛 40051。
   *
   * 只是「早失败」的快速通道 —— 它读的是请求开始时加载的用户快照，并发下
   * 两个上传都能通过。真正的把关在写入侧的 DB 原子预占
   * （`UserRepo.reserveStorage`），见 `throwCapacity`。
   */
  assertCapacity(additional: number): void {
    const max = this.maxStorage;
    if (max === null || max <= 0) return; // 不限量
    if (this.usedStorage + additional > max) this.throwCapacity();
  }

  /**
   * 配额不足：触发一次配额通知（若有）后抛 40051。
   *
   * 原子预占失败（DB 判定 storage + size 超上限）也走这里，保证两条路径的
   * 错误码与通知行为一致。
   */
  throwCapacity(): never {
    // 对应原版 Pro 的「存储配额超出」通知（mail_exceed_quota_template）：
    // 由中间件注入 notifier，fire-and-forget 发信（限频在 notifier 内做），
    // 绝不能阻塞或影响这次必然失败的请求。
    try {
      this.onQuotaExceeded?.(this.requireUser());
    } catch {
      /* 通知失败不影响业务错误抛出 */
    }
    throw new AppError(40051, 'Insufficient capacity');
  }

  // -------------------------------------------------------------------------
  // OAuth scope
  // -------------------------------------------------------------------------

  /**
   * 当前 token 是否覆盖所需 scope。写权限隐式包含对应读权限，且内置登录
   * （非 OAuth 客户端签发的 token，`scopes` 为 undefined）一律放行。
   *
   * 对应上游 `middleware.RequiredScopes` / `types.CheckScope`。
   */
  hasScopes(required: string[]): boolean {
    return checkScope(this.scopes, required);
  }

  // -------------------------------------------------------------------------
  // 后台任务挂钩（由中间件注入，见 src/middleware/app.ts）
  // -------------------------------------------------------------------------

  private backgroundHooks?: {
    waitUntil: (p: Promise<unknown>) => void;
    onQuotaExceeded: (user: UserWithGroup) => void;
  };

  /** 注入 `waitUntil` 与配额超限通知。仅路由装配层调用一次。 */
  setBackgroundHooks(hooks: {
    waitUntil: (p: Promise<unknown>) => void;
    onQuotaExceeded: (user: UserWithGroup) => void;
  }): void {
    this.backgroundHooks = hooks;
  }

  /** 把不该阻塞响应、又必须跑完的工作挂到 Workers 的生命周期上。 */
  get waitUntil(): ((p: Promise<unknown>) => void) | undefined {
    return this.backgroundHooks?.waitUntil;
  }

  /** 存储配额超出时的通知回调（发「配额超出」邮件，限频由实现方负责）。 */
  get onQuotaExceeded(): ((user: UserWithGroup) => void) | undefined {
    return this.backgroundHooks?.onQuotaExceeded;
  }
}
