// 分享有效性判定的行为契约（真实执行纯函数）。
//
// 这四个函数决定「一个分享能不能被打开」，是分享链路上唯一的裁决点：
//   isShareExpired  过期 / 次数用尽
//   isShareInvalid  过期之外：分享者被禁、组无 Share 权限、源文件被删
//   shareAclAllows  白名单
//   normalizeShareAcl  外部输入清洗
//
// 跑法：npm run test:share-rules
import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(ROOT, '.tmpbuild', 'sharerules');
mkdirSync(dir, { recursive: true });
const out = path.join(dir, 'shareRules.mjs');
await build({
  entryPoints: [path.join(ROOT, 'src/services/share-rules.ts')],
  bundle: true, format: 'esm', platform: 'node', target: 'node20',
  outfile: out, logLevel: 'silent',
});
const M = await import(pathToFileURL(out).href);

let passed = 0; let failed = 0;
const check = (label, ok, detail) => {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
};

const D = (ms) => new Date(Date.now() + ms);
const share = (o = {}) => ({ expires: null, remain_downloads: null, ...o });
const file = (o = {}) => ({ id: 10, file_children: 5, owner_id: 1, type: 0, ...o });
const user = (o = {}) => ({ id: 1, status: 'active', group_users: 2, ...o });
// GroupPermission.Share 是**位序号** 2（见 lib/boolset.ts:81），位值是 1 << 2 = 4。
// BoolSet 用 '1'/'0' 串表示，所以 permissions 传 "4" 才是「只有 Share 位」。
const ShareBit = 1 << 2;

// --- isShareExpired ---
check('无过期无次数限制 -> 不过期', M.isShareExpired(share()) === false);
check('过期时间已过 -> 过期', M.isShareExpired(share({ expires: D(-1000) })) === true);
check('过期时间未到 -> 不过期', M.isShareExpired(share({ expires: D(60000) })) === false);
check('剩余次数为 0 -> 过期', M.isShareExpired(share({ remain_downloads: 0 })) === true);
check('剩余次数为负 -> 过期', M.isShareExpired(share({ remain_downloads: -1 })) === true);
check('剩余次数为正 -> 不过期', M.isShareExpired(share({ remain_downloads: 3 })) === false);
check('剩余次数为 null（不限）-> 不过期', M.isShareExpired(share({ remain_downloads: null })) === false);

// --- isShareInvalid ---
const okGroup = { id: 2, permissions: String(ShareBit) };
check('全部正常 -> 有效', M.isShareInvalid(share(), file(), user(), okGroup) === false);
check('已过期 -> 无效', M.isShareInvalid(share({ expires: D(-1) }), file(), user(), okGroup) === true);
check('分享者不存在 -> 无效', M.isShareInvalid(share(), file(), null, okGroup) === true);
check('分享者被封禁 -> 无效', M.isShareInvalid(share(), file(), user({ status: 'banned' }), okGroup) === true);
check('组为空 -> 无效', M.isShareInvalid(share(), file(), user(), null) === true);
check('组无 Share 权限 -> 无效', M.isShareInvalid(share(), file(), user(), { id: 2, permissions: '0' }) === true);
check('不传组时跳过权限检查 -> 有效', M.isShareInvalid(share(), file(), user()) === false);
check('源文件为 null -> 无效', M.isShareInvalid(share(), null, user(), okGroup) === true);
check('源是根目录（file_children=null）-> 无效', M.isShareInvalid(share(), file({ file_children: null }), user(), okGroup) === true);
check('源属主与分享者不符 -> 无效', M.isShareInvalid(share(), file({ owner_id: 99 }), user(), okGroup) === true);

// --- shareAclAllows ---
const owner = 1, viewer = 7, guestGroup = 3;
check('无白名单 -> 放行所有人', M.shareAclAllows(undefined, { id: viewer }, owner) === true);
check('空白名单 -> 放行', M.shareAclAllows({ users: [], groups: [] }, { id: viewer }, owner) === true);
check('匿名访客 + 有白名单 -> 拒绝', M.shareAclAllows({ users: [7] }, null, owner) === false);
check('属主自己 -> 放行（不在名单也行）', M.shareAclAllows({ users: [7] }, { id: owner }, owner) === true);
check('在用户名单 -> 放行', M.shareAclAllows({ users: [7] }, { id: viewer }, owner) === true);
check('不在用户名单 -> 拒绝', M.shareAclAllows({ users: [8] }, { id: viewer }, owner) === false);
check('在组名单 -> 放行', M.shareAclAllows({ groups: [guestGroup] }, { id: viewer, groupId: guestGroup }, owner) === true);
check('不在组名单 -> 拒绝', M.shareAclAllows({ groups: [99] }, { id: viewer, groupId: guestGroup }, owner) === false);
check('只有组名单、访客无 groupId -> 拒绝', M.shareAclAllows({ groups: [3] }, { id: viewer }, owner) === false);

// --- normalizeShareAcl ---
check('非对象 -> undefined', M.normalizeShareAcl('x') === undefined);
check('null -> undefined', M.normalizeShareAcl(null) === undefined);
{
  const r = M.normalizeShareAcl({ users: [1, '2', 2, 0, -5, 'abc', null], groups: [3] });
  check('清洗掉非正整数与重复', JSON.stringify(r.users) === '[1,2]', JSON.stringify(r.users));
  check('组数组保留', JSON.stringify(r.groups) === '[3]');
}
{
  const r = M.normalizeShareAcl({ users: Array.from({ length: 300 }, (_, i) => i + 1) });
  check('用户名单截断到 200', r.users.length === 200, 'len=' + r.users.length);
}
// 两个数组都为空时返回 undefined（语义 = 「没配白名单」），不是空对象。
check('两个数组都空 -> undefined', M.normalizeShareAcl({}) === undefined);
check('只有空 users -> undefined', M.normalizeShareAcl({ users: [] }) === undefined);
check('groups 非数组时按空处理', M.normalizeShareAcl({ users: [5], groups: 'x' }).groups.length === 0);

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
