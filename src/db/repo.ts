/**
 * 数据访问层。
 *
 * 所有 SQL 集中在这里，上层服务不直接写 SQL。读出的一律经 `normalize*`
 * 归一化（bigint → number、bytea → Uint8Array、jsonb → object）。
 */
import { toByteaLiteral, toBytes, toDate, toJson, toNum, toNumOrNull, type Sql } from './index';
import { CREDIT_TRANSFER_SQL } from './creditTransfer';
import { SHARE_PURCHASE_SQL } from './sharePurchase';
import type {
  EntityRow,
  FileProps,
  FileRow,
  GroupRow,
  MetadataRow,
  NodeRow,
  ShareRow,
  StoragePolicyRow,
  TaskRow,
  UserRow,
  UserWithGroup,
} from './types';
import { uuidv4 } from '../lib/crypto';
import { verifyDavPassword, type DavPasswordKey } from '../lib/davPassword';
import { escapeLike, type MetaFilter, type SearchFilters } from '../lib/searchQuery';
import { coloCacheDelete, coloCacheGetJson, coloCachePutJson } from '../lib/coloCache';
import { bumpDbGeneration } from '../lib/cacheFence';
import { normalizeNodeRow } from './nodes';import { MetadataExpectedCollectTime } from '../lib/sysmeta';

/**
 * 组→策略视图（`grouppol:<gid>` colo 缓存）的栅栏域名。
 * 与 `AppContext.groupPolicies` 的 `beginRefill(sql, GROUP_POLICY_FENCE)` 必须一致。
 */
const GROUP_POLICY_FENCE = 'group-policy';

// ---------------------------------------------------------------------------
// 归一化
// ---------------------------------------------------------------------------

export function normalizeGroup(r: Record<string, unknown>): GroupRow {
  return {
    id: toNum(r.id),
    created_at: toDate(r.created_at) ?? new Date(),
    updated_at: toDate(r.updated_at) ?? new Date(),
    deleted_at: toDate(r.deleted_at),
    name: String(r.name ?? ''),
    max_storage: toNumOrNull(r.max_storage),
    speed_limit: toNumOrNull(r.speed_limit),
    permissions: toBytes(r.permissions),
    settings: toJson(r.settings, {}),
    storage_policy_id: toNumOrNull(r.storage_policy_id),
  };
}

export function normalizeUser(r: Record<string, unknown>): UserRow {
  return {
    id: toNum(r.id),
    created_at: toDate(r.created_at) ?? new Date(),
    updated_at: toDate(r.updated_at) ?? new Date(),
    deleted_at: toDate(r.deleted_at),
    email: String(r.email ?? ''),
    nick: String(r.nick ?? ''),
    password: (r.password as string) ?? null,
    status: (r.status as UserRow['status']) ?? 'active',
    storage: toNum(r.storage),
    two_factor_secret: (r.two_factor_secret as string) ?? null,
    avatar: (r.avatar as string) ?? null,
    settings: toJson(r.settings, {}),
    group_users: toNum(r.group_users),
  };
}

/**
 * 把 KV 缓存里 JSON 反序列化出来的 user+group 对象复原成带类型的行。
 *
 * JSON 序列化不保留运行时类型：`created_at` 等 Date 字段变成 ISO 字符串、
 * `group.permissions`（bytea → Uint8Array）变成 `{"0":..,"1":..}` 的普通对象。
 * 把这样的对象直接当 UserWithGroup 用会出两类事故：
 *   - `created_at.toISOString()` 等 Date 方法不存在 → /me 500；
 *   - `permissionsOf()` 的 `instanceof Uint8Array` 判定失败后按 base64 解析
 *     对象，异常被吞 → **权限位静默清空**（上传/删除/管理全部误判无权限）。
 * 所以 KV 命中后必须先过一遍 normalizeUser/normalizeGroup（配合 toBytes
 * 的数字键对象分支）复原成真正的行类型。形状不对（旧版本键 / 损坏数据）
 * 返回 null，调用方按缓存未命中回源处理。
 */
export function reviveUserWithGroup(r: Record<string, unknown>): UserWithGroup | null {
  const g = r.group;
  if (!g || typeof g !== 'object' || Array.isArray(g)) return null;
  const user = normalizeUser(r);
  const group = normalizeGroup(g as Record<string, unknown>);
  return { ...user, group };
}

export function normalizePolicy(r: Record<string, unknown>): StoragePolicyRow {
  return {
    id: toNum(r.id),
    created_at: toDate(r.created_at) ?? new Date(),
    updated_at: toDate(r.updated_at) ?? new Date(),
    deleted_at: toDate(r.deleted_at),
    name: String(r.name ?? ''),
    type: String(r.type ?? ''),
    server: (r.server as string) ?? null,
    bucket_name: (r.bucket_name as string) ?? null,
    is_private: r.is_private === null || r.is_private === undefined ? null : Boolean(r.is_private),
    access_key: (r.access_key as string) ?? null,
    secret_key: (r.secret_key as string) ?? null,
    max_size: toNumOrNull(r.max_size),
    dir_name_rule: (r.dir_name_rule as string) ?? null,
    file_name_rule: (r.file_name_rule as string) ?? null,
    settings: toJson(r.settings, {}),
    node_id: toNumOrNull(r.node_id),
  };
}

export function normalizeFile(r: Record<string, unknown>): FileRow {
  return {
    id: toNum(r.id),
    created_at: toDate(r.created_at) ?? new Date(),
    updated_at: toDate(r.updated_at) ?? new Date(),
    type: toNum(r.type),
    name: String(r.name ?? ''),
    owner_id: toNum(r.owner_id),
    size: toNum(r.size),
    primary_entity: toNumOrNull(r.primary_entity),
    file_children: toNumOrNull(r.file_children),
    is_symbolic: Boolean(r.is_symbolic),
    props: toJson(r.props, {}),
    storage_policy_files: toNumOrNull(r.storage_policy_files),
    encrypted: Boolean(r.encrypted),
  };
}

export function normalizeEntity(r: Record<string, unknown>): EntityRow {
  return {
    id: toNum(r.id),
    created_at: toDate(r.created_at) ?? new Date(),
    updated_at: toDate(r.updated_at) ?? new Date(),
    deleted_at: toDate(r.deleted_at),
    type: toNum(r.type),
    source: String(r.source ?? ''),
    size: toNum(r.size),
    reference_count: toNum(r.reference_count),
    storage_policy_entities: toNum(r.storage_policy_entities),
    created_by: toNumOrNull(r.created_by),
    upload_session_id: (r.upload_session_id as string) ?? null,
    recycle_options: toJson(r.recycle_options, {}),
    enc_meta: (r.enc_meta as string) ?? null,
  };
}

export function normalizeShare(r: Record<string, unknown>): ShareRow {
  return {
    id: toNum(r.id),
    created_at: toDate(r.created_at) ?? new Date(),
    updated_at: toDate(r.updated_at) ?? new Date(),
    deleted_at: toDate(r.deleted_at),
    password: (r.password as string) ?? null,
    views: toNum(r.views),
    downloads: toNum(r.downloads),
    expires: toDate(r.expires),
    remain_downloads: toNumOrNull(r.remain_downloads),
    props: toJson(r.props, {}),
    file_shares: toNumOrNull(r.file_shares),
    user_shares: toNumOrNull(r.user_shares),
    score: toNum(r.score),
  };
}

export function normalizeMetadata(r: Record<string, unknown>): MetadataRow {
  return {
    id: toNum(r.id),
    created_at: toDate(r.created_at) ?? new Date(),
    updated_at: toDate(r.updated_at) ?? new Date(),
    deleted_at: toDate(r.deleted_at),
    name: String(r.name ?? ''),
    value: String(r.value ?? ''),
    file_id: toNum(r.file_id),
    is_public: Boolean(r.is_public),
  };
}

export function normalizeTask(r: Record<string, unknown>): TaskRow {
  return {
    id: toNum(r.id),
    created_at: toDate(r.created_at) ?? new Date(),
    updated_at: toDate(r.updated_at) ?? new Date(),
    deleted_at: toDate(r.deleted_at),
    type: String(r.type ?? ''),
    status: (r.status as TaskRow['status']) ?? 'queued',
    public_state: toJson(r.public_state, {}),
    private_state: (r.private_state as string) ?? null,
    correlation_id: (r.correlation_id as string) ?? null,
    user_tasks: toNumOrNull(r.user_tasks),
  };
}

// ---------------------------------------------------------------------------
// 用户
// ---------------------------------------------------------------------------

export class UserRepo {
  private sql: Sql;
  /**
   * 绑定到一个具体的数据库客户端。
   *
   * **不再接收 `env`**：多库模式下「用哪个库」是请求级决策（见
   * `db/shard.ts`），由调用方解析好再传进来。传 `Sql` 而不是 `Env`
   * 让「一个 repo 只能打一个库」成为类型层面的约束 —— 拿不到 env
   * 就没法偷偷开第二条连接。
   */
  constructor(sql: Sql) {
    this.sql = sql;
  }

  async byId(id: number): Promise<UserRow | null> {
    const rows = (await this.sql`
      SELECT * FROM users WHERE id = ${id} AND deleted_at IS NULL LIMIT 1
    `) as Record<string, unknown>[];
    return rows[0] ? normalizeUser(rows[0]) : null;
  }

  /** 批量取用户（分享列表等 N+1 场景用）。 */
  async byIds(ids: number[]): Promise<Map<number, UserRow>> {
    const out = new Map<number, UserRow>();
    if (ids.length === 0) return out;
    const rows = (await this.sql`
      SELECT * FROM users WHERE id = ANY(${ids}::int[]) AND deleted_at IS NULL
    `) as Record<string, unknown>[];
    for (const r of rows) {
      const u = normalizeUser(r);
      out.set(u.id, u);
    }
    return out;
  }

  async byEmail(email: string): Promise<UserRow | null> {
    const rows = (await this.sql`
      SELECT * FROM users WHERE lower(email) = lower(${email}) AND deleted_at IS NULL LIMIT 1
    `) as Record<string, unknown>[];
    return rows[0] ? normalizeUser(rows[0]) : null;
  }

  /** 站点是否还没有任何用户。第一个注册的用户会被提升为管理员。 */
  /**
   * 原子抢占「首个管理员名额」。
   *
   * 返回 true = 这次调用抢到了。`INSERT ... ON CONFLICT DO NOTHING RETURNING`
   * 由数据库主键保证只有一个调用能拿到行 —— 并发注册时不会再出现两个管理员。
   * 抢到之后由调用方把用户提进管理员组。
   */
  async claimFirstAdmin(email: string): Promise<boolean> {
    const rows = (await this.sql`
      INSERT INTO site_state (name, value) VALUES ('first_admin', ${email})
      ON CONFLICT (name) DO NOTHING
      RETURNING name
    `) as unknown[];
    return rows.length > 0;
  }

  async isEmpty(): Promise<boolean> {
    const rows = (await this.sql`SELECT 1 FROM users WHERE deleted_at IS NULL LIMIT 1`) as unknown[];
    return rows.length === 0;
  }

  /**
   * 按关键字搜索活跃用户（nick / email 模糊匹配）。
   * 对应上游 `userClient.SearchActive`（inventory/user.go:467）。
   */
  async searchActive(keyword: string, limit: number): Promise<UserRow[]> {
    const pattern = `%${keyword.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_')}%`;
    const rows = (await this.sql`
      SELECT * FROM users
      WHERE (email ILIKE ${pattern} OR nick ILIKE ${pattern})
        AND status = 'active' AND deleted_at IS NULL
      ORDER BY id ASC
      LIMIT ${limit}
    `) as Record<string, unknown>[];
    return rows.map(normalizeUser);
  }

  /** 取用户并带上所属用户组（权限判定几乎都要用到 group）。 */
  async byIdWithGroup(id: number): Promise<UserWithGroup | null> {
    const rows = (await this.sql`
      SELECT u.*, row_to_json(g.*) AS __group
      FROM users u
      JOIN groups g ON g.id = u.group_users AND g.deleted_at IS NULL
      WHERE u.id = ${id} AND u.deleted_at IS NULL
      LIMIT 1
    `) as Record<string, unknown>[];
    const row = rows[0];
    if (!row) return null;
    const user = normalizeUser(row);
    const group = normalizeGroup(toJson<Record<string, unknown>>(row.__group, {}));
    return { ...user, group };
  }

  async byEmailWithGroup(email: string): Promise<UserWithGroup | null> {
    const rows = (await this.sql`
      SELECT u.*, row_to_json(g.*) AS __group
      FROM users u
      JOIN groups g ON g.id = u.group_users AND g.deleted_at IS NULL
      WHERE lower(u.email) = lower(${email}) AND u.deleted_at IS NULL
      LIMIT 1
    `) as Record<string, unknown>[];
    const row = rows[0];
    if (!row) return null;
    const user = normalizeUser(row);
    const group = normalizeGroup(toJson<Record<string, unknown>>(row.__group, {}));
    return { ...user, group };
  }

  async create(args: {
    email: string;
    nick: string;
    passwordDigest: string | null;
    groupId: number;
    status?: string;
    /** 注册时前端带过来的界面语言，写进 `settings.email_language`（邮件按它选模板）。 */
    language?: string | null;
  }): Promise<UserRow> {
    // 新建用户的默认设置照抄原版 `inventory/user.go:381`：
    // `types.UserSetting{VersionRetention: true, VersionRetentionMax: 10}`。
    // 版本裁剪（`upload.capVersionEntities`）读的就是这两个字段。
    //
    // 语言字段的 JSON 名是 `email_language`（`inventory/types/types.go:16`），
    // 与 Go 字段名 `Language` 不一致，别照名字直译写成 `language`。
    const defaults: Record<string, unknown> = {
      version_retention: true,
      version_retention_max: 10,
    };
    if (args.language) defaults.email_language = args.language;
    const defaultSettings = JSON.stringify(defaults);
    const rows = (await this.sql`
      INSERT INTO users (email, nick, password, group_users, status, storage, settings)
      VALUES (${args.email}, ${args.nick}, ${args.passwordDigest}, ${args.groupId},
              ${args.status ?? 'active'}, 0, ${defaultSettings}::jsonb)
      RETURNING *
    `) as Record<string, unknown>[];
    return normalizeUser(rows[0]!);
  }

  /**
   * 改密码并原子推进密码代际 `settings.session_version`。
   *
   * 所有改密入口（本人改密、找回密码、管理员重置、envAdmin 兜底、v2 惰性升级）
   * 都走这里，因此一处改动就能让该用户**所有**旧 access/refresh token 立即失效
   * —— 否则 refresh 虽因 state_hash 失效，已签发的 access 还能用满整个 TTL。
   * 返回新代际供调用方同步内存中的 user 行（惰性升级后紧接着就要签发新 token）。
   */
  async updatePassword(id: number, digest: string): Promise<string> {
    const version = crypto.randomUUID();
    await this.sql`
      UPDATE users SET password = ${digest},
        settings = jsonb_set(
          COALESCE(settings, '{}'::jsonb), '{session_version}', to_jsonb(${version}::text)
        ),
        updated_at = now()
      WHERE id = ${id}
    `;
    await this.touchCache(id);
    // 发布强一致代际，消除 CF KV 60s 跨 colo 窗口（无 env 时静默跳过，
    // users.settings.session_version 本身仍是 DB 强一致权威）。
    const { publishSessionVersion } = await import('../lib/sessionState');
    await publishSessionVersion(id, version).catch(() => undefined);
    return version;
  }

  async updateProfile(id: number, args: { nick?: string; avatar?: string }): Promise<void> {
    await this.sql`
      UPDATE users
      SET nick = COALESCE(${args.nick ?? null}, nick),
          avatar = COALESCE(${args.avatar ?? null}, avatar),
          updated_at = now()
      WHERE id = ${id}
    `;
    await this.touchCache(id);
  }

  /**
   * 整行覆盖 `settings`。
   *
   * ⚠️ **只在调用方持有的是刚读出的完整快照、且没有并发写者时用**。
   * 这个写法会把读快照之后别人写进去的键一起抹掉 —— `quota_packs`（容量包）
   * 和 `credit`（积分）都是付费数据，被覆盖就是用户付了钱丢东西。
   * 改单个/少量键请用 `mergeSettings` / `patchSettings`。
   */
  async updateSettings(id: number, settings: Record<string, unknown>): Promise<void> {
    await this.sql`
      UPDATE users SET settings = ${JSON.stringify(settings)}::jsonb, updated_at = now()
      WHERE id = ${id}
    `;
    await this.touchCache(id);
  }

  /**
   * 只合并指定的键（JSONB `||`），不碰其他键。
   *
   * 并发安全：两个人同时改不同的键，各自只合并自己那部分，不会互相覆盖。
   * 注意 `||` 是「同键替换」，数组/对象整体替换，不做深合并。
   */
  async mergeSettings(id: number, patch: Record<string, unknown>): Promise<void> {
    if (Object.keys(patch).length === 0) return;
    await this.sql`
      UPDATE users SET settings = COALESCE(settings, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb,
                       updated_at = now()
      WHERE id = ${id}
    `;
    await this.touchCache(id);
  }

  /**
   * 合并 patch 并删除指定键（要「清掉」而不是「设成 null」时用）。
   *
   * 对应原来「读整份 settings → delete key → 整行写回」的语义，
   * 但不覆盖其他键。
   */
  async patchSettings(
    id: number,
    patch: Record<string, unknown>,
    deleteKeys: string[] = [],
  ): Promise<void> {
    if (Object.keys(patch).length === 0 && deleteKeys.length === 0) return;
    await this.sql`
      UPDATE users SET settings = (COALESCE(settings, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb)
                                   - ${deleteKeys}::text[],
                       updated_at = now()
      WHERE id = ${id}
    `;
    await this.touchCache(id);
  }

  /**
   * 写入「购买的用户组」并同步切组，**一条语句原子完成**。
   *
   * `prev_group_id` 用现有记录里的（续费不丢最初组），没有则取当前的
   * `group_users`（SET 右侧引用的是更新前的值）。原来「先 updateSettings
   * 整行覆盖、再 updateGroup」两步：既会抹掉并发的容量包/积分，中途失败
   * 还会出现「买了组但没切组」。
   */
  async applyGroupPack(
    id: number,
    groupId: number,
    expireAt: string | null,
  ): Promise<void> {
    await this.sql`
      UPDATE users SET
        settings = jsonb_set(
          COALESCE(settings, '{}'::jsonb),
          '{group_pack}',
          jsonb_build_object(
            'group_id', ${groupId}::int,
            'prev_group_id', COALESCE((settings->'group_pack'->>'prev_group_id')::int, group_users),
            'expire_at', ${expireAt}::text
          ),
          true
        ),
        group_users = ${groupId},
        updated_at = now()
      WHERE id = ${id}
    `;
    await this.touchCache(id);
  }

  /** 组包过期：清掉记录并回退到购买前的组，一条语句原子完成。 */
  async clearGroupPack(id: number, prevGroupId: number): Promise<void> {
    await this.sql`
      UPDATE users SET
        settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{group_pack}', 'null'::jsonb, true),
        group_users = ${prevGroupId},
        updated_at = now()
      WHERE id = ${id}
    `;
    await this.touchCache(id);
  }

  /** 把积分设为指定值（管理端修改用；相对增减走 `adjustCredit`）。 */
  async setCredit(id: number, credit: number): Promise<void> {
    await this.sql`
      UPDATE users SET settings = jsonb_set(
        COALESCE(settings, '{}'::jsonb),
        '{credit}',
        to_jsonb(${credit}::numeric)
      ), updated_at = now() WHERE id = ${id}
    `;
    await this.touchCache(id);
  }

  /**
   * 原子扣减积分：余额不足直接不扣，返回 false（**不会扣成负数**）。
   *
   * 与 `adjustCredit(id, -n)` 的区别就在这里：后者无条件减，同一用户并发
   * 买两个付费分享会把余额扣到负数。
   */
  async tryDeductCredit(userId: number, amount: number): Promise<boolean> {
    if (amount <= 0) return true;
    const rows = (await this.sql`
      UPDATE users SET settings = jsonb_set(
        COALESCE(settings, '{}'::jsonb),
        '{credit}',
        to_jsonb(COALESCE((settings->>'credit')::numeric, 0) - ${amount}::numeric)
      ), updated_at = now()
      WHERE id = ${userId}
        AND COALESCE((settings->>'credit')::numeric, 0) >= ${amount}::numeric
      RETURNING id
    `) as Record<string, unknown>[];
    if (rows.length === 0) return false;
    await this.touchCache(userId);
    return true;
  }

  async updateGroup(id: number, groupId: number): Promise<void> {
    await this.sql`
      UPDATE users SET group_users = ${groupId}, updated_at = now() WHERE id = ${id}
    `;
    await this.touchCache(id);
  }

  async updateStatus(id: number, status: string): Promise<void> {
    await this.sql`
      UPDATE users SET status = ${status}, updated_at = now() WHERE id = ${id}
    `;
    await this.touchCache(id);
  }

  /**
   * 条件激活：只有当当前邮箱+密码摘要仍与激活链接签发时一致才生效。
   * 上游 0d0a54b1 的 `Activate()`（Where StatusInactive/EmailEQ/PasswordEQ）。
   * 返回 false = 凭证已变（重注册改过密码）或状态已不是 inactive，
   * 调用方必须按「链接失效」处理，不能无条件放行。
   */
  async activateIfCredentialMatches(
    id: number,
    email: string,
    passwordDigest: string,
  ): Promise<boolean> {
    const rows = await this.sql`
      UPDATE users SET status = 'active', updated_at = now()
      WHERE id = ${id} AND status = 'inactive' AND email = ${email} AND password = ${passwordDigest}
      RETURNING id
    `;
    if (rows.length > 0) await this.touchCache(id);
    return rows.length > 0;
  }

  /**
   * 重注册未激活账号时换密码：条件同样带上旧邮箱+旧密码摘要，
   * 防止两个并发重注册各自拿到不同密码。返回 false = CAS 失败。
   */
  async updateInactivePassword(
    id: number,
    email: string,
    oldDigest: string,
    newDigest: string,
  ): Promise<string | null> {
    const version = crypto.randomUUID();
    const rows = await this.sql`
      UPDATE users SET password = ${newDigest},
        settings = jsonb_set(
          COALESCE(settings, '{}'::jsonb), '{session_version}', to_jsonb(${version}::text)
        ),
        updated_at = now()
      WHERE id = ${id} AND status = 'inactive' AND email = ${email} AND password = ${oldDigest}
      RETURNING id
    `;
    if (rows.length > 0) {
      await this.touchCache(id);
      const { publishSessionVersion } = await import('../lib/sessionState');
      await publishSessionVersion(id, version).catch(() => undefined);
    }
    return rows.length > 0 ? version : null;
  }

