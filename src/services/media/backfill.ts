/**
 * 存量文件的媒体元数据补扫。
 *
 * `hookMediaMeta` 只在上传完成时触发一次，所以「功能上线前传的文件」永远
 * 没有元数据。这里按 id 升序扫「有实体、没写过任何 metadata 的媒体文件」，
 * 抽完写库；扫完一批再调一次即可（接口一次最多 200 个，避免单请求超时）。
 */
import type { AppContext } from '../context';
import type { FileRow } from '../../db/types';
import { probeAndStore } from './indexer';

/**
 * 需要补扫的扩展名。与 indexer 的三张表保持一致：
 * 图片走 EXIF、音频走 ID3/M4A、视频走 MP4 头尾解析。
 */
const MEDIA_EXT_RE = '\\.(jpe?g|mp3|m4a|aac|alac|mp4|m4v|mov|3gp|3g2)$';

export interface BackfillResult {
  /** 本批取到的候选文件数 */
  scanned: number;
  /** 真的写入了元数据的文件数 */
  updated: number;
  /** 写入的 metadata 行数 */
  rows: number;
  /** 失败（远端读取异常等）的文件数 */
  failed: number;
  /** 还有多少候选文件没扫（0 表示扫完了） */
  remaining: number;
  /** 本批扫过的最大 file id，下一批从这里往后（排查用） */
  lastId: number;
}

export async function backfillMediaMeta(
  ctx: AppContext,
  opts: { limit?: number; afterId?: number; force?: boolean } = {},
): Promise<BackfillResult> {
  const limit = Math.min(Math.max(Number(opts.limit ?? 20) || 20, 1), 200);
  const afterId = Math.max(Number(opts.afterId ?? 0) || 0, 0);
  // force：连「已经写过 metadata」的文件也重抽。
  // 默认只扫「从没抽过」的 —— 但后来才打开某个开关（比如先开 ffprobe、
  // 后开 exif）时，那批文件早就有 metadata 行了，默认补扫永远轮不到它们。
  // 用 force 从头重扫一遍，probeAndStore 是覆盖写，不会产生重复行。
  const force = opts.force === true;

  // 「没写过任何 metadata」= 从没被抽过。已抽过但字段不全的（比如后来才
  // 打开 exif 开关）要靠 force 才进得来 —— 否则会变成每次扫全库，且无法判断
  // 「抽过但确实没数据」和「没抽过」。
  const rows = (await ctx.sql`
    SELECT * FROM files f
    WHERE f.type = 0
      AND f.primary_entity IS NOT NULL
      AND f.file_children IS NOT NULL
      AND f.id > ${afterId}
      AND lower(f.name) ~ ${MEDIA_EXT_RE}
      AND (${force}::boolean OR NOT EXISTS (SELECT 1 FROM metadata m WHERE m.file_id = f.id))
    ORDER BY f.id
    LIMIT ${limit}
  `) as unknown as FileRow[];

  let updated = 0;
  let written = 0;
  let failed = 0;
  for (const file of rows) {
    try {
      const n = await probeAndStore(ctx, file);
      written += n;
      if (n > 0) updated++;
    } catch (e) {
      failed++;
      console.error('media backfill failed for file %s (%s)', file.id, file.name, e);
    }
  }

  const lastId = rows.length > 0 ? rows[rows.length - 1]!.id : afterId;
  const left = (await ctx.sql`
    SELECT count(*)::int AS n FROM files f
    WHERE f.type = 0
      AND f.primary_entity IS NOT NULL
      AND f.file_children IS NOT NULL
      AND f.id > ${lastId}
      AND lower(f.name) ~ ${MEDIA_EXT_RE}
      AND (${force}::boolean OR NOT EXISTS (SELECT 1 FROM metadata m WHERE m.file_id = f.id))
  `) as unknown as Array<{ n: number }>;

  return {
    scanned: rows.length,
    updated,
    rows: written,
    failed,
    remaining: Number(left[0]?.n ?? 0),
    lastId,
  };
}
