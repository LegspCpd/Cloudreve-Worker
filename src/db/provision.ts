/**
 * 数据库自动开通：建表 + 播种系统数据。
 *
 * 目标是**部署后零命令** —— 用户在手机上点完「Deploy to Cloudflare」按钮、
 * 打开站点就能用，不经过任何本机步骤。原来的 `npm run db:migrate` /
 * `npm run db:seed` 只剩开发用途。
 *
 * 机制：
 *   - migrations/*.sql 通过 wrangler 的 Text 规则打进包里，作为唯一事实来源；
 *   - 语句全部幂等（CREATE TABLE IF NOT EXISTS / DROP ... IF EXISTS），
 *     冷启动并发时最多互相报「already exists」，逐条容错忽略；
 *   - 用 KV 标记（键含最后一个迁移的文件名）避免每次冷启动都重放全部 DDL。
 *
 * 播种内容与 scripts/seed.mjs 一致：三个系统用户组（id 1/2/3）。不再创建
 * 默认存储策略，也不给系统组硬绑策略 —— 由管理员在后台建策略并分配。
 * **管理员账号不在这里建**（密码无从得知）：第一个注册的用户自动进管理员组，
 * 见 services/user.ts 的 register()。
 */
import m0001 from '../../migrations/0001_init.sql';
import m0002 from '../../migrations/0002_admin_content.sql';
import m0003 from '../../migrations/0003_dav_passkey.sql';
import m0004 from '../../migrations/0004_node_settings.sql';
import m0005 from '../../migrations/0005_payment.sql';
import m0006 from '../../migrations/0006_audit_log.sql';
import m0007 from '../../migrations/0007_paid_share.sql';
import m0008 from '../../migrations/0008_oidc.sql';
import m0009 from '../../migrations/0009_group_storage_policies.sql';
import m0010 from '../../migrations/0010_archive.sql';
import m0011 from '../../migrations/0011_file_viewers.sql';
import m0012 from '../../migrations/0012_file_viewers_backfill.sql';
import m0013 from '../../migrations/0013_site_state.sql';
import m0014 from '../../migrations/0014_rate_limits.sql';
import m0015 from '../../migrations/0015_share_report.sql';
import m0016 from '../../migrations/0016_social_bindings.sql';
import m0017 from '../../migrations/0017_entity_encryption.sql';
import m0018 from '../../migrations/0018_key_values.sql';
import m0019 from '../../migrations/0019_direct_link_slug.sql';
import m0021 from '../../migrations/0021_remove_default_policy.sql';
import m0022 from '../../migrations/0022_payment_fulfillment.sql';
import m0023 from '../../migrations/0023_migration_ledger.sql';
import m0024 from '../../migrations/0024_fulfillment_lease.sql';
import m0025 from '../../migrations/0025_cron_lease.sql';
import m0026 from '../../migrations/0026_audit_v4b.sql';
import m0027 from '../../migrations/0027_refresh_rotation.sql';
import { withRetry } from './index';
import { randomString } from '../lib/crypto';
import { splitStatements } from '../lib/sql-split.mjs';
import type { Env } from '../env';
import { kvFor } from '../lib/kvRouter';
import { resolveDb, type DbHandle } from './shard';

// ⚠️ 每次给 DEFAULT_SETTINGS 新增键、或改 migrations/ 与 provision/seed，
// 都必须 bump 这里的版本号。ensureSettings 只在「flag 不存在」时跑一次，
// 不 bump 的话老部署永远补不上新增的设置行 —— 管理端读 values.xxx 得到
// undefined 就会在渲染阶段崩（v20 → v21 就是因为 siteURL 缺失导致整页白屏）。
export const BOOTSTRAP_FLAG = 'bootstrap:done:v31';

