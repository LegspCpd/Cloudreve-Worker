/**
 * 存储策略里的「文件名能不能要」判定：扩展名黑白名单 + 名称正则。
 *
 * 原来这段逻辑只写在 `UploadService.createSession` 里，于是只有「新建上传会话」
 * 这一条入口受约束，其它落地入口全绕过去了：
 *   - WebDAV `PUT` 新建文件（先 `fs.create` 再 `overwriteContent`）；
 *   - 重命名（把 `a.txt` 改名成 `a.exe`）；
 *   - COPY / MOVE 带改名（WebDAV `Destination` 换了个名字）。
 * 管理员设的 `.exe` 黑名单只要「先传成 .txt 再改名」就完全失效。
 *
 * 现在四条入口共用这一份实现。策略对象直接传 `StoragePolicyRow`（或它的
 * `settings`），没有策略/没配约束时是空操作。
 */
import { AppError, CodeFileTypeNotAllowed } from './errors';
import { compileUserPattern, testUserPattern } from './safeRegex';
import { extOf } from './mime';
import type { PolicySetting } from '../db/types';

/** 名字被判为不允许时抛的策略错误（40050，路由层映射成 403）。 */
function denied(message: string): AppError {
  return new AppError(CodeFileTypeNotAllowed, message);
}

/** 扩展名黑白名单。 */
function assertExtension(settings: PolicySetting, name: string): void {
  const list = settings.file_type;
  if (!Array.isArray(list) || list.length === 0) return;
  const ext = extOf(name).replace(/^\./, '').toLowerCase();
  const listed = list.map((e) => e.replace(/^\./, '').toLowerCase());
  const isDenyList = settings.is_file_type_deny_list === true;
  if (isDenyList ? listed.includes(ext) : !listed.includes(ext)) {
    throw denied(`File type "${ext}" is not allowed by this policy`);
  }
}

/** 名称正则。主体（文件名）由用户控制，所以编译与执行都走上限版本。 */
function assertNameRegexp(settings: PolicySetting, name: string): void {
  const pattern = settings.file_regexp;
  if (!pattern) return;
  const re = compileUserPattern(pattern);
  const matches = re ? testUserPattern(re, name) : false;
  if (settings.is_name_regexp_deny_list ? matches : !matches) {
    throw denied('File name is not allowed by this policy');
  }
}

/**
 * 按策略校验文件名（扩展名 + 名称正则）。不通过抛 40050。
 *
 * `policy` 接受整行策略对象或它的 `settings` 字段；`null` / `undefined` 视作
 * 未配置约束（与 `resolvePolicy` 找不到策略时的行为一致）。
 */
export function assertPolicyNameAllowed(
  policy: { settings?: PolicySetting | null } | PolicySetting | null | undefined,
  name: string,
): void {
  if (!policy) return;
  const settings: PolicySetting = Object.prototype.hasOwnProperty.call(policy, 'settings')
    ? ((policy as { settings?: PolicySetting | null }).settings ?? {})
    : (policy as PolicySetting);
  assertExtension(settings, name);
  assertNameRegexp(settings, name);
}
