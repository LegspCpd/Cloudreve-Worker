/**
 * 分享服务。对应 Cloudreve v4 的 `service/share/manage.go` 与 `visit.go`。
 *
 * 关键契约（回源码核对过）：
 *   - 创建分享的响应 `data` 是**字符串**（分享 URL），不是对象；
 *   - `is_private=true` 且未给密码时，服务端随机生成 8 位小写密码；
 *   - `expire <= 0` 表示永久；
 *   - **没有独立的解锁端点**，密码通过 `GET /share/info/:id?password=` 传入；
 *   - 短链 `GET /s/:id[/:password]` 302 到前端 `/home?path=cloudreve://<id>[:<pwd>]@share`。
 *
 * 付费分享（原版 Pro 的 `CodePurchaseRequired`）在边缘版完全没有实现。
 */
import { AppContext } from './context';
import { logAudit } from './audit';
import { FileSystemService, MetadataRestoreUri } from './fs';
import { FileSystemType, URI } from './uri';
import {
  isShareExpired,
  isShareInvalid,
  normalizeShareAcl,
  sanitizeShareNote,
  shareAclAllows,
  type ShareAcl,
} from './share-rules';
import { hitRateLimit, RATE_LIMITS } from '../lib/rateLimit';
import type { FileRow, GroupRow, ShareProps, ShareRow, UserRow } from '../db/types';
import { FileType, GroupPermission } from '../lib/boolset';
import {
  AppError,
  CodeAnonymouseAccessDenied,
  CodeIncorrectPassword,
  CodeRateLimited,
  CodeFeatureNotEnabled,
  CodeInsufficientCredit,
  CodeNoPermissionErr,
  CodeNotFound,
  CodePurchaseRequired,
  CodeSaveOwnShare,
  CodeGroupNotAllowed,
  Err,
} from '../lib/errors';
import { randomString, timingSafeEqual } from '../lib/crypto';
import { bumpShareEpoch, getShareEpoch } from '../lib/edgeCacheAuth';
import { ShareReportRepo, type ShareReportStatus } from '../db/shareReport';

export interface ShareCreateParams {
  uri: string;
  is_private?: boolean;
  password?: string;
  downloads?: number;
  expire?: number;
  share_view?: boolean;
  show_readme?: boolean;
  /** 属主私人备注（仅属主可见，最长 100 字）。 */
  note?: string;
  /** 付费分享价格（积分）。省略或 <=0 表示免费分享。 */
  score?: number;
  /** 禁止下载：分享页不给下载入口，下载接口拒绝。 */
  disable_download?: boolean;
  /** 允许访客写入：上传 / 新建目录 / 删除 / 重命名（限分享子树内）。 */
  writable?: boolean;
  /**
   * 访问白名单：`{ users?: number[], groups?: number[] }`。
   * 不填或两个数组都空 = 谁拿到链接都能看（默认行为）；填了就只认名单里的人。
   */
  acl?: unknown;
}

export interface ShareResponse {
  id: string;
  name?: string;
  remain_downloads?: number;
  visited: number;
  downloaded?: number;
  expires?: string;
  unlocked: boolean;
  password_protected?: boolean;
  source_type?: number;
  owner: {
    id: string;
    email?: string;
    nickname: string;
    created_at: string;
    anonymous?: boolean;
  };
  created_at?: string;
  expired: boolean;
  url: string;
  show_readme?: boolean;
  size: number;
  is_private?: boolean;
  password?: string;
  share_view?: boolean;
  /** 属主私人备注（仅属主可见） */
  note?: string;
  /** 禁止下载（仅属主可见） */
  disable_download?: boolean;
  /** 允许访客写入（仅属主可见） */
  writable?: boolean;
  /** 访问白名单（仅属主可见，没配就不下发）。下发的是 hashid，回传时服务端解码。 */
  acl?: { users?: string[]; groups?: string[] };
  source_uri?: string;
  /** 付费分享价格（积分）。0 表示免费。 */
  score?: number;
  /** 当前登录用户是否已购买该分享（仅登录时返回）。 */
  purchased?: boolean;
}

export interface ShareInfoOptions {
  password?: string;
  countViews?: boolean;
  ownerExtended?: boolean;
}

export class ShareService {
  constructor(
    private readonly ctx: AppContext,
    private readonly fs: FileSystemService,
  ) {}

  /** 分享 URL：`/s/<shareHashid>[/<password>]`。 */
  private shareUrl(shareId: number, password?: string | null): string {
    const base = this.ctx.settings.siteUrl.replace(/\/+$/, '');
    const hash = this.ctx.codec.encodeShareID(shareId);
    return password ? `${base}/s/${hash}/${encodeURIComponent(password)}` : `${base}/s/${hash}`;
  }

  // -------------------------------------------------------------------------
  // 创建 / 编辑
  // -------------------------------------------------------------------------

