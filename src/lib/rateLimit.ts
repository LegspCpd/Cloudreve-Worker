/**
 * 限速（登录、2FA、注册、找回密码、分享密码）。
 *
 * 一开始用 Workers KV 计数，**上线实测发现根本不生效**：KV 的读是最终一致的
 * （读可能命中最多 60 秒的旧值），「读-加一-写回」在连续请求里永远读到初始值，
 * 12 次登录尝试一次都没触发限制。一个静默失效的限速比没有更糟 —— 它给人一种
 * 已经被保护的错觉。
 *
 * 所以改成本地数据库里的原子计数：一条
 *   `INSERT ... ON CONFLICT DO UPDATE SET n = CASE WHEN window_start = $2 ...`
 * 由 Postgres 行锁串行化，跨 colo、跨 isolate 都是同一份计数，一次往返。
 * 代价是每次尝试多一次 ~250ms 的跨区往返（登录本来就要 2~3 次，可接受；
 * 分享密码只在**失败**时才计数，正常访客零成本）。
 *
 * 表结构见 `migrations/0014_rate_limits.sql`，窗口外的旧行由每日 cron 顺带清理。
 */
import type { Env } from '../env';
import { getSql } from '../db';
import { describeError } from './errors';
import { clientIpFromHeaders, normalizeRateLimitId } from './clientIp';

export interface RateLimitOptions {
  /** 限速维度名，例如 `login:email`、`share:pwd` */
  bucket: string;
  /** 具体对象：IP、邮箱、分享 id…… */
  id: string;
  /** 窗口内允许的次数 */
  limit: number;
  /** 窗口长度（秒） */
  windowSec: number;
  /**
   * 这个 `id` 是不是可信平台上报的客户端 IP。
   *
   * 只有真从 `CF-Connecting-IP` 拿到（非 CF 平台的入口层会把这个头剥掉）才置真；
   * 置真才按客户端分桶，否则退回站点级共享桶 —— 因为不可信的 IP 会让攻击者
   * 每次换一个值就重置计数，等于没有限速。
   */
  ipTrusted?: boolean;
}

export interface RateLimitResult {
  ok: boolean;
  /** 还要等多久（秒），ok=true 时为 0 */
  retryAfter: number;
  /** 本窗口内已计次数 */
  count: number;
}

/** 计数后端。默认走数据库；测试可以用内存实现。 */
export interface RateLimitStore {
  /** 记一次并返回本窗口内的累计次数。 */
  bump(key: string, windowStart: number): Promise<number>;
  /** 清掉某个键（登录成功后用）。 */
  reset(key: string): Promise<void>;
}

/** 窗口起点（Unix 秒，按 windowSec 对齐）。 */
export function windowStartOf(windowSec: number): number {
  const now = Math.floor(Date.now() / 1000);
  return now - (now % windowSec);
}

/** 键：bucket + id + 窗口长度。id 里可能有冒号/邮箱，直接拼但带上长度更稳。 */
export function rateKeyOf(opts: RateLimitOptions): string {
  // 按 IP 的桶：**只有可信 IP 才分桶**。
  //
  // 历史原因：线上实测 EdgeOne / ESA 不注入 CF-Connecting-IP，出口 IP 还会在
  // 多个 /24 与 IPv6 /32 间轮换，客户端也能伪造 XFF，所以早先把所有 IP 桶收敛
  // 成一个站点级 `shared` 键。那解决了伪造问题，却制造了新的：一个攻击者打满
  // 共享桶，站点上所有人这段时间都登录不了。
  //
  // 现在按来路区分：`ipTrusted`（入口层确认是 CF 上报的真实 IP）→ 按客户端
  // 分桶；其余仍走共享桶。目标维度的桶（loginByEmail、sharePassword 按分享 id）
  // 始终独立，是防爆破的主防线。
  const isIpBucket = opts.bucket.endsWith(':ip');
  // 可信 IP → 按客户端分桶（先按 /24 或 /32 归一，避免同一出口的正常用户互伤）；
  // 不可信 → 共享桶。绝不能拿不可信的 IP 直接当 key。
  const id = !isIpBucket ? normalizeRateLimitId(opts.id) : opts.ipTrusted ? normalizeRateLimitId(opts.id) : 'shared';
  return `${opts.bucket}|${opts.windowSec}|${id}`;
}

function sqlStore(env: Env): RateLimitStore {
  return {
    async bump(key, windowStart) {
      const sql = getSql(env);
      const rows = (await sql(
        `INSERT INTO rate_limits (key, window_start, hits)
         VALUES ($1, $2, 1)
         ON CONFLICT (key) DO UPDATE SET
           hits = CASE WHEN rate_limits.window_start = EXCLUDED.window_start
                       THEN rate_limits.hits + 1 ELSE 1 END,
           window_start = EXCLUDED.window_start
         RETURNING hits`,
        [key, windowStart],
      )) as Array<{ hits: number | string }>;
      return Number(rows[0]?.hits ?? 1);
    },
    async reset(key) {
      const sql = getSql(env);
      await sql('DELETE FROM rate_limits WHERE key = $1', [key]);
    },
  };
}

