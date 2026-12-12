/**
 * 分享有效性判定。逐条对应原版 `inventory/share.go`：
 *   - `IsShareExpired`：过了有效期，或剩余下载次数用尽；
 *   - `IsValidShare`：过期之外，还要求分享者状态正常、源文件未被删除且属主一致；
 *   - （上游 PR #3524）分享者当前所属组必须仍有 Share 权限位 —— 组权限被
 *     关掉或被换到无 Share 权限的组后，其分享立即失效，不用等管理员手动删。
 *
 * 抽成独立模块是因为 `fs.ts`（share navigator）与 `share.ts`（列表/详情）
 * 都要用；放在任一者里都会形成循环依赖。
 */
import type { FileRow, GroupRow, ShareAcl, ShareRow, UserRow } from '../db/types';
import { BooleanSet, GroupPermission } from '../lib/boolset';

export type { ShareAcl };

/** `inventory.IsShareExpired`。 */
export function isShareExpired(share: ShareRow): boolean {
  if (share.expires && share.expires.getTime() < Date.now()) return true;
  if (share.remain_downloads !== null && share.remain_downloads <= 0) return true;
  return false;
}

/**
 * `inventory.IsValidShare`。
 *
 * 注意源文件那一项：原版写的是 `file.FileChildren == 0`，而 `file_children`
 * 在库里可空，NULL 读进 Go 的 int 就是 0 —— 所以「0」实际等价于
 * 「NULL 或 0」，即根目录或回收站项，两种情况源文件都不可用。
 *
 * `ownerGroup` 传 `undefined`（旧调用方未查组）时跳过权限位检查；显式传
 * `null`（组加载失败/已被删）或权限位关闭都判无效 —— 与上游 PR #3524 的
 * `Edges.GroupOrErr()` 语义一致。
 */
export function isShareInvalid(
  share: ShareRow,
  file: FileRow | null,
  owner: UserRow | null,
  ownerGroup?: GroupRow | null,
): boolean {
  if (isShareExpired(share)) return true;
  if (!owner || owner.status !== 'active') return true;
  if (ownerGroup !== undefined) {
    if (!ownerGroup) return true;
    if (!new BooleanSet(ownerGroup.permissions).enabled(GroupPermission.Share)) return true;
  }
  if (!file) return true;
  if (file.file_children === null) return true;
  if (file.owner_id !== owner.id) return true;
  return false;
}

/**
 * 白名单判定。返回 true 表示放行。
 *
 * - 没配白名单（或两个数组都空）= 不限制，行为与以前完全一致；
 * - 配了就只认名单里的用户 id 和用户组 id，**属主自己不受限**（否则分享者
 *   自己都打不开自己的分享）；
 * - 匿名访客永远不放行（白名单是按身份列的，没有身份就无从匹配）。
 *
 * 之所以叠在 props 里而不是新建表：分享本来就是「一份 props + 一个源文件」，
 * 白名单是同一份数据的可见性属性，单独建表只会多一次 JOIN。
 */
export function shareAclAllows(
  acl: ShareAcl | undefined | null,
  viewer: { id: number; groupId?: number } | null | undefined,
  ownerId: number | null | undefined,
): boolean {
  const users = Array.isArray(acl?.users) ? acl!.users! : [];
  const groups = Array.isArray(acl?.groups) ? acl!.groups! : [];
  if (users.length === 0 && groups.length === 0) return true;
  if (!viewer) return false;
  if (ownerId != null && viewer.id === ownerId) return true;
  if (users.includes(viewer.id)) return true;
  if (viewer.groupId != null && groups.includes(viewer.groupId)) return true;
  return false;
}

/** 把外部传入的白名单洗成 `{users, groups}`，非法值一律忽略。 */
export function normalizeShareAcl(raw: unknown): ShareAcl | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const src = raw as { users?: unknown; groups?: unknown };
  const pick = (v: unknown): number[] => {
    if (!Array.isArray(v)) return [];
    const out: number[] = [];
    for (const item of v) {
      const n = Number(item);
      if (Number.isInteger(n) && n > 0) out.push(n);
    }
    return [...new Set(out)].slice(0, 200);
  };
  const users = pick(src.users);
  const groups = pick(src.groups);
  if (users.length === 0 && groups.length === 0) return undefined;
  return { users, groups };
}

/**
 * 属主私人备注清洗（上游 4.20 / e6f73d5b 的 `sanitizeShareNote`）：
 * 换行折成空格、首尾空白去掉。上游 `ShareCreateParam.Note` 带 `max=100`
 * 校验，超长不是截断而是拒绝 —— 这里返回 null 让调用方报参数错误。
 * 非字符串输入也按非法处理，避免对象/数组混进 JSONB。
 */
export function sanitizeShareNote(note: unknown): string | undefined | null {
  if (note === undefined || note === null || note === '') return undefined;
  if (typeof note !== 'string') return null;
  const cleaned = note.replace(/\r\n|\r|\n/g, ' ').trim();
  if (!cleaned) return undefined;
  if (cleaned.length > 100) return null;
  return cleaned;
}