  /** 创建分享，返回分享 URL（与原版一致，data 是字符串）。 */
  async create(params: ShareCreateParams): Promise<string> {
    const user = this.ctx.requireUser();
    this.ctx.requireGroupPermission(GroupPermission.Share, 'Group permission denied');

    if (!params.uri) throw Err.param('uri is required');
    const uri = URI.parse(params.uri);
    // 对齐原版 `manager.CreateOrUpdateShare`（`manager/operation.go:288-296`）：
    // 取不到源文件（含根目录，原版带 `WithNotRoot()`）或缺少 Share 能力位，
    // 一律报 `CodeNotFound` + "src file not found"；属主不符报 403 "permission denied"。
    const file = await this.fs.resolve(uri);
    if (!file || this.fs.isRootFolder(file)) {
      throw new AppError(CodeNotFound, 'src file not found');
    }
    if (file.owner_id !== user.id) {
      throw new AppError(CodeNoPermissionErr, 'permission denied');
    }
    // 符号目录（「保存到我的网盘」生成的快捷方式）不能分享，见 operation.go:298-300
    if (file.is_symbolic) {
      throw new AppError(CodeNoPermissionErr, 'cannot share symbolic file');
    }

    let password = params.password?.trim() || null;
    if (password && !/^[a-zA-Z0-9]{1,32}$/.test(password)) {
      throw Err.param('Password must be alphanumeric and at most 32 characters');
    }
    // 私密分享未给密码时随机生成（原版行为）
    if (params.is_private && !password) {
      password = randomString(8).toLowerCase();
    }

    const expire = Number(params.expire ?? 0);
    const expires = expire > 0 ? new Date(Date.now() + expire * 1000) : null;

    const remainDownloads =
      params.downloads && params.downloads > 0 ? Number(params.downloads) : null;

    const score = params.score !== undefined ? Math.max(0, Math.floor(Number(params.score))) : 0;
    if (Number.isNaN(score)) throw Err.param('Invalid score');
    // 上限防御：避免有人填极大值把下载者积分一次性扣爆
    if (score > 1_000_000_000) throw Err.param('Score is too large');

    const note = sanitizeShareNote(params.note);
    if (note === null) throw Err.param('Note must be at most 100 characters');

    // Pro 组级设置 esclate_anonymity：关闭后用户最高只能赋予匿名访客只读权限。
    // 未设置时按 false 处理（fail-closed）：要开放匿名写必须组里显式开启。
    if (params.writable === true && !this.ctx.groupSettingBool('esclate_anonymity', false)) {
      throw new AppError(
        CodeNoPermissionErr,
        'Your group cannot grant write permission to anonymous visitors',
      );
    }

    const acl = normalizeShareAcl(this.decodeAclIds(params.acl));
    const share = await this.ctx.shares.create({
      fileId: file.id,
      userId: user.id,
      password,
      expires,
      remainDownloads,
      score,
      props: {
        share_view: params.share_view === true,
        show_read_me: params.show_readme === true,
        disable_download: params.disable_download === true,
        writable: params.writable === true,
        ...(note !== undefined ? { note } : {}),
        ...(acl ? { acl } : {}),
      },
    });

    logAudit(this.ctx, 'share', user.id, { name: file.name, is_private: params.is_private === true });
    // 新建分享不影响已有分享的可见性，但保持「写分享就 bump」的一致语义
    await bumpShareEpoch(this.ctx.env);
    return this.shareUrl(share.id, password);
  }

  async edit(shareHashId: string, params: ShareCreateParams): Promise<string> {
    const user = this.ctx.requireUser();
    this.ctx.requireGroupPermission(GroupPermission.Share, 'Group permission denied');

    const shareId = this.ctx.codec.decodeShareID(shareHashId);
    if (shareId === null) throw Err.shareNotFound();
    const share = await this.ctx.shares.byId(shareId);
    if (!share) throw Err.shareNotFound();
    // 显式校验归属，与 delete 保持一致：只能编辑自己创建的分享。
    if (share.user_shares !== user.id && !this.ctx.isAdmin) {
      throw new AppError(CodeNoPermissionErr, 'permission denied');
    }

    // 原版 `EditShare` 走的是同一个 `Upsert(c, existedID)`（`share/manage.go:63-100`），
    // 也就是说编辑和创建共用全部前置校验：按 `params.uri` 重新解析源文件 → 校验属主 →
    // 再确认待编辑的分享指的就是这个文件（`operation.go:311-313`）。
    if (!params.uri) throw Err.param('uri is required');
    const file = await this.fs.resolve(URI.parse(params.uri));
    if (!file || this.fs.isRootFolder(file)) {
      throw new AppError(CodeNotFound, 'src file not found');
    }
    if (file.owner_id !== user.id) {
      throw new AppError(CodeNoPermissionErr, 'permission denied');
    }
    if (file.is_symbolic) {
      throw new AppError(CodeNoPermissionErr, 'cannot share symbolic file');
    }
    if (share.file_shares !== file.id) {
      throw new AppError(CodeNotFound, 'share link not found');
    }

    // repo 层是「undefined = 不动」。这里跟着这个语义走：只有调用方真传了
    // 才算，否则一个只想改 writable 的 PATCH 会把密码、过期时间、限次、
    // 价格一起清掉（官方前端每次都全传，不受影响）。
    let password: string | null | undefined;
    if (params.password !== undefined) {
      password = params.password.trim() || null;
      if (password && !/^[a-zA-Z0-9]{1,32}$/.test(password)) {
        throw Err.param('Password must be alphanumeric and at most 32 characters');
      }
    }
    if (params.is_private && !password) {
      password = randomString(8).toLowerCase();
    }

    let expires: Date | null | undefined;
    if (params.expire !== undefined) {
      const expire = Number(params.expire ?? 0);
      expires = expire > 0 ? new Date(Date.now() + expire * 1000) : null;
    }

    let remainDownloads: number | null | undefined;
    if (params.downloads !== undefined) {
      remainDownloads =
        params.downloads && params.downloads > 0 ? Number(params.downloads) : null;
    }

    let score: number | undefined;
    if (params.score !== undefined) {
      score = Math.max(0, Math.floor(Number(params.score)));
      if (Number.isNaN(score)) throw Err.param('Invalid score');
      // 上限防御：避免有人填极大值把下载者积分一次性扣爆
      if (score > 1_000_000_000) throw Err.param('Score is too large');
    }

    // props 是整列覆盖。官方前端的编辑对话框只回传 password / expire /
    // downloads / share_view / disable_download / writable，`show_readme`
    // 和 `acl` 它根本不发 —— 直接按 params 重建就会把这几项静默清掉
    // （改个过期时间，可写分享就变只读、README 就没了）。
    // 所以先铺开旧值，再按「传了才改」的语义叠上去。
    const prev = (share.props ?? {}) as ShareProps;
    const nextProps: ShareProps = { ...prev };
    // 备注走「整份重建」语义（对齐上游 CreateOrUpdateShare 每次按 Note 覆盖 props）：
    // 新版前端关闭备注或清空时会发 note=undefined，这里必须把它删掉而不是保留旧值。
    const note = sanitizeShareNote(params.note);
    if (note === null) throw Err.param('Note must be at most 100 characters');
    if (note !== undefined) nextProps.note = note;
    else delete nextProps.note;
    if (params.share_view !== undefined) nextProps.share_view = params.share_view === true;
    if (params.show_readme !== undefined) nextProps.show_read_me = params.show_readme === true;
    if (params.disable_download !== undefined) {
      nextProps.disable_download = params.disable_download === true;
    }
    // Pro 组级设置 esclate_anonymity：显式设为 false 时禁止把分享改成可写。
    // 已经可写的存量分享（prev.writable）继续保留，符合官方「更改此设置
    // 不会影响已设置的分享链接或文件」的语义。
    if (
      params.writable === true &&
      !prev.writable &&
      !this.ctx.groupSettingBool('esclate_anonymity', false)
    ) {
      throw new AppError(
        CodeNoPermissionErr,
        'Your group cannot grant write permission to anonymous visitors',
      );
    }
    if (params.writable !== undefined) nextProps.writable = params.writable === true;
    // acl 传了才动：空数组 / 不合法 = 显式清空，没传 = 保持原样。
    if (params.acl !== undefined) {
      const acl = normalizeShareAcl(this.decodeAclIds(params.acl));
      if (acl) nextProps.acl = acl;
      else delete nextProps.acl;
    }

    await this.ctx.shares.update(shareId, {
      password,
      expires,
      remainDownloads,
      score,
      props: nextProps as unknown as Record<string, unknown>,
    });

    logAudit(this.ctx, 'edit_share', user.id, { share_id: shareId });
    // 改密码 / 改成私有 / 改过期时间都要让缓存的匿名列表立刻失效
    await bumpShareEpoch(this.ctx.env);
    // 没改密码就沿用原来的 —— 否则编辑完返回的分享地址会把密码丢掉，
    // 前端「复制链接」拿到的是个打不开的地址。
    const effective = password !== undefined ? password : share.password;
    return this.shareUrl(shareId, effective ?? undefined);
  }