/**
 * 记一次访问。
 *
 * `ok=false` 表示已超限 —— **本次也计入**，否则超限期间免费，窗口一过又能
 * 满速打一轮。
 */
export async function hitRateLimit(
  env: Env,
  opts: RateLimitOptions,
  store: RateLimitStore = sqlStore(env),
): Promise<RateLimitResult> {
  const windowStart = windowStartOf(opts.windowSec);
  try {
    const count = await store.bump(rateKeyOf(opts), windowStart);
    if (count > opts.limit) {
      const now = Math.floor(Date.now() / 1000);
      return { ok: false, retryAfter: Math.max(1, opts.windowSec - (now - windowStart)), count };
    }
    return { ok: true, retryAfter: 0, count };
  } catch (e) {
    // 计数不可用时的策略：**保守拒绝**，但留一个 isolate 内的兜底计数，
    // 免得一次数据库抖动把所有人锁死。
    //
    // 原实现是无条件放行 —— 那等于「打挂计数表就能无限次猜密码」，把限速
    // 变成了可关闭的开关。而这里的调用方（登录、2FA、找回密码、分享密码）
    // 本来就要连数据库查用户，数据库真挂了这些操作也做不成，所以拒绝不会
    // 误伤正常请求。
    console.warn('[rate-limit] bump failed, failing closed (isolate fallback)', describeError(e));
    const fallback = bumpLocalFallback(rateKeyOf(opts), opts.windowSec);
    if (fallback > opts.limit) {
      return { ok: false, retryAfter: opts.windowSec, count: fallback };
    }
    return { ok: true, retryAfter: 0, count: fallback };
  }
}

/**
 * 数据库计数不可用时的 isolate 内兜底计数。
 *
 * 只在单 isolate 内有效（各 isolate 各算各的），所以阈值放得比较松：它的作用
 * 不是精确限速，而是「数据库挂了也不能让人无限次重试」。TTL 到窗口结束即清。
 */
const localFallback = new Map<string, { windowStart: number; hits: number }>();

function bumpLocalFallback(key: string, windowSec: number): number {
  const windowStart = windowStartOf(windowSec);
  const cur = localFallback.get(key);
  if (!cur || cur.windowStart !== windowStart) {
    localFallback.set(key, { windowStart, hits: 1 });
    // 顺手清过期项，避免长时间运行攒满内存
    if (localFallback.size > 2048) {
      for (const [k, v] of localFallback) {
        if (v.windowStart !== windowStart) localFallback.delete(k);
      }
    }
    return 1;
  }
  cur.hits += 1;
  return cur.hits;
}

/** 成功之后清掉计数（例如登录成功就别再拦这个人了）。 */
export async function clearRateLimit(
  env: Env,
  opts: RateLimitOptions,
  store: RateLimitStore = sqlStore(env),
): Promise<void> {
  try {
    await store.reset(rateKeyOf(opts));
  } catch (e) {
    /* 尽力而为 */
    console.warn('[rate-limit] reset failed', describeError(e));
  }
}

/**
 * 这个请求的客户端 IP 是否可信到可以拿来分桶。
 *
 * 判据只有一条：`CF-Connecting-IP` 存在。CF 会把它覆盖成真实值；非 CF 平台的
 * 入口层（api/makers.ts、api/esa.ts）会主动剥掉这个头，所以在这些平台上这里
 * 恒为 false，自然退回共享桶。
 */
export function clientIpTrusted(
  c: { req: { header: (name: string) => string | undefined } },
  env?: { TRUSTED_IP_HEADER?: string },
): boolean {
  if (c.req.header('CF-Connecting-IP')) return true;
  // 自建反代注入的头：配了才算可信（调用方把 env 传进来）。
  const name = (env?.TRUSTED_IP_HEADER ?? '').trim();
  return !!name && !!c.req.header(name);
}

/** 取客户端 IP。Workers 上 `CF-Connecting-IP` 一定有；本地/测试回落到 XFF。 */
export function clientIp(
  c: { req: { header: (name: string) => string | undefined } },
  env?: { TRUSTED_IP_HEADER?: string },
): string {
  return clientIpFromHeaders((name) => c.req.header(name), env?.TRUSTED_IP_HEADER);
}