  async updateEmail(id: number, email: string): Promise<void> {
    await this.sql`
      UPDATE users SET email = ${email}, updated_at = now() WHERE id = ${id}
    `;
    await this.touchCache(id);
  }

  async setTwoFactorSecret(id: number, secret: string | null): Promise<void> {
    await this.sql`
      UPDATE users SET two_factor_secret = ${secret}, updated_at = now() WHERE id = ${id}
    `;
    await this.touchCache(id);
  }

  /**
   * 写用户行后清掉它的缓存。
   *
   * 放在**仓储层**而不是各个调用点，是因为用户写路径有 30 多处
   * （改密码 / 改组 / 改容量 / 封禁 / 支付履行 …）。散落着写失效调用
   * 一定会漏掉某一处，而漏掉的后果是「改了不生效」甚至「封禁了还能登录」
   * —— 安全相关，不能靠自觉。写在仓储层就是单一收口点。
   *
   * 本类没有 env（`UserRepo` 只持有 Sql），所以通过动态 import 拿
   * env 无关的 L1 清理 + KV 删除；KV 失败不阻断写操作本身。
   */
  private async touchCache(id: number): Promise<void> {
    try {
      const { evictUserCache } = await import('../services/userCache');
      await evictUserCache(id);
    } catch {
      // 缓存失效失败不该让写操作失败：TTL 会兜底
    }
  }

  /** 增减已用容量。容量计算依赖这个字段，必须与实际写入同步。 */
  async addStorage(id: number, delta: number): Promise<void> {
    await this.sql`
      UPDATE users SET storage = GREATEST(0, storage + ${delta}), updated_at = now()
      WHERE id = ${id}
    `;
    await this.touchCache(id);
  }

  /**
   * 原子预占容量：`storage + size` 必须在 `maxTotal` 之内（null / <=0 表示不限）。
   * 返回 false 表示已超配额，此时**不会**改动 storage。
   *
   * 对应上游 `userClient.ReserveStorage`（`inventory/user.go`）。为什么不能沿用
   * 「先 assertCapacity 再 addStorage」：前者读的是请求开始时的用户快照，两个
   * 并发上传都会通过检查，最后一起写进去 → 实际用量超配额。把判定和自增放进
   * 同一条 UPDATE，由数据库行锁串行化，超出的那个直接 0 行受影响。
   */
  async reserveStorage(id: number, size: number, maxTotal: number | null): Promise<boolean> {
    if (size <= 0) return true;
    const rows = (
      maxTotal !== null && maxTotal > 0
        ? await this.sql`
            UPDATE users SET storage = storage + ${size}, updated_at = now()
            WHERE id = ${id} AND storage <= ${maxTotal - size}
            RETURNING id
          `
        : await this.sql`
            UPDATE users SET storage = storage + ${size}, updated_at = now()
            WHERE id = ${id}
            RETURNING id
          `
    ) as Record<string, unknown>[];
    await this.touchCache(id);
    return rows.length > 0;
  }

  /** 原子给某用户追加一个容量包（JSONB 数组追加，避免并发读写覆盖导致丢包）。 */
  async addQuotaPack(
    userId: number,
    pack: { size: number; expire_at: string | null },
  ): Promise<void> {
    await this.sql`
      UPDATE users SET settings = jsonb_set(
        COALESCE(settings, '{}'::jsonb),
        '{quota_packs}',
        COALESCE(settings->'quota_packs', '[]'::jsonb) || ${JSON.stringify([pack])}::jsonb,
        true
      ), updated_at = now() WHERE id = ${userId}
    `;
    await this.touchCache(userId);
  }

  /** 原子增减积分（并发购买/兑换不会互相覆盖）。delta 为负即扣减。 */
  async adjustCredit(userId: number, delta: number): Promise<void> {
    await this.sql`
      UPDATE users SET settings = jsonb_set(
        COALESCE(settings, '{}'::jsonb),
        '{credit}',
        to_jsonb(COALESCE((settings->>'credit')::numeric, 0) + ${delta})
      ), updated_at = now() WHERE id = ${userId}
    `;
    await this.touchCache(userId);
  }

  /**
   * 积分转账：扣 from、加 to —— **同一条语句**完成。
   *
   * 拆成两次 UPDATE 的话，扣款成功后「加卖方」失败（DB 抖动、并发写冲突）
   * 就是买方被扣、卖方没收，账不平而且没有补偿路径。合成一条 CTE 之后，
   * 两边的写在同一个语句里生效或一起不生效。
   *
   * 返回 `insufficient` 时什么都没动（条件更新没命中）；
   * 返回 `payee_missing` 时扣款已回滚（收方在查完之后被删了）。
   */
  async transferCredit(
    fromId: number,
    toId: number,
    amount: number,
  ): Promise<'ok' | 'insufficient' | 'payee_missing'> {
    if (amount <= 0 || fromId === toId) return 'ok';
    const rows = (await this.sql(CREDIT_TRANSFER_SQL, [fromId, toId, amount])) as Array<{
      charged: number;
      payee: number;
    }>;
    const r = rows[0] ?? { charged: 0, payee: 0 };
    if (Number(r.charged) === 0) return 'insufficient';
    await this.touchCache(fromId);
    if (Number(r.payee) === 0) {
      // 收方不存在：把刚才扣掉的还回去，别让钱凭空消失。
      await this.adjustCredit(fromId, amount);
      return 'payee_missing';
    }
    await this.touchCache(toId);
    return 'ok';
  }

  /** Reconcile the payer's outstanding file charges. A shared object can
   * have multiple payers and uncharged copies. Its creator is not a ledger.
   * Lock the user before taking a fresh snapshot of committed link changes. */
  async recalcStorage(id: number): Promise<number> {
    const [, rows] = await this.sql.transaction([
      this.sql`SELECT id FROM users WHERE id = ${id} FOR UPDATE`,
      this.sql`
        UPDATE users SET storage = (
          SELECT COALESCE(sum(quota_amount), 0) FROM file_entities
          WHERE quota_owner = ${id} AND quota_amount > 0
        ), updated_at = now()
        WHERE id = ${id} RETURNING storage
      `,
    ]);
    await this.touchCache(id);
    return toNum(rows?.[0]?.storage);
  }

  async list(args: {
    page: number;
    pageSize: number;
    orderBy?: string;
    orderDirection?: string;
    keyword?: string;
    groupId?: number;
    status?: string;
  }): Promise<{ users: UserRow[]; total: number }> {
    const orderCol = whitelist(args.orderBy, ['id', 'email', 'nick', 'created_at', 'updated_at', 'storage'], 'id');
    const orderDir = whitelist(args.orderDirection, ['asc', 'desc'], 'desc');
    const offset = Math.max(0, args.page) * args.pageSize;

    const keyword = args.keyword ?? null;
    const groupId = args.groupId ?? null;
    const status = args.status ?? null;

    const where = `
      deleted_at IS NULL
        AND ($1::text IS NULL OR email ILIKE '%' || $1 || '%' OR nick ILIKE '%' || $1 || '%')
        AND ($2::int IS NULL OR group_users = $2)
        AND ($3::text IS NULL OR status = $3)
    `;
    const params = [keyword, groupId, status];

    // ORDER BY 的列名无法参数化，因此只能白名单校验后拼进 SQL 文本
    const rows = (await this.sql(
      `SELECT * FROM users WHERE ${where} ORDER BY ${orderCol} ${orderDir} LIMIT $4 OFFSET $5`,
      [...params, args.pageSize, offset],
    )) as Record<string, unknown>[];

    const countRows = (await this.sql(
      `SELECT COUNT(*)::int AS total FROM users WHERE ${where}`,
      params,
    )) as Record<string, unknown>[];

    return {
      users: rows.map(normalizeUser),
      total: toNum(countRows[0]?.total),
    };
  }

  async countAll(): Promise<number> {
    const rows = (await this.sql`
      SELECT COUNT(*)::int AS total FROM users WHERE deleted_at IS NULL
    `) as Record<string, unknown>[];
    return toNum(rows[0]?.total);
  }
}

// ---------------------------------------------------------------------------
// 用户组
// ---------------------------------------------------------------------------

/** 组→策略绑定的 isolate 缓存（60s，写路径主动失效）。 */
const GROUP_POLICY_CACHE_TTL_MS = 60_000;
const groupPolicyIdCache = new Map<number, { at: number; ids: number[] }>();

export class GroupRepo {
  /**
   * 改组后失效该组全部用户的缓存。
   *
   * UserWithGroup 缓存行里嵌了 group 快照（权限/容量/绑定策略），只动组表
   * 不清用户缓存的话，用户侧最长 L2_TTL 看到的还是旧组。fail-open：失效
   * 失败不该让管理端的写操作失败，TTL 会兜底。
   */
  private async touchUsersCache(groupId: number): Promise<void> {
    try {
      const { evictUsersByGroup } = await import('../services/userCache');
      await evictUsersByGroup(this.sql, groupId);
      // 先抬 DB 代际再删缓存：在途的 grouppol 回填会因此自我否决，
      // 不会把旧视图写回跨 isolate 共享的 colo 缓存（Vercel Runtime Cache）。
      try {
        await bumpDbGeneration(this.sql, GROUP_POLICY_FENCE);
      } catch {
        /* 跨节点靠删除 + TTL 兜底 */
      }
      const { coloCacheDelete } = await import('../lib/coloCache');
      await coloCacheDelete(`grouppol:${groupId}`);
    } catch {
      // 失效失败不影响写操作
    }
  }

  private sql: Sql;
  /** 绑定到一个具体的数据库客户端；库的选择由调用方决定（见 db/shard.ts）。 */
  constructor(sql: Sql) {
    this.sql = sql;
  }

  async byId(id: number): Promise<GroupRow | null> {
    const rows = (await this.sql`
      SELECT * FROM groups WHERE id = ${id} AND deleted_at IS NULL LIMIT 1
    `) as Record<string, unknown>[];
    return rows[0] ? normalizeGroup(rows[0]) : null;
  }

  /** 批量取组（分享列表判定属主组权限位时用）。 */
  async byIds(ids: number[]): Promise<Map<number, GroupRow>> {
    const out = new Map<number, GroupRow>();
    if (ids.length === 0) return out;
    const rows = (await this.sql`
      SELECT * FROM groups WHERE id = ANY(${ids}::int[]) AND deleted_at IS NULL
    `) as Record<string, unknown>[];
    for (const r of rows) {
      const g = normalizeGroup(r);
      out.set(g.id, g);
    }
    return out;
  }

  async list(): Promise<GroupRow[]> {
    const rows = (await this.sql`
      SELECT * FROM groups WHERE deleted_at IS NULL ORDER BY id ASC
    `) as Record<string, unknown>[];
    return rows.map(normalizeGroup);
  }

  async create(args: {
    name: string;
    maxStorage: number | null;
    speedLimit: number | null;
    permissions: Uint8Array;
    settings: Record<string, unknown>;
    storagePolicyId: number | null;
  }): Promise<GroupRow> {
    const rows = (await this.sql`
      INSERT INTO groups (name, max_storage, speed_limit, permissions, settings, storage_policy_id)
      VALUES (${args.name}, ${args.maxStorage}, ${args.speedLimit},
              ${toByteaLiteral(args.permissions)}::bytea,
              ${JSON.stringify(args.settings)}::jsonb, ${args.storagePolicyId})
      RETURNING *
    `) as Record<string, unknown>[];
    return normalizeGroup(rows[0]!);
  }

  async update(
    id: number,
    args: {
      name?: string;
      maxStorage?: number | null;
      speedLimit?: number | null;
      permissions?: Uint8Array;
      settings?: Record<string, unknown>;
      storagePolicyId?: number | null;
    },
  ): Promise<void> {
    await this.sql`
      UPDATE groups SET
        name              = COALESCE(${args.name ?? null}, name),
        max_storage       = ${args.maxStorage === undefined ? (null as unknown as number) : args.maxStorage},
        speed_limit       = ${args.speedLimit === undefined ? (null as unknown as number) : args.speedLimit},
        permissions       = COALESCE(${args.permissions ? toByteaLiteral(args.permissions) : null}::bytea, permissions),
        settings          = COALESCE(${args.settings ? JSON.stringify(args.settings) : null}::jsonb, settings),
        storage_policy_id = ${args.storagePolicyId === undefined ? null : args.storagePolicyId},
        updated_at        = now()
      WHERE id = ${id}
    `;
    await this.touchUsersCache(id);
  }

  /** 只更新非 null 的字段版本，供后台表单使用。 */
  async patch(
    id: number,
    args: {
      name?: string;
      maxStorage?: number | null;
      speedLimit?: number | null;
      permissions?: Uint8Array;
      settings?: Record<string, unknown>;
      storagePolicyId?: number | null;
    },
  ): Promise<void> {
    if (args.name !== undefined) {
      await this.sql`UPDATE groups SET name = ${args.name}, updated_at = now() WHERE id = ${id}`;
    }
    if (args.maxStorage !== undefined) {
      await this.sql`UPDATE groups SET max_storage = ${args.maxStorage}, updated_at = now() WHERE id = ${id}`;
    }
    if (args.speedLimit !== undefined) {
      await this.sql`UPDATE groups SET speed_limit = ${args.speedLimit}, updated_at = now() WHERE id = ${id}`;
    }
    if (args.permissions !== undefined) {
      await this.sql`
        UPDATE groups SET permissions = ${toByteaLiteral(args.permissions)}::bytea, updated_at = now()
        WHERE id = ${id}
      `;
    }
    if (args.settings !== undefined) {
      await this.sql`
        UPDATE groups SET settings = ${JSON.stringify(args.settings)}::jsonb, updated_at = now()
        WHERE id = ${id}
      `;
    }
    if (args.storagePolicyId !== undefined) {
      await this.sql`
        UPDATE groups SET storage_policy_id = ${args.storagePolicyId}, updated_at = now() WHERE id = ${id}
      `;
    }
    await this.touchUsersCache(id);
  }

  async softDelete(id: number): Promise<void> {
    await this.sql`
      UPDATE groups SET deleted_at = now(), updated_at = now() WHERE id = ${id}
    `;
    await this.touchUsersCache(id);
  }

  async countUsers(id: number): Promise<number> {
    const rows = (await this.sql`
      SELECT COUNT(*)::int AS total FROM users WHERE group_users = ${id} AND deleted_at IS NULL
    `) as Record<string, unknown>[];
    return toNum(rows[0]?.total);
  }

  /**
   * 组绑定的全部存储策略 ID（多对多，edge 自建 Pro 功能）。
   * 关联表为空时回落到旧的单一 `storage_policy_id` 列，保证迁移前数据无缝。
   */
  async listPolicyIds(id: number): Promise<number[]> {
    // 组→策略绑定几乎不变，而「列目录 / 上传 / assertPolicyAllowed」每个请求都要
    // 查它。isolate 缓存 60s：管理端改绑定的写路径会主动清（setPolicyIds），
    // 其余 isolate 最晚 60s 看到新绑定。
    const cached = groupPolicyIdCache.get(id);
    if (cached && Date.now() - cached.at < GROUP_POLICY_CACHE_TTL_MS) return cached.ids;

    const rows = (await this.sql`
      SELECT policy_id FROM group_storage_policies WHERE group_id = ${id} ORDER BY policy_id ASC
    `) as Array<{ policy_id: number | string }>;
    const ids = rows.map((r) => Number(r.policy_id)).filter((n) => Number.isFinite(n) && n > 0);
    if (ids.length > 0) {
      groupPolicyIdCache.set(id, { at: Date.now(), ids });
      return ids;
    }
    const group = await this.byId(id);
    const fallback = group?.storage_policy_id != null ? [Number(group.storage_policy_id)] : [];
    groupPolicyIdCache.set(id, { at: Date.now(), ids: fallback });
    return fallback;
  }

  /** 整体替换组的策略集；空数组 = 清空全部绑定。 */
  async setPolicyIds(id: number, policyIds: number[]): Promise<void> {
    groupPolicyIdCache.delete(id);
    // 先抬 DB 代际：在途的 grouppol 回填（context.groupPolicies）会丢弃旧快照。
    try {
      await bumpDbGeneration(this.sql, GROUP_POLICY_FENCE);
    } catch {
      /* 跨节点靠删除 + TTL 兜底 */
    }
    await coloCacheDelete(`grouppol:${id}`);
    // 用户缓存行里嵌了这个组的 storage_policy_id，也要失效
    try {
      const { evictUsersByGroup } = await import('../services/userCache');
      await evictUsersByGroup(this.sql, id);
    } catch {
      /* TTL 兜底 */
    }
    // 旧列 `groups.storage_policy_id` 必须和绑定表在**同一个事务**里更新：
    // 分开写时若第二条失败，绑定已被整体替换、旧列却还指着老策略，而
    // `resolvePolicy` 这类旧读法会回落到那一列 —— 管理员以为改完了，实际
    // 仍在发放老策略。注意 update() 会把 undefined 存储列写成 NULL，所以
    // 这里单独一条 UPDATE（不能走 update()）。
    await this.sql.transaction([
      this.sql`DELETE FROM group_storage_policies WHERE group_id = ${id}`,
      ...policyIds.map(
        (pid) =>
          this.sql`
            INSERT INTO group_storage_policies (group_id, policy_id) VALUES (${id}, ${pid})
            ON CONFLICT (group_id, policy_id) DO NOTHING
          `,
      ),
      this.sql`
        UPDATE groups SET storage_policy_id = ${policyIds[0] ?? null}, updated_at = now() WHERE id = ${id}
      `,
    ]);
  }
}

// ---------------------------------------------------------------------------
// 存储策略
// ---------------------------------------------------------------------------

/**
 * 默认策略的进程内短缓存（60s）。
 *
 * 只靠 coloCache 时，EO（无 Cache API / Runtime Cache）上 `defaultPolicy()`
 * 每个请求都要打一次 SQL；CF / Vercel 上也要一次 colo 往返。这里加一层与
 * 策略 L1 同思路的进程内 memo，由 `touchPolicyCache` 在策略增删改时清掉。
 */
const DEFAULT_POLICY_MEMO_TTL_MS = 60_000;
let defaultPolicyMemo: { at: number; row: StoragePolicyRow | null } | null = null;

export class PolicyRepo {
  private sql: Sql;
  /** 绑定到一个具体的数据库客户端；库的选择由调用方决定（见 db/shard.ts）。 */
  constructor(sql: Sql) {
    this.sql = sql;
  }

  async byId(id: number): Promise<StoragePolicyRow | null> {
    // 策略行读极多写极少（每次列表/上传/下载/缩略图都读），统一走缓存：
    // L1 命中 0 往返，L2(KV) / DB 兜底。失效收口在本类写方法的 touchPolicyCache。
    const { getCachedPolicy } = await import('../services/policyCache');
    return getCachedPolicy(this.sql, id);
  }

  /**
   * 按 id 集合批量取策略（1 次往返）。
   *
   * 组多策略下发路径上原来对每个 id 调一次 `byId`，N 个策略就是 N 次
   * Neon HTTP 往返（每次 300ms 量级），列表接口因此明显变慢。
   * 返回顺序与入参一致（调用方按 `upload_policy_id` 匹配时要稳定顺序），
   * 且自动丢弃不存在 / 已软删的行。
   *
   * 现在走 L1 缓存：命中的直接返回，缺失项合并成一次 SQL —— 组绑定的
   * 策略集在热路径上 0 往返。**不接 KV**：KV 没有批量接口，N 条缺失
   * 就是 N 次往返，比一次批量 SQL 更贵（见 policyCache.ts 文件头）。
   */
  async byIds(ids: number[]): Promise<StoragePolicyRow[]> {
    const { getCachedPoliciesByIds } = await import('../services/policyCache');
    return getCachedPoliciesByIds(this.sql, ids);
  }

  async list(): Promise<StoragePolicyRow[]> {
    const rows = (await this.sql`
      SELECT * FROM storage_policies WHERE deleted_at IS NULL ORDER BY id ASC
    `) as Record<string, unknown>[];
    return rows.map(normalizePolicy);
  }

  /** 默认策略：id 最小的一条。原版用一个 is_default 设置，这里简化为取最小 id。 */
  async defaultPolicy(): Promise<StoragePolicyRow | null> {
    // 站点默认策略（id 最小的那条）是热路径：用户组没显式绑定策略时，
    // 列目录、上传、头像迁移每个请求都要问一次。原来是裸查询，跨区一次
    // 往返 ≈250ms，正好落在「组没绑策略」的部署上，表现为整个网盘慢一拍。
    // 60s 足够（策略 CRUD 会经 touchPolicyCache 主动清）。
    // 进程内 memo 先行：EO 没有 colo 层，这一层让热路径不再每请求打库。
    if (defaultPolicyMemo && Date.now() - defaultPolicyMemo.at < DEFAULT_POLICY_MEMO_TTL_MS) {
      return defaultPolicyMemo.row;
    }
    const cached = await coloCacheGetJson<Record<string, unknown>>('policy:default', 60);
    if (cached) {
      const row = normalizePolicy(cached);
      defaultPolicyMemo = { at: Date.now(), row };
      return row;
    }
    const rows = (await this.sql`
      SELECT * FROM storage_policies WHERE deleted_at IS NULL ORDER BY id ASC LIMIT 1
    `) as Record<string, unknown>[];
    const out = rows[0] ? normalizePolicy(rows[0]) : null;
    if (out) await coloCachePutJson('policy:default', out, 120);
    defaultPolicyMemo = { at: Date.now(), row: out };
    return out;
  }