const MIGRATIONS: ReadonlyArray<readonly [name: string, sqlText: string]> = [
  ['0001_init.sql', m0001],
  ['0002_admin_content.sql', m0002],
  ['0003_dav_passkey.sql', m0003],
  ['0004_node_settings.sql', m0004],
  ['0005_payment.sql', m0005],
  ['0006_audit_log.sql', m0006],
  ['0007_paid_share.sql', m0007],
  ['0008_oidc.sql', m0008],
  ['0009_group_storage_policies.sql', m0009],
  ['0010_archive.sql', m0010],
  // 0011 是数据迁移（UPDATE settings），放最后：先于 ensureSettings 执行，
  // 存量 '[]' 行回填后 ensureSettings 见行已存在即跳过。
  ['0011_file_viewers.sql', m0011],
  // 0012 放宽 WHERE 的兜底回填（0011 已应用、MARKER 指着它，原地改不会重跑）。
  ['0012_file_viewers_backfill.sql', m0012],
  // 0013：站点级一次性状态（首个管理员名额的原子栅栏）
  ['0013_site_state.sql', m0013],
  // 0014：限速计数表（KV 的读最终一致，做不了计数器）
  ['0014_rate_limits.sql', m0014],
  // 0015：分享举报表（edge 自建 Pro 功能）
  ['0015_share_report.sql', m0015],
  // 0016：社交登录绑定表（edge 自建 Pro 功能：QQ 互联等 OAuth2 第三方登录）
  ['0016_social_bindings.sql', m0016],
  // 0017：文件客户端加密（files.encrypted + entities.enc_meta，edge 自建 Pro 功能）
  ['0017_entity_encryption.sql', m0017],
  // 0018：通用 KV 表（无 KV 绑定环境的 kvRouter 兜底）。曾漏注册，
  // 只能靠 kvStore 运行时的 CREATE TABLE IF NOT EXISTS 兜底，自举不会建表。
  ['0018_key_values.sql', m0018],
  // 0019：历史短链列（已停止生成新短码，保留列与 /d/ 兼容存量链接）
  ['0019_direct_link_slug.sql', m0019],
  // 0021：清掉旧版播种的 R2 Default，解绑组/节点/用户偏好。逐条判断文件引用，
  // 有文件/实体挂着的那条跳过，其他同名策略照删（0020 是全局闸，已废弃）。
  ['0021_remove_default_policy.sql', m0021],
  // 0022：支付履行状态机（fulfilling / fulfillment_failed + 幂等键）
  ['0022_payment_fulfillment.sql', m0022],
  ['0023_migration_ledger.sql', m0023],
  ['0024_fulfillment_lease.sql', m0024],
  ['0025_cron_lease.sql', m0025],
  // 0026：S4 关联级配额归属 / S14 上传分片状态 / S27 refresh jti 原子占用 /
  //       DAV 账号 uri 拆出分享密码（uri_secret）
  ['0026_audit_v4b.sql', m0026],
  // 0027：S27 后续 —— 并发刷新幂等（used_refresh_tokens 增加 rotated_at/result）
  ['0027_refresh_rotation.sql', m0027],
];

/** KV 标记：值是最后一个已应用的迁移文件名 + 补丁版本，两者都没变就跳过。 */
const MARKER_KEY = 'provision:schema';

/**
 * 非 SQL 的数据补丁版本。
 *
 * 有些补丁要改的是 settings 里的 JSON 值（file_viewers / explorer_icons），
 * 用 SQL 写就要 cast 成 jsonb —— 存量库里任何一格坏 JSON 都会让 cast 抛错，
 * 迁移失败 → 自举失败 → 全站 503。这里改成 JS 里 JSON.parse（坏值能捕获后
 * 跳过）+ 幂等写入，安全性由代码而不是 PG 版本保证。
 *
 * 加了新补丁就改这个常量，marker 跟着变，下一轮自举会重跑迁移（幂等）与补丁。
 */
const PATCH_VERSION = 'p1';

/** 模块级缓存：每个 isolate 只跑一次完整检查（一次 KV get）。 */
let ran = false;

/**
 * 去注释后按分号切分 —— 实现在 src/lib/sql-split.mjs（全仓库唯一一份）。
 *
 * ⚠️ 这里曾经放过一份「单引号都不跟踪、直接 split(';')」的朴素实现：
 * 0010_archive.sql 的 $$ PL/pgSQL 函数体内含分号，被拦腰截断，
 * Postgres 报 unterminated dollar-quoted string，自举失败、全站 503
 * （2026-09-21 生产事故）。现在共用词法状态机版本，且
 * scripts/test-db-schema-sync.mjs 在真实 PostgreSQL 上用**这同一份**
 * 切分器逐条应用全部迁移做回归。
 */

