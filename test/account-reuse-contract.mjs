// 「按邮箱复用账号」这条路径的封禁检查契约 —— 跨 OIDC 与社交登录两个模块。
// 两者都是：create 撞唯一约束 → byEmail 取回已有行 → 直接登录。
// byEmail / byEmailWithGroup 都只过滤 deleted_at、不看 status，
// 所以复用前必须自己判，否则封禁账号可绕过。
// 跑法：npm run test:account-reuse
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');
const codeOnly = (s) =>
  s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

let passed = 0; let failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
}

// 事实前提：两个 by* 查询都不过滤 status
{
  const repo = read('src/db/repo.ts');
  for (const name of ['async byEmail(', 'async byEmailWithGroup(']) {
    const i = repo.indexOf(name);
    const head = i < 0 ? '' : repo.slice(i, i + 300).split('\n').slice(0, 5).join('\n');
    check(name + ' 存在且不按 status 过滤', i >= 0 && !/status/.test(head));
  }
}

// 两个模块的「注册冲突复用」分支都要判 status
const cases = [
  ['src/services/oidc.ts', 'const again = emailVerified ?', 'again', 'oidc'],
  ['src/services/social.ts', 'const again = await ctx.users.byEmailWithGroup', 'again', 'social'],
];
for (const [file, anchor, varName, tag] of cases) {
  const code = codeOnly(read(file));
  const i = code.indexOf(anchor);
  check(tag + ' 找到注册冲突复用分支', i >= 0);
  const block = i < 0 ? '' : code.slice(i, i + 900);
  check(tag + ' 复用分支判了 status',
    new RegExp(varName + "\\.status !== 'active'").test(block));
  const checkAt = block.search(new RegExp(varName + "\\.status !== 'active'"));
  const assignAt = block.indexOf('user = ' + varName);
  check(tag + ' 状态检查在赋值之前', checkAt >= 0 && assignAt > checkAt,
    'check@' + checkAt + ' assign@' + assignAt);
  check(tag + ' 抛 CodeUserBaned', /CodeUserBaned/.test(block));
  check(tag + ' 失败留审计', /logAudit\(ctx, 'user_login_failed'/.test(block));
}

// 两处 reason 要能区分来源，便于审计排查
{
  check('OIDC 审计 reason 可区分', read('src/services/oidc.ts').includes('oidc_register_conflict_inactive'));
  check('社交审计 reason 可区分', read('src/services/social.ts').includes('social_register_conflict_inactive'));
}

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
