/**
 * 头像的 Content-Type 白名单。
 *
 * `image/*` 前缀判断不够用：`image/svg+xml` 同样满足前缀，但浏览器把 SVG 当
 * **文档**解析，里面的 `<script>` 会在响应所属的源里执行。头像接口
 * （`GET /api/v4/user/avatar/:id`）是匿名可访问的，所以任何注册用户都能把
 * 恶意 SVG 传成头像，再把链接发给别人（包括管理员）—— 一点开就是同源 XSS，
 * 本站会话存在 localStorage 里，等于账号接管。`nosniff` 挡不住这种「显式声明
 * 为 image/svg+xml」的响应，全站也没有 CSP。
 *
 * 所以上传时按白名单收，读回时再按白名单发：老库里已经存下的 svg 读到后
 * 降级成 jpeg，浏览器只会显示裂图，不会执行。
 */
const AVATAR_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

/** 规范化（去参数、转小写）并校验；不是白名单里的位图返回 null。 */
export function avatarContentType(raw: string | null | undefined): string | null {
  const base = (raw ?? '').split(';')[0]!.trim().toLowerCase();
  return AVATAR_TYPES.has(base) ? base : null;
}

/** 读路径：白名单外的（含历史数据里的 svg / html）一律按 jpeg 返回。 */
export function storedAvatarContentType(raw: string | null | undefined): string {
  return avatarContentType(raw) ?? 'image/jpeg';
}

/** 头像扩展名，用于对象键。 */
export function avatarExtension(type: string): string {
  switch (type) {
    case 'image/png':
      return '.png';
    case 'image/webp':
      return '.webp';
    case 'image/gif':
      return '.gif';
    default:
      return '.jpg';
  }
}