/** 并发冷启动时两条相同 DDL 相撞是正常现象，不算失败。 */
/**
 * 「已经存在」类错误的判定 —— 只认 **SQLSTATE**，不认错误文本。
 *
 * 原来用 `/already exists|duplicate/i` 匹配消息，范围太宽：一句
 * `duplicate key value violates unique constraint` （23505 之外）或者数据里
 * 本来就带 "duplicate" 字样的报错都会被当成「幂等跳过」，于是真正失败的迁移
 * 被静默放过去，账本还把它记成成功。
 *
 * 容忍的码（都是「目标已存在」的语义，重放无害）：
 *   42P07 duplicate_table · 42710 duplicate_object · 42723 duplicate_function
 *   42P06 duplicate_schema · 42701 duplicate_column · 23505 unique_violation
 */
const BENIGN_SQLSTATES = new Set(['42P07', '42710', '42723', '42P06', '42701', '23505']);

function isBenignError(err: unknown): boolean {
  const code = (err as { code?: unknown })?.code;
  if (typeof code === 'string') return BENIGN_SQLSTATES.has(code);
  // 驱动没给 code 时不做文本猜测：宁可让自举失败，也不要假装迁移成功
  return false;
}

/**
 * 应用全部迁移（幂等）。
 *
 * **每个文件用一次 `sql.transaction()` 整体提交** —— 关键约束：Workers 免费版
 * 单请求只有 50 个 subrequest，而逐条执行 0001 就要 52 个请求，必然爆掉；
 * Neon 免费版还会对突发请求直接回 429。合并后 4 个文件只有 4 个请求。
 * 事务里语句按序执行，失败整体回滚 —— 全部语句幂等，并发冷启动时第二遍重放
 * 即可收敛。
 */
