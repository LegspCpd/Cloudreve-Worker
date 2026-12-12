/**
 * 路径解码工具。
 *
 * 为什么需要：URI.path 是 URL 编码形式（`URI.parse` 里 `new URL()` 会把
 * 空格等编码进 pathname）。这条编码形式若一路带进 `{path}` 魔法变量，
 * 物理路径就变成 `music/Windows%20XP%20OBE...`（%20 字面）——
 * OneDrive/Graph 这类按名字寻址的驱动，读写两侧的解码层数对不上，
 * 上传成功、打开 404（生产实测：音频文件打不开）。
 */

/**
 * 按段解码 URL 编码，失败保留原段。
 *
 * decode 一次不是幂等操作，策略是「能解就解、解不动保留」：
 *   - `music/Windows%20XP`      → `music/Windows XP`（还原真名）
 *   - `50%25off`                → `50%off`（真名本身含 % 的正确编码形式）
 *   - `50%off`（真名裸含百分号） → decode 抛错，保留原样
 */
/** 不能被解码的「结构性字符」的百分号转义（大小写都算）。 */
const STRUCTURAL_ESCAPES = /%(?:2f|2e|5c)/gi;

export function safeDecodePath(path: string): string {
  return path
    .split('/')
    .map((seg) => {
      if (!seg.includes('%')) return seg;
      // ⚠️ 只解码「非结构性」字符。
      //
      // 本函数按 `/` 切段后逐段解码，但**解码前是段、解码后可能不是段**：
      // 文件名里合法的字面量 `a%2Fb.txt`（`validateName` 只禁字面 `/`，
      // 不禁 `%2F`）会被解成 `a/b.txt`，凭空多出一级目录 —— 对象键层级
      // 与库里的路径结构对不上，按名字寻址的驱动（OneDrive/Graph）写入与
      // 读取落在不同位置。`%2E`（`.`）同理会让 `%2E%2E` 变成 `..`。
      //
      // 做法：把结构性转义切出来原样保留（不参与解码），其余部分照常解码。
      // 既保留「真名含 % 能还原」的初衷（`50%25off` → `50%off`），
      // 又不改变路径结构，也不改变字面量的大小写。
      const parts: string[] = [];
      let rest = seg;
      let guard = 0;
      for (;;) {
        STRUCTURAL_ESCAPES.lastIndex = 0;
        const m = STRUCTURAL_ESCAPES.exec(rest);
        if (!m) break;
        parts.push(decodeSafe(rest.slice(0, m.index)));
        // ⚠️ 原样保留大小写，不要 toUpperCase()。
        //
        // 「不解码」的语义是保持字节不变；一旦归一化成 %2F，字面名为
        // `x%2fy.txt` 的文件就会以 `x%2Fy.txt` 去寻址，而库里存的是小写
        // ——对象落在与文件行不同的键上，读写两侧再次错位（正是本函数要修的
        // 那类问题）。只跳过解码，不碰原始大小写。
        parts.push(m[0]);
        rest = rest.slice(m.index + m[0].length);
        if (++guard > 64) break; // 防御：异常长的输入不至于死循环
      }
      parts.push(decodeSafe(rest));
      return parts.join('');
    })
    .join('/');
}

/** 解一段不含结构性转义的文本；失败保留原样（真名裸含 % 的情况）。 */
function decodeSafe(text: string): string {
  if (!text.includes('%')) return text;
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}