  // -------------------------------------------------------------------------
  // 查询
  // -------------------------------------------------------------------------

  async info(shareHashId: string, options: ShareInfoOptions = {}): Promise<ShareResponse> {
    const shareId = this.ctx.codec.decodeShareID(shareHashId);
    if (shareId === null) throw Err.shareNotFound();

    // 分享页的第一个请求，5 条串行查询会直接吃掉 1 秒以上（边缘在港、库在新加坡）。
    // 合成一条 JOIN 查询后只剩 1 次往返。
    const bundle = await this.ctx.shares.infoBundle(shareId, await getShareEpoch(this.ctx.env));
    if (!bundle) throw Err.shareNotFound();
    const { share, file, owner, ownerGroup } = bundle;
    if (!file) throw Err.shareNotFound();

    // 原版 `ShareInfoService.Get` 在解锁之前先跑一遍 `IsValidShare`，
    // 失败一律按 404 + "Share link expired" 返回（不区分具体原因，避免探测）。
    // 上游 PR #3524：属主当前所属组失去 Share 权限位时同样判失效。
    if (isShareInvalid(share, file, owner, ownerGroup)) {
      throw new AppError(CodeNotFound, 'Share link expired');
    }

    const requester = this.ctx.user;
    const isOwner = requester?.id === share.user_shares;

    // 访问白名单：名单外的人按「分享不存在」处理，别泄露这条分享存在
    if (
      !shareAclAllows(
        share.props?.acl as ShareAcl | undefined,
        requester ? { id: requester.id, groupId: requester.group.id } : null,
        share.user_shares,
      )
    ) {
      throw new AppError(CodeNotFound, 'Share link expired');
    }

    // 付费分享状态：免费分享不返回 purchased；付费分享下，属主视为已购买（无需付费），
    // 其余登录用户按购买记录判定，未登录视为未购买。
    let purchased: boolean | undefined = share.score > 0 ? false : undefined;
    if (share.score > 0) {
      // Pro 组级设置 share_free：组内用户无需购买即可访问所有付费分享链接。
      const freeByGroup = this.ctx.groupSettingBool('share_free', false);
      purchased = isOwner || freeByGroup
        ? true
        : requester
          ? await this.ctx.shares.hasPurchased(share.id, requester.id)
          : false;
    }

    // 密码校验：所有者不受限；其余人必须密码正确。
    // /share/info 是独立的匿名入口，share navigator 的密码限速管不到这里；
    // 不补就是一个无限速的爆破预言机（unlocked 会直接回显对错）。
    const passwordOk =
      !share.password || isOwner || timingSafeEqual(options.password ?? '', share.password);
    if (!passwordOk) {
      // 键 = 分享 id + 客户端 IP（对齐 clientIp.ts 里的设计注释）：原来是
      // 全站共用一个「分享」桶 → 一个人每分钟错 10 次就能让该分享的**所有**
      // 访客在 60 秒内看不到密码框（S33 廉价定向 DoS）；按分享+IP 分桶后
      // 只限攻击者自己。
      const gate = await hitRateLimit(this.ctx.env, {
        ...RATE_LIMITS.sharePassword,
        id: `${share.id}:${this.ctx.clientIp}`,
      });
      if (!gate.ok) {
        throw new AppError(
          CodeRateLimited,
          `Too many password attempts, retry in ${gate.retryAfter}s`,
        );
      }
    }
    const unlocked = passwordOk;

    if (options.countViews && !isOwner) {
      // 计数和审计是「浏览统计」，没必要让访客等它们：各自一次跨区写库往返，
      // 加起来比主查询还贵。扔到 waitUntil 后台跑，丢了最多少记一次浏览。
      const write = (async () => {
        await this.ctx.shares.incrementViews(shareId);
        logAudit(this.ctx, 'share_link_viewed', share.user_shares ?? null, {
          share_id: shareId,
          viewer: requester?.id ?? null,
        });
      })().catch(() => {
        /* 统计失败不影响访问 */
      });
      this.ctx.waitUntil?.(write);
    }

    // 原版 visit 路径直接传 `share.Edges.File.Name`（不回落 restore_uri），
    // 且 expired 传 false —— 有效期已在上面校验过。
    return this.buildShareResponse(
      share,
      file.name,
      file.size,
      file.type,
      unlocked,
      isOwner,
      false,
      true,
      share.user_shares,
      purchased,
      // 属主行已经在 infoBundle 里一起取回来了，别再查一次
      owner,
    );
  }

