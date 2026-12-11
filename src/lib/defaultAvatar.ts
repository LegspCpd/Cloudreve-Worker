/**
 * 内置默认头像（SVG）。
 *
 * 为什么不再 302 去 gravatar：
 *   - gravatar 在中国大陆基本不可达，未上传头像的用户（尤其是 QQ / 第三方
 *     登录、邮箱是合成地址的用户）会全部变成破图 —— 用户看到的现象就是
 *     「很多头像加载不出来」；
 *   - 头像接口是首屏里被请求最多次的资源之一，走一次外网 302 + 一次外网
 *     图片，等于把每个 `img` 的失败概率叠到页面上；
 *   - 生成成本为零（纯字符串），而且不泄漏用户邮箱的 md5 给第三方。
 *
 * 几何/配色都对同一 seed 稳定：同一个人每次拿到的颜色和字母一致。
 */

/** 背景色候选（低饱和深色 + 白字，明暗两套主题下都清楚）。 */
const PALETTE = [
  ['#5B6B8C', '#FFFFFF'],
  ['#4E7A6A', '#FFFFFF'],
  ['#8C5B6B', '#FFFFFF'],
  ['#6B5B8C', '#FFFFFF'],
  ['#8C7A4E', '#FFFFFF'],
  ['#4E6E8C', '#FFFFFF'],
  ['#7A4E5B', '#FFFFFF'],
  ['#5B8C6E', '#FFFFFF'],
] as const;

/** XML 文本转义：昵称是用户可控的，直接拼进 SVG 会破结构。 */
function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** 稳定散列（FNV-1a 变体），只用于选颜色，不做安全用途。 */
function hashOf(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/**
 * 取头像上显示的那个字：昵称首字 → 邮箱首字 → `?`。
 *
 * 用 `Array.from` 而不是 `s[0]`：昵称可能是 emoji 或代理对，按 UTF-16 下标
 * 切会切出半个字符（渲染成方块）。
 */
export function avatarInitial(nickname?: string | null, email?: string | null): string {
  for (const candidate of [nickname, email]) {
    const trimmed = (candidate ?? '').trim();
    if (!trimmed) continue;
    const first = Array.from(trimmed)[0];
    if (first) return first.toUpperCase();
  }
  return '?';
}

/**
 * 生成默认头像 SVG。
 *
 * @param seed  稳定种子（用户 ID），决定配色
 * @param label 显示的字（见 avatarInitial）
 * @param size  画布边长，默认 200（对齐 `avatar_size_l`）
 */
export function defaultAvatarSvg(seed: string, label: string, size = 200): string {
  const [bg, fg] = PALETTE[hashOf(seed) % PALETTE.length]!;
  const text = escapeXml(label);
  // 字号按字数粗调：单字大一点，两个字母略小，3 个及以上再缩。
  const chars = Array.from(label).length;
  const fontSize = chars <= 1 ? Math.round(size * 0.46) : chars === 2 ? Math.round(size * 0.36) : Math.round(size * 0.28);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" role="img">` +
    `<rect width="${size}" height="${size}" fill="${bg}"/>` +
    `<text x="50%" y="50%" fill="${fg}" font-family="system-ui,-apple-system,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif" ` +
    `font-size="${fontSize}" font-weight="500" text-anchor="middle" dominant-baseline="central">${text}</text>` +
    `</svg>`
  );
}