  async create(args: {
    name: string;
    type: string;
    server?: string | null;
    bucketName?: string | null;
    isPrivate?: boolean | null;
    accessKey?: string | null;
    secretKey?: string | null;
    maxSize?: number | null;
    dirNameRule?: string | null;
    fileNameRule?: string | null;
    settings?: Record<string, unknown>;
    /** 节点存储（local / remote）绑定的从节点 id */
    nodeId?: number | null;
  }): Promise<StoragePolicyRow> {
    const rows = (await this.sql`
      INSERT INTO storage_policies
        (name, type, server, bucket_name, is_private, access_key, secret_key,
         max_size, dir_name_rule, file_name_rule, settings, node_id)
      VALUES (${args.name}, ${args.type}, ${args.server ?? null}, ${args.bucketName ?? null},
              ${args.isPrivate ?? null}, ${args.accessKey ?? null}, ${args.secretKey ?? null},
              ${args.maxSize ?? null}, ${args.dirNameRule ?? null}, ${args.fileNameRule ?? null},
              ${JSON.stringify(args.settings ?? {})}::jsonb, ${args.nodeId ?? null})
      RETURNING *
    `) as Record<string, unknown>[];
    const row = normalizePolicy(rows[0]!);
    // 新建的第一条策略会成为默认策略：清掉默认策略的 memo/colo（以及
    // 绑定到它的组视图），否则 defaultPolicy() 最长 60s 还返回 null。
    await this.touchPolicyCache(row.id);
    return row;
  }

  /**
   * 策略缓存失效收口（与 UserRepo.touchCache 同一模式）：所有改动
   * 策略行的写路径都必须经过它，靠自觉一定会漏 —— 漏掉的后果是
   * 「改了配置但用户侧最长 10s / 300s 不生效」。
   */
  private async touchPolicyCache(id: number): Promise<void> {
    try {
      const { evictPolicyCache } = await import('../services/policyCache');
      await evictPolicyCache(id);
    } catch {
      // 缓存失效失败不该让写操作失败：TTL 会兜底
    }
    // 组→策略视图的 colo 副本里存的是完整策略行，改了策略内容（server /
    // 密钥 / 上传限制）后这份也是旧的。查出引用它的组并清掉，否则用户侧
    // 列目录/上传仍用老策略，最长 300s。
    try {
      // 先抬 grouppol 的 DB 代际，避免在途回填把旧视图写回共享 colo 缓存。
      try {
        await bumpDbGeneration(this.sql, GROUP_POLICY_FENCE);
      } catch {
        /* 跨节点靠删除 + TTL 兜底 */
      }
      const rows = (await this.sql`
        SELECT group_id FROM group_storage_policies WHERE policy_id = ${id}
        UNION
        SELECT id AS group_id FROM groups WHERE storage_policy_id = ${id}
      `) as Array<{ group_id: number | string }>;
      const { coloCacheDelete } = await import('../lib/coloCache');
      // 默认策略（id 最小的那条）可能正是被改的这条；进程内 memo 一并清掉。
      defaultPolicyMemo = null;
      await coloCacheDelete('policy:default');
      // 缩略图能力集合是按策略汇总出来的，策略一改这份 colo 副本也过时了。
      await coloCacheDelete('site:thumb_exts');
      for (const r of rows) {
        const gid = Number(r.group_id);
        if (!Number.isFinite(gid)) continue;
        groupPolicyIdCache.delete(gid);
        await coloCacheDelete(`grouppol:${gid}`);
      }
    } catch {
      // 同上，TTL 兜底
    }
  }

  async update(id: number, patchFields: Record<string, unknown>, encrypted: {
    accessKey?: string | null;
    secretKey?: string | null;
  }): Promise<void> {
    if (patchFields.name !== undefined) {
      await this.sql`UPDATE storage_policies SET name = ${patchFields.name as string}, updated_at = now() WHERE id = ${id}`;
    }
    if (patchFields.type !== undefined) {
      await this.sql`UPDATE storage_policies SET type = ${patchFields.type as string}, updated_at = now() WHERE id = ${id}`;
    }
    if (patchFields.server !== undefined) {
      await this.sql`UPDATE storage_policies SET server = ${patchFields.server as string | null}, updated_at = now() WHERE id = ${id}`;
    }
    if (patchFields.bucket_name !== undefined) {
      await this.sql`UPDATE storage_policies SET bucket_name = ${patchFields.bucket_name as string | null}, updated_at = now() WHERE id = ${id}`;
    }
    if (patchFields.is_private !== undefined) {
      await this.sql`UPDATE storage_policies SET is_private = ${patchFields.is_private as boolean | null}, updated_at = now() WHERE id = ${id}`;
    }
    if (patchFields.max_size !== undefined) {
      await this.sql`UPDATE storage_policies SET max_size = ${patchFields.max_size as number | null}, updated_at = now() WHERE id = ${id}`;
    }
    if (patchFields.dir_name_rule !== undefined) {
      await this.sql`UPDATE storage_policies SET dir_name_rule = ${patchFields.dir_name_rule as string | null}, updated_at = now() WHERE id = ${id}`;
    }
    if (patchFields.file_name_rule !== undefined) {
      await this.sql`UPDATE storage_policies SET file_name_rule = ${patchFields.file_name_rule as string | null}, updated_at = now() WHERE id = ${id}`;
    }
    if (patchFields.settings !== undefined) {
      await this.sql`
        UPDATE storage_policies SET settings = ${JSON.stringify(patchFields.settings)}::jsonb, updated_at = now()
        WHERE id = ${id}
      `;
    }
    if (patchFields.node_id !== undefined) {
      await this.sql`UPDATE storage_policies SET node_id = ${patchFields.node_id as number | null}, updated_at = now() WHERE id = ${id}`;
    }
    if (encrypted.accessKey !== undefined) {
      await this.sql`UPDATE storage_policies SET access_key = ${encrypted.accessKey}, updated_at = now() WHERE id = ${id}`;
    }
    if (encrypted.secretKey !== undefined) {
      await this.sql`UPDATE storage_policies SET secret_key = ${encrypted.secretKey}, updated_at = now() WHERE id = ${id}`;
    }
    await this.touchPolicyCache(id);
  }

  async softDelete(id: number): Promise<void> {
    await this.sql`UPDATE storage_policies SET deleted_at = now(), updated_at = now() WHERE id = ${id}`;
    await this.touchPolicyCache(id);
  }

  async countFiles(id: number): Promise<number> {
    const rows = (await this.sql`
      SELECT COUNT(*)::int AS total FROM files WHERE storage_policy_files = ${id} LIMIT 1
    `) as Record<string, unknown>[];
    return toNum(rows[0]?.total);
  }

  /** 实体（文件版本/缩略图）还挂在策略上时删策略会让下载与缩略图 40035。 */
  async countEntities(id: number): Promise<number> {
    const rows = (await this.sql`
      SELECT COUNT(*)::int AS total FROM entities WHERE storage_policy_entities = ${id} LIMIT 1
    `) as Record<string, unknown>[];
    return toNum(rows[0]?.total);
  }

  async countGroups(id: number): Promise<number> {
    const rows = (await this.sql`
      SELECT COUNT(*)::int AS total FROM groups WHERE storage_policy_id = ${id} AND deleted_at IS NULL
    `) as Record<string, unknown>[];
    return toNum(rows[0]?.total);
  }

  /** 多对多关联表没有外键，软删策略后留下的孤儿行会继续出现在组策略列表里。 */
  async countGroupLinks(id: number): Promise<number> {
    const rows = (await this.sql`
      SELECT COUNT(*)::int AS total FROM group_storage_policies WHERE policy_id = ${id} LIMIT 1
    `) as Record<string, unknown>[];
    return toNum(rows[0]?.total);
  }

  /** 清掉用户 settings 里指向该策略的上传偏好，避免删策略后上传解析失败。 */
  async clearUploadPreference(id: number): Promise<void> {
    await this.sql`
      UPDATE users
      SET settings = settings - 'upload_policy_id', updated_at = now()
      WHERE settings ->> 'upload_policy_id' ~ '^[0-9]+$'
        AND (settings ->> 'upload_policy_id')::integer = ${id}
    `;
  }
}

// ---------------------------------------------------------------------------
// 文件
// ---------------------------------------------------------------------------

export interface ListFilesArgs {
  parentId: number | null;
  ownerId: number | null;
  trash?: boolean;
  page: number;
  pageSize: number;
  orderBy: string;
  orderDirection: string;
  typeFilter?: number | null;
  nameKeyword?: string | null;
  /**
   * 「分享给我」是一棵**扁平**的树（原版 `inventory/file_utils.go:118-141`
   * 的 `childFileQuery(ownerID, isSymbolic=true, nil)`）：过滤条件是
   * `name <> '' AND owner_id = uid AND is_symbolic AND file_children IS NOT NULL`，
   * 不看 parentId。为 true 时忽略 `parentId` / `trash`。
   */
  sharedWithMe?: boolean;
}

/**
 * 根目录行的 isolate 级缓存。根是「每个请求都要用、建好之后永不变」的行，
 * 缓存它等于给每次导航省一跳 Neon 往返。TTL 兜住极端情况（用户被删重建）。
 */
const ROOT_CACHE_TTL_MS = 60_000;
const rootCache = new Map<number, { at: number; row: FileRow }>();

export class FileRepo {
  private sql: Sql;
  /** 绑定到一个具体的数据库客户端；库的选择由调用方决定（见 db/shard.ts）。 */
  constructor(sql: Sql) {
    this.sql = sql;
  }

  async byId(id: number): Promise<FileRow | null> {
    const rows = (await this.sql`
      SELECT * FROM files WHERE id = ${id} LIMIT 1
    `) as Record<string, unknown>[];
    return rows[0] ? normalizeFile(rows[0]) : null;
  }

  /** 批量取文件（分享列表这类「N 行各要一个文件」的场景，避免 N+1 往返）。 */
  async byIds(ids: number[]): Promise<Map<number, FileRow>> {
    const out = new Map<number, FileRow>();
    if (ids.length === 0) return out;
    const rows = (await this.sql`
      SELECT * FROM files WHERE id = ANY(${ids}::int[])
    `) as Record<string, unknown>[];
    for (const r of rows) {
      const f = normalizeFile(r);
      out.set(f.id, f);
    }
    return out;
  }

  /** 取用户根目录；不存在则创建（首次登录时调用）。 */
  async ensureRoot(ownerId: number): Promise<FileRow> {
    // 根目录是**每个请求都要用**的行（解析任何路径都从它开始），而它建好之后
    // 永远不会变、也删不掉。放 isolate 内存缓存 60s，等于每次导航省一跳
    // Neon 往返（200~400ms）。
    const cached = rootCache.get(ownerId);
    if (cached && Date.now() - cached.at < ROOT_CACHE_TTL_MS) return cached.row;

    const existing = (await this.sql`
      SELECT * FROM files WHERE owner_id = ${ownerId} AND file_children IS NULL AND name = '' LIMIT 1
    `) as Record<string, unknown>[];
    if (existing[0]) {
      const row = normalizeFile(existing[0]);
      rootCache.set(ownerId, { at: Date.now(), row });
      return row;
    }

    const rows = (await this.sql`
      INSERT INTO files (type, name, owner_id, size, is_symbolic)
      VALUES (1, '', ${ownerId}, 0, false)
      ON CONFLICT DO NOTHING
      RETURNING *
    `) as Record<string, unknown>[];
    if (rows[0]) {
      const row = normalizeFile(rows[0]);
      rootCache.set(ownerId, { at: Date.now(), row });
      return row;
    }

    // 并发下可能已被其它请求插入
    const again = (await this.sql`
      SELECT * FROM files WHERE owner_id = ${ownerId} AND file_children IS NULL AND name = '' LIMIT 1
    `) as Record<string, unknown>[];
    const row = normalizeFile(again[0]!);
    rootCache.set(ownerId, { at: Date.now(), row });
    return row;
  }

  /** 按父目录 + 名字找子节点。parentId 为 null 表示找根目录本身。 */
  async childByName(parentId: number | null, name: string): Promise<FileRow | null> {
    const rows = (await this.sql`
      SELECT * FROM files
      WHERE name = ${name}
        AND ((${parentId}::int IS NULL AND file_children IS NULL) OR file_children = ${parentId})
      LIMIT 1
    `) as Record<string, unknown>[];
    return rows[0] ? normalizeFile(rows[0]) : null;
  }

  /**
   * 沿 rootId 往下逐段匹配名字，**一次往返**。
   *
   * 逐段 childByName 是 N 次串行查询（每段 ~165ms + 网络），深目录光解析
   * 就要 1s 以上。这里把每层写成一条 CTE，Postgres 逐层走
   * (file_children, name) 索引，整条只在一次 HTTP 往返里完成。
   *
   * ⚠️ 每层都排除 `is_symbolic`：符号目录不可穿越，混进来会把路径
   * 「穿透」到别处。因此返回 null 有两种含义 —— 路径不存在，或者中途
   * 撞上了符号目录。需要区分时由调用方（fs.walk）用逐段慢路径复核。
   *
   * 只在 3 段以上用：1~2 段逐段查本来就只有一两百毫秒，不值得拼 SQL。
   */
  async resolvePathJoined(rootId: number, elements: string[]): Promise<FileRow | null> {
    if (elements.length === 0) return null;
    const params: unknown[] = [rootId];
    const ctes: string[] = ['c0 AS (SELECT id FROM files WHERE id = $1)'];
    for (let i = 0; i < elements.length; i += 1) {
      params.push(elements[i]);
      // 中间层只取 id，最后一层取全字段：少一次宽行物化。
      const cols = i === elements.length - 1 ? 'f.*' : 'f.id';
      ctes.push(
        `c${i + 1} AS (
           SELECT ${cols} FROM files f
           JOIN c${i} p ON f.file_children = p.id
           WHERE f.name = $${i + 2} AND f.is_symbolic = false
         )`,
      );
    }
    const rows = (await this.sql(
      `WITH ${ctes.join(', ')} SELECT * FROM c${elements.length} LIMIT 1`,
      params,
    )) as Record<string, unknown>[];
    return rows[0] ? normalizeFile(rows[0]) : null;
  }

  /**
   * 沿路径逐段向下查找。返回 null 表示路径不存在。
   *
   * 3 段以上交给 resolvePathJoined（一次往返），浅路径仍逐段查。
   * ⚠️ 这里**故意不用** `WITH RECURSIVE` —— 线上实测（Server-Timing
   * 分段，2026-10-26）递归 CTE 单条要 500~1900ms，而带索引的简单查询只要
   * ~165ms（`unnest` 进递归项后计划器不走索引）。逐层 CTE 是另一回事：
   * 每层都是独立的索引查找，计划器能展开。
   */
  async resolvePath(ownerId: number, elements: string[]): Promise<FileRow | null> {
    // A cached parent ID may now belong to a renamed or trashed subtree.
    let current = await this.ensureRoot(ownerId);
    if (elements.length >= 3) {
      const fast = await this.resolvePathJoined(current.id, elements);
      if (fast) return fast;
    }
    for (const el of elements) {
      if (current.is_symbolic || current.type !== 1) return null;
      const next = await this.childByName(current.id, el);
      if (!next) return null;
      current = next;
    }
    return current;
  }

  /**
   * 从某节点往上收集路径段（一次查询）。
   *
   * 返回**由深到浅**的名字数组，不含根（根的名字是空串）；回收站项（父为 null）
   * 返回空数组。`pathOf()` 原来每上一级打一次库，深目录列一次表就是好几跳。
   */
  async ancestorNames(id: number): Promise<string[]> {
    try {
      // 深度上限防环：数据损坏（file_children 指回后代）时递归会无限展开，
      // 直到打爆内存/超时。正常路径深度个位数，256 足够（对齐上游
      // f64017ed 给递归查询加上限的做法）。
      const rows = (await this.sql(
        `WITH RECURSIVE up(id, name, parent, depth) AS (
           SELECT id, name, file_children, 0 FROM files WHERE id = $1
           UNION ALL
           SELECT f.id, f.name, f.file_children, u.depth + 1
           FROM files f JOIN up u ON f.id = u.parent
           WHERE u.depth < 256
         )
         SELECT name, depth FROM up WHERE name <> '' ORDER BY depth ASC`,
        [id],
      )) as { name: string; depth: number }[];
      // depth 0 是节点自身 → 由浅到深排好再反过来，保持「由深到浅」契约
      return rows.map((r) => r.name).reverse();
    } catch (e) {
      console.error('ancestorNames query failed', e instanceof Error ? e.message : e);
      return [];
    }
  }

  /** 列出目录内容（或回收站内容）。 */
  async list(args: ListFilesArgs): Promise<{ files: FileRow[]; total: number }> {
    const orderCol = whitelist(args.orderBy, ['name', 'size', 'updated_at', 'created_at'], 'name');
    const orderDir = whitelist(args.orderDirection, ['asc', 'desc'], 'asc');

    const params: unknown[] = [];
    const add = (value: unknown): string => {
      params.push(value);
      return `$${params.length}`;
    };

    const conds: string[] = [];

    // 「分享给我」：扁平列表，不按父目录过滤（见 ListFilesArgs.sharedWithMe）
    if (args.sharedWithMe) {
      conds.push(`f.name <> '' AND f.is_symbolic = TRUE AND f.file_children IS NOT NULL`);
    } else if (args.trash) {
      conds.push(`f.file_children IS NULL AND f.name <> ''`);
    } else if (args.parentId === null) {
      conds.push(`f.file_children IS NULL AND f.name = ''`);
    } else {
      conds.push(`f.file_children = ${add(args.parentId)}`);
    }

    // 与官方 `childFileQuery`（inventory/file_utils.go:118-141）对齐：
    //   查「**指定父目录**的子项」时官方走 `QueryChildren(root)`，只看
    //   `file_children`，**不加 owner 过滤**；owner 只用于「按属主划范围」的
    //   查询（根/孤儿 parentId=null、回收站、分享给我）。
    //
    // 之前对所有查询都叠 `owner_id`：只要子项属主与目录属主不一致（历史数据、
    // 跨账号写入等），整个目录就会被列成空 —— 分享链接因此看起来「失效」。
    const ownerScoped =
      args.parentId === null || args.trash === true || args.sharedWithMe === true;
    if (ownerScoped && args.ownerId !== null && args.ownerId !== undefined) {
      conds.push(`f.owner_id = ${add(args.ownerId)}`);
    }
    if (args.typeFilter !== null && args.typeFilter !== undefined) {
      conds.push(`f.type = ${add(args.typeFilter)}`);
    }
    if (args.nameKeyword) {
      // ILIKE 里 `%` `_` 是通配符：用户搜字面量 "_" 或 "%" 时必须转义，
      // 否则会匹配到任意文件（和 searchByName 的写法保持一致）。
      const kw = args.nameKeyword.replace(/[\\%_]/g, (m) => `\\${m}`);
      conds.push(`f.name ILIKE '%' || ${add(kw)} || '%' ESCAPE '\\'`);
    }

    const where = conds.length > 0 ? conds.join(' AND ') : 'TRUE';
    // 空页兜底要用「只含 where 参数」的副本：下面 add() 会往同一个数组里追加
    // LIMIT/OFFSET 的占位符，直接复用会多出两个参数，Postgres 直接报错。
    const whereParams = params.slice();

    const limitPlaceholder = add(args.pageSize);
    const offsetPlaceholder = add(Math.max(0, args.page) * args.pageSize);

    // ⚠️ 关键性能点：列表 + 总数**必须合成一条 SQL**。
    //
    // Neon HTTP 驱动下，每次 `sql\`...\`` 都是独立的 HTTPS 往返（实测冷态
    // 350~500ms，连接池饱和时会飙到秒级）。原实现发两条查询（分页行 + COUNT），
    // 等于把「列目录」的固定成本直接翻倍。改用窗口函数 `COUNT(*) OVER ()`
    // 让同一次扫描同时产出总数与分页行：
    //
    //   - 内层先在**裁剪前**的完整结果集上算出 total（窗口函数在 LIMIT 之前求值）
    //   - 外层再做 ORDER BY + LIMIT/OFFSET，只把 total 透传出去
    //
    // 边界：翻到**空页**时窗口函数不产出任何行，total 会退化成 0。这个差异
    // 对网页列表无所谓，但官方**桌面客户端**是按 `total_items` 推算还有没有
    // 下一页的（list_files_all）：offset 越过末尾拿到 total=0 时，它会把目录
    // 判成空的并中止同步根枚举。所以这里对「空页且不是第一页」补一次 COUNT ——
    // 只在越界那次请求多一个往返，热路径仍是单查询。
    const rows = (await this.sql(
      `SELECT * FROM (
         SELECT f.*, COUNT(*) OVER () AS _total FROM files f
         WHERE ${where}
         ORDER BY f.${orderCol} ${orderDir}, f.id ASC
         LIMIT ${limitPlaceholder} OFFSET ${offsetPlaceholder}
       ) page`,
      params,
    )) as Record<string, unknown>[];

    if (rows.length === 0 && args.page > 0) {
      const countRows = (await this.sql(
        `SELECT COUNT(*)::int AS total FROM files f WHERE ${where}`,
        whereParams,
      )) as Record<string, unknown>[];
      return { files: [], total: toNum(countRows[0]?.total) };
    }

    return { files: rows.map(normalizeFile), total: toNum(rows[0]?._total) };
  }

  /**
   * 按文件名搜索当前用户的文件（跨目录，排除回收站）。
   *
   * 说明清楚一点：**这不是原版的全文检索**。原版 `GET /file/search` 走
   * `pkg/filemanager/manager/fulltextindex.go`，依赖 Tika 之类的正文抽取器
   * 建索引，边缘版没有抽取器也没有索引服务，所以退化为文件名 ILIKE 匹配，
   * 命中项的 `content`（正文片段）恒为空串。
   *
   * 回收站的判定与 `list()` 一致：`file_children IS NULL AND name <> ''`
   * （见 `moveToTrash`）。这里用 `file_children IS NOT NULL` 把它排除掉。
   */
  async searchByName(args: {
    ownerId: number;
    keyword: string;
    offset: number;
    limit: number;
  }): Promise<{ files: FileRow[]; total: number }> {
    // ILIKE 里 `%` 和 `_` 是通配符，用户搜字面量时必须转义，否则搜 "a_b" 会命中 "axb"
    const escaped = args.keyword.replace(/[\\%_]/g, (m) => `\\${m}`);
    const offset = Math.max(0, args.offset);

    // 和 list 一样合成一条：`COUNT(*) OVER ()` 在同一次扫描里算出总数，
    // 不用再发一条全表 ILIKE。空页（offset 越界）窗口函数不产出行，
    // total 会退化成 0，那种情况才补一次 COUNT。
    const rows = (await this.sql(
      `SELECT * FROM (
         SELECT f.*, COUNT(*) OVER () AS _total FROM files f
         WHERE f.owner_id = $1
           AND f.file_children IS NOT NULL
           AND f.name ILIKE '%' || $2 || '%' ESCAPE '\\'
         ORDER BY f.name ASC, f.id ASC
         LIMIT $3 OFFSET $4
       ) page`,
      [args.ownerId, escaped, args.limit, offset],
    )) as Record<string, unknown>[];

    if (rows.length === 0 && offset > 0) {
      const countRows = (await this.sql(
        `SELECT COUNT(*)::int AS total FROM files f
         WHERE f.owner_id = $1
           AND f.file_children IS NOT NULL
           AND f.name ILIKE '%' || $2 || '%' ESCAPE '\\'`,
        [args.ownerId, escaped],
      )) as Record<string, unknown>[];
      return { files: [], total: toNum(countRows[0]?.total) };
    }

    return { files: rows.map(normalizeFile), total: toNum(rows[0]?._total) };
  }