  /**
   * 购买付费分享：把 `score` 积分从购买者转到分享者，并记录购买（后续下载不受限）。
   *
   * 幂等 + 不扣成负数：扣分与「记购买」是同一条 SQL（`deductForSharePurchase`），
   * 扣款带 `credit >= amount` 条件，`share_purchases` 的 (share_id,user_id)
   * 唯一约束保证只落一次记录。并发买两个不同分享不会把余额扣到负数。
   */
  async purchase(shareHashId: string): Promise<void> {
    const user = this.ctx.requireUser();
    const shareId = this.ctx.codec.decodeShareID(shareHashId);
    if (shareId === null) throw Err.shareNotFound();
    const share = await this.ctx.shares.byId(shareId);
    if (!share) throw Err.shareNotFound();

    const score = share.score;
    if (score <= 0) return; // 免费分享无需购买
    if (share.user_shares === user.id) return; // 属主自己无需购买
    // Pro 组级设置 share_free：组内用户无需购买即可访问付费分享，直接放行不扣分。
    if (this.ctx.groupSettingBool('share_free', false)) return;
    // 已经买过直接放行（防御并发下的重复入口）
    if (await this.ctx.shares.hasPurchased(shareId, user.id)) return;

    // 没有属主的分享不收费。原来照样扣买方，钱直接进虚空 —— 卖方那一半
    // 根本没地方入账。记一条 0 元购买保持幂等就行。
    if (!share.user_shares) {
      await this.ctx.shares.addPurchase(shareId, user.id, 0);
      return;
    }

    // 扣款 + 记购买 + 给卖方入账是**一条 SQL**（deductForSharePurchase）。
    // 原来分三步（记购买 → 转账 → 失败撤销），中间有个真实的窗口：购买记录
    // 已落库但钱还没转，并发的 /share/save 看到 hasPurchased()=true 就放行，
    // 用户先把文件拿走；随后转账失败记录被撤，等于免费拿到。三步还可能被
    // 切断在任意一步。
    const result = await this.ctx.shares.deductForSharePurchase(
      shareId,
      user.id,
      share.user_shares,
      score,
    );
    if (result === 'already') return; // 幂等：已经买过
    if (result === 'insufficient') {
      throw new AppError(CodeInsufficientCredit, 'Insufficient credit to purchase this share');
    }
    if (result === 'payee_missing') {
      // 属主在查询之后被删了；语句整体未生效，什么都没扣
      throw Err.param('Share owner no longer exists');
    }

    logAudit(this.ctx, 'points_change', user.id, { kind: 'share_purchase', share_id: shareId, amount: score });
  }

  /**
   * 列出分享。对应原版 `share.VisitShareService.ListShares` 与
   * `ListShareService.ListInUserProfile` 两个入口 —— 它们的差别只有
   * `unlocked` / `isOwner` 两个开关：
   *   - 自己的分享（`GET /share`）：`asOwner=true` → unlocked、isOwner 均为 true；
   *   - 他人主页（`GET /user/shares/:id`）：`asOwner=false`，且按对方的
   *     `share_links_in_profile` 决定是否只列公开分享（`publicOnly`）。
   */
  async list(params: {
    ownerId: number;
    page: number;
    pageSize: number;
    orderBy: string;
    orderDirection: string;
    asOwner: boolean;
    publicOnly?: boolean;
  }): Promise<{ shares: ShareResponse[]; pagination: { page: number; page_size: number; total_items: number } }> {
    const { shares, total } = await this.ctx.shares.listByUser({
      userId: params.ownerId,
      page: params.page,
      pageSize: params.pageSize,
      orderBy: params.orderBy,
      orderDirection: params.orderDirection,
      publicOnly: params.publicOnly,
    });

    // 列表原本是逐行查：文件、属主、属主组各一次，再加上 buildShareResponse
    // 里重复查的属主 —— 20 条分享就是 60+ 次跨区往返（边缘在港、库在新加坡）。
    // 改成三条批量查询（文件 / 属主 / 组），并发发出，总往返次数与页大小无关。
    const fileIds = [
      ...new Set(shares.map((s) => s.file_shares).filter((v): v is number => v !== null)),
    ];
    const ownerIds = [
      ...new Set(shares.map((s) => s.user_shares).filter((v): v is number => v !== null)),
    ];
    const [fileMap, ownerMap] = await Promise.all([
      this.ctx.files.byIds(fileIds),
      this.ctx.users.byIds(ownerIds),
    ]);
    const groupIds = [
      ...new Set(
        [...ownerMap.values()].map((u) => u.group_users).filter((v): v is number => v != null),
      ),
    ];
    const groupMap = await this.ctx.groups.byIds(groupIds);

    const out: ShareResponse[] = [];
    for (const share of shares) {
      const file = share.file_shares ? (fileMap.get(share.file_shares) ?? null) : null;
      if (!file) continue;

      // 原版在列表里对回收站中的文件回落到 metadata 里的原始名字
      const shareName = await this.shareDisplayName(file);
      const owner = share.user_shares ? (ownerMap.get(share.user_shares) ?? null) : null;
      const ownerGroup = owner ? (groupMap.get(owner.group_users) ?? null) : null;
      const invalid = this.isShareInvalidListed(share, file, owner, ownerGroup);

      out.push(
        await this.buildShareResponse(
          share,
          shareName,
          file.size,
          file.type,
          params.asOwner,
          params.asOwner,
          invalid,
          false,
          share.user_shares,
          // 自己的分享列表里一律视为已购买，避免误显购买按钮
          params.asOwner ? true : undefined,
          owner,
        ),
      );
    }

    return {
      shares: out,
      pagination: { page: params.page, page_size: params.pageSize, total_items: total },
    };
  }