async function applyMigrations(env: Env, db: DbHandle): Promise<void> {
  const sql = db.sql;
  const done = await kvFor(env, 'flag').get(MARKER_KEY);
  const last = MIGRATIONS[MIGRATIONS.length - 1]![0];
  const marker = `${last}#${PATCH_VERSION}`;
  if (done === marker) return;

  // 只有真正执行成功的迁移才进账本
  const applied: string[] = [];
  for (const [name, sqlText] of MIGRATIONS) {
    const queries = splitStatements(sqlText).map((statement) => sql(statement));
    try {
      await withRetry(() => sql.transaction(queries));
      applied.push(name);
    } catch (err) {
      if (!isBenignError(err)) {
        throw new Error(`migration ${name} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
      // 「目标已存在」= 之前执行过（或并发冷启动抢先），同样算已应用
      applied.push(name);
    }
  }
  // 账本留痕放在全部迁移之后：0023 才建表，且一次语句批量写入，
  // 不给冷启动增加 22 次数据库往返（Workers 免费档 50 subrequest 上限）。
  // 只写 applied —— 失败会直接抛错，走不到这里。
  try {
    const names = JSON.stringify(applied);
    await sql`INSERT INTO schema_migrations (name)
              SELECT value FROM jsonb_array_elements_text(${names}::jsonb)
              ON CONFLICT DO NOTHING`;
  } catch (err) {
    throw new Error(`migration ledger failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  // 数据补丁：迁移之后、写标记之前。任一条失败就整体抛错，下一轮自举重跑
  // （每条补丁自己幂等，重跑无害）。
  for (const [name, run] of PATCHES) {
    try {
      await run(db);
    } catch (err) {
      throw new Error(`patch ${name} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // 不设 TTL：做过的 schema 就算做过了
  await kvFor(env, 'flag').put(MARKER_KEY, marker);
}

/**
 * 数据补丁表。每条自己保证幂等；跑在迁移之后、写 marker 之前。
 */
const PATCHES: ReadonlyArray<readonly [name: string, run: (db: DbHandle) => Promise<void>]> = [
  ['0022_model3d_viewer', patchModel3DViewer],
  ['0026_strip_auto_admin_scopes', patchStripAutoAdminScopes],
];

/**
 * 存量自动注册客户端去掉 Admin.Read/Admin.Write（S28 回到数据侧）。
 * 新注册的已不再带这两个 scope；之前建的自动注册行（任意 UUID 猜中表里的）
 * 还留着管理员 scope —— 一次性剥掉，不动管理员手动建/改过的客户端。
 */
async function patchStripAutoAdminScopes(db: DbHandle): Promise<void> {
  const sql = db.sql;
  const rows = (await sql`
    SELECT id, scopes FROM oauth_clients
    WHERE deleted_at IS NULL AND props->>'auto_provisioned' = 'true'
  `) as Array<{ id: number; scopes: unknown }>;
  for (const row of rows) {
    const scopes = Array.isArray(row.scopes) ? row.scopes.map(String) : [];
    const next = scopes.filter((s) => s !== 'Admin.Read' && s !== 'Admin.Write');
    if (next.length === scopes.length) continue;
    await sql`
      UPDATE oauth_clients SET scopes = ${JSON.stringify(next)}::jsonb, updated_at = now()
      WHERE id = ${Number(row.id)}
    `;
  }
  // 存量 grant 行同样要剥（R1）：grant.scopes 是用户当初同意的快照，刷新
  // 时它才决定新 token 的权限。客户端行剥了、grant 行没剥的话，管理员账号
  // 刷新一次仍会拿到带 Admin.* 的 token。只动自动注册客户端名下的 grant，
  // 手动创建的客户端不受影响；activeRefreshGrant 另有交集收窄兜底。
  const stripped = (await sql`
    UPDATE oauth_grants g
       SET scopes = (
             SELECT coalesce(jsonb_agg(s), '[]'::jsonb)
               FROM jsonb_array_elements_text(g.scopes) s
              WHERE s NOT IN ('Admin.Read', 'Admin.Write')
           ),
           updated_at = now()
      FROM oauth_clients c
     WHERE g.client_id = c.id
       AND c.deleted_at IS NULL
       AND c.props->>'auto_provisioned' = 'true'
       AND g.deleted_at IS NULL
       AND g.scopes ?| array['Admin.Read', 'Admin.Write']
    RETURNING g.id
  `) as Array<{ id: number }>;
  if (stripped.length > 0) console.log(`[provision] stripped admin scopes from ${stripped.length} oauth_grants`);
}

/**
 * 3D 模型查看器 + 默认图标（对齐上游 e2204ea2 / migration
 * `apply_default_model3d_viewer`）。
 *
 * 存量库的 `file_viewers` 是建站时播种的旧默认集（没有 model3d），
 * `explorer_icons` 可能还是空的。两者都在这里补一格，规则与上游一致：
 *   - 图标：已有 model3d 图标、或已有某个条目的 exts 命中了 3D 后缀 → 不动；
 *   - 查看器：任何一组里已有 id=model3d → 不动；默认加到第一组末尾。
 * 管理员的自定义配置只会被「追加」，不会被覆盖。
 */
async function patchModel3DViewer(db: DbHandle): Promise<void> {
  const sql = db.sql;
  const MODEL3D_EXTS = ['glb', 'gltf', 'fbx', 'obj', 'stl', 'ply'];

  const rows = (await sql`
    SELECT name, value FROM settings
    WHERE name IN ('explorer_icons', 'file_viewers') AND deleted_at IS NULL
  `) as { name: string; value: string | null }[];
  const byName = new Map(rows.map((r) => [r.name, r.value ?? '']));

  const parseArray = (raw: string): unknown[] | null => {
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : null;
    } catch {
      // 坏 JSON 原样留着，不因为一格脏数据让整次自举失败
      return null;
    }
  };

  const writeSetting = async (name: string, value: string): Promise<void> => {
    await sql`
      UPDATE settings SET value = ${value}, updated_at = now()
      WHERE name = ${name} AND deleted_at IS NULL
    `;
  };

  // 1. 默认图标
  const iconsRaw = byName.get('explorer_icons');
  if (iconsRaw !== undefined) {
    const icons = parseArray(iconsRaw);
    if (icons) {
      const hasModel3D = icons.some((item) => {
        if (item === null || typeof item !== 'object') return false;
        const entry = item as { icon?: unknown; exts?: unknown };
        if (entry.icon === 'model3d') return true;
        const exts = Array.isArray(entry.exts) ? entry.exts : [];
        return exts.some((ext) => MODEL3D_EXTS.includes(String(ext).toLowerCase()));
      });
      if (!hasModel3D) {
        icons.push({ exts: MODEL3D_EXTS, color: '#7e57c2', icon: 'model3d' });
        await writeSetting('explorer_icons', JSON.stringify(icons));
      }
    }
  }

  // 2. 内置查看器
  const viewersRaw = byName.get('file_viewers');
  if (viewersRaw !== undefined) {
    const groups = parseArray(viewersRaw);
    if (groups) {
      const hasModel3D = groups.some((group) => {
        if (group === null || typeof group !== 'object') return false;
        const viewers = (group as { viewers?: unknown }).viewers;
        if (!Array.isArray(viewers)) return false;
        return viewers.some(
          (viewer) =>
            viewer !== null &&
            typeof viewer === 'object' &&
            (viewer as { id?: unknown }).id === 'model3d',
        );
      });
      if (!hasModel3D) {
        const viewer = {
          id: 'model3d',
          type: 'builtin',
          display_name: 'fileManager.model3dViewer',
          exts: MODEL3D_EXTS,
          max_size: 104857600,
        };
        if (groups.length === 0) {
          groups.push({ viewers: [viewer] });
        } else {
          const first = groups[0];
          const target =
            first !== null && typeof first === 'object'
              ? (first as { viewers?: unknown })
              : (groups[0] = {} as Record<string, unknown>);
          const viewers = Array.isArray(target.viewers) ? target.viewers : [];
          viewers.push(viewer);
          target.viewers = viewers;
        }
        await writeSetting('file_viewers', JSON.stringify(groups));
      }
    }
  }
}

/**
 * 播种系统数据。字段值逐条对齐 scripts/seed.mjs，而 seed.mjs 对齐的是
 * 上游 `application/migrator` 的 migrateAdminGroup / migrateUserGroup /
 * migrateAnonymousGroup。全部 ON CONFLICT DO NOTHING，重复执行无害。
 */async function seedSystemData(env: Env, db: DbHandle): Promise<void> {
  const sql = db.sql;

  // 权限位号来自 inventory/types/types.go 的 GroupPermission（LSB-first）
  const PERM = {
    IsAdmin: 0,
    IsAnonymous: 1,
    Share: 2,
    WebDAV: 3,
    ArchiveDownload: 4,
    ArchiveTask: 5,
    WebDAVProxy: 6,
    ShareDownload: 7,
    RemoteDownload: 9,
    RedirectedSource: 11,
    AdvanceDelete: 12,
    IgnoreFileOwnership: 16,
    UniqueRedirectDirectLink: 17,
  } as const;

  const GB = 1024 ** 3;
  const TB = 1024 ** 4;

  const groups = [
    {
      id: 1,
      name: 'Admin',
      maxStorage: 1 * TB,
      permissions: [
        PERM.IsAdmin,
        PERM.Share,
        PERM.WebDAV,
        PERM.WebDAVProxy,
        PERM.ArchiveDownload,
        PERM.ArchiveTask,
        PERM.ShareDownload,
        PERM.RemoteDownload,
        PERM.RedirectedSource,
        PERM.AdvanceDelete,
        PERM.IgnoreFileOwnership,
      ],
      settings: {
        source_batch: 1000,
        aria2_batch: 50,
        max_walked_files: 100000,
        trash_retention: 7 * 24 * 3600,
        redirected_source: true,
      },
    },
    {
      id: 2,
      name: 'User',
      maxStorage: 1 * GB,
      permissions: [PERM.Share, PERM.ShareDownload, PERM.RedirectedSource],
      settings: {
        source_batch: 10,
        aria2_batch: 1,
        max_walked_files: 100000,
        trash_retention: 7 * 24 * 3600,
        redirected_source: true,
      },
    },
    {
      id: 3,
      name: 'Anonymous',
      maxStorage: null,
      permissions: [PERM.IsAnonymous, PERM.ShareDownload],
      settings: {
        max_walked_files: 100000,
        redirected_source: true,
      },
    },
  ];

  // 三个系统组 + 序列校正合并成一个事务（= 1 个 HTTP 请求）
  await withRetry(() =>
    sql.transaction([
      ...groups.map((group) => {
        const maxBit = group.permissions.length ? Math.max(...group.permissions) : -1;
        const bytes = new Uint8Array(Math.max(1, (maxBit >> 3) + 1));
        for (const bit of group.permissions) {
          bytes[bit >> 3] |= 1 << (bit & 7);
        }
        let hex = '';
        for (const b of bytes) hex += b.toString(16).padStart(2, '0');

        // ⚠️ 只能 DO NOTHING，不能 DO UPDATE。
        //
        // 这三个组（尤其 User 组）的容量、权限位、回收站保留天数都是管理员在
        // 后台改过的**用户数据**。原实现用 DO UPDATE 无条件覆盖，于是每次
        // BOOTSTRAP_FLAG 变更（每次发版）都把 User 组容量打回 1GB、把自定义
        // 权限与 settings 全部重置 —— 用户明明上传了几十 G，部署一次就变成
        // 「空间已满、什么都传不上去」。
        //
        // 缺新权限位时由管理员在后台勾选，或用一次性迁移补，不再靠每次自举覆盖。
        return sql`
          INSERT INTO groups (id, name, max_storage, speed_limit, permissions, settings, storage_policy_id)
          VALUES (${group.id}, ${group.name}, ${group.maxStorage}, NULL, ${`\\x${hex}`}::bytea,
                  ${JSON.stringify(group.settings)}::jsonb, NULL)
          ON CONFLICT (id) DO NOTHING
        `;
      }),
      // 让自增序列跟在手工指定的 id 之后，避免后续插入主键冲突
      sql`SELECT setval(pg_get_serial_sequence('groups', 'id'), (SELECT MAX(id) FROM groups))`,
    ]),
  );

  // 不再播种默认存储策略，也不给系统组硬绑策略。存量库由迁移 0021 清理，
  // 新库由管理员在后台建策略后自行分配到用户组。

  // 数据修复：早期版本把默认策略 type 播种成了自造值 'r2'，而上游前端
  // PolicyType 枚举没有它，StoragePolicyCard 里 PolicyPropsMap['r2'].img
  // 直接抛 undefined 导致存储策略页崩。R2 兼容 S3 API，统一归一到 's3'。
  // 幂等：无 'r2' 行时为空更新。
  await sql`UPDATE storage_policies SET type = 's3', updated_at = now() WHERE type = 'r2'`;

  // 数据修复：R2 绑定策略（type=s3 且无 AK/SK，由 R2Driver 中转）必须在
  // settings 里带 relay=true，前端上传器才会走 Local 中转流程；缺了它前端
  // 按 S3 直传读 `session.upload_urls[0]` 崩（Cannot read properties of
  // undefined (reading '0')）。给历史行补上该标志。幂等：已为 true 的行不命中。
  await sql`
    UPDATE storage_policies
    SET settings = COALESCE(settings, '{}'::jsonb) || '{"relay": true}'::jsonb,
        updated_at = now()
    WHERE type = 's3'
      AND (access_key IS NULL OR access_key = '')
      AND COALESCE(settings->>'relay', 'false') <> 'true'
  `;

  // 自建 Pro 功能：组 ↔ 存储策略多对多。上游闭源部分才有（前端文案
  // group.availablePolicyDesPro「可多选，用户可在选定范围内自由切换存储
  // 策略」），开源版组只绑单策略。建表 + 把旧的单一绑定迁入关联表。
  // 两条语句都幂等：表 IF NOT EXISTS；INSERT ... ON CONFLICT DO NOTHING
  // 在迁移完成后重放时恒为空插入。
  await sql`
    CREATE TABLE IF NOT EXISTS group_storage_policies (
      group_id INTEGER NOT NULL,
      policy_id INTEGER NOT NULL,
      PRIMARY KEY (group_id, policy_id)
    )
  `;
  await sql`
    INSERT INTO group_storage_policies (group_id, policy_id)
    SELECT id, storage_policy_id FROM groups
    WHERE storage_policy_id IS NOT NULL
    ON CONFLICT (group_id, policy_id) DO NOTHING
  `;

  // 默认 OAuth 客户端。官方版里「Cloudreve Web / Cloudreve Desktop」两个内置
  // 应用由闭源部分播种（开源仓库的 migrator 无此步骤，已核对），边缘版按
  // 前端可用 scope 自建。guid 固定 + ON CONFLICT DO NOTHING 保证幂等；
  // secret 只在首次插入时随机生成，重复播种不会覆盖。
  //
  // props.auto_provisioned 是必须的：这两个客户端的回调地址写死在闭源端
  // （桌面端是 `/callback/desktop`，也可能是 `cloudreve://` 自定义 scheme），
  // 没法预先登记。授权时的分支是「白名单非空 → 精确匹配；否则
  // auto_provisioned → 只校验 scheme 安全；两者都不是 → 直接拒」。
  // 早先这里 props 是空对象，官方桌面端点「登录」就撞上
  // `This client has no registered redirect URI`，表现为「授权页打不开」。
  const defaultClients = [
    {
      guid: 'c54e1b95-4f30-4b57-9e2a-3d9ff1b11c0e',
      name: 'Cloudreve Web',
      scopes: ['openid', 'email', 'profile', 'offline_access'],
    },
    {
      guid: '8a3f9d6c-2b14-4a7e-b6c5-1e0d7f4a92b3',
      name: 'Cloudreve Desktop',
      scopes: [
        'openid',
        'email',
        'profile',
        'offline_access',
        'UserInfo.Read',
        'Files.Read',
        'Files.Write',
        'Shares.Read',
        'DavAccount.Read',
      ],
    },
  ];
  for (const cl of defaultClients) {
    await sql`
      INSERT INTO oauth_clients (guid, secret, name, homepage_url, redirect_uris, scopes, props, is_enabled)
      VALUES (${cl.guid}, ${randomString(48)}, ${cl.name}, 'https://cloudreve.org',
              '[]'::jsonb, ${JSON.stringify(cl.scopes)}::jsonb,
              '{"auto_provisioned": true}'::jsonb, true)
      ON CONFLICT (guid) DO NOTHING
    `;
  }

  // 存量修复（幂等）：上面那句 ON CONFLICT DO NOTHING 不会更新已有的行，
  // 老库里这两个客户端还是 `props = {}`，授权照样被拒。这里只补「没登记过
  // 回调、也没打过标记」的行 —— 管理员自己登记过白名单的不动。
  await sql`
    UPDATE oauth_clients
       SET props = props || '{"auto_provisioned": true}'::jsonb
     WHERE guid IN ('c54e1b95-4f30-4b57-9e2a-3d9ff1b11c0e',
                    '8a3f9d6c-2b14-4a7e-b6c5-1e0d7f4a92b3')
       AND props->>'auto_provisioned' IS NULL
       AND (redirect_uris IS NULL OR jsonb_array_length(redirect_uris) = 0)
  `;

  // 数据修复：存量的 http:// 头像一律升级成 https://。
  //
  // QQ 互联的 `figureurl_qq_1` 等字段返回的是 http 地址，早先登录流程原样写进了
  // users.avatar。https 站点上这类图片会被浏览器按混合内容拦掉 —— 表现为
  // 「明明有头像，界面却永远是默认图」。qlogo.cn 同时支持 https，直接换协议即可。
  // 幂等：升级后不再命中 http:// 前缀。
  await sql`
    UPDATE users
    SET avatar = 'https://' || substr(avatar, 8), updated_at = now()
    WHERE avatar LIKE 'http://%'
  `;

  // 数据修复：早期 PATCH /admin/settings 没解包 `settings` 键，前端「确认站点
  // URL」弹窗提交的 `{settings: {siteURL: ...}}` 被当成名为 "settings" 的单条
  // 设置存进了库。把这条脏行 JSON 里的键值还原成正经设置，再删掉脏行。
  // 幂等：脏行删除后此查询恒空，不再有副作用。
  const dirty = (await sql`
    SELECT value FROM settings WHERE name = 'settings' AND deleted_at IS NULL LIMIT 1
  `) as Array<{ value: string | null }>;
  if (dirty[0]?.value) {
    try {
      const parsed = JSON.parse(dirty[0].value) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed)) {
          if (typeof v !== 'string') continue;
          await sql`
            INSERT INTO settings (name, value) VALUES (${k}, ${v})
            ON CONFLICT (name) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
          `;
        }
      }
      await sql`DELETE FROM settings WHERE name = 'settings'`;
    } catch {
      // JSON 解析失败说明不是那次 bug 写入的行，保持不动
    }
  }
}

/** 冷启动入口：建表 + 播种。可安全重复调用（幂等 + KV 标记短路）。 */
export async function provision(env: Env, db: DbHandle = resolveDb(env)): Promise<void> {
  if (ran) return;
  ran = true;
  try {
    await applyMigrations(env, db);
    await seedSystemData(env, db);
  } catch (err) {
    // 失败要复位模块缓存，让下一个请求重试（KV 标记只在成功后写入）
    ran = false;
    throw err;
  }
}
