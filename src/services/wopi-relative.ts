/**
 * WOPI 相关的纯函数。抽出来只为一件事：`routes/file.ts` 里拿不到单测
 * （那个模块一 import 就要把整个 Hono 应用拉起来，Node 里跑不动）。
 *
 * 规则出自微软 WOPI 文档的 `X-WOPI-SuggestedTarget`：
 *   - 带前导 `*` 表示「可以换扩展名」，星号本身不是文件名的一部分；
 *   - 只给扩展名（`.xlsx`）= 保留原名主体、只换后缀；
 *   - 给完整名字 = 直接用它；
 *   - 什么都没给 = 自己造一个副本名，绝不能回落到原名（那等于覆盖原文件）。
 */
export function relativeTargetName(current: string, suggestedRaw: string): string {
  const suggested = suggestedRaw.replace(/^\*+/, '').trim();
  if (!suggested) {
    // 没给建议名就补一个「(copy)」，避免直接覆盖原文件
    const dot = current.lastIndexOf('.');
    return dot > 0 ? `${current.slice(0, dot)} (copy)${current.slice(dot)}` : `${current} (copy)`;
  }
  if (suggested.startsWith('.') && !suggested.includes('/', 1)) {
    const dot = current.lastIndexOf('.');
    const base = dot > 0 ? current.slice(0, dot) : current;
    return `${base}${suggested}`;
  }
  return suggested;
}