  /**
   * 「高级搜索」：在目录子树内按条件递归找文件。
   *
   * 对应上游 `inventory/file_utils.go` 的 `searchQuery()` +
   * `dbfs/navigator.go` 的 `search()`（逐层走文件夹）。上游在 Go 里逐层
   * 发查询（`max_recursive_searched_folder` 默认 65535），边缘这里换成
   * **一条递归 CTE**：零次额外的跨区往返，Postgres 自己展开子树。
   *
   * 前端的「高级搜索」把条件编进 URI（`cloudreve://my/x?name=*.png&size_gte=…`），
   * 过去这些参数被直接忽略、列表原样返回 —— 用户以为搜完了，其实什么都没筛。
   * 过滤器由 `lib/searchQuery.ts` 从 URI 解析出来，这里只管拼 SQL：
   *   - 名字：上游语义（引号=包含、`*`=LIKE、`case_folding`=ILIKE）；
   *   - metadata：`meta_<key>` / `exact_meta_<key>` 前缀过滤（只认公共元数据）；
   *   - size / created_at / updated_at 区间（Unix 秒）。
   */
  async searchUnder(args: {
    rootId: number;
    /** 传了就额外限定属主（my 空间）；分享子树靠 rootId 圈范围，不用传 */
    ownerId: number | null;
    filters: SearchFilters;
    page: number;
    pageSize: number;
    orderBy: string;
    orderDirection: string;
    /**
     * 分域部署时由调用方预解析的「满足 metadata 条件的 file_id 集合」。
     *
     * `metadata` 表在配了 `METADATA_DB` 时会被搬到**元数据域库**，且搬迁
     * 完成后 `domainBootstrap` 会 `DELETE FROM metadata` 清空主库侧。而本方法
     * 跑在主库上，原来直接用 `EXISTS (SELECT 1 FROM metadata ...)` 做主库内
     * 的关联 —— 分域之后那个子查询永远查不到东西，**按元数据搜索静默失效**
     * （返回 0 条，无报错）。
     *
     * 传了就只用这个集合做过滤（跨库查询由调用方在域库上完成）；
     * 不传则沿用主库内的 EXISTS（未分域部署的行为完全不变）。
     */
    metaFileIds?: number[] | null;
  }): Promise<{ files: FileRow[]; total: number }> {
    const orderCol = whitelist(args.orderBy, ['name', 'size', 'updated_at', 'created_at'], 'name');
    const orderDir = whitelist(args.orderDirection, ['asc', 'desc'], 'asc');

    const params: unknown[] = [];
    const add = (value: unknown): string => {
      params.push(value);
      return `$${params.length}`;
    };

    const conds: string[] = [`f.is_symbolic = FALSE`];

    if (args.ownerId !== null) {
      conds.push(`f.owner_id = ${add(args.ownerId)}`);
    }

    // 文件名条件：OR / AND 由 name_op_or 决定（上游 file.Or / file.And）
    if (args.filters.names.length > 0) {
      const preds = args.filters.names.map((n) => {
        const op = n.quoted || args.filters.caseFolding ? 'ILIKE' : 'LIKE';
        return `f.name ${op} ${add(n.pattern)} ESCAPE '\\'`;
      });
      conds.push(args.filters.nameOpOr ? `(${preds.join(' OR ')})` : `(${preds.join(' AND ')})`);
    }

    if (args.filters.type !== null) {
      conds.push(`f.type = ${add(args.filters.type)}`);
    }

    // metadata 过滤。
    //
    // 分域部署（metadata 在独立库）时，调用方已把「满足条件的 file_id」查好传进
    // `metaFileIds`，这里只需与主库的 files 做集合相交 —— 绝不能再用跨库 JOIN：
    // 主库侧的表已被 domainBootstrap 清空，JOIN 会静默返回 0 条。
    const usePrecomputedMeta = args.metaFileIds !== undefined && args.metaFileIds !== null;
    if (usePrecomputedMeta) {
      const ids = args.metaFileIds as number[];
      // 空数组 = 没有任何文件满足 metadata 条件 → 整个查询直接无结果。
      // 不能省略这个条件（那样会退化成「忽略元数据过滤」）。
      conds.push(ids.length > 0 ? `f.id = ANY(${add(ids)}::int[])` : 'FALSE');
    }
    // exact = 值全等；非 exact 时空值只要求键存在（上游同语义）
    for (const m of usePrecomputedMeta ? [] : args.filters.metas) {
      const keyP = add(m.key);
      if (m.exact) {
        const valP = add(m.value);
        conds.push(
          `EXISTS (SELECT 1 FROM metadata mm WHERE mm.file_id = f.id AND mm.deleted_at IS NULL AND mm.is_public AND mm.name = ${keyP} AND mm.value = ${valP})`,
        );
      } else if (m.value === '') {
        conds.push(
          `EXISTS (SELECT 1 FROM metadata mm WHERE mm.file_id = f.id AND mm.deleted_at IS NULL AND mm.is_public AND mm.name = ${keyP})`,
        );
      } else {
        // metadata 值同样来自用户输入（URL `?meta_<key>=<value>`），
        // 不转义的话 `?` 里的 % / _ 会被当通配符，搜字面量变成全表命中。
        const valP = add(escapeLike(m.value));
        conds.push(
          `EXISTS (SELECT 1 FROM metadata mm WHERE mm.file_id = f.id AND mm.deleted_at IS NULL AND mm.is_public AND mm.name = ${keyP} AND mm.value ILIKE '%' || ${valP} || '%' ESCAPE '\\')`,
        );
      }
    }

    if (args.filters.sizeGte !== null) conds.push(`f.size >= ${add(args.filters.sizeGte)}`);
    if (args.filters.sizeLte !== null) conds.push(`f.size <= ${add(args.filters.sizeLte)}`);
    if (args.filters.createdGte !== null)
      conds.push(`f.created_at >= to_timestamp(${add(args.filters.createdGte)})`);
    if (args.filters.createdLte !== null)
      conds.push(`f.created_at <= to_timestamp(${add(args.filters.createdLte)})`);
    if (args.filters.updatedGte !== null)
      conds.push(`f.updated_at >= to_timestamp(${add(args.filters.updatedGte)})`);
    if (args.filters.updatedLte !== null)
      conds.push(`f.updated_at <= to_timestamp(${add(args.filters.updatedLte)})`);

    const where = conds.join(' AND ');
    // 空页兜底要用「只含 where 参数」的副本，理由同 list()：下面 add() 会把
    // LIMIT/OFFSET 的占位符追加到同一个数组里。
    //
    // rootId 也必须在拍快照**之前**分配：它出现在主查询的递归 CTE 里，位置在
    // SELECT 之前，若等到后面才 add() 就会拿到比参数数组还大的编号，兜底
    // COUNT 复用 where 时直接越界（Postgres: parameter not found）。
    const rootP = add(args.rootId);
    const whereParams = params.slice();
    const limitP = add(args.pageSize);
    const offsetP = add(Math.max(0, args.page) * args.pageSize);

    // COUNT(*) OVER () 与 list() 同款：一条往返同时拿行与总数
    const rows = (await this.sql(
      `WITH RECURSIVE scope(id) AS (
         SELECT id FROM files WHERE id = ${rootP}
         UNION ALL
         SELECT c.id FROM files c JOIN scope s ON c.file_children = s.id WHERE c.is_symbolic = FALSE
       )
       SELECT * FROM (
         SELECT f.*, COUNT(*) OVER () AS _total
         FROM files f JOIN scope sc ON f.file_children = sc.id
         WHERE ${where}
         ORDER BY f.${orderCol} ${orderDir}, f.id ASC
         LIMIT ${limitP} OFFSET ${offsetP}
       ) page`,
      params,
    )) as Record<string, unknown>[];

    // 边界同 list()：翻到空页时窗口函数不产出行，total 会退化成 0，
    // 桌面客户端会据此判成「没有更多结果」并中止枚举 —— 补一次 COUNT。
    if (rows.length === 0 && args.page > 0) {
      // whereParams 里已经含 rootId（它在上面与 where 条件一起分配的），所以
      // 这里直接复用：占位符 $1..$k 与参数数组严格一一对应，不能再用 add()。
      const countRows = (await this.sql(
        `WITH RECURSIVE scope(id) AS (
           SELECT id FROM files WHERE id = ${rootP}
           UNION ALL
           SELECT c.id FROM files c JOIN scope s ON c.file_children = s.id WHERE c.is_symbolic = FALSE
         )
         SELECT COUNT(*)::int AS total FROM files f JOIN scope sc ON f.file_children = sc.id
         WHERE ${where}`,
        whereParams,
      )) as Record<string, unknown>[];
      return { files: [], total: toNum(countRows[0]?.total) };
    }

    return { files: rows.map(normalizeFile), total: toNum(rows[0]?._total) };
  }

  /**
   * 统计可建全文索引的文件数。对应上游 `FileClient.CountIndexableFiles`。
   *
   * 「可索引」的判定：有主实体、不在回收站（`file_children IS NOT NULL`）、
   * 扩展名在抽取器白名单里。
   */
  async countIndexableFiles(ownerId: number, exts: string[]): Promise<number> {
    if (!exts.length) return 0;
    const rows = (await this.sql(
      `SELECT COUNT(*)::int AS total FROM files f
       WHERE f.owner_id = $1
         AND f.file_children IS NOT NULL
         AND f.primary_entity IS NOT NULL
         AND lower(substring(f.name from '\\.([^.]*)$')) = ANY($2::text[])`,
      [ownerId, exts],
    )) as Record<string, unknown>[];
    return toNum(rows[0]?.total);
  }

  /**
   * 全站可建索引的文件数（管理端「索引健康」对账用）。
   *
   * 与 countIndexableFiles 同一套谓词，只是不按 owner 过滤。索引是全局的
   * 一个 Meilisearch 索引，对账也必须是全站口径，否则管理员看到「索引 3000
   * 文档 / 库 40 文件」会以为索引多了。
   */
  async countIndexableFilesAll(exts: string[]): Promise<number> {
    if (!exts.length) return 0;
    const rows = (await this.sql(
      `SELECT COUNT(*)::int AS total FROM files f
       WHERE f.file_children IS NOT NULL
         AND f.primary_entity IS NOT NULL
         AND lower(substring(f.name from '\\.([^.]*)$')) = ANY($1::text[])`,
      [exts],
    )) as Record<string, unknown>[];
    return toNum(rows[0]?.total);
  }

  /**
   * 分页列举可建索引的文件（按 id 升序游标推进）。
   * 对应上游 `FileClient.ListIndexableFiles`，用于重建索引任务分批推进。
   */
  async listIndexableFiles(args: {
    ownerId: number;
    afterId: number;
    limit: number;
    exts: string[];
  }): Promise<FileRow[]> {
    if (!args.exts.length) return [];
    const rows = (await this.sql(
      `SELECT f.* FROM files f
       WHERE f.owner_id = $1
         AND f.file_children IS NOT NULL
         AND f.primary_entity IS NOT NULL
         AND f.id > $2
         AND lower(substring(f.name from '\\.([^.]*)$')) = ANY($3::text[])
       ORDER BY f.id ASC
       LIMIT $4`,
      [args.ownerId, Math.max(0, args.afterId), args.exts, args.limit],
    )) as Record<string, unknown>[];
    return rows.map(normalizeFile);
  }

  /**
   * 递归统计目录下的文件数与总大小。用于文件夹摘要。
   * 走一次递归 CTE，避免 N+1 查询。
   */
  async folderSummary(folderId: number): Promise<{ size: number; files: number; folders: number }> {
    // 两道上限（对齐上游 f64017ed 的递归查询边界）：
    //   深度 64 层 —— 正常文件树远小于它，数据损坏成环时到此为止；
    //   10 万行   —— 超宽目录只统计前 10 万项，避免一次摘要把内存打爆。
    const rows = (await this.sql`
      WITH RECURSIVE sub AS (
        SELECT id, type, size, 0 AS depth FROM files WHERE file_children = ${folderId}
        UNION ALL
        SELECT f.id, f.type, f.size, sub.depth + 1
        FROM files f JOIN sub ON f.file_children = sub.id
        WHERE sub.depth < 64
      )
      SELECT
        COALESCE(SUM(CASE WHEN type = 0 THEN size ELSE 0 END), 0) AS total_size,
        COUNT(*) FILTER (WHERE type = 0)::int AS file_count,
        COUNT(*) FILTER (WHERE type = 1)::int AS folder_count
      FROM (SELECT * FROM sub LIMIT 100000) capped
    `) as Record<string, unknown>[];
    const r = rows[0] ?? {};
    return {
      size: toNum(r.total_size),
      files: toNum(r.file_count),
      folders: toNum(r.folder_count),
    };
  }

  async create(args: {
    type: number;
    name: string;
    ownerId: number;
    parentId: number | null;
    size?: number;
    policyId?: number | null;
    primaryEntity?: number | null;
    isSymbolic?: boolean;
    props?: FileProps | Record<string, unknown>;
    encrypted?: boolean;
  }): Promise<FileRow> {
    const rows = (await this.sql`
      INSERT INTO files (type, name, owner_id, file_children, size, storage_policy_files,
                         primary_entity, is_symbolic, props, encrypted)
      VALUES (${args.type}, ${args.name}, ${args.ownerId}, ${args.parentId}, ${args.size ?? 0},
              ${args.policyId ?? null}, ${args.primaryEntity ?? null},
              ${args.isSymbolic ?? false},
              ${JSON.stringify(args.props ?? {})}::jsonb, ${args.encrypted ?? false})
      RETURNING *
    `) as Record<string, unknown>[];
    return normalizeFile(rows[0]!);
  }

  /**
   * 并发安全地创建目录。
   *
   * 文件夹上传时，前端会**并行**开启多个上传会话，每个会话都经由
   * `ensureFolderChain` 尝试补齐同一批缺失的父目录；多个请求在同一时刻
   * `INSERT` 同一个 `(file_children, name)` 会撞唯一约束
   * `file_file_children_name`（`ON files (file_children, name) WHERE file_children
   *  IS NOT NULL`）。
   *
   * 这里用 `ON CONFLICT ... DO NOTHING RETURNING`（与 `ensureRoot` 同思路，
   * 原子且安全）：第一个插入成功、其余落到已存在的行上；为空时回查一次拿到
   * 那一行（唯一约束保证它一定存在）。返回最终那一行（可能是别的请求刚建的）。
   */
  async createFolderIfAbsent(args: {
    parentId: number;
    ownerId: number;
    name: string;
    policyId?: number | null;
  }): Promise<FileRow> {
    const rows = (await this.sql`
      INSERT INTO files (type, name, owner_id, file_children, size, storage_policy_files, props)
      VALUES (1, ${args.name}, ${args.ownerId}, ${args.parentId}, 0, ${args.policyId ?? null}, '{}'::jsonb)
      ON CONFLICT (file_children, name) WHERE file_children IS NOT NULL DO NOTHING
      RETURNING *
    `) as Record<string, unknown>[];
    if (rows[0]) return normalizeFile(rows[0]);
    // 并发下被其它请求抢先创建：重新查出来（唯一约束保证它一定存在）
    const existing = await this.childByName(args.parentId, args.name);
    if (!existing) {
      // 理论不可达：约束拦住了重复插入，回查应总能拿到行
      throw new Error('Folder row disappeared after conflict-safe insert');
    }
    return existing;
  }

  /**
   * 并发安全地创建文件占位（与 `createFolderIfAbsent` 同款思路）。
   * 同一文件被两个上传会话同时创建时会撞 `(file_children, name)` 唯一约束，
   * 用 `ON CONFLICT DO NOTHING` 让第一个成功、其余落到已存在的行上。
   * 返回 `{ row, created }`：created=true 表示本请求新建的行，
   * false 表示并发下由别的请求创建、这里回查拿到的已存在行。
   */
  async createFileIfAbsent(args: {
    name: string;
    ownerId: number;
    parentId: number;
    size?: number;
    policyId?: number | null;
    primaryEntity?: number | null;
    encrypted?: boolean;
  }): Promise<{ row: FileRow; created: boolean }> {
    const rows = (await this.sql`
      INSERT INTO files (type, name, owner_id, file_children, size, storage_policy_files,
                         primary_entity, props, encrypted)
      VALUES (0, ${args.name}, ${args.ownerId}, ${args.parentId}, ${args.size ?? 0},
              ${args.policyId ?? null}, ${args.primaryEntity ?? null},
              '{}'::jsonb, ${args.encrypted ?? false})
      ON CONFLICT (file_children, name) WHERE file_children IS NOT NULL DO NOTHING
      RETURNING *
    `) as Record<string, unknown>[];
    if (rows[0]) return { row: normalizeFile(rows[0]), created: true };
    const existing = await this.childByName(args.parentId, args.name);
    if (!existing) {
      throw new Error('File row disappeared after conflict-safe insert');
    }
    return { row: existing, created: false };
  }

  /**
   * 在指定目录下批量创建文件夹（同名已存在则跳过）。
   *
   * 注册时给新用户铺「初始文件夹」用：一条 `INSERT ... SELECT ... unnest`
   * 搞定，避免每个目录一次 `childByName` + 一次 `create`（边缘单次往返 ~250ms，
   * 三个目录就是 6 次串行）。
   *
   * ⚠️ 必须 `SELECT DISTINCT`：`files` 上有唯一索引
   * `(file_children, name) WHERE file_children IS NOT NULL`，同一批 names 里
   * 出现重复会让 `unnest` 产出两行同名，`NOT EXISTS` 在语句快照里看不到
   * 自己刚插的行 → 两行都插入 → 唯一约束冲突（PGlite 实测）。
   */
  async createFoldersIfAbsent(
    parentId: number,
    ownerId: number,
    names: string[],
  ): Promise<void> {
    if (names.length === 0) return;
    await this.sql`
      INSERT INTO files (type, name, owner_id, file_children, size, props)
      SELECT ${1}::int, n, ${ownerId}, ${parentId}, 0, '{}'::jsonb
      FROM (SELECT DISTINCT unnest(${names}::text[]) AS n) AS uniq
      WHERE NOT EXISTS (
        SELECT 1 FROM files f WHERE f.file_children = ${parentId} AND f.name = uniq.n
      )
    `;
  }

  async rename(id: number, newName: string): Promise<boolean> {
    // 守卫并发改名：fs 层的 childByName 预检与这条 UPDATE 之间有窗口，两个
    // 并发请求把不同文件改成同名时，裸 UPDATE 会把 (file_children, name)
    // 唯一冲突裸抛成 500。两层合璧：NOT EXISTS 挡「已提交的同名」；
    // 改不同行的两个并发请求互相看不见对方未提交的改名（MVCC 快照、行锁
    // 互不相干），只能靠唯一索引仲裁 —— 接住 23505 转成干净的 false。
    try {
      const rows = (await this.sql`
        UPDATE files SET name = ${newName}, updated_at = now()
        WHERE id = ${id} AND NOT EXISTS (
          SELECT 1 FROM files f
          WHERE f.file_children = (SELECT file_children FROM files WHERE id = ${id})
            AND f.name = ${newName} AND f.id <> ${id}
        )
        RETURNING id
      `) as { id: number }[];
      return rows.length === 1;
    } catch (e) {
      if ((e as { code?: unknown })?.code === '23505') return false;
      throw e;
    }
  }

  /**
   * 管理端改文件的存储策略。只改 `storage_policy_files` 这一列的「策略归属」，
   * 不搬动任何 blob —— 与原版 `UpsertFileService` 的语义一致（变更后由后续
   * 写入/上传落新策略，已存在的实体仍指向原节点）。
   */
  async updateStoragePolicy(id: number, policyId: number | null): Promise<void> {
    await this.sql`
      UPDATE files SET storage_policy_files = ${policyId}, updated_at = now() WHERE id = ${id}
    `;
  }

  async move(ids: number[], dstParentId: number | null): Promise<void> {
    if (ids.length === 0) return;
    // 单条 UPDATE：批量移动（整目录搬移）原来逐 id 一条语句。
    await this.sql`
      UPDATE files SET file_children = ${dstParentId}, updated_at = now()
      WHERE id = ANY(${ids}::int[])
    `;
  }
  /** A single entry, its completed versions and their reference counts must
   * become visible together. Directory children are copied separately. */
  async copyEntry(src: FileRow, parentId: number, name: string, policyId: number): Promise<FileRow | null> {
    const rows = await this.sql`
      WITH source AS (
        SELECT f.* FROM files f JOIN files p ON p.id = ${parentId}
        WHERE f.id = ${src.id} AND f.owner_id = ${src.owner_id} AND f.type = ${src.type}
          AND f.file_children = ${src.file_children} AND f.name = ${src.name} AND NOT f.is_symbolic
          AND f.primary_entity IS NOT DISTINCT FROM ${src.primary_entity}::int
          AND p.owner_id = f.owner_id AND p.type = 1 AND NOT p.is_symbolic
          AND (p.file_children IS NOT NULL OR p.name = '')
        FOR SHARE OF f, p
      ), available AS (
        SELECT e.id, e.type FROM source s JOIN file_entities fe ON fe.file_id = s.id
        JOIN entities e ON e.id = fe.entity_id
        WHERE s.type = 0 AND s.primary_entity IS NOT NULL AND e.deleted_at IS NULL
          AND e.upload_session_id IS NULL AND e.reference_count > 0
        ORDER BY e.id FOR SHARE OF fe FOR UPDATE OF e
      ), copied AS (
        INSERT INTO files (type, name, owner_id, file_children, size, storage_policy_files,
                           primary_entity, props, encrypted)
        SELECT s.type, ${name}, s.owner_id, ${parentId}, s.size, ${policyId},
               s.primary_entity, s.props, s.encrypted
        FROM source s WHERE s.type = 1 OR (s.primary_entity IS NULL AND s.size = 0)
          OR EXISTS (SELECT 1 FROM available WHERE id = s.primary_entity AND type = 0)
        RETURNING *
      ), retained AS (
        UPDATE entities e SET reference_count = e.reference_count + 1, updated_at = now()
        FROM available a WHERE a.id = e.id AND EXISTS (SELECT 1 FROM copied)
        RETURNING e.id
      ), linked AS (
        INSERT INTO file_entities (file_id, entity_id)
        SELECT c.id, r.id FROM copied c CROSS JOIN retained r
      )
      SELECT * FROM copied
    ` as Record<string, unknown>[];
    return rows[0] ? normalizeFile(rows[0]) : null;
  }