  /**
   * 列表里的显示名：回收站中的文件 `files.name` 已被改成随机串，
   * 真实名字在 `sys:restore_uri` 元数据里（原版 `File.DisplayName()`）。
   */
  private async shareDisplayName(file: FileRow): Promise<string> {
    if (file.file_children !== null) return file.name;
    const rows = await this.ctx.metadata.listByFile(file.id, true);
    const restore = rows.find((m) => m.name === MetadataRestoreUri);
    if (!restore) return file.name;
    const uri = URI.tryParse(restore.value);
    if (!uri) return file.name;
    return uri.name || file.name;
  }

  /**
   * 构造分享响应。字段可见性完全照抄原版 `explorer.BuildShare`：
   *   - `name` / `created_at` / `source_type` / `size` 恒返回（`size` 未解锁时为 0）；
   *   - 已解锁时才给 `remain_downloads` / `downloaded` / `expires` / `password` /
   *     `show_readme`，且 `size` 只对**文件**类型赋值；
   *   - `is_private` / `share_view` 仅所有者可见，`source_uri` 仅所有者且显式要求时可见。
   */
  private async buildShareResponse(
    share: ShareRow,
    fileName: string,
    fileSize: number,
    fileType: number,
    unlocked: boolean,
    isOwner: boolean,
    expired: boolean,
    includeSource: boolean,
    ownerId: number | null,
    purchased?: boolean,
    /** 调用方已经取回的属主行（分享页单次查询里顺带拿到了，别再查一次）。 */
    ownerRow?: UserRow | null,
  ): Promise<ShareResponse> {
    const owner = ownerRow !== undefined ? ownerRow : ownerId ? await this.ctx.users.byId(ownerId) : null;

    const res: ShareResponse = {
      id: this.ctx.codec.encodeShareID(share.id),
      name: fileName,
      visited: share.views,
      unlocked,
      expired: isShareExpired(share) || expired,
      url: this.shareUrl(share.id, isOwner ? share.password : undefined),
      owner: this.buildOwner(owner),
      created_at: share.created_at.toISOString(),
      source_type: fileType,
      size: 0,
      score: share.score,
      purchased,
    };

    if (ownerId) res.owner.id = this.ctx.codec.encodeUserID(ownerId);

    if (share.password) {
      res.password_protected = true;
    }

    if (unlocked) {
      res.remain_downloads = share.remain_downloads ?? undefined;
      res.downloaded = share.downloads;
      res.expires = share.expires ? share.expires.toISOString() : undefined;
      res.password = share.password ?? undefined;
      res.show_readme = share.props?.show_read_me === true;
      // 原版只在文件类型（非目录）下赋值 size
      if (fileType === FileType.File) {
        res.size = fileSize;
      }
    }

    if (isOwner) {
      res.is_private = Boolean(share.password);
      res.share_view = share.props?.share_view === true;
      // 属主私人备注：与上游 explorer.BuildShare 一样只在属主视角下发。
      if (share.props?.note) res.note = share.props.note;
      res.disable_download = share.props?.disable_download === true;
      res.writable = share.props?.writable === true;
      // 白名单只对属主下发 —— 访客拿到用户 id 列表等于泄露内部用户表。
      const acl = share.props?.acl as ShareAcl | undefined;
      if (acl && ((acl.users?.length ?? 0) > 0 || (acl.groups?.length ?? 0) > 0)) {
        // 下发 hashid：前端白名单 UI 直接展示/编辑这串字符，回传时再解码。
        res.acl = {
          users: (acl.users ?? []).map((id) => this.ctx.codec.encodeUserID(id)),
          groups: (acl.groups ?? []).map((id) => this.ctx.codec.encodeGroupID(id)),
        };
      }
      if (includeSource && share.file_shares) {
        const file = await this.ctx.files.byId(share.file_shares);
        if (file) {
          // 对齐原版 `ShareInfoService.Get` 的 owner_extended 分支（service/share/visit.go:96-114）：
          // source 取自「分享导航器解析结果的 owner 视图 URI」。单文件分享时分享导航器
          // 的根是其**父目录**（share_navigator.go:143-146），前端编辑分享会用
          // `source_uri.join(share.name)` 拼回文件本身（thunks/share.ts:220-221）；
          // 目录分享则是目录自身。若这里返回文件自身路径，前端会拼出
          // `cloudreve://my/a.txt/a.txt`，编辑弹窗必报「文件不存在」。
          if (fileType === FileType.File) {
            if (!file.file_children) {
              // 回收站中的单文件：原版在分享导航器 Root 处直接报 File not found
              throw new AppError(CodeNotFound, 'File not found');
            }
            const parent = await this.ctx.files.byId(file.file_children);
            const parentPath =
              parent && !this.fs.isRootFolder(parent) ? await this.fs.pathOf(parent) : '/';
            res.source_uri = URI.my(parentPath).toString();
          } else {
            const path = await this.fs.pathOf(file);
            res.source_uri = URI.my(path).toString();
          }
        }
      }
    }

    return res;
  }

  /**
   * 列表接口用它来置 `expired` 标记（原版 `BuildListShareResponse` 里
   * `expired := inventory.IsValidShare(share) != nil`）。列表本身不过滤。
   * 判定规则见 `share-rules.ts`。
   *
   * 组行由调用方批量取好传进来（列表里 owner 的组只查一次，不再逐行查）。
   */
  private isShareInvalidListed(
    share: ShareRow,
    file: FileRow | null,
    owner: UserRow | null,
    ownerGroup: GroupRow | null,
  ): boolean {
    return isShareInvalid(share, file, owner, ownerGroup);
  }

