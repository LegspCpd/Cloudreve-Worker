/**
 * 目录树自底向上遍历（删除用）。对齐上游 e31fb54f 的 `deleteFiles` 状态机。
 *
 * 为什么单独一个文件：这段逻辑是本仓库里最容易「看起来对、其实少删一批」
 * 的代码，而且它不碰数据库 —— 只要能按 id 翻页拿子节点就够。独立出来以后
 * 可以直接拿真 Postgres（PGlite）跑单测，见 test/purge-bottom-up.mjs。
 */
import { FileType } from './boolset';

/**
 * 单批删除的文件条数（对齐上游 `deleteBatchSize`）。
 *
 * 批太小 → 每条 SQL 一批的固定往返成本被放大（免费档单次跨区往返 ~250ms）；
 * 批太大 → 一次 `ANY(几千 id)` 的语句 + 实体行会吃掉 Worker 内存。2000 是
 * 上游在真实 PG 上量的折中值。
 */
export const DELETE_BATCH_SIZE = 2000;

/** 一次压栈的目录条数（对齐上游 `deleteDirBatchSize`）。 */
export const DELETE_DIR_BATCH_SIZE = 500;

/** 遍历需要的最小行形态（`FileRepo.listChildrenForDelete` 的返回）。 */
export interface DeleteNodeRow {
  id: number;
  type: number;
  is_symbolic: boolean;
}

/** 自底向上遍历的一帧：一批同级目录 + 子节点翻页游标 + 是否已翻完。 */
interface DeleteDirFrame {
  dirs: { id: number }[];
  afterId: number;
  done: boolean;
}

/**
 * 自底向上遍历一棵（或多棵）目录树，按批产出「可以删的 id」。
 *
 * 产出顺序即删除顺序：叶子文件先来，一个目录的所有后代替它产出完之后，才轮到
 * 这个目录自己。任何时刻中断，库里剩下的都是一棵结构完整的子树（父目录已经
 * 没了、子女还在的情况不会发生），重试能接着删。
 *
 * `list` 是「按父目录 + id 游标翻页拿子节点」的窄查询。翻页游标是跨父目录的
 * 全局 id，所以一批父目录的子节点混在一起翻，翻完 `afterId = 本页最后一行 id`。
 */
export async function* walkForDelete(
  list: (parentIds: number[], afterId: number, limit: number) => Promise<DeleteNodeRow[]>,
  roots: DeleteNodeRow[],
  batchSize = DELETE_BATCH_SIZE,
): AsyncGenerator<number[]> {
  const pending: number[] = [];
  const take = (): number[] => pending.splice(0, pending.length);
  // 攒够一批就返回「待 yield 的批」，由调用处按顺序 yield（生成器里不能从
  // 嵌套函数 yield）
  const push = (...ids: number[]): number[][] => {
    const batches: number[][] = [];
    for (const id of ids) {
      pending.push(id);
      if (pending.length >= batchSize) batches.push(take());
    }
    return batches;
  };

  const isRealDir = (node: DeleteNodeRow): boolean =>
    node.type === FileType.Folder && !node.is_symbolic;

  // 顶层节点之间、顶层与子树之间可能重复：用户同时勾选了一个目录和它里面的
  // 文件/子目录时就是这种形态（后台批量删除能造出来）。目录用一个 seen 集合
  // 挡住重复遍历（目录数量远少于文件，内存可控）；顶层叶子在开头就已经产出，
  // 后面翻页再遇到就跳过。
  const seenDirs = new Set<number>();
  const rootLeafIds = new Set(roots.filter((r) => !isRealDir(r)).map((r) => r.id));

  for (const batch of push(...roots.filter((r) => !isRealDir(r)).map((r) => r.id))) yield batch;

  const stack: DeleteDirFrame[] = [];
  const pushDirs = (dirs: { id: number }[]): void => {
    // 倒序压栈，出栈顺序才是正序
    for (let i = Math.ceil(dirs.length / DELETE_DIR_BATCH_SIZE) - 1; i >= 0; i--) {
      const frame: DeleteDirFrame = {
        dirs: [],
        afterId: 0,
        done: false,
      };
      for (const dir of dirs.slice(i * DELETE_DIR_BATCH_SIZE, (i + 1) * DELETE_DIR_BATCH_SIZE)) {
        if (seenDirs.has(dir.id)) continue;
        seenDirs.add(dir.id);
        frame.dirs.push(dir);
      }
      if (frame.dirs.length > 0) stack.push(frame);
    }
  };
  pushDirs(roots.filter(isRealDir).map((r) => ({ id: r.id })));

  while (stack.length > 0) {
    const top = stack[stack.length - 1]!;
    // 这一帧的子节点（含子目录）全部处理完 → 现在才删这一帧自己的目录行
    if (top.done) {
      stack.pop();
      for (const batch of push(...top.dirs.map((d) => d.id))) yield batch;
      continue;
    }

    const children = await list(
      top.dirs.map((d) => d.id),
      top.afterId,
      batchSize,
    );
    if (children.length < batchSize) top.done = true;
    else top.afterId = children[children.length - 1]!.id;

    const childDirs: { id: number }[] = [];
    const childLeaves: number[] = [];
    for (const child of children) {
      if (isRealDir(child)) childDirs.push({ id: child.id });
      else if (!rootLeafIds.has(child.id)) childLeaves.push(child.id);
    }
    for (const batch of push(...childLeaves)) yield batch;

    if (childDirs.length > 0) {
      pushDirs(childDirs);
    } else if (top.done) {
      stack.pop();
      for (const batch of push(...top.dirs.map((d) => d.id))) yield batch;
    }
  }

  if (pending.length > 0) yield take();
}