  /** WebDAV file overwrite. Vacate the unique name and publish the replacement
   * in the same statement. A stale source or destination must leave both intact. */
  async replaceFile(src: FileRow, dst: FileRow, copy: boolean): Promise<FileRow | null> {
    if (src.id === dst.id || src.owner_id !== dst.owner_id) return null;
    const rows = await this.sql`
      WITH locked AS (
        SELECT * FROM files WHERE owner_id = ${src.owner_id} AND type = 0 AND (
          (id = ${src.id} AND name = ${src.name} AND file_children = ${src.file_children}
            AND primary_entity IS NOT DISTINCT FROM ${src.primary_entity}::int)
          OR (id = ${dst.id} AND name = ${dst.name} AND file_children = ${dst.file_children}
            AND primary_entity IS NOT DISTINCT FROM ${dst.primary_entity}::int)
        ) ORDER BY id FOR UPDATE
      ), available AS (
        SELECT e.id, e.type FROM locked s JOIN file_entities fe ON fe.file_id = s.id
        JOIN entities e ON e.id = fe.entity_id
        WHERE s.id = ${src.id} AND s.primary_entity IS NOT NULL AND e.deleted_at IS NULL
          AND e.upload_session_id IS NULL AND e.reference_count > 0
          AND (${copy}::boolean OR e.id = s.primary_entity)
        ORDER BY e.id FOR SHARE OF fe FOR UPDATE OF e
      ), displaced AS (
        UPDATE files SET name = ${uuidv4()}, file_children = NULL, updated_at = now()
        WHERE id = ${dst.id} AND (SELECT count(*) FROM locked) = 2
          AND EXISTS (
            SELECT 1 FROM locked s WHERE s.id = ${src.id} AND (
              (s.primary_entity IS NULL AND s.size = 0) OR
              EXISTS (SELECT 1 FROM available WHERE id = s.primary_entity AND type = 0)
            )
          )
        RETURNING id
      ), moved AS (
        UPDATE files SET name = ${dst.name}, file_children = ${dst.file_children}, updated_at = now()
        WHERE id = ${src.id} AND NOT ${copy}::boolean AND EXISTS (SELECT 1 FROM displaced)
        RETURNING *
      ), copied AS (
        INSERT INTO files (type, name, owner_id, file_children, size, storage_policy_files,
                           primary_entity, props, encrypted)
        SELECT 0, ${dst.name}, owner_id, ${dst.file_children}, size, storage_policy_files,
               primary_entity, props, encrypted
        FROM locked WHERE id = ${src.id} AND ${copy}::boolean AND EXISTS (SELECT 1 FROM displaced)
        RETURNING *
      ), retained AS (
        UPDATE entities e SET reference_count = e.reference_count + 1, updated_at = now()
        FROM available a WHERE a.id = e.id AND EXISTS (SELECT 1 FROM copied)
        RETURNING e.id
      ), linked AS (
        INSERT INTO file_entities (file_id, entity_id)
        SELECT c.id, r.id FROM copied c CROSS JOIN retained r
      )
      SELECT * FROM moved UNION ALL SELECT * FROM copied
    ` as Record<string, unknown>[];
    return rows[0] ? normalizeFile(rows[0]) : null;
  }

  /** Match the exact trash entry. A retry must not move an already restored
   * file or an entry that has been trashed again under another name. */
  async restoreFromTrash(file: FileRow, parentId: number, name: string): Promise<FileRow | null> {
    const rows = await this.sql`
      WITH parent AS (
        SELECT id FROM files WHERE id = ${parentId} AND owner_id = ${file.owner_id}
          AND type = 1 AND NOT is_symbolic AND (file_children IS NOT NULL OR name = '')
        FOR SHARE
      )
      UPDATE files f SET file_children = parent.id, name = ${name}, updated_at = now()
      FROM parent WHERE f.id = ${file.id} AND f.owner_id = ${file.owner_id}
        AND f.file_children IS NULL AND f.name <> '' AND f.name = ${file.name}
      RETURNING f.*
    ` as Record<string, unknown>[];
    return rows[0] ? normalizeFile(rows[0]) : null;
  }

  async updateParent(id: number, parentId: number | null, newName?: string): Promise<boolean> {
    // 与 rename 同理：moveOrCopy 的同名预检与这条 UPDATE 之间有窗口，并发
    // 移动到同一目标名会把唯一冲突裸抛成 500。改名 + 移动时一并守卫。
    if (newName === undefined) {
      await this.sql`
        UPDATE files SET file_children = ${parentId}, updated_at = now() WHERE id = ${id}
      `;
      return true;
    }
    // 与 rename 同理：moveOrCopy 的同名预检与这条 UPDATE 之间有窗口。
    // NOT EXISTS 挡已提交同名，23505 挡并发同改（见 rename 注释）。
    try {
      const rows = (await this.sql`
        UPDATE files SET file_children = ${parentId},
          name = ${newName}, updated_at = now()
        WHERE id = ${id} AND NOT EXISTS (
          SELECT 1 FROM files f
          WHERE f.file_children = ${parentId} AND f.name = ${newName} AND f.id <> ${id}
        )
        RETURNING id
      `) as { id: number }[];
      return rows.length === 1;
    } catch (e) {
      if ((e as { code?: unknown })?.code === '23505') return false;
      throw e;
    }
  }

  async updateSize(id: number, size: number): Promise<void> {
    await this.sql`UPDATE files SET size = ${size}, updated_at = now() WHERE id = ${id}`;
  }

  /** 更新文件的「是否加密」标志（新版本覆盖时同步，密钥在实体上）。 */
  async setEncrypted(id: number, encrypted: boolean): Promise<void> {
    await this.sql`UPDATE files SET encrypted = ${encrypted}, updated_at = now() WHERE id = ${id}`;
  }

  async updatePrimaryEntity(id: number, entityId: number | null): Promise<void> {
    await this.sql`
      UPDATE files SET primary_entity = ${entityId}, updated_at = now() WHERE id = ${id}
    `;
  }

  async selectVersion(fileId: number, entityId: number): Promise<boolean> {
    const rows = (await this.sql`
      WITH target AS (
        SELECT id FROM files WHERE id = ${fileId} AND type = 0 FOR UPDATE
      ), version AS (
        SELECT e.id, e.size, e.enc_meta, e.storage_policy_entities, t.id AS file_id
        FROM target t JOIN file_entities fe ON fe.file_id = t.id JOIN entities e ON e.id = fe.entity_id
        WHERE e.id = ${entityId} AND e.deleted_at IS NULL AND e.type = 0
          AND e.upload_session_id IS NULL AND e.reference_count > 0
        FOR SHARE OF fe, e
      )
      UPDATE files f SET primary_entity = e.id, size = e.size,
        encrypted = (e.enc_meta IS NOT NULL), storage_policy_files = e.storage_policy_entities,
        updated_at = now()
      FROM version e WHERE f.id = e.file_id
      RETURNING f.id
    `) as { id: number }[];
    return rows.length === 1;
  }

  /** Publish the current version and its receipts together. Lock the source
   * and share before charging so a rejected save has no effects to refund. */
  async saveSharedFile(
    file: FileRow, ownerId: number, parentId: number, share: ShareRow, maxStorage: number | null,
  ): Promise<'ok' | 'stale' | 'limited' | 'quota'> {
    const limit = maxStorage && maxStorage > 0 ? maxStorage : null;
    const props = JSON.stringify(share.props ?? {});
    const rows = await this.sql`
      WITH source AS (
        SELECT f.* FROM files f JOIN files p ON p.id = ${parentId}
        WHERE p.owner_id = ${ownerId} AND p.type = 1 AND NOT p.is_symbolic
          AND (p.file_children IS NOT NULL OR p.name = '')
          AND f.id = ${file.id} AND f.owner_id = ${file.owner_id} AND f.type = 0
          AND f.file_children IS NOT NULL AND f.name = ${file.name}
          AND f.size >= 0 AND f.size = ${file.size}
          AND f.primary_entity IS NOT DISTINCT FROM ${file.primary_entity}::int
        FOR SHARE OF f, p
      ), version AS (
        SELECT e.id
        FROM source s JOIN file_entities fe ON fe.file_id = s.id AND fe.entity_id = s.primary_entity
        JOIN entities e ON e.id = fe.entity_id
        WHERE e.type = 0 AND e.deleted_at IS NULL
          AND e.reference_count > 0 AND e.upload_session_id IS NULL AND e.size = s.size
        FOR UPDATE OF e FOR SHARE OF fe
      ), granted AS (
        SELECT sh.id, s.size, sh.deleted_at, sh.expires, sh.remain_downloads
        FROM shares sh JOIN source s ON sh.file_shares = s.id
        WHERE sh.id = ${share.id} AND sh.user_shares = s.owner_id
          AND sh.password IS NOT DISTINCT FROM ${share.password}::text AND sh.score = ${share.score}
          -- Older postgres.js writes could store a serialized object as a JSON string.
          AND COALESCE(sh.props, '{}'::jsonb) IN (${props}::text::jsonb, to_jsonb(${props}::text))
          AND ((s.primary_entity IS NULL AND s.size = 0) OR EXISTS (SELECT 1 FROM version))
        FOR NO KEY UPDATE OF sh
      ), available AS (
        SELECT id, size FROM granted
        WHERE deleted_at IS NULL AND (expires IS NULL OR expires > clock_timestamp())
          AND (remain_downloads IS NULL OR remain_downloads > 0)
      ), charged AS (
        UPDATE users u SET storage = u.storage + a.size, updated_at = now()
        FROM available a WHERE u.id = ${ownerId} AND u.deleted_at IS NULL
          AND (a.size = 0 OR ${limit}::bigint IS NULL OR u.storage <= ${limit}::bigint - a.size)
        RETURNING a.id AS share_id
      ), counted AS (
        UPDATE shares sh SET downloads = sh.downloads + 1,
          remain_downloads = sh.remain_downloads - 1, updated_at = now()
        FROM charged c WHERE sh.id = c.share_id
        RETURNING sh.id
      ), retained AS (
        UPDATE entities e SET reference_count = e.reference_count + 1, updated_at = now()
        WHERE e.id IN (SELECT id FROM version) AND EXISTS (SELECT 1 FROM counted)
        RETURNING e.id, e.storage_policy_entities, e.enc_meta
      ), saved AS (
        INSERT INTO files (type, name, owner_id, file_children, size, primary_entity,
                           storage_policy_files, encrypted, props)
        SELECT 0, s.name, ${ownerId}, ${parentId}, s.size, r.id,
               COALESCE(r.storage_policy_entities, s.storage_policy_files),
               r.enc_meta IS NOT NULL, '{}'::jsonb
        FROM source s CROSS JOIN counted LEFT JOIN retained r ON r.id = s.primary_entity
        RETURNING id, primary_entity, owner_id, size
      ), linked AS (
        INSERT INTO file_entities (file_id, entity_id, quota_owner, quota_amount)
        SELECT id, primary_entity, owner_id, size FROM saved WHERE primary_entity IS NOT NULL
      )
      SELECT CASE
        WHEN EXISTS (SELECT 1 FROM saved) THEN 'ok'
        WHEN EXISTS (SELECT 1 FROM available) THEN 'quota'
        WHEN EXISTS (SELECT 1 FROM granted) THEN 'limited'
        ELSE 'stale'
      END AS result
    ` as { result: 'ok' | 'stale' | 'limited' | 'quota' }[];
    return rows[0]!.result;
  }

  /** Publish an import batch together. Negative parent IDs refer to folders
   * planned in this batch. Real IDs are allocated only by the files sequence.
   * Lock the policy first so concurrent imports see the preceding import's
   * entities before deciding which object keys need new rows. */
  async importObjects(args: {
    ownerId: number; policyId: number; maxStorage: number | null;
    folders: { temp: number; parent: number; name: string }[];
    objects: { parent: number; name: string; source: string; size: number }[];
  }): Promise<FileRow[]> {
    const { ownerId, policyId, objects, folders } = args;
    if (!objects.length) return [];
    const limit = args.maxStorage && args.maxStorage > 0 ? args.maxStorage : null;
    const [, rows] = await this.sql.transaction([
      this.sql`SELECT id FROM storage_policies WHERE id = ${policyId} FOR NO KEY UPDATE`,
      this.sql`
        WITH items AS (
          SELECT * FROM jsonb_to_recordset(${JSON.stringify(objects)}::text::jsonb)
            AS i(parent int, name text, source text, size bigint)
        ), planned AS MATERIALIZED (
          SELECT d.*, nextval(pg_get_serial_sequence('files','id'))::int AS id
          FROM jsonb_to_recordset(${JSON.stringify(folders)}::text::jsonb) AS d(temp int, parent int, name text)
        ), required AS (
          SELECT parent FROM items UNION SELECT parent FROM planned
        ), parents AS (
          SELECT f.id FROM files f JOIN required r ON r.parent = f.id
          WHERE f.owner_id = ${ownerId} AND f.type = 1 AND NOT f.is_symbolic
            AND (f.file_children IS NOT NULL OR f.name = '')
          ORDER BY f.id FOR SHARE OF f
        ), existing AS (
          SELECT e.* FROM entities e JOIN items i ON e.source = i.source
          WHERE e.storage_policy_entities = ${policyId} AND e.deleted_at IS NULL
          ORDER BY e.id FOR UPDATE OF e
        ), ready AS (
          SELECT sum(size)::bigint AS bytes FROM items
          HAVING count(*) = count(DISTINCT source)
            AND EXISTS (SELECT 1 FROM storage_policies WHERE id = ${policyId} AND deleted_at IS NULL)
            AND NOT EXISTS (SELECT parent FROM required EXCEPT (SELECT id FROM parents UNION ALL SELECT temp FROM planned))
            AND NOT EXISTS (SELECT 1 FROM existing e JOIN items i USING (source)
              WHERE e.type <> 0 OR e.upload_session_id IS NOT NULL OR e.reference_count <= 0 OR e.size <> i.size)
            AND NOT EXISTS (SELECT source FROM existing GROUP BY source HAVING count(*) > 1)
        ), charged AS (
          UPDATE users u SET storage = u.storage + r.bytes, updated_at = now()
          FROM ready r WHERE u.id = ${ownerId} AND u.deleted_at IS NULL
            AND (${limit}::bigint IS NULL OR u.storage <= ${limit}::bigint - r.bytes)
          RETURNING u.id
        ), made_dirs AS (
          INSERT INTO files (id, type, name, owner_id, file_children, storage_policy_files, props)
          SELECT d.id, 1, d.name, c.id, COALESCE(p.id, d.parent), ${policyId}, '{}'::jsonb
          FROM planned d LEFT JOIN planned p ON p.temp = d.parent CROSS JOIN charged c
        ), retained AS (
          UPDATE entities e SET reference_count = e.reference_count + 1, updated_at = now()
          WHERE e.id IN (SELECT id FROM existing) AND EXISTS (SELECT 1 FROM charged)
          RETURNING e.id, e.source, e.enc_meta
        ), added AS (
          INSERT INTO entities (type, source, size, storage_policy_entities, created_by, recycle_options)
          SELECT 0, i.source, i.size, ${policyId}, c.id, '{}'::jsonb FROM items i CROSS JOIN charged c
          WHERE NOT EXISTS (SELECT 1 FROM existing e WHERE e.source = i.source)
          RETURNING id, source, enc_meta
        ), published AS (
          INSERT INTO files (type, name, owner_id, file_children, size, storage_policy_files, primary_entity, encrypted, props)
          SELECT 0, i.name, ${ownerId}, COALESCE(p.id, i.parent), i.size, ${policyId}, e.id, e.enc_meta IS NOT NULL, '{}'::jsonb
          FROM items i JOIN (SELECT * FROM retained UNION ALL SELECT * FROM added) e USING (source)
          LEFT JOIN planned p ON p.temp = i.parent
          RETURNING *
        ), linked AS (
          INSERT INTO file_entities (file_id, entity_id, quota_owner, quota_amount)
          SELECT id, primary_entity, owner_id, size FROM published
        )
        SELECT * FROM published
      `,
    ]);
    return (rows as Record<string, unknown>[]).map(normalizeFile);
  }

  async deleteEmptyUpload(id: number, ownerId: number): Promise<void> {
    await this.sql`
      DELETE FROM files WHERE id = ${id} AND owner_id = ${ownerId} AND type = 0
        AND primary_entity IS NULL AND NOT EXISTS (SELECT 1 FROM file_entities WHERE file_id = ${id})
    `;
  }

  async patchProps(id: number, props: Record<string, unknown>): Promise<void> {
    await this.sql`
      UPDATE files SET props = ${JSON.stringify(props)}::jsonb, updated_at = now() WHERE id = ${id}
    `;
  }

  async deleteMany(ids: number[]): Promise<void> {
    if (ids.length === 0) return;
    // 一条语句删整批（原逐条循环在清空回收站时是 N 次往返）。
    await this.sql`DELETE FROM files WHERE id = ANY(${ids}::int[])`;
  }

  /**
   * 把文件放进回收站。与 `inventory.fileClient.SoftDelete` 一致：
   * `files.name` 改成随机 UUID、`file_children` 置空。
   *
   * 回收站里的项就是这样识别的（`file_children IS NULL AND name <> ''`），
   * 原始路径必须由调用方在改名**之前**算出来并写进 `sys:restore_uri` 元数据。
   */
  async moveToTrash(ids: number[]): Promise<void> {
    if (ids.length === 0) return;
    // 每行必须拿到**各自**的随机名（回收站里靠 name 区分同名文件），所以不能
    // 用一个共享的 uuid。用 unnest 把 (id, 新名字) 配成两张对齐的数组，一条
    // SQL 全部更新。原实现逐 id 往返（删除 100 个文件 = 100 次 350~500ms）。
    const newNames = ids.map(() => uuidv4());
    await this.sql`
      UPDATE files f
      SET name = v.new_name, file_children = NULL, updated_at = now()
      FROM (SELECT unnest(${ids}::int[]) AS id, unnest(${newNames}::text[]) AS new_name) v
      WHERE f.id = v.id
    `;
  }

  /**
   * 回收站里已到期的项。到期时间来自软删除时写入的 `sys:expected_collect_time`
   * 元数据（秒级时间戳），由原版 `MetadataExpectedCollectTime` 对应。
   */
  async listExpiredTrash(nowSeconds: number, limit = 200): Promise<FileRow[]> {
    const rows = (await this.sql(
      `SELECT f.* FROM files f
       JOIN metadata m
         ON m.file_id = f.id
        AND m.name = $2
        AND m.deleted_at IS NULL
       WHERE f.file_children IS NULL
         AND f.name <> ''
         AND m.value ~ '^[0-9]+$'
         AND m.value::bigint <= $1::bigint
       LIMIT $3`,
      [nowSeconds, MetadataExpectedCollectTime, limit],
    )) as Record<string, unknown>[];
    return rows.map(normalizeFile);
  }

  /** 统计某目录下的直接子节点数量。 */
  async countChildren(parentId: number): Promise<number> {
    const rows = (await this.sql`
      SELECT COUNT(*)::int AS total FROM files WHERE file_children = ${parentId}
    `) as Record<string, unknown>[];
    return toNum(rows[0]?.total);
  }

  /** 收集一批文件及其全部后代 id（用于删除、拼装打包下载）。 */
  async collectDescendants(ids: number[]): Promise<number[]> {
    if (ids.length === 0) return [];
    const out = new Set<number>(ids);
    let frontier = ids;
    // 逐层展开，避免单条递归 CTE 参数过多
    for (let depth = 0; depth < 64 && frontier.length > 0; depth++) {
      const rows = (await this.sql`
        SELECT id FROM files WHERE file_children = ANY(${frontier}::int[])
      `) as Record<string, unknown>[];
      const next = rows.map((r) => toNum(r.id)).filter((id) => !out.has(id));
      if (next.length === 0) break;
      for (const id of next) out.add(id);
      frontier = next;
    }
    return Array.from(out);
  }

  /**
   * 删除用的窄查询：按 id 升序翻一页直接子节点（对齐上游 `ListChildrenForDelete`）。
   *
   * 只取四个字段，不构造整行 —— 删一棵几万文件的目录树时，整行对象的数量就是
   * Worker 的内存上限；这里一页多少行由调用方定（上游 2000）。
   *
   * `afterId` 是跨父目录的全局游标：同一批父目录的子节点混在一起按 id 翻页，
   * 翻完就 `afterId = 本页最后一行的 id`。父目录很多时也不会漏。
   */
  async listChildrenForDelete(
    parentIds: number[],
    afterId: number,
    limit: number,
  ): Promise<{ id: number; owner_id: number; type: number; is_symbolic: boolean }[]> {
    if (parentIds.length === 0 || limit <= 0) return [];
    const rows = (await this.sql(
      `SELECT id, owner_id, type, is_symbolic
         FROM files
        WHERE file_children = ANY($1::int[])
          AND id > $2
        ORDER BY id ASC
        LIMIT $3`,
      [parentIds, afterId, limit],
    )) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: toNum(r.id),
      owner_id: toNum(r.owner_id),
      type: toNum(r.type),
      is_symbolic: r.is_symbolic === true || r.is_symbolic === 't' || r.is_symbolic === 1,
    }));
  }

  /**
   * 批量算一批文件的完整路径（`/photos/nested/a.png`，根占位行为 `/`）。
   *
   * 给**递归搜索结果**用：searchUnder 返回的是子树任意深度的行，而列表响应
   * 的 `path` 与操作 URI 必须是真实全路径 —— 以前直接拿「搜索目录路径 +
   * 文件名」拼，深层文件全部算错，点开/下载/改名一律 404。
   *
   * 实现：从这批 id 逐层向上取父行，直到根（file_children IS NULL）。N 个
   * 结果共用祖先，每层一次 ANY(数组) 查询，深度 D 就是 D 次往返，远比逐文件
   * 调 pathOf（每文件一条链）省。
   */
  async ancestorPaths(ids: number[]): Promise<Map<number, string>> {
    const out = new Map<number, string>();
    if (ids.length === 0) return out;

    /** 节点名（根占位行 name = ''，拼路径时跳过）与父指针 */
    const nameOf = new Map<number, string>();
    const parentOf = new Map<number, number>();
    let frontier = [...ids];

    for (let depth = 0; depth < 64 && frontier.length > 0; depth++) {
      const rows = (await this.sql`
        SELECT id, file_children, name FROM files WHERE id = ANY(${frontier}::int[])
      `) as Record<string, unknown>[];
      const next = new Set<number>();
      for (const r of rows) {
        const id = toNum(r.id);
        if (!nameOf.has(id)) nameOf.set(id, String(r.name));
        const parent = toNumOrNull(r.file_children);
        if (parent !== null) {
          parentOf.set(id, parent);
          if (!nameOf.has(parent)) next.add(parent);
        }
      }
      frontier = [...next];
    }

    for (const id of ids) {
      if (!nameOf.has(id)) continue; // 行被并发删了：调用方按缺失兜底
      const parts: string[] = [];
      let cur: number | undefined = id;
      for (let depth = 0; cur !== undefined && depth < 64; depth++) {
        const nm = nameOf.get(cur);
        if (nm === undefined) break;
        if (nm !== '') parts.push(nm);
        cur = parentOf.get(cur);
      }
      out.set(id, `/${parts.reverse().join('/')}`);
    }
    return out;
  }
}