  private buildOwner(owner: UserRow | null): ShareResponse['owner'] {
    if (!owner) {
      return { id: '', nickname: '', created_at: new Date().toISOString(), anonymous: true };
    }
    const res: ShareResponse['owner'] = {
      id: this.ctx.codec.encodeUserID(owner.id),
      nickname: owner.nick,
      created_at: owner.created_at.toISOString(),
    };
    // 上游 BuildUserRedacted(RedactLevelUser)：已登录查看者才拿得到属主邮箱，
    // 且要站点开关 `expose_user_email` 打开；匿名访客永远看不到。
    if (this.ctx.user && this.ctx.settings.getBool('expose_user_email', true)) {
      res.email = owner.email;
    }
    return res;
  }

  // -------------------------------------------------------------------------
  // 删除
  // -------------------------------------------------------------------------

  async delete(shareHashId: string): Promise<void> {
    const user = this.ctx.requireUser();
    const shareId = this.ctx.codec.decodeShareID(shareHashId);
    if (shareId === null) throw Err.shareNotFound();
    const share = await this.ctx.shares.byId(shareId);
    if (!share) throw Err.shareNotFound();
    // 对齐原版 `DeleteShare`（`share/manage.go:102-126`）：管理员可删任意分享，
    // 其余人只能删自己的；不属于自己的分享走「查不到」分支 ——
    // 即 `CodeNotFound` + "share not found"，而不是 403（不泄露分享是否存在）。
    if (share.user_shares !== user.id && !this.ctx.isAdmin) {
      throw new AppError(CodeNotFound, 'share not found');
    }
    await this.ctx.shares.softDelete(shareId);
    logAudit(this.ctx, 'delete_share', user.id, { share_id: shareId });
    // 让匿名分享列表的边缘缓存立刻失效，否则撤销后的 60 秒内仍能从缓存里
    // 看到目录、并据其中信息签出直链。
    await bumpShareEpoch(this.ctx.env);
  }

  async batchDelete(shareHashIds: string[]): Promise<void> {
    const user = this.ctx.requireUser();
    const ids: number[] = [];
    for (const h of shareHashIds) {
      const id = this.ctx.codec.decodeShareID(h);
      if (id !== null) ids.push(id);
    }
    await this.ctx.shares.softDeleteMany(ids, user.id);
    await bumpShareEpoch(this.ctx.env);
  }

  // -------------------------------------------------------------------------
  // 访问与转存
  // -------------------------------------------------------------------------

  /**
   * 短链跳转目标。对应原版 `sharesvc.ShortLinkRedirectService.RedirectTo`：
   * 目标是 `/home?path=cloudreve://<hashid>[:<pwd>]@share`（`fs.NewShareUri` 的格式，
   * 注意 userinfo 段是 `<id>:<password>`，且 **share 后面不带斜杠**）。
   *
   * 短链上带的 query（V3 兼容的 `path` 等）要合并进去：`path` 是拼接到分享 URI
   * 内部的，其余原样透传。
   */
  shortLinkRedirect(shareHashId: string, password?: string, shortLinkQuery?: URLSearchParams): string {
    const base = this.ctx.settings.siteUrl.replace(/\/+$/, '');
    const hash = encodeURIComponent(shareHashId);
    let shareUri = password ? `cloudreve://${hash}:${password}@share` : `cloudreve://${hash}@share`;

    const query = new URLSearchParams(shortLinkQuery ?? undefined);
    const userPath = query.get('path');
    if (userPath) {
      shareUri += `/${userPath.replace(/^\/+/, '')}`;
      query.delete('path');
    }

    const params = new URLSearchParams();
    params.set('path', shareUri);
    for (const [k, v] of query) params.append(k, v);

    return `${base}/home?${params.toString()}`;
  }

  /**
   * 校验分享可用性，返回分享对应的源文件。规则与 `fs.resolveShare`
   * （share navigator）完全一致，见 `share-rules.ts`。
   */
  /**
   * 白名单入参归一：元素可以是数字 id、数字字符串或 hashid（前端 UI 传
   * hashid）。解不出来的一律给 -1 —— normalizeShareAcl 的 `> 0` 校验会丢掉。
   */
  private decodeAclIds(raw: unknown): unknown {
    if (!raw || typeof raw !== 'object') return raw;
    const src = raw as { users?: unknown; groups?: unknown };
    const dec = (v: unknown, kind: 'user' | 'group'): unknown => {
      if (!Array.isArray(v)) return v;
      return v.map((item) => {
        if (typeof item === 'number' && Number.isInteger(item) && item > 0) return item;
        if (typeof item === 'string') {
          const t = item.trim();
          if (/^\d+$/.test(t)) return Number(t);
          if (t !== '') {
            const id =
              kind === 'user' ? this.ctx.codec.decodeUserID(t) : this.ctx.codec.decodeGroupID(t);
            return id ?? -1;
          }
        }
        return -1;
      });
    };
    return { users: dec(src.users, 'user'), groups: dec(src.groups, 'group') };
  }