/** 常用策略集中放这里，避免各处凭感觉写数字。 */
export const RATE_LIMITS = {
  /** 同一邮箱登录：10 次 / 分钟（正常用户不会打这么快） */
  loginByEmail: { bucket: 'login:email', limit: 10, windowSec: 60 },
  /**
   * 同一网段登录：100 次 / 分钟（桶按 /24 或 /32 归一）。
   * 早期注释写 200 —— 实际值一直是 100，以这里为准。
   */
  loginByIp: { bucket: 'login:ip', limit: 100, windowSec: 60 },
  /** 同一 2FA 会话：6 次 / 分钟（6 位 TOTP 打满要 100 万年） */
  twoFactor: { bucket: 'login:2fa', limit: 6, windowSec: 60 },
  /**
   * 同一 IP 注册：20 次 / 分钟。设计初值 5，因 IP 桶在不可信来路下退化成
   * 全站共享桶、可信来路也按 /24 归一（NAT 出口一整栋楼共用），5 会把正常
   * 用户挤死，放大到 20；防滥用主力是邮箱维度的校验与验证码。
   */
  registerByIp: { bucket: 'register:ip', limit: 20, windowSec: 60 },
  /**
   * 同一邮箱发找回密码邮件：3 次 / 5 分钟（设计初值，邮件轰炸的**主防线**）。
   * 邮箱维度没有共享出口误伤问题，可以直接用紧值；IP 桶只是第二道粗闸。
   */
  resetByEmail: { bucket: 'reset:email', limit: 3, windowSec: 300 },
  /**
   * 同一 IP 发找回密码邮件：20 次 / 5 分钟（设计初值 3/5min —— 纯 IP 桶
   * 在共享出口（校园网/公司 NAT）下会误伤，且 IP 桶在不可信来路下退化成
   * 共享桶、单人可打满，故放宽；真正的邮件轰炸防护靠上面的邮箱维度桶）。
   */
  resetByIp: { bucket: 'reset:ip', limit: 20, windowSec: 300 },
  /** 同一分享 + IP 猜密码：10 次 / 分钟 */
  sharePassword: { bucket: 'share:pwd', limit: 10, windowSec: 60 },
  /**
   * 同一用户兑换礼品卡：10 次 / 分钟。兑换码是 16 位随机（36^16 量级），
   * 单靠码空间穷举不现实，但没有任何限速时打字机式连续提交仍是免费的
   * 碰撞探测 + 无谓的 DB 写放大；10/分钟对真实用户（一次兑一两张）足够。
   */
  redeemByUser: { bucket: 'redeem:user', limit: 10, windowSec: 60 },
  /**
   * 同一 IP 的 WebDAV 认证**失败**：100 次 / 分钟（早期注释写 30）。
   * 客户端拿到 401 会连续重试几轮（Windows 资源管理器尤其如此），30 会把
   * 正常挂载弹死；100 已足够把在线爆破压到无意义（弱口令字典 100/分钟
   * 要打满 2^40 量级的真实密钥空间遥遥无期）。
   */
  davAuthByIp: { bucket: 'dav:auth:ip', limit: 100, windowSec: 60 },
  /**
   * 同一 IP 的第三方登录回调：60 次 / 分钟（早期注释写 20）。
   *
   * 每次回调都会拿 code 去 IdP 换 token、再拉一次 userinfo，打满会烧掉
   * 应用配额（QQ 互联、各类 OIDC 提供方都有日调用上限）。多浏览器标签 /
   * 重试叠加下 20 偏紧，放宽到 60。
   */
  socialCallbackByIp: { bucket: 'social:cb:ip', limit: 60, windowSec: 60 },
  /**
   * 匿名登录方式探测（GET /session/prepare?email=）：30 次 / 分钟。
   *
   * 这个端点按上游语义会对不存在的邮箱回 404、对存在的回 `{webauthn_enabled,
   * password_enabled}`，等于一个「某邮箱是否注册过」的探测器；每次还要一次
   * DB 往返。其它匿名入口（register / reset / oauth app / dav auth）都有限速，
   * 只有它漏了。30/分钟对正常登录（一次）绰绰有余。
   */
  prepareByIp: { bucket: 'session:prepare:ip', limit: 30, windowSec: 60 },
  /**
   * 匿名 OAuth 应用信息查询（GET /session/oauth/app/:app_id）：120 次 / 分钟。
   * 该端点对未知的 UUID 形态 client_id 会自动插入 oauth_clients 行（S28），
   * 无限速时是无认证可放大的写库入口。
   */
  oauthAppByIp: { bucket: 'oauth:app:ip', limit: 120, windowSec: 60 },
  /**
   * 内置 SVG 验证码（GET /site/captcha）：30 次 / 分钟。
   *
   * 这个端点完全匿名，且**每次调用写一条 KV**（`captcha:<ticket>` → 答案，
   * TTL 30 分钟，与上游 `CaptchaTTL` 一致）。不限速时是一个「每请求一次 KV
   * 写 + 30 分钟存储」的放大器：刷满 KV 日写配额后，同一个 KV 命名空间里的
   * 2FA 会话、找回密码令牌、上传会话都会写失败 —— 登录直接不可用。
   * 30/分钟对正常人（点一次刷新一次）绰绰有余。
   */
  captchaByIp: { bucket: 'site:captcha:ip', limit: 30, windowSec: 60 },
} as const;
