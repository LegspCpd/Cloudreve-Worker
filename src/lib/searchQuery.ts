/**
 * URI 搜索参数解析。对应上游 `pkg/filemanager/fs/uri.go` 的
 * `SearchParameters()` + `inventory/file_utils.go` 的 `searchQuery()`。
 *
 * 背景：官方前端的「高级搜索」（AdvanceSearch.tsx）把条件编进 URI 查询串再
 * 调 `/file/list`：
 *
 *   cloudreve://my/相册?name=*.png&name=*.jpg&name_op_or&case_folding&type=0&size_gte=1024
 *
 * 此前 `/file/list` 完全忽略这些参数，用户提交后看到的是原目录全部内容。
 * 这里的职责只有一件事：把 URLSearchParams 变成结构化过滤器，供
 * `FileRepo.searchUnder` 拼 SQL。任何一项都没有时返回 null（走普通列表）。
 */

import { SearchQueryKeys } from '../services/uri';

/** 单个文件名条件。`pattern` 已按上游语义转成 SQL LIKE 模式。 */
export interface NameFilter {
  pattern: string;
  /** true = 用户用引号包起来，要求整段包含（LIKE 前后加 %，通配符转义） */
  quoted: boolean;
}

export interface MetaFilter {
  key: string;
  value: string;
  exact: boolean;
}

export interface SearchFilters {
  names: NameFilter[];
  nameOpOr: boolean;
  caseFolding: boolean;
  /** 0=file 1=folder；前端传数字 */
  type: number | null;
  metas: MetaFilter[];
  sizeGte: number | null;
  sizeLte: number | null;
  /** Unix 秒 */
  createdGte: number | null;
  createdLte: number | null;
  updatedGte: number | null;
  updatedLte: number | null;
}

/** 转义 LIKE 的通配符（% 和 _），让用户输入按字面匹配。 */
function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/**
 * 文件名条件 → LIKE 模式。语义照抄上游 `file_utils.go:36-56`：
 *   - `"..."` 引号包住 → 包含匹配；
 *   - 含 `*` → 通配符转 %；首尾都不是 % 时再包一层 %…%（上游行为，
 *     `*.png` 就保持 `%.png`，不会变成 `%%.png%`）；
 *   - 其余 → 包含匹配。
 * case_folding 只影响「包含」分支（上游 ContainsFold），通配分支用
 * 大小写敏感的 LIKE，与上游一致。
 */
export function buildNamePattern(raw: string, caseFolding: boolean): NameFilter {
  const item = raw.trim();
  if (item.length >= 2 && item.startsWith('"') && item.endsWith('"')) {
    return { pattern: `%${escapeLike(item.slice(1, -1))}%`, quoted: true };
  }
  if (item.includes('*')) {
    // 先转义字面 % _，再把 * 换成通配 %
    let pattern = escapeLike(item).replaceAll('*', '%');
    if (!pattern.startsWith('%') && !pattern.endsWith('%')) {
      pattern = `%${pattern}%`;
    }
    return { pattern, quoted: false };
  }
  return { pattern: `%${escapeLike(item)}%`, quoted: false };
}

function parseUnix(value: string | null): number | null {
  if (!value) return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}

function parseType(value: string | null): number | null {
  if (!value) return null;
  const v = value.trim().toLowerCase();
  if (v === 'file' || v === '0') return 0;
  if (v === 'folder' || v === '1') return 1;
  return null;
}

/**
 * 从 URI query 解析搜索条件。没有任何搜索键时返回 null。
 * 解析失败的项直接忽略（上游也是 parse 失败就跳过该条件）。
 */
export function parseSearchFilters(q: URLSearchParams): SearchFilters | null {
  const K = SearchQueryKeys;
  const names = q.getAll(K.name).filter((v) => v.trim() !== '');
  const hasNameOp = q.has(K.nameOpOr) || q.has(K.useOr);
  const caseFolding = q.has(K.caseFolding);
  const type = parseType(q.get(K.type));

  const metas: MetaFilter[] = [];
  for (const [key, value] of q.entries()) {
    if (key.startsWith(K.exactMetaPrefix)) {
      metas.push({ key: key.slice(K.exactMetaPrefix.length), value, exact: true });
    } else if (key.startsWith(K.metaPrefix)) {
      metas.push({ key: key.slice(K.metaPrefix.length), value, exact: false });
    }
  }

  const sizeGte = parseUnix(q.get(K.sizeGte));
  const sizeLte = parseUnix(q.get(K.sizeLte));
  const createdGte = parseUnix(q.get(K.createdGte));
  const createdLte = parseUnix(q.get(K.createdLte));
  const updatedGte = parseUnix(q.get(K.updatedGte));
  const updatedLte = parseUnix(q.get(K.updatedLte));

  const hasAny =
    names.length > 0 ||
    hasNameOp ||
    caseFolding ||
    type !== null ||
    metas.length > 0 ||
    sizeGte !== null ||
    sizeLte !== null ||
    createdGte !== null ||
    createdLte !== null ||
    updatedGte !== null ||
    updatedLte !== null;

  if (!hasAny) return null;

  return {
    names: names.map((n) => buildNamePattern(n, caseFolding)),
    nameOpOr: hasNameOp,
    caseFolding,
    type,
    metas,
    sizeGte,
    sizeLte,
    createdGte,
    createdLte,
    updatedGte,
    updatedLte,
  };
}