  async resolveShareSource(
    shareHashId: string,
    password?: string,
  ): Promise<{ share: ShareRow; file: FileRow }> {
    const shareId = this.ctx.codec.decodeShareID(shareHashId);
    if (shareId === null) throw Err.shareNotFound();
    const share = await this.ctx.shares.byId(shareId);
    if (!share) throw Err.shareNotFound();

    const owner = share.user_shares ? await this.ctx.users.byId(share.user_shares) : null;
    const file = share.file_shares ? await this.ctx.files.byId(share.file_shares) : null;
    const ownerGroup = owner?.group_users ? await this.ctx.groups.byId(owner.group_users) : null;
    if (isShareInvalid(share, file, owner, ownerGroup)) throw Err.shareNotFound();

    const isOwner = this.ctx.user !== undefined && this.ctx.user.id === share.user_shares;

    // 访问白名单：必须与导航器（fs.ts resolveShare）和 info() 完全一致。
    // 这里原来漏了这道闸门 —— /share/save 是独立入口，解析源文件时直接读
    // share.file_shares，于是名单外的人能靠「转存」把整个文件复制进自己的
    // 网盘再从自己空间下载，白名单形同虚设（越权读取）。
    if (
      !shareAclAllows(share.props?.acl as ShareAcl | undefined, this.ctx.user
        ? { id: this.ctx.user.id, groupId: this.ctx.user.group.id }
        : null, share.user_shares)
    ) {
      throw Err.shareNotFound();
    }

    // 非本人访问需要「分享下载」权限（原版 share_navigator.go:159-173）。
    // 与上面的白名单同理：缺了它，被管理员关掉 ShareDownload 的用户组
    // 仍可通过转存拿到文件。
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
    if (share.password && !isOwner && !timingSafeEqual(password ?? '', share.password)) {
      // /share/save 是独立的匿名入口，导航器那条限速管不到这里；不补就是
      // 一个无限速的爆破口（和 share/info 同款问题，同款药方）。
      const gate = await hitRateLimit(this.ctx.env, {
        ...RATE_LIMITS.sharePassword,
        id: `${share.id}:${this.ctx.clientIp}`,
      });
      if (!gate.ok) {
        throw new AppError(
          CodeRateLimited,
          `Too many password attempts, retry in ${gate.retryAfter}s`,
        );
      }
      throw new AppError(CodeIncorrectPassword, 'Incorrect share password');
    }

    return { share, file: file! };
  }

  /**
   * 转存：把分享内容复制到自己的网盘。
   *
   * 原版**没有独立的转存端点**，前端是调用 `POST /api/v4/file/create` 并在
   * metadata 里带 `sys:shared_redirect` 建符号文件。这里额外提供一个显式实现，
   * 供不喜欢符号链接语义的客户端使用（见 README「新增端点」）。
   */
  async saveToMyFiles(shareHashId: string, password: string, dstUri: string): Promise<void> {
    const user = this.ctx.requireUser();
    const { share, file } = await this.resolveShareSource(shareHashId, password);

    // 付费分享的「转存」同样要走购买闸门（与下载一致）：owner 免购；匿名先登录；
    // 已登录未购则拒绝。否则付费分享可被「转存到我的网盘」免费搬走。
    const isOwner = this.ctx.user !== undefined && this.ctx.user.id === share.user_shares;
    // Pro 组级设置 share_free：组内用户无需购买即可转存付费分享。
    if (share.score > 0 && !isOwner && !this.ctx.groupSettingBool('share_free', false)) {
      if (this.ctx.isAnonymous || !this.ctx.user) {
        throw new AppError(CodePurchaseRequired, 'Login required to purchase this share');
      }
      const purchased = await this.ctx.shares.hasPurchased(share.id, this.ctx.user.id);
      if (!purchased) {
        throw new AppError(CodePurchaseRequired, 'Purchase required to access this share');
      }
    }

    // 「禁止下载」的分享同样不能转存 —— 转存后从自己的空间下载就绕过了限制
    if (share.props?.disable_download === true) {
      throw new AppError(CodeNoPermissionErr, 'Download is disabled for this share');
    }
    if (file!.type !== FileType.File) {
      // 目录分享不支持实复制转存：上游根本没有目录复制的语义（官方前端的
      // 「保存到我的网盘」走 POST /file/create + sys:shared_redirect 建
      // **符号文件**，不复制实体）。这里之前只复制顶层文件夹行，子树全丢 ——
      // 看起来转存成功，点开是个空目录。与其返回一个假结果，不如明确拒绝，
      // 让客户端走官方的符号文件路径。
      throw Err.param(
        'Saving a shared folder is not supported; the official client creates a shortcut (sys:shared_redirect) via POST /file/create instead',
      );
    }

    if (file!.owner_id === user.id) {
      throw new AppError(CodeSaveOwnShare, 'Cannot save your own share');
    }

    const dst = URI.parse(dstUri);
    if (dst.fsType !== FileSystemType.My) {
      throw new AppError(CodeGroupNotAllowed, 'Destination must be your own file system');
    }
    const dstFolder = await this.fs.mustResolve(dst);
    if (dstFolder.type !== FileType.Folder) {
      throw Err.param('Destination is not a folder');
    }

    const conflict = await this.ctx.files.childByName(dstFolder.id, file!.name);
    if (conflict) throw Err.objectExist();

    // 转存会复制实体引用、实际占用目标用户容量，必须真记账。
    // 用原子预占而不是 assertCapacity：后者读的是缓存里的 usedStorage，
    // 并发转存能一起通过检查（和上传链路同款问题）。
    // ⚠️ 预占必须放在所有「已知会失败」的检查之后 —— reserveStorage 直接
    // 给 users.storage 加数，预占成功后再抛错（比如名字冲突）就没人退还，
    // 用户容量凭空蒸发。名字冲突移到了预占之前；create 的唯一索引兜底
    // 并发撞名，撞上也必须回冲（下面的 catch）。
    let reserved = false;
    let reservedDownload = false;
    try {
      // ⚠️ 下载配额也必须放进这个 try。它是「预占式」记账，预占成功后的任何
      // 一条 throw 都要回冲 —— 之前它留在上面五处已知失败检查之前、且在 try
      // 之外，非文件分享 / 自己的分享 / 目标类型不对 / 目标不是目录 / 名字冲突
      // 这五种「什么都没保存」的请求会白白吃掉一次 remain_downloads。
      // 与 reserveStorage 同理：预占必须排在所有「已知会失败」的检查之后。
      reservedDownload = await this.ctx.shares.reserveShareDownload(share.id);
      if (!reservedDownload) {
        throw new AppError(CodeRateLimited, 'Download limit for this share has been reached');
      }
      if (file!.type === FileType.File && file!.size > 0) {
        const quotaLimit = this.ctx.maxStorage ?? 0;
        reserved = await this.ctx.users.reserveStorage(
          user.id,
          Number(file!.size),
          quotaLimit > 0 ? quotaLimit : null,
        );
        if (!reserved) {
          throw new AppError(
            CodeFeatureNotEnabled,
            'Saving this file would exceed your storage quota',
          );
        }
      }

      // 实体引用 +1，不产生新的物理对象（与原版复制语义一致）
      const cloned = await this.ctx.files.create({
        type: file!.type,
        name: file!.name,
        ownerId: user.id,
        parentId: dstFolder.id,
        size: file!.size,
        policyId: file!.storage_policy_files,
        props: file!.props ?? {},
        // 加密标志跟着文件走：实体被复用（enc_meta 在实体上），但新文件行
        // 也要标上，否则列表/详情不显示锁标，UI 与内容不一致。
        encrypted: file!.encrypted,
      });

      if (file!.type === FileType.File && file!.primary_entity) {
        const entities = await this.ctx.entities.listByFile(file!.id);
        for (const e of entities) {
          await this.ctx.entities.retain([e.id]);
          // B 只为当前主版本支付了 file.size（S4）：容量归属只记在主实体
          // 这条关联上，历史版本关联不重复记为 B 的预占，删文件时不会多退。
          const quota =
            e.id === file!.primary_entity
              ? { ownerId: user.id, amount: Number(file!.size) }
              : undefined;
          await this.ctx.entities.linkFile(cloned.id, e.id, quota);
        }
        await this.ctx.files.updatePrimaryEntity(cloned.id, file!.primary_entity);
      }

      // 配额已在上面原子预占（reserveShareDownload 同时 +downloads 并 -remain），
      // 这里不能再 increment 一次，否则同一次转存被记两次。
    } catch (e) {
      if (reserved) {
        // 预占了容量但转存没完成：退还，别让用户凭空丢空间
        await this.ctx.users.addStorage(user.id, -Number(file!.size)).catch(() => {});
      }
      // 下载配额同理：转存失败就不该扣掉分享的下载次数。
      // ⚠️ 只在**真的预占成功**时退还 —— reservedDownload 为 false 表示
      // reserveShareDownload 本身就失败了（限次分享已耗尽），那时没有可退的，
      // 无条件退还会把 remain_downloads 凭空加回去，等于绕过限次。
      if (reservedDownload) {
        await this.ctx.shares.refundShareDownload(share.id).catch(() => undefined);
      }
      throw e;
    }
  }