// ---------------------------------------------------------------------------
// 实体
// ---------------------------------------------------------------------------

// Use the same ownership check on both sides of the storage round trip.
// This is static SQL. The batch of IDs is always passed as a bound parameter.
const RECYCLABLE_ENTITY = `
  e.reference_count <= 0 AND e.upload_session_id IS NULL AND e.deleted_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM file_entities WHERE entity_id = e.id)
  AND NOT EXISTS (SELECT 1 FROM files WHERE primary_entity = e.id)
  AND NOT EXISTS (
    SELECT 1 FROM entities other
    WHERE other.storage_policy_entities = e.storage_policy_entities
      AND other.source = e.source AND other.deleted_at IS NULL
      AND (other.reference_count > 0 OR other.upload_session_id IS NOT NULL)
  )`;

export class EntityRepo {
  private sql: Sql;
  /** 绑定到一个具体的数据库客户端；库的选择由调用方决定（见 db/shard.ts）。 */
  constructor(sql: Sql) {
    this.sql = sql;
  }

  async byId(id: number): Promise<EntityRow | null> {
    const rows = (await this.sql`
      SELECT * FROM entities WHERE id = ${id} AND deleted_at IS NULL LIMIT 1
    `) as Record<string, unknown>[];
    return rows[0] ? normalizeEntity(rows[0]) : null;
  }

  /** 批量取实体（一次往返）。管理端「批量删实体」要先看引用计数，别 N 次单查。 */
  async byIds(ids: number[]): Promise<EntityRow[]> {
    if (ids.length === 0) return [];
    const rows = (await this.sql`
      SELECT * FROM entities
      WHERE id = ANY(${ids}::int[]) AND deleted_at IS NULL
    `) as Record<string, unknown>[];
    return rows.map(normalizeEntity);
  }

  async create(args: {
    type: number;
    source: string;
    size: number;
    policyId: number;
    createdBy: number | null;
    uploadSessionId?: string | null;
    encMeta?: string | null;
  }): Promise<EntityRow> {
    // Keep a retired key reserved until storage deletion is confirmed. Lock
    // matching rows first so a concurrent final release cannot go unnoticed.
    const rows = (await this.sql`
      WITH matching AS MATERIALIZED (
        SELECT reference_count FROM entities
        WHERE storage_policy_entities = ${args.policyId} AND source = ${args.source}
          AND deleted_at IS NULL
        ORDER BY id FOR SHARE
      )
      INSERT INTO entities (type, source, size, reference_count, storage_policy_entities,
                            created_by, upload_session_id, recycle_options, enc_meta)
      SELECT ${args.type}, ${args.source}, ${args.size}, 1, ${args.policyId},
             ${args.createdBy}, ${args.uploadSessionId ?? null}, '{}'::jsonb, ${args.encMeta ?? null}
      WHERE NOT EXISTS (SELECT 1 FROM matching WHERE reference_count <= 0)
      RETURNING *
    `) as Record<string, unknown>[];
    if (!rows.length) throw new Error('Storage key is pending cleanup');
    return normalizeEntity(rows[0]!);
  }

  /**
   * 按存储策略 + 对象键找现有实体（外部目录导入去重用）。
   *
   * 同一个外部对象被导入到两个位置时，必须共用同一个实体并增加引用计数；
   * 否则删掉其中一个文件会把实体引用减到 0，物理对象被删，另一处引用变成
   * 空壳（上游 discussion #3131 的真实数据丢失场景）。
   */
  async bySource(policyId: number, source: string): Promise<EntityRow | null> {
    const rows = (await this.sql`
      SELECT * FROM entities
      WHERE storage_policy_entities = ${policyId} AND source = ${source}
            AND deleted_at IS NULL
      ORDER BY id LIMIT 1
    `) as Record<string, unknown>[];
    return rows[0] ? normalizeEntity(rows[0]) : null;
  }

  async updateSize(id: number, size: number, source?: string): Promise<void> {
    if (source === undefined) {
      await this.sql`UPDATE entities SET size = ${size}, updated_at = now() WHERE id = ${id}`;
    } else {
      await this.sql`
        UPDATE entities SET size = ${size}, source = ${source}, updated_at = now() WHERE id = ${id}
      `;
    }
  }

  /**
   * 策略间转移文件时更新实体的物理键与策略归属（一次更新两列，避免中间态被并发读走）。
   * 仅改实体本身，不搬动 blob —— 调用方负责先把对象从旧后端 `get` 再往新后端 `put`，
   * 成功后再调本方法并删除旧对象。见 `FileSystemService.transferPolicy`。
   */
  async updateSource(
    id: number,
    source: string,
    policyId: number,
    encMeta?: string | null,
  ): Promise<void> {
    // 策略间转移可能改变加密状态：目标加密要写新信封，目标不加密要清空。
    // 不传 encMeta 时保持原值（普通搬移）。
    if (encMeta !== undefined) {
      await this.sql`
        UPDATE entities
        SET source = ${source}, storage_policy_entities = ${policyId},
            enc_meta = ${encMeta}, updated_at = now()
        WHERE id = ${id}
      `;
      return;
    }
    await this.sql`
      UPDATE entities SET source = ${source}, storage_policy_entities = ${policyId}, updated_at = now()
      WHERE id = ${id}
    `;
  }

  async clearUploadSession(id: number): Promise<void> {
    await this.sql`
      UPDATE entities SET upload_session_id = NULL, updated_at = now() WHERE id = ${id}
    `;
  }

  /**
   * Lock the destination and pending entity before debiting the owner. Every
   * mutation depends on the preceding RETURNING rows. A failed link rolls the
   * entire statement back, including the claim. A duplicate has no pending row.
   */
  async commitUpload(args: {
    fileId: number; entityId: number; uid: number; id: string; size: number;
  }, maxStorage: number | null, previous?: number | null,
    location?: { parentId: number; name: string },
  ): Promise<'ok' | 'duplicate' | 'stale' | 'quota'> {
    const limit = maxStorage && maxStorage > 0 ? maxStorage : null;
    const rows = (await this.sql`
      WITH target AS (
        SELECT id FROM files
        WHERE id = ${args.fileId} AND owner_id = ${args.uid} AND type = 0
          AND (${previous === undefined}::boolean OR primary_entity IS NOT DISTINCT FROM ${previous ?? null}::int)
          AND (${location === undefined}::boolean OR
            (file_children = ${location?.parentId ?? null}::int AND name = ${location?.name ?? null}::text))
        FOR UPDATE
      ), pending AS (
        SELECT id FROM entities
        WHERE id = ${args.entityId} AND upload_session_id = ${args.id}::uuid
          AND deleted_at IS NULL AND created_by = ${args.uid} AND size = ${args.size}
          AND EXISTS (SELECT 1 FROM target)
        FOR UPDATE
      ), charged AS (
        UPDATE users SET storage = storage + ${args.size}, updated_at = now()
        WHERE id = ${args.uid} AND deleted_at IS NULL AND EXISTS (SELECT 1 FROM pending)
          AND (${limit}::bigint IS NULL OR storage <= ${limit}::bigint - ${args.size})
        RETURNING id
      ), claimed AS (
        UPDATE entities SET upload_session_id = NULL, updated_at = now(),
          recycle_options = COALESCE(recycle_options, '{}'::jsonb) - 'recyclable'
        WHERE id IN (SELECT id FROM pending) AND EXISTS (SELECT 1 FROM charged)
        RETURNING id, size, enc_meta, storage_policy_entities
      ), linked AS (
        INSERT INTO file_entities (file_id, entity_id, quota_owner, quota_amount)
        SELECT ${args.fileId}, id, ${args.uid}, size FROM claimed
        RETURNING entity_id
      ), promoted AS (
        UPDATE files f SET primary_entity = e.id, size = e.size,
          encrypted = (e.enc_meta IS NOT NULL), storage_policy_files = e.storage_policy_entities,
          updated_at = now()
        FROM claimed e JOIN linked l ON l.entity_id = e.id
        WHERE f.id = ${args.fileId}
        RETURNING f.id
      )
      SELECT CASE
        WHEN EXISTS (SELECT 1 FROM promoted) THEN 'ok'
        WHEN EXISTS (SELECT 1 FROM pending) THEN 'quota'
        WHEN EXISTS (SELECT 1 FROM file_entities WHERE file_id = ${args.fileId} AND entity_id = ${args.entityId})
          THEN 'duplicate'
        ELSE 'stale'
      END AS result
    `) as { result: 'ok' | 'duplicate' | 'stale' | 'quota' }[];
    const result = rows[0]!.result;
    if (result !== 'stale') return result;

    // A concurrent finisher can commit while we wait for the file lock.
    // PostgreSQL rechecks the locked pending row, but a plain SELECT in the
    // same statement still sees the pre-lock snapshot of file_entities.
    // Only the ambiguous path needs another snapshot. Never repeat the debit.
    const committed = (await this.sql`
      SELECT 1 FROM file_entities fe JOIN files f ON f.id = fe.file_id
      WHERE fe.file_id = ${args.fileId} AND fe.entity_id = ${args.entityId} AND f.owner_id = ${args.uid}
    `) as unknown[];
    return committed.length ? 'duplicate' : 'stale';
  }

  /**
   * Publish an already verified storage write. Recheck both the version and
   * the object read before streaming. The locked reference count decides
   * whether to move the entity or split off an independent physical copy.
   */
  async commitTransfer(file: FileRow, source: EntityRow, dest: {
    policyId: number; path: string; encMeta: string | null; maxStorage: number | null;
  }): Promise<'moved' | 'split' | 'stale' | 'quota'> {
    const limit = dest.maxStorage && dest.maxStorage > 0 ? dest.maxStorage : null;
    const rows = await this.sql`
      WITH target AS (
        SELECT id FROM files WHERE id = ${file.id} AND owner_id = ${file.owner_id}
          AND primary_entity = ${source.id} AND type = 0 FOR UPDATE
      ), locked AS (
        SELECT e.* FROM entities e CROSS JOIN target
        WHERE e.id = ${source.id} AND e.source = ${source.source}
          AND e.storage_policy_entities = ${source.storage_policy_entities}
          AND e.enc_meta IS NOT DISTINCT FROM ${source.enc_meta ?? null}::text
          AND e.deleted_at IS NULL AND e.upload_session_id IS NULL AND e.reference_count > 0
        FOR UPDATE OF e
      ), links AS (
        SELECT fe.file_id, fe.quota_owner
        FROM locked e JOIN file_entities fe ON fe.entity_id = e.id
        JOIN files f ON f.id = fe.file_id WHERE f.owner_id = ${file.owner_id}
        ORDER BY fe.file_id FOR UPDATE OF fe
      ), original AS (
        SELECT e.* FROM locked e WHERE EXISTS (SELECT 1 FROM links WHERE file_id = ${file.id})
      ), billable AS (
        -- Moving a free copy needs a charge on that copy. If the paid link
        -- moves, charge one remaining local copy only when none already pays.
        -- Other owners' saved shares keep their own independent receipts.
        SELECT file_id FROM links WHERE file_id = ${file.id} AND quota_owner IS NULL
        UNION ALL
        SELECT min(file_id) FROM links WHERE file_id <> ${file.id}
        HAVING count(*) > 0 AND count(quota_owner) = 0 AND EXISTS (
          SELECT 1 FROM links WHERE file_id = ${file.id} AND quota_owner IS NOT NULL
        )
      ), moved AS (
        UPDATE entities e SET source = ${dest.path}, storage_policy_entities = ${dest.policyId},
          enc_meta = ${dest.encMeta}, updated_at = now()
        FROM original o WHERE e.id = o.id AND o.reference_count = 1
        RETURNING e.id
      ), charged AS (
        UPDATE users u SET storage = u.storage + o.size, updated_at = now()
        FROM original o CROSS JOIN billable b WHERE o.reference_count > 1
          AND u.id = ${file.owner_id} AND u.deleted_at IS NULL
          AND (${limit}::bigint IS NULL OR u.storage <= ${limit}::bigint - o.size)
        RETURNING b.file_id, u.id AS payer, o.size
      ), split AS (
        INSERT INTO entities (type, source, size, reference_count, storage_policy_entities,
                              created_by, enc_meta, recycle_options)
        SELECT type, ${dest.path}, size, 1, ${dest.policyId}, ${file.owner_id}, ${dest.encMeta}, '{}'::jsonb
        FROM original WHERE reference_count > 1
          AND (NOT EXISTS (SELECT 1 FROM billable) OR EXISTS (SELECT 1 FROM charged))
        RETURNING id
      ), relinked AS (
        UPDATE file_entities fe SET entity_id = split.id,
          quota_owner = COALESCE(c.payer, fe.quota_owner),
          quota_amount = COALESCE(c.size, fe.quota_amount)
        FROM split LEFT JOIN charged c ON c.file_id = ${file.id}
        WHERE fe.file_id = ${file.id} AND fe.entity_id = ${source.id}
        RETURNING fe.entity_id
      ), billed_copy AS (
        UPDATE file_entities fe SET quota_owner = c.payer, quota_amount = c.size
        FROM charged c WHERE c.file_id <> ${file.id} AND fe.file_id = c.file_id
          AND fe.entity_id = ${source.id}
      ), released AS (
        UPDATE entities SET reference_count = reference_count - 1, updated_at = now()
        WHERE id = ${source.id} AND EXISTS (SELECT 1 FROM relinked)
        RETURNING id
      ), published AS (
        UPDATE files SET primary_entity = p.id, storage_policy_files = ${dest.policyId},
          encrypted = ${dest.encMeta !== null}, updated_at = now()
        FROM (SELECT id FROM moved UNION ALL SELECT entity_id FROM relinked) p
        WHERE files.id = ${file.id} RETURNING files.id
      )
      SELECT CASE WHEN EXISTS (SELECT 1 FROM moved) THEN 'moved'
        WHEN EXISTS (SELECT 1 FROM released) THEN 'split'
        WHEN EXISTS (SELECT 1 FROM original) THEN 'quota'
        ELSE 'stale' END AS result
    ` as { result: 'moved' | 'split' | 'stale' | 'quota' }[];
    return rows[0]!.result;
  }

  /** Only an unclaimed session can authorize physical cleanup. */
  async discardPending(id: number, sessionId: string): Promise<boolean> {
    const rows = (await this.sql`
      DELETE FROM entities e WHERE id = ${id} AND upload_session_id = ${sessionId}::uuid
        AND NOT EXISTS (SELECT 1 FROM file_entities WHERE entity_id = e.id)
      RETURNING id
    `) as { id: number }[];
    return rows.length === 1;
  }

  /** Only the request that retires the pending write may remove its object. */
  async markRecyclable(id: number, sessionId: string): Promise<{ source: string } | null> {
    const rows = await this.sql`
      UPDATE entities SET reference_count = 0, upload_session_id = NULL,
        recycle_options = COALESCE(recycle_options, '{}'::jsonb) || '{"recyclable":true}'::jsonb,
        updated_at = now()
      WHERE id = ${id} AND upload_session_id = ${sessionId}::uuid
        AND NOT EXISTS (SELECT 1 FROM file_entities WHERE entity_id = ${id})
      RETURNING source
    ` as { source: string }[];
    return rows[0] ?? null;
  }

  /** Only the request that actually detached a historical version may release it. */
  async detachVersion(fileId: number, entityId: number): Promise<boolean> {
    const rows = (await this.sql`
      WITH target AS (
        SELECT id FROM files WHERE id = ${fileId} AND primary_entity IS DISTINCT FROM ${entityId}
        FOR UPDATE
      ), removed AS (
        DELETE FROM file_entities WHERE file_id IN (SELECT id FROM target) AND entity_id = ${entityId}
        RETURNING entity_id, quota_owner, quota_amount
      ), refunded AS (
        UPDATE users u SET storage = GREATEST(0, u.storage - r.quota_amount), updated_at = now()
        FROM removed r WHERE u.id = r.quota_owner AND r.quota_amount > 0
        RETURNING u.id
      )
      SELECT entity_id, (SELECT id FROM refunded) AS refunded FROM removed
    `) as { entity_id: number; refunded: number | null }[];
    if (rows[0]?.refunded) {
      const { evictUserCache } = await import('../services/userCache');
      await evictUserCache(rows[0].refunded).catch(() => {});
    }
    return rows.length === 1;
  }
  /** 增加引用计数（多个文件共用同一份内容时）。 */
  async retain(ids: number[]): Promise<void> {
    if (ids.length === 0) return;
    // A lookup can precede the final release. Never revive an object which
    // may already be in a provider's delete queue, even for a batch retain.
    const expected = new Set(ids).size;
    const rows = await this.sql`
      WITH eligible AS (
        SELECT id FROM entities WHERE id = ANY(${ids}::int[])
          AND reference_count > 0 AND upload_session_id IS NULL AND deleted_at IS NULL
        ORDER BY id FOR UPDATE
      )
      UPDATE entities SET reference_count = reference_count + 1, updated_at = now()
      WHERE id IN (SELECT id FROM eligible) AND (SELECT count(*) FROM eligible) = ${expected}
      RETURNING id
    `;
    if (!rows.length) throw new Error('Storage object is unavailable');
  }

  /**
   * 减少引用计数，返回引用**刚刚**归零、可以真正删除的实体。
   *
   * `WHERE reference_count > 0` 不是多余的：并发 purge（用户连点、或两个
   * 请求删同一批文件）会让同一个实体被 release 两次。没有这个条件时第二次
   * 也会返回「可删除」，于是同一个存储对象被删两次 —— 如果对象键已被新文件
   * 复用，就把别人的数据删了。带上条件后第二次不匹配、返回空。
   */
  async release(ids: number[]): Promise<EntityRow[]> {
    if (ids.length === 0) return [];
    // 同一实体被多文件引用时 ids 里会出现多次，必须按出现次数减引用计数。
    // unnest + GROUP BY 把重复 id 压成 (id, n) 一次 UPDATE 减 n；原来的
    // 逐条循环在清空回收站时是 N 次往返（N=文件数×版本数），是最大的一处
    // 串行开销。RETURNING 后只留引用归零的行，语义与逐条版完全一致。
    const rows = (await this.sql`
      UPDATE entities e
      SET reference_count = GREATEST(0, e.reference_count - c.n), updated_at = now()
      FROM (
        SELECT id, count(*)::int AS n
        FROM unnest(${ids}::int[]) AS id
        GROUP BY id
      ) c
      WHERE e.id = c.id AND e.reference_count > 0
      RETURNING e.*
    `) as Record<string, unknown>[];
    return rows.filter((r) => toNum(r.reference_count) <= 0).map(normalizeEntity);
  }

  /** Recheck eligibility before sending keys to storage. A later upload or
   * import may already be using a previously abandoned key. */
  async recyclableByIds(ids: number[]): Promise<EntityRow[]> {
    if (!ids.length) return [];
    const rows = await this.sql(
      `SELECT e.* FROM entities e WHERE e.id = ANY($1::int[]) AND ${RECYCLABLE_ENTITY}`, [ids],
    );
    return rows.map(normalizeEntity);
  }

  /** A cleanup retry must never unlink a live file. */
  async hardDelete(ids: number[]): Promise<number> {
    if (ids.length === 0) return 0;
    const rows = await this.sql(
      `DELETE FROM entities e WHERE e.id = ANY($1::int[]) AND ${RECYCLABLE_ENTITY} RETURNING e.id`, [ids],
    );
    return rows.length;
  }

  /**
   * 引用已归零、又过了 24 小时宽限期的实体行（定时回收用）。
   * 正常路径 release → hardDelete 一条龙，能留下的只有中途崩了的残留；
   * upload_session_id 非空的行是还没被认领的上传占位，绝对不能碰。
   */
  async listStale(limit = 200, afterId = 0): Promise<EntityRow[]> {
    const rows = (await this.sql`
      SELECT * FROM entities
      WHERE reference_count <= 0
        AND deleted_at IS NULL
        AND (
          -- 正常退化：引用归零、没有待收尾会话，宽限 24 小时
          (upload_session_id IS NULL AND updated_at < now() - interval '24 hours')
          -- 收尾失败后登记的可回收孤儿：宽限短一些，但别短到用户来不及重试
          OR (
            COALESCE(recycle_options->>'recyclable', 'false') = 'true'
            AND updated_at < now() - interval '6 hours'
          )
        )
        AND id > ${afterId}
      ORDER BY id ASC
      LIMIT ${limit}
    `) as Record<string, unknown>[];
    return rows.map(normalizeEntity);
  }

