// OIDC 登录的「封禁不可绕过」契约。
// 背景：`byEmail` 只按 email + deleted_at 过滤，**不看 status**。
// 自动注册撞唯一约束后复用已有账号时若不判 status，被封禁的账号就能靠
// OIDC 重新拿到 token —— 等于绕过封禁。
// 跑法：npm run test:oidc-status
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(path.join(ROOT, 'src/services/oidc.ts'), 'utf8');
const repo = readFileSync(path.join(ROOT, 'src/db/repo.ts'), 'utf8');

let passed = 0; let failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
}
const codeOnly = (s) =>
  s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
const code = codeOnly(src);

// 0) 事实前提：byEmail 确实不过滤 status（否则这个契约就没意义）
{
  const i = repo.indexOf('async byEmail(email: string)');
  const fn = repo.slice(i, i + 400);
  check('byEmail 不按 status 过滤（前提成立）', !/status/.test(fn.split('\n').slice(0, 6).join('\n')));
  check('byEmail 只过滤 deleted_at', /deleted_at IS NULL/.test(fn));
}

// 1) 三条复用/登录路径都必须判 status === 'active'
{
  const n = (code.match(/status !== 'active'/g) || []).length;
  check('至少有 3 处 status 检查（已绑定/邮箱关联/注册冲突）', n >= 3, 'found ' + n);
}

// 2) 注册冲突复用分支里必须有状态检查，且在复用之前
{
  const i = code.indexOf('const again = emailVerified ?');
  check('找到注册冲突复用分支', i >= 0);
  const block = code.slice(i, i + 900);
  check('复用分支判了 status', /again\.status !== 'active'/.test(block));
  const checkAt = block.indexOf("again.status !== 'active'");
  const assignAt = block.indexOf('user = again');
  check('状态检查在复用之前', checkAt >= 0 && assignAt > checkAt, 'check@' + checkAt + ' assign@' + assignAt);
}

// 3) 被封禁时必须抛 CodeUserBaned 且留审计（不能静默放过）
{
  const i = code.indexOf('const again = emailVerified ?');
  const block = code.slice(i, i + 900);
  check('抛 CodeUserBaned', /CodeUserBaned/.test(block));
  check('失败留审计', /logAudit\(ctx, 'user_login_failed'/.test(block));
}

// 4) 未验签模式下不允许建号（既有的硬约束不能被改掉）
check('未验签模式禁止建号', /if \(unsignedMode\)/.test(code) && /cannot create accounts/.test(code));

// 5) 按邮箱自动关联必须同时满足「邮箱已验证 + 显式开关」
check('邮箱关联需 email_verified', /email_verified === true/.test(code));
check('邮箱关联需显式开关', /oidc_auto_link_by_email/.test(code));

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