  // -------------------------------------------------------------------------
  // 分享举报（edge 自建 Pro 功能）
  // -------------------------------------------------------------------------

  /**
   * 提交分享举报。同一用户对同一分享只允许一条 pending 举报（幂等：已有则直接返回）。
   * 举报人不一定拥有该分享，所以只存分享 id，不校验归属。
   */
  /** 举报理由白名单 + 详情长度上限（前端是下拉 + 文本框，这里防绕过）。 */
  private static readonly REPORT_REASONS = new Set([
    'illegal',
    'porn',
    'violence',
    'fraud',
    'copyright',
    'other',
  ]);
  private static readonly MAX_REPORT_DETAIL = 2000;

  async report(
    shareHashId: string,
    reason: string,
    detail: string | undefined,
    reporterId: number,
  ): Promise<{ id: number }> {
    const shareId = this.ctx.codec.decodeShareID(shareHashId);
    if (shareId == null) throw new AppError(CodeNotFound, 'Share not found');
    // 校验分享真实存在：否则任意 hashid 都能塞进一条垃圾举报
    const share = await this.ctx.shares.byId(shareId);
    if (!share) throw new AppError(CodeNotFound, 'Share not found');

    const normalizedReason = ShareService.REPORT_REASONS.has(reason) ? reason : 'other';
    // String() 是运行期防御：JSON body 里 detail 可能是数字/对象，直接 .trim() 会抛
    const text = String(detail ?? '').trim().slice(0, ShareService.MAX_REPORT_DETAIL) || null;

    const repo = new ShareReportRepo(this.ctx.env);
    const existing = await repo.pendingByUser(shareId, reporterId);
    if (existing) return { id: existing.id };
    const row = await repo.create({
      shareId,
      reporterId,
      reason: normalizedReason,
      detail: text,
    });
    logAudit(this.ctx, 'report_abuse', reporterId, { share_id: shareId, reason: row.reason });
    return { id: row.id };
  }

  /** 管理端：分页列出举报（可按状态过滤）。 */
  async listReports(page: number, pageSize: number, status?: ShareReportStatus) {
    const repo = new ShareReportRepo(this.ctx.env);
    const { items, total } = await repo.list(page, pageSize, status);
    return {
      reports: items.map((r) => ({
        id: r.id,
        share_id: this.ctx.codec.encodeShareID(r.share_id),
        reporter_id: r.reporter_id ? this.ctx.codec.encodeUserID(r.reporter_id) : '',
        reason: r.reason,
        detail: r.detail,
        status: r.status,
        created_at: r.created_at.toISOString(),
        handled_at: r.handled_at ? r.handled_at.toISOString() : null,
      })),
      pagination: { page: page - 1, pageSize, total },
    };
  }

  /** 管理端：标记举报为已处理 / 忽略。 */
  async resolveReport(id: number, status: ShareReportStatus, adminUserId: number): Promise<void> {
    const repo = new ShareReportRepo(this.ctx.env);
    const row = await repo.byId(id);
    if (!row) throw new AppError(CodeNotFound, 'Report not found');
    await repo.resolve(id, status, adminUserId);
    logAudit(this.ctx, 'report_abuse', adminUserId, { report_id: id, status });
  }
}