  /**
   * Only the winning DELETE can release a file's references. PostgreSQL reads
   * the links from the statement snapshot before ON DELETE CASCADE, while
   * RETURNING excludes files already deleted by a concurrent purge or retry.
   */
  async purgeFiles(fileIds: number[], unlinkOnly = false): Promise<{ garbage: EntityRow[]; refunded: number[] }> {
    if (!fileIds.length) return { garbage: [], refunded: [] };
    const rows = await this.sql`
      WITH removed AS (
        DELETE FROM files WHERE id = ANY(${fileIds}::int[]) RETURNING id
      ), refs AS (
        SELECT fe.entity_id, count(*)::int AS n
        FROM file_entities fe JOIN removed r ON r.id = fe.file_id
        GROUP BY fe.entity_id
      ), targets AS (
        SELECT e.id, e.size, refs.n, (${unlinkOnly}::boolean AND e.reference_count <= refs.n) AS unlink
        FROM entities e JOIN refs ON e.id = refs.entity_id
        WHERE e.reference_count > 0 AND e.deleted_at IS NULL
        ORDER BY e.id FOR UPDATE OF e
      ), unlinked AS (
        -- Do not leave zero-reference rows for cron to delete from storage
        -- if the request stops immediately after committing this statement.
        DELETE FROM entities e USING targets t WHERE e.id = t.id AND t.unlink
        RETURNING e.created_by, e.size
      ), released AS (
        UPDATE entities e SET reference_count = GREATEST(0, e.reference_count - t.n), updated_at = now()
        FROM targets t WHERE e.id = t.id AND NOT t.unlink
        RETURNING e.*
      ), credits AS (
        SELECT fe.quota_owner AS uid, fe.quota_amount AS size
        FROM removed r JOIN file_entities fe ON fe.file_id = r.id
        WHERE fe.quota_owner IS NOT NULL AND fe.quota_amount > 0
      ), refunded AS (
        UPDATE users u SET storage = GREATEST(0, u.storage - c.bytes), updated_at = now()
        FROM (SELECT uid, sum(size)::bigint AS bytes FROM credits GROUP BY uid) c
        WHERE u.id = c.uid RETURNING u.id
      )
      SELECT e.*, u.id AS refunded FROM (SELECT * FROM released WHERE reference_count = 0) e
      FULL JOIN refunded u ON false
    ` as Record<string, unknown>[];
    return {
      garbage: rows.filter(r => r.id != null).map(normalizeEntity),
      refunded: rows.filter(r => r.refunded != null).map(r => toNum(r.refunded)),
    };
  }

  async listByFile(fileId: number): Promise<EntityRow[]> {
    const rows = (await this.sql`
      SELECT e.* FROM entities e
      JOIN file_entities fe ON fe.entity_id = e.id
      WHERE fe.file_id = ${fileId} AND e.deleted_at IS NULL
      ORDER BY e.created_at DESC
    `) as Record<string, unknown>[];
    return rows.map(normalizeEntity);
  }

  /**
   * 批量列出多个文件引用的实体（清空回收站用）。1 次往返取代 N 次
   * `listByFile`。⚠️ **不能 DISTINCT**：同一实体被多个文件引用时 join 会产出
   * 多行，这个重复次数正是 `release` 要扣的引用计数。回收站里目录的子文件
   * 也在 fileIds 里，故一次拿全整棵子树的实体。
   */
  async listByFiles(fileIds: number[]): Promise<EntityRow[]> {
    if (fileIds.length === 0) return [];
    const rows = (await this.sql`
      SELECT e.* FROM entities e
      JOIN file_entities fe ON fe.entity_id = e.id
      WHERE fe.file_id = ANY(${fileIds}::int[]) AND e.deleted_at IS NULL
    `) as Record<string, unknown>[];
    return rows.map(normalizeEntity);
  }

  /**
   * 建立 文件 ↔ 实体 关联。可顺带记录这条关联对应的容量预占（S4：
   * `quota_owner` = 实际被扣容量的用户，`quota_amount` = 金额）。
   * 不传 quota 表示这条关联不单独记账（复制/符号等复用场景）。
   */
  async linkFile(
    fileId: number,
    entityId: number,
    quota?: { ownerId: number; amount: number },
  ): Promise<void> {
    await this.sql`
      INSERT INTO file_entities (file_id, entity_id, quota_owner, quota_amount)
      VALUES (${fileId}, ${entityId}, ${quota?.ownerId ?? null}, ${quota?.amount ?? 0})
      ON CONFLICT DO NOTHING
    `;
  }

  /** 关联建好后再补记容量归属（overwriteContent 先建链、预占成功后再记账）。 */
  async setLinkQuota(
    fileId: number,
    entityId: number,
    ownerId: number,
    amount: number,
  ): Promise<void> {
    await this.sql`
      UPDATE file_entities
         SET quota_owner = ${ownerId}, quota_amount = ${amount}
       WHERE file_id = ${fileId} AND entity_id = ${entityId}
    `;
  }

  /**
   * 删除关联并返回它的容量归属（没有记账记录时返回 null）。
   * 版本裁剪 / 删除版本时据此退款给真正付款的人，而不是 entity.created_by。
   */
  async unlinkFile(
    fileId: number,
    entityId: number,
  ): Promise<{ ownerId: number | null; amount: number } | null> {
    const rows = (await this.sql`
      DELETE FROM file_entities
       WHERE file_id = ${fileId} AND entity_id = ${entityId}
      RETURNING quota_owner, quota_amount
    `) as Array<{ quota_owner: number | null; quota_amount: number | string }>;
    if (!rows[0]) return null;
    return {
      ownerId: rows[0].quota_owner !== null ? toNum(rows[0].quota_owner) : null,
      amount: toNum(rows[0].quota_amount),
    };
  }

  /** 批量取待删文件关联上的容量归属（purgeBatch 退款用）。 */
  async linkQuotasByFiles(
    fileIds: number[],
  ): Promise<Array<{ fileId: number; entityId: number; ownerId: number | null; amount: number }>> {
    if (fileIds.length === 0) return [];
    const rows = (await this.sql`
      SELECT file_id, entity_id, quota_owner, quota_amount
        FROM file_entities
       WHERE file_id = ANY(${fileIds}::int[])
    `) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      fileId: toNum(r.file_id),
      entityId: toNum(r.entity_id),
      ownerId: r.quota_owner !== null ? toNum(r.quota_owner) : null,
      amount: toNum(r.quota_amount),
    }));
  }
}

// ---------------------------------------------------------------------------
// 分享
// ---------------------------------------------------------------------------

export class ShareRepo {
  private sql: Sql;
  /** 绑定到一个具体的数据库客户端；库的选择由调用方决定（见 db/shard.ts）。 */
  constructor(sql: Sql) {
    this.sql = sql;
  }

  async byId(id: number): Promise<ShareRow | null> {
    const rows = (await this.sql`
      SELECT * FROM shares WHERE id = ${id} AND deleted_at IS NULL LIMIT 1
    `) as Record<string, unknown>[];
    return rows[0] ? normalizeShare(rows[0]) : null;
  }

  /**
   * 一次查询取齐分享页要用的四张表：分享 / 文件 / 属主 / 属主所在组。
   *
   * 原来是 share → file → owner → group 四条串行查询，`buildShareResponse` 里
   * 又查一遍 owner，共 5 次数据库往返。边缘在香港、库在新加坡，一次往返
   * 200~300ms，分享页光这一个接口就 1.1s。合成一条 JOIN 后只剩 1 次。
   */
  async infoBundle(id: number): Promise<{
    share: ShareRow;
    file: FileRow | null;
    owner: UserRow | null;
    ownerGroup: GroupRow | null;
  } | null> {
    // This join is used for access decisions. A cached bundle also contains
    // the owner's private account fields and can outlive a revocation.
    const rows = (await this.sql`
      SELECT row_to_json(s.*) AS __share,
             row_to_json(f.*) AS __file,
             row_to_json(u.*) AS __owner,
             row_to_json(g.*) AS __group
      FROM shares s
      LEFT JOIN files  f ON f.id = s.file_shares
      LEFT JOIN users  u ON u.id = s.user_shares AND u.deleted_at IS NULL
      LEFT JOIN groups g ON g.id = u.group_users AND g.deleted_at IS NULL
      WHERE s.id = ${id} AND s.deleted_at IS NULL
      LIMIT 1
    `) as Record<string, unknown>[];
    const row = rows[0];
    if (!row) return null;
    const shareRaw = toJson<Record<string, unknown> | null>(row.__share, null);
    if (!shareRaw) return null;
    const fileRaw = toJson<Record<string, unknown> | null>(row.__file, null);
    const ownerRaw = toJson<Record<string, unknown> | null>(row.__owner, null);
    const groupRaw = toJson<Record<string, unknown> | null>(row.__group, null);
    return {
      share: normalizeShare(shareRaw),
      file: fileRaw ? normalizeFile(fileRaw) : null,
      owner: ownerRaw ? normalizeUser(ownerRaw) : null,
      ownerGroup: groupRaw ? normalizeGroup(groupRaw) : null,
    };
  }

  async create(args: {
    fileId: number;
    userId: number;
    password: string | null;
    expires: Date | null;
    remainDownloads: number | null;
    score: number;
    props: Record<string, unknown>;
  }): Promise<ShareRow> {
    const rows = (await this.sql`
      INSERT INTO shares (password, views, downloads, expires, remain_downloads, score, props,
                          file_shares, user_shares)
      VALUES (${args.password}, 0, 0, ${args.expires}, ${args.remainDownloads}, ${args.score},
              ${JSON.stringify(args.props)}::jsonb, ${args.fileId}, ${args.userId})
      RETURNING *
    `) as Record<string, unknown>[];
    return normalizeShare(rows[0]!);
  }

  async update(
    id: number,
    args: {
      password?: string | null;
      expires?: Date | null;
      remainDownloads?: number | null;
      score?: number;
      props?: Record<string, unknown>;
    },
  ): Promise<void> {
    // ⚠️ 合成一条 UPDATE。原实现每个字段一条语句 —— 一次改 5 个字段就是 5 次
    // HTTPS 往返（Neon HTTP 驱动下每次 350~500ms）。用「参数为 NULL 则保留
    // 原值」的 COALESCE 模式：未传的字段传 null 哨兵，传了就用新值。
    //
    // 注意 password / expires / remainDownloads 允许被显式设为 NULL（清空密码、
    // 取消过期、不限次数），所以不能只靠 COALESCE 判断「是否要改」—— 用额外的
    // 布尔开关表示「这个字段本次要不要写」。
    const hasPassword = args.password !== undefined;
    const hasExpires = args.expires !== undefined;
    const hasRemain = args.remainDownloads !== undefined;
    const hasScore = args.score !== undefined;
    const hasProps = args.props !== undefined;
    if (!hasPassword && !hasExpires && !hasRemain && !hasScore && !hasProps) return;
    await this.sql`
      UPDATE shares SET
        password         = CASE WHEN ${hasPassword} THEN ${args.password ?? null} ELSE password END,
        expires          = CASE WHEN ${hasExpires} THEN ${args.expires ?? null} ELSE expires END,
        remain_downloads = CASE WHEN ${hasRemain} THEN ${args.remainDownloads ?? null} ELSE remain_downloads END,
        score            = CASE WHEN ${hasScore} THEN ${args.score ?? null} ELSE score END,
        props            = CASE WHEN ${hasProps} THEN ${JSON.stringify(args.props ?? {})}::jsonb ELSE props END,
        updated_at       = now()
      WHERE id = ${id}
    `;
  }

  /** 用户是否已购买过该分享（用于下载闸门与 UI 展示）。 */
  async hasPurchased(shareId: number, userId: number): Promise<boolean> {
    const rows = (await this.sql`
      SELECT 1 FROM share_purchases WHERE share_id = ${shareId} AND user_id = ${userId} LIMIT 1
    `) as Record<string, unknown>[];
    return rows.length > 0;
  }

  /**
   * 付费分享购买：扣买方 + 记购买 + 加卖方，**一条语句**原子完成。
   *
   * 返回：
   *   - 'ok'           购买成功（或本次就是首次成功）
   *   - 'already'      已经买过（幂等成功，不重复扣款）
   *   - 'insufficient' 余额不足，什么都没动
   *   - 'payee_missing' 卖方不存在，什么都没动
   *   - 'stale'        分享已变更或不可用，什么都没动
   */
  async deductForSharePurchase(
    shareId: number,
    buyerId: number,
    sellerId: number,
    amount: number,
  ): Promise<'ok' | 'already' | 'insufficient' | 'payee_missing' | 'stale'> {
    if (amount <= 0) return 'ok';
    const rows = (await this.sql(SHARE_PURCHASE_SQL, [
      shareId,
      buyerId,
      sellerId,
      amount,
    ])) as Array<{ charged: number; payee: number; purchased: number; seller_ok: boolean; current_offer: boolean }>;
    const r = rows[0]!;
    const charged = Number(r.charged);
    const payee = Number(r.payee);
    const purchased = Number(r.purchased);
    if (charged === 1 && payee === 1 && purchased === 1) {
      const { evictUserCache } = await import('../services/userCache');
      await evictUserCache(buyerId).catch(() => undefined);
      await evictUserCache(sellerId).catch(() => undefined);
      return 'ok';
    }
    // A concurrent purchase may have committed while we waited for the
    // buyer lock. Check it on a fresh snapshot, even if the balance is now low.
    if (await this.hasPurchased(shareId, buyerId)) return 'already';
    if (!r.current_offer) return 'stale';
    return r.seller_ok ? 'insufficient' : 'payee_missing';
  }

  /**
   * 只记录购买、不动积分。返回是否真的插入了新行。
   *
   * ⚠️ 付费购买请用 `deductForSharePurchase`（扣分 + 记录原子完成）。
   * 这个方法单独用会出现「记了购买但没扣钱」或反之的脏状态。
   */
  async addPurchase(shareId: number, userId: number, amount: number): Promise<boolean> {
    const rows = (await this.sql`
      INSERT INTO share_purchases (share_id, user_id, amount)
      VALUES (${shareId}, ${userId}, ${amount})
      ON CONFLICT (share_id, user_id) DO NOTHING
      RETURNING id
    `) as Record<string, unknown>[];
    return rows.length > 0;
  }

  /**
   * 撤销购买记录。用于「记账成功但转账没成」—— 记录留着的话用户会被判定
   * 已购买却从没付过钱（或者付了钱没进去），撤掉才能重试。
   */
  async removePurchase(shareId: number, userId: number): Promise<void> {
    await this.sql`
      DELETE FROM share_purchases WHERE share_id = ${shareId} AND user_id = ${userId}
    `;
  }

  async incrementViews(id: number): Promise<void> {
    await this.sql`UPDATE shares SET views = views + 1, updated_at = now() WHERE id = ${id}`;
  }

  async incrementDownloads(id: number, delta = 1): Promise<void> {
    await this.sql`
      UPDATE shares
      SET downloads = downloads + ${delta},
          remain_downloads = CASE
            WHEN remain_downloads IS NULL THEN NULL
            ELSE GREATEST(0, remain_downloads - ${delta})
          END,
          updated_at = now()
      WHERE id = ${id}
    `;
  }

  /**
   * 原子预占一次下载配额。返回 true 表示占到（真实下载量已 +1），false 表示
   * 限额已用完。
   *
   * 为什么需要它：原先是「先读 remain_downloads 判 >0，内容发出去之后才
   * incrementDownloads」。两个并发请求都能通过读检查、都发内容，最后才把
   * 计数减到 0 —— 限次分享实际可被下载 N 次以上。`GREATEST(0, ...)` 只防止
   * 减成负数，不阻止超额。
   *
   * 这里把「判定 + 扣减」合成一条条件 UPDATE（Postgres 行锁保证只有一个赢），
   * 调用方在**发出内容之前**调用；失败就别发。
   */
  async reserveShareDownload(id: number): Promise<boolean> {
    const rows = (await this.sql`
      UPDATE shares
      SET downloads = downloads + 1,
          remain_downloads = CASE
            WHEN remain_downloads IS NULL THEN NULL
            ELSE remain_downloads - 1
          END,
          updated_at = now()
      WHERE id = ${id}
        AND deleted_at IS NULL AND (expires IS NULL OR expires > now())
        AND (remain_downloads IS NULL OR remain_downloads > 0)
      RETURNING id
    `) as Array<{ id: number }>;
    return rows.length > 0;
  }

  /**
   * 退还一次预占的下载配额（业务失败时用）：downloads -1、remain +1。
   * 只退还真实发生过预占的那一次，不做「是否真的下载过」的判断 ——
   * 调用方负责只在预占之后失败时调用。
   */
  async refundShareDownload(id: number): Promise<void> {
    await this.sql`
      UPDATE shares
      SET downloads = GREATEST(0, downloads - 1),
          remain_downloads = CASE
            WHEN remain_downloads IS NULL THEN NULL
            ELSE remain_downloads + 1
          END,
          updated_at = now()
      WHERE id = ${id}
    `;
  }

  async listByUser(args: {
    userId: number;
    page: number;
    pageSize: number;
    orderBy: string;
    orderDirection: string;
    /** 对应原版 `ListShareArgs.PublicOnly`：只要 password 为 NULL 的分享。 */
    publicOnly?: boolean;
  }): Promise<{ shares: ShareRow[]; total: number }> {
    const orderCol = whitelist(args.orderBy, ['id', 'created_at', 'updated_at', 'views', 'downloads'], 'id');
    const orderDir = whitelist(args.orderDirection, ['asc', 'desc'], 'desc');
    const offset = Math.max(0, args.page) * args.pageSize;
    const publicCond = args.publicOnly ? ' AND password IS NULL' : '';

    const rows = (await this.sql(
      `SELECT * FROM shares
       WHERE user_shares = $1 AND deleted_at IS NULL${publicCond}
       ORDER BY ${orderCol} ${orderDir}
       LIMIT $2 OFFSET $3`,
      [args.userId, args.pageSize, offset],
    )) as Record<string, unknown>[];

    const countRows = (await this.sql(
      `SELECT COUNT(*)::int AS total FROM shares
       WHERE user_shares = $1 AND deleted_at IS NULL${publicCond}`,
      [args.userId],
    )) as Record<string, unknown>[];

    return { shares: rows.map(normalizeShare), total: toNum(countRows[0]?.total) };
  }

  /** 某文件是否已被分享过（用于在文件列表里标记 shared 字段）。 */
  async sharedFileIds(fileIds: number[]): Promise<Set<number>> {
    if (fileIds.length === 0) return new Set();
    const rows = (await this.sql`
      SELECT DISTINCT file_shares FROM shares
      WHERE file_shares = ANY(${fileIds}::int[]) AND deleted_at IS NULL
    `) as Record<string, unknown>[];
    return new Set(rows.map((r) => toNum(r.file_shares)));
  }

  async softDelete(id: number): Promise<void> {
    await this.sql`UPDATE shares SET deleted_at = now(), updated_at = now() WHERE id = ${id}`;
  }

  async softDeleteMany(ids: number[], userId: number): Promise<void> {
    if (ids.length === 0) return;
    // ⚠️ 必须合成一条语句。原实现 for 循环逐 id UPDATE —— Neon HTTP 驱动下
    // 每条都是独立 HTTPS 往返（冷态 350~500ms），删 50 个分享就是 50 次往返，
    // 而删除本身只需要一次扫描。ANY() 把往返压到 1 次。
    await this.sql`
      UPDATE shares SET deleted_at = now(), updated_at = now()
      WHERE id = ANY(${ids}::int[]) AND user_shares = ${userId}
    `;
  }

  /**
   * 彻底删除文件前，按 `file_shares` 批量软删这些文件关联的分享。
   *
   * `shares.file_shares → files.id` 是 `ON DELETE SET NULL`：删文件只会把
   * 外键置空而**不删除分享行**，留下 `file_shares = NULL` 的孤儿分享 —— 用户在
   * 分享列表点开它会因解析不到文件而 500。`purge()` 必须在 `files.deleteMany`
   * 之前先软删这些分享。
   */
  async softDeleteByFileIds(fileIds: number[]): Promise<number> {
    if (fileIds.length === 0) return 0;
    const rows = (await this.sql`
      UPDATE shares SET deleted_at = now(), updated_at = now()
      WHERE file_shares = ANY(${fileIds}::int[]) AND deleted_at IS NULL
      RETURNING id
    `) as { id: number }[];
    return rows.length;
  }
}

// ---------------------------------------------------------------------------
// 元数据
// ---------------------------------------------------------------------------

export class MetadataRepo {
  private sql: Sql;
  /** 绑定到一个具体的数据库客户端；库的选择由调用方决定（见 db/shard.ts）。 */
  constructor(sql: Sql) {
    this.sql = sql;
  }

  async listByFile(fileId: number, includePrivate: boolean): Promise<MetadataRow[]> {
    const rows = (await this.sql`
      SELECT * FROM metadata
      WHERE file_id = ${fileId} AND deleted_at IS NULL
        AND (${includePrivate}::boolean OR is_public = true)
      ORDER BY name ASC
    `) as Record<string, unknown>[];
    return rows.map(normalizeMetadata);
  }

  async listByFiles(fileIds: number[], includePrivate: boolean): Promise<MetadataRow[]> {
    if (fileIds.length === 0) return [];
    const rows = (await this.sql`
      SELECT * FROM metadata
      WHERE file_id = ANY(${fileIds}::int[]) AND deleted_at IS NULL
        AND (${includePrivate}::boolean OR is_public = true)
      ORDER BY file_id ASC, name ASC
    `) as Record<string, unknown>[];
    return rows.map(normalizeMetadata);
  }

