/**
 * 节点池：按能力位挑一台从节点跑任务。对应上游 `pkg/cluster/pool.go`。
 *
 * 上游有四类能力（none / createArchive / extractArchive / remoteDownload），
 * 其中 `none` 表示「这台机器什么任务都能接」，池子里永远有一个候选。边缘版的
 * 「none」就是 Worker 自己 —— 但它没有常驻进程，所以策略是：
 *
 *   - 有从节点具备该能力 → 任务丢过去，Worker 只负责建任务记录和轮询状态；
 *   - 没有 → 回落到「请求内同步跑完」（旧行为，受 MAX_WORKFLOW_BYTES 限制）。
 *
 * 选取算法照抄上游的平滑加权轮转（每个 item 累加自身权重，挑 current 最大的，
 * 然后减去总权重），所以多台同能力节点的分流比例与官方一致。
 */
import type { Env } from '../env';
import { listActiveNodes } from '../db/nodes';
import { BooleanSet } from '../lib/boolset';
import type { NodeRow, StoragePolicyRow } from '../db/types';
import { canWriteTaskOutput } from '../storage/types';
import type { AppContext } from './context';

/** 能力位取值（`inventory/types.NodeCapability`）。 */
export const NodeCapability = {
  CreateArchive: 1,
  ExtractArchive: 2,
  RemoteDownload: 3,
  /** 视频转码（edge 自建：节点跑 FFmpeg，产物直传回存储桶；上游无对应位）。 */
  Transcode: 4,
} as const;

/**
 * 能力位判定。字段是 `boolset` 的 base64（标准编码带填充），第 `flag` 位在
 * `bytes[flag/8]` 的第 `flag%8` 位 —— 与上游 `pkg/boolset` 逐位一致。
 */
export function capabilityEnabled(raw: string | null | undefined, flag: number): boolean {
  return BooleanSet.fromBase64(raw).enabled(flag);
}

/** The admin stores a base64 bitset in capabilities. Keep user scope in settings
 * so that enabling a task and authorizing a user can coexist on the same row.
 * Honor old JSON scopes only when the new field is absent. */
export function nodeAllowsUser(node: NodeRow, userId: number): boolean {
  if (!Number.isSafeInteger(userId) || userId <= 0) return false;
  let allowed = node.settings?.allowed_users;
  if (allowed === undefined && node.capabilities?.trimStart().startsWith('{')) {
    try {
      allowed = JSON.parse(node.capabilities).allowed_users;
    } catch {
      return false;
    }
  }
  return Array.isArray(allowed) && allowed.some(
    (id) => id === '*' || id === userId || id === String(userId),
  );
}

/** A signed request or an issued upload URL can outlive a group change.
 * Existing callbacks may still use legacy JSON scopes without capability bits. */
export function nodeAllowsAccount(node: NodeRow | null | undefined, ctx: AppContext): boolean {
  if (!node || node.type !== 'slave' || node.status !== 'active' || ctx.user?.status !== 'active') return false;
  const allowed = ctx.groupSettingIdList('allowed_nodes');
  return (!allowed.length || allowed.includes(node.id)) && nodeAllowsUser(node, ctx.user.id);
}

/** 池内每一项的轮转状态（isolate 内存，跨 isolate 不共享 —— 够用）。 */
const rotation = new Map<number, { current: number }>();

/**
 * 挑一台具备 `capability` 的 active 从节点；没有则返回 null（调用方回落到
 * 请求内执行）。只在能写入目标策略的节点之间按权重挑选。
 */
export async function pickNode(
  env: Env,
  capability: number,
  userId: number,
  policy: StoragePolicyRow,
  preferred = 0,
  allowedNodeIds?: number[],
): Promise<NodeRow | null> {
  let nodes = (await listActiveNodes(env)).filter(
    (n) => n.type === 'slave' && capabilityEnabled(n.capabilities, capability) &&
      nodeAllowsUser(n, userId) && canWriteTaskOutput(policy, n.id),
  );
  // Pro 组级设置 allowed_nodes：非空时只在该组允许的节点里选。
  if (allowedNodeIds && allowedNodeIds.length > 0) {
    const allowed = new Set(allowedNodeIds);
    nodes = nodes.filter((n) => allowed.has(n.id));
  }
  if (nodes.length === 0) return null;
  if (preferred > 0) {
    const selected = nodes.find((n) => n.id === preferred);
    if (selected) return selected;
  }

  let total = 0;
  let selected: NodeRow | null = null;
  let bestCurrent = -Infinity;
  for (const node of nodes) {
    const weight = Math.max(1, Number(node.weight ?? 1));
    const state = rotation.get(node.id) ?? { current: 0 };
    state.current += weight;
    rotation.set(node.id, state);
    total += weight;
    if (state.current > bestCurrent) {
      selected = node;
      bestCurrent = state.current;
    }
  }
  if (!selected) return null;
  rotation.get(selected.id)!.current -= total;

  // 清理已消失节点的轮转状态，避免 isolate 内存无限增长
  if (rotation.size > nodes.length * 4) {
    const alive = new Set(nodes.map((n) => n.id));
    for (const id of [...rotation.keys()]) {
      if (!alive.has(id)) rotation.delete(id);
    }
  }
  return selected;
}