  /**
   * 按 metadata 条件查出一批 file_id（分域部署下跨库搜索用）。
   *
   * 为什么需要它：`metadata` 表可能落在独立域库，而 `files` 在主库。
   * 跨库没法 JOIN，所以搜索时先在**域库**上用本方法把候选 file_id 捞出来，
   * 再拿回主库做 `f.id = ANY(...)` 过滤。
   *
   * 多个条件之间是 AND（每个条件产一个子查询，取交集）。
   */
  async fileIdsMatching(metas: MetaFilter[], limit = 20000): Promise<number[]> {
    if (metas.length === 0) return [];
    // ⚠️ 合成一条语句。原实现每个过滤条件查一次、再在内存里求交集：
    // 3 个条件 = 3 次 HTTPS 往返（Neon 驱动每次 350~500ms），而搜索本身就是
    // 延迟敏感路径。改成「每个条件一个 EXISTS、全部满足才命中」，一次扫描。
    //
    // 语义与原实现严格一致：
    //   - 条件之间是**交集**（AND）；
    //   - 每个条件内部是 DISTINCT（同名多条元数据只算一次）；
    //   - exact 用等值，非 exact 用 ILIKE 子串（空值表示「只要有这个键」）；
    //   - 仍受 limit 约束（限制返回的 file_id 数量，而不是每个条件的中间结果）。
    const params: unknown[] = [limit];
    const conditions = metas.map((m) => {
      const parts = [`name = ${params.length + 1}`];
      params.push(m.key);
      if (m.exact) {
        parts.push(`value = ${params.length + 1}`);
        params.push(m.value);
      } else if (m.value !== '') {
        parts.push(`value ILIKE '%' || ${params.length + 1} || '%' ESCAPE '\\'`);
        params.push(escapeLike(m.value));
      }
      return `EXISTS (SELECT 1 FROM metadata m WHERE m.file_id = f.id
                      AND m.deleted_at IS NULL AND m.is_public = TRUE
                      AND ${parts.join(' AND ')})`;
    });
    const rows = (await this.sql(
      `SELECT f.id AS file_id FROM files f
       WHERE f.deleted_at IS NULL AND ${conditions.join(' AND ')}
       LIMIT $1`,
      params,
    )) as Array<{ file_id: number }>;
    return rows.map((r) => Number(r.file_id));
  }

    async upsert(fileId: number, name: string, value: string, isPublic: boolean): Promise<void> {
    await this.sql`
      INSERT INTO metadata (file_id, name, value, is_public)
      VALUES (${fileId}, ${name}, ${value}, ${isPublic})
      ON CONFLICT (file_id, name)
      DO UPDATE SET value = EXCLUDED.value, is_public = EXCLUDED.is_public,
                    deleted_at = NULL, updated_at = now()
    `;
  }

  async remove(fileId: number, name: string): Promise<void> {
    await this.sql`
      DELETE FROM metadata WHERE file_id = ${fileId} AND name = ${name}
    `;
  }

  async removeAllForFile(fileId: number): Promise<void> {
    await this.sql`DELETE FROM metadata WHERE file_id = ${fileId}`;
  }

  /** 批量删元数据（清空回收站用）：1 次往返取代 N 次。 */
  async removeAllForFiles(fileIds: number[]): Promise<void> {
    if (fileIds.length === 0) return;
    await this.sql`DELETE FROM metadata WHERE file_id = ANY(${fileIds}::int[])`;
  }

  /**
   * 列出已到期（sys:expected_collect_time <= now）的回收站文件 id。
   * 落在元数据域（分域部署下 metadata 不在主库），由本仓储按所在域查询，
   * 避免 `files JOIN metadata` 的跨库 JOIN（原 listExpiredTrash 在分域部署下恒为空，
   * 回收站永不自动清理）。
   */
  async listExpiredCollectTime(
    nowSeconds: number,
    limit = 200,
    afterFileId = 0,
  ): Promise<number[]> {
    const rows = (await this.sql(
      `SELECT file_id FROM metadata
       WHERE name = $1 AND deleted_at IS NULL
         AND value ~ '^[0-9]+$' AND value::bigint <= $2::bigint
         AND file_id > $4
       ORDER BY file_id ASC
       LIMIT $3`,
      [MetadataExpectedCollectTime, nowSeconds, limit, afterFileId],
    )) as Record<string, unknown>[];
    return rows.map((r) => toNum(r.file_id));
  }
}

// ---------------------------------------------------------------------------
// 直链
// ---------------------------------------------------------------------------

export class DirectLinkRepo {
  private sql: Sql;
  /** 绑定到一个具体的数据库客户端；库的选择由调用方决定（见 db/shard.ts）。 */
  constructor(sql: Sql) {
    this.sql = sql;
  }

  async listByFile(fileId: number) {
    const rows = (await this.sql`
      SELECT * FROM direct_links WHERE file_id = ${fileId} AND deleted_at IS NULL ORDER BY id ASC
    `) as Record<string, unknown>[];
    return rows.map((r) => this.normalize(r));
  }

  async create(fileId: number, name: string, speed: number) {
    const rows = (await this.sql`
      INSERT INTO direct_links (name, downloads, speed, file_id)
      VALUES (${name}, 0, ${speed}, ${fileId})
      RETURNING *
    `) as Record<string, unknown>[];
    return this.normalize(rows[0]!);
  }

  private normalize(r: Record<string, unknown>) {
    return {
      id: toNum(r.id),
      created_at: toDate(r.created_at) ?? new Date(),
      name: String(r.name ?? ''),
      downloads: toNum(r.downloads),
      speed: toNum(r.speed),
      file_id: toNum(r.file_id),
      slug: r.slug == null ? null : String(r.slug),
    };
  }

  /** 按短链码查直链（/d/<slug>）。 */
  async bySlug(slug: string) {
    const rows = (await this.sql`
      SELECT * FROM direct_links WHERE slug = ${slug} AND deleted_at IS NULL LIMIT 1
    `) as Record<string, unknown>[];
    const r = rows[0];
    return r ? this.normalize(r) : null;
  }

  async byId(id: number) {
    const rows = (await this.sql`
      SELECT * FROM direct_links WHERE id = ${id} AND deleted_at IS NULL LIMIT 1
    `) as Record<string, unknown>[];
    const r = rows[0];
    return r ? this.normalize(r) : null;
  }

  async incrementDownloads(id: number): Promise<void> {
    await this.sql`UPDATE direct_links SET downloads = downloads + 1 WHERE id = ${id}`;
  }

  async softDelete(id: number): Promise<void> {
    await this.sql`
      UPDATE direct_links SET deleted_at = now(), updated_at = now() WHERE id = ${id}
    `;
  }

  /**
   * 按文件 ID 批量**硬删**直链（彻底删除文件前调用，解除外键约束）。
   *
   * ⓵ 必须硬删、不能软删：`direct_links_file_id_fkey` 是 `ON DELETE NO ACTION`，
   *    软删只在 `deleted_at` 打标、物理行仍在，删 `files` 时外键照样挡（报
   *    `update or delete on table "files" violates foreign key constraint
   *    "direct_links_file_id_fkey"`）。只有物理删除直链行才能让文件被删掉。
   * ⓶ 本方法只被 `FileSystemService.purge()` 调用（删文件前先清掉它的直链），
   *    文件都要没了，直链无需保留，硬删是正确的语义。
   */
  async deleteByFileIds(fileIds: number[]): Promise<void> {
    if (fileIds.length === 0) return;
    await this.sql`
      DELETE FROM direct_links WHERE file_id = ANY(${fileIds}::int[])
    `;
  }
}

// ---------------------------------------------------------------------------
// 任务
// ---------------------------------------------------------------------------
// 从节点
// ---------------------------------------------------------------------------

/** 从节点行读取 + 分派任务用的小查询。驱动里带 isolate 缓存的版本在 db/nodes.ts。 */
export class NodeRepo {
  private sql: Sql;
  constructor(sql: Sql) {
    this.sql = sql;
  }

  async byId(id: number): Promise<NodeRow | null> {
    const rows = (await this.sql`
      SELECT * FROM nodes WHERE id = ${id} AND deleted_at IS NULL LIMIT 1
    `) as Record<string, unknown>[];
    return rows[0] ? normalizeNodeRow(rows[0]) : null;
  }
}

// ---------------------------------------------------------------------------

export class TaskRepo {
  private sql: Sql;
  /** 绑定到一个具体的数据库客户端；库的选择由调用方决定（见 db/shard.ts）。 */
  constructor(sql: Sql) {
    this.sql = sql;
  }

  async create(args: {
    type: string;
    userId: number;
    publicState: Record<string, unknown>;
    privateState?: string | null;
  }) {
    const rows = (await this.sql`
      INSERT INTO tasks (type, status, public_state, private_state, user_tasks)
      VALUES (${args.type}, 'queued', ${JSON.stringify(args.publicState)}::jsonb,
              ${args.privateState ?? null}, ${args.userId})
      RETURNING *
    `) as Record<string, unknown>[];
    return normalizeTask(rows[0]!);
  }

  async byId(id: number): Promise<TaskRow | null> {
    const rows = (await this.sql`
      SELECT * FROM tasks WHERE id = ${id} AND deleted_at IS NULL LIMIT 1
    `) as Record<string, unknown>[];
    return rows[0] ? normalizeTask(rows[0]) : null;
  }

  async listByUser(args: {
    userId: number;
    pageSize: number;
    types?: string[];
  }): Promise<TaskRow[]> {
    const rows = (await this.sql`
      SELECT * FROM tasks
      WHERE user_tasks = ${args.userId} AND deleted_at IS NULL
        AND (${args.types ?? null}::text[] IS NULL OR type = ANY(${args.types ?? []}::text[]))
      ORDER BY id DESC
      LIMIT ${args.pageSize}
    `) as Record<string, unknown>[];
    return rows.map(normalizeTask);
  }

  /**
   * 找一个尚未结束的同类任务（重建索引这类分批作业要靠它接着推进）。
   *
   * Workers 没有后台 goroutine，一次请求只能跑一批，所以「继续」靠前端再点一次
   * 按钮 —— 复用同一个 task 记录，进度才不会每次都从零开始。
   */
  async findActiveByType(type: string, userId: number): Promise<TaskRow | null> {
    const rows = (await this.sql`
      SELECT * FROM tasks
      WHERE type = ${type} AND user_tasks = ${userId} AND deleted_at IS NULL
        AND status IN ('queued', 'processing')
      ORDER BY id DESC
      LIMIT 1
    `) as Record<string, unknown>[];
    return rows[0] ? normalizeTask(rows[0]) : null;
  }

  /** 同时更新状态、公开状态与私有状态（私有状态存分批游标）。 */
  async updateState(
    id: number,
    status: string,
    publicState: Record<string, unknown>,
    privateState: string,
  ): Promise<void> {
    await this.sql`
      UPDATE tasks SET status = ${status}, public_state = ${JSON.stringify(publicState)}::jsonb,
                       private_state = ${privateState}, updated_at = now()
      WHERE id = ${id}
    `;
  }

  async updateStatus(id: number, status: string, publicState?: Record<string, unknown>): Promise<void> {
    if (publicState) {
      await this.sql`
        UPDATE tasks SET status = ${status}, public_state = ${JSON.stringify(publicState)}::jsonb,
                         updated_at = now()
        WHERE id = ${id}
      `;
    } else {
      await this.sql`UPDATE tasks SET status = ${status}, updated_at = now() WHERE id = ${id}`;
    }
  }

  async softDeleteMany(ids: number[]): Promise<void> {
    if (ids.length === 0) return;
    // 单条 UPDATE：原实现逐 id 一条语句，N 个任务就是 N 次 HTTPS 往返
    // （Neon HTTP 驱动下每次 350~500ms）。
    await this.sql`
      UPDATE tasks SET deleted_at = now(), updated_at = now()
      WHERE id = ANY(${ids}::int[])
    `;
  }

  async countByStatus(): Promise<Record<string, number>> {
    const rows = (await this.sql`
      SELECT status, COUNT(*)::int AS total FROM tasks WHERE deleted_at IS NULL GROUP BY status
    `) as Record<string, unknown>[];
    const out: Record<string, number> = {};
    for (const r of rows) out[String(r.status)] = toNum(r.total);
    return out;
  }

  /**
   * 按「任务类型 + 状态」分组计数。供 `/admin/queue/metrics` 把任务归类到
   * 5 个标准队列（media_meta / recycle / io_intense / remote_download / thumb）。
   * 边缘版没有常驻 worker，任务是请求内联跑完的，所以队列计数只能从 `tasks`
   * 表反推，而不是读内存里的队列追踪器。
   */
  async countByTypeStatus(): Promise<{ type: string; status: string; total: number }[]> {
    const rows = (await this.sql`
      SELECT type, status, COUNT(*)::int AS total
      FROM tasks WHERE deleted_at IS NULL
      GROUP BY type, status
    `) as Record<string, unknown>[];
    return rows.map((r) => ({
      type: String(r.type),
      status: String(r.status),
      total: toNum(r.total),
    }));
  }

  /**
   * 已分派给从节点、还没结束的任务（cron 同步用）。
   *
   * `private_state` 是 TEXT 而不是 JSONB，所以用 LIKE 判定而不是
   * `->>'node_task_id'` —— 后者遇到非 JSON 内容会直接报错，把整次 cron 打挂。
   */
  async listNodeDispatched(limit = 50): Promise<TaskRow[]> {
    const rows = (await this.sql`
      SELECT * FROM tasks
      WHERE deleted_at IS NULL AND status IN ('queued', 'processing')
        AND private_state LIKE '%"node_task_id"%'
      ORDER BY id ASC
      LIMIT ${limit}
    `) as Record<string, unknown>[];
    return rows.map(normalizeTask);
  }
}

// ---------------------------------------------------------------------------
// WebDAV 账号
// ---------------------------------------------------------------------------

export interface DavAccountRow {
  id: number;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
  name: string;
  /** 去掉分享密码的账号 URI（密码加密封存在 uri_secret）。 */
  uri: string;
  /** 原 URI userinfo 里的分享密码（`enc:v2:`/`enc:v1:` 封存；无则 null）。 */
  uri_secret: string | null;
  password: string;
  options: Uint8Array;
  owner_id: number;
}

function normalizeDavAccount(r: Record<string, unknown>): DavAccountRow {
  return {
    id: toNum(r.id),
    created_at: toDate(r.created_at) ?? new Date(),
    updated_at: toDate(r.updated_at) ?? new Date(),
    deleted_at: toDate(r.deleted_at),
    name: String(r.name ?? ''),
    uri: String(r.uri ?? ''),
    uri_secret:
      r.uri_secret === null || r.uri_secret === undefined || r.uri_secret === ''
        ? null
        : String(r.uri_secret),
    password: String(r.password ?? ''),
    options: toBytes(r.options),
    owner_id: toNum(r.owner_id),
  };
}

/**
 * 让 Basic 凭据的 colo 缓存立刻失效（本 colo）。
 *
 * `routes/dav.ts` 把验证成功的凭据缓存 60 秒；增删账号 / 改密 / 改只读位后，
 * 旧凭据不能再用。跨 colo 靠 TTL 自然过期（≤60s，与上游 JWT 访问令牌同量级），
 * 这里只负责本 colo 即时生效：写一个 epoch 标记，读路径见到标记就回源。
 */
async function bumpDavAuthEpoch(): Promise<void> {
  await coloCachePutJson('dav:auth-epoch', Date.now(), 60);
}

export class DavAccountRepo {
  private sql: Sql;
  /** 绑定到一个具体的数据库客户端；库的选择由调用方决定（见 db/shard.ts）。 */
  constructor(sql: Sql) {
    this.sql = sql;
  }

  async create(args: {
    ownerId: number;
    name: string;
    uri: string;
    uriSecret?: string | null;
    password: string;
    options: Uint8Array;
  }): Promise<DavAccountRow> {
    const rows = (await this.sql`
      INSERT INTO dav_accounts (name, uri, uri_secret, password, options, owner_id)
      VALUES (${args.name}, ${args.uri}, ${args.uriSecret ?? null}, ${args.password}, ${args.options}, ${args.ownerId})
      RETURNING *
    `) as Record<string, unknown>[];
    await bumpDavAuthEpoch();
    return normalizeDavAccount(rows[0]!);
  }

  async list(args: { ownerId: number; page: number; pageSize: number }): Promise<{
    accounts: DavAccountRow[];
    total: number;
  }> {
    const rows = (await this.sql`
      SELECT * FROM dav_accounts
      WHERE owner_id = ${args.ownerId} AND deleted_at IS NULL
      ORDER BY id ASC
      LIMIT ${args.pageSize} OFFSET ${args.page * args.pageSize}
    `) as Record<string, unknown>[];
    const countRows = (await this.sql`
      SELECT COUNT(*)::int AS total FROM dav_accounts
      WHERE owner_id = ${args.ownerId} AND deleted_at IS NULL
    `) as Record<string, unknown>[];
    return { accounts: rows.map(normalizeDavAccount), total: toNum(countRows[0]?.total) };
  }

  async byIdAndUser(id: number, ownerId: number): Promise<DavAccountRow | null> {
    const rows = (await this.sql`
      SELECT * FROM dav_accounts
      WHERE id = ${id} AND owner_id = ${ownerId} AND deleted_at IS NULL
      LIMIT 1
    `) as Record<string, unknown>[];
    return rows[0] ? normalizeDavAccount(rows[0]) : null;
  }

  async update(
    id: number,
    patch: { name: string; uri: string; uriSecret?: string | null; options: Uint8Array },
  ): Promise<DavAccountRow> {
    const rows = (await this.sql`
      UPDATE dav_accounts SET name = ${patch.name}, uri = ${patch.uri},
                              uri_secret = ${patch.uriSecret ?? null},
                              options = ${patch.options}, updated_at = now()
      WHERE id = ${id} AND deleted_at IS NULL
      RETURNING *
    `) as Record<string, unknown>[];
    await bumpDavAuthEpoch();
    return normalizeDavAccount(rows[0]!);
  }

  async remove(id: number): Promise<void> {
    await this.sql`UPDATE dav_accounts SET deleted_at = now(), updated_at = now() WHERE id = ${id}`;
    await bumpDavAuthEpoch();
  }

  /**
   * WebDAV 认证：**用户名是用户的邮箱**，密码是该用户名下任一 WebDAV 账号的密码。
   *
   * 这是上游 `inventory/user.go:GetActiveByDavAccount` 的语义 ——
   * `Where(user.EmailEqualFold(email))` + `WithDavAccounts(Password(pwd))`，
   * 也就是「邮箱 + 应用密码」。前端「连接信息」弹窗里显示的正是登录邮箱，
   * 用户照着填。本仓库早期版本按 `dav_accounts.name` 查，于是照界面填永远是
   * 401（2026-10-26 MT管理器连不上的原因之一）。
   *
   * 密码支持三种存储形态（见 lib/davPassword.ts）：加密、早期 sha256、上游明文。
   */
  async byEmailAndPassword(
    email: string,
    password: string,
    secretKey: DavPasswordKey,
  ): Promise<{ account: DavAccountRow } | null> {
    if (!email) return null;
    const rows = (await this.sql`
      SELECT d.* FROM dav_accounts d
      JOIN users u ON u.id = d.owner_id
      WHERE lower(u.email) = lower(${email})
        AND u.status = 'active'
        AND d.deleted_at IS NULL
      ORDER BY d.id ASC
    `) as Record<string, unknown>[];
    for (const row of rows) {
      const account = normalizeDavAccount(row);
      if (await verifyDavPassword(secretKey, account.password, password)) {
        return { account };
      }
    }
    return null;
  }
}

// ---------------------------------------------------------------------------
// Passkey（WebAuthn 凭据）
// ---------------------------------------------------------------------------

export interface PasskeyRow {
  id: number;
  created_at: Date;
  updated_at: Date;
  deleted_at: Date | null;
  user_id: number;
  /** base64 标准字母表编码的凭据 ID（对齐上游 CredentialID 存储方式）。 */
  credential_id: string;
  name: string;
  /** webauthn.Credential 的序列化形态：id / publicKey(COSE, b64) / signCount / aaguid。 */
  credential: Record<string, unknown>;
  used_at: Date | null;
}

function normalizePasskey(r: Record<string, unknown>): PasskeyRow {
  const cred = r.credential;
  return {
    id: toNum(r.id),
    created_at: toDate(r.created_at) ?? new Date(),
    updated_at: toDate(r.updated_at) ?? new Date(),
    deleted_at: toDate(r.deleted_at),
    user_id: toNum(r.user_id),
    credential_id: String(r.credential_id ?? ''),
    name: String(r.name ?? ''),
    credential:
      typeof cred === 'string' ? (JSON.parse(cred) as Record<string, unknown>) : (cred ?? {}) as Record<string, unknown>,
    used_at: toDate(r.used_at),
  };
}

export class PasskeyRepo {
  private sql: Sql;
  /** 绑定到一个具体的数据库客户端；库的选择由调用方决定（见 db/shard.ts）。 */
  constructor(sql: Sql) {
    this.sql = sql;
  }

  async create(args: {
    userId: number;
    credentialId: string;
    name: string;
    credential: Record<string, unknown>;
  }): Promise<PasskeyRow> {
    const rows = (await this.sql`
      INSERT INTO passkeys (user_id, credential_id, name, credential)
      VALUES (${args.userId}, ${args.credentialId}, ${args.name}, ${JSON.stringify(args.credential)}::jsonb)
      RETURNING *
    `) as Record<string, unknown>[];
    return normalizePasskey(rows[0]!);
  }

  async listByUser(userId: number): Promise<PasskeyRow[]> {
    const rows = (await this.sql`
      SELECT * FROM passkeys
      WHERE user_id = ${userId} AND deleted_at IS NULL
      ORDER BY id ASC
    `) as Record<string, unknown>[];
    return rows.map(normalizePasskey);
  }

  async byCredentialId(userId: number, credentialId: string): Promise<PasskeyRow | null> {
    const rows = (await this.sql`
      SELECT * FROM passkeys
      WHERE user_id = ${userId} AND credential_id = ${credentialId} AND deleted_at IS NULL
      LIMIT 1
    `) as Record<string, unknown>[];
    return rows[0] ? normalizePasskey(rows[0]) : null;
  }

  async markUsed(userId: number, credentialId: string): Promise<void> {
    await this.sql`
      UPDATE passkeys SET used_at = now(), updated_at = now()
      WHERE user_id = ${userId} AND credential_id = ${credentialId}
    `;
  }

  async updateCounter(userId: number, credentialId: string, signCount: number): Promise<void> {
    await this.sql`
      UPDATE passkeys
      SET credential = jsonb_set(credential, '{signCount}', ${JSON.stringify(signCount)}::jsonb, true),
          updated_at = now()
      WHERE user_id = ${userId} AND credential_id = ${credentialId}
    `;
  }

  async remove(userId: number, credentialId: string): Promise<void> {
    await this.sql`
      UPDATE passkeys SET deleted_at = now(), updated_at = now()
      WHERE user_id = ${userId} AND credential_id = ${credentialId}
    `;
  }
}

// ---------------------------------------------------------------------------
// 工具
// ---------------------------------------------------------------------------

/**
 * 把用户提供的排序字段限制在候选集合内。
 * ORDER BY 无法参数化，所以必须走白名单，绝不能直接把用户输入拼进 SQL。
 */
export function whitelist(value: string | undefined | null, allowed: string[], fallback: string): string {
  if (value && allowed.includes(value)) return value;
  return fallback;
}
