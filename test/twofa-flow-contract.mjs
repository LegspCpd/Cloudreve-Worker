// 2FA 登录第二步的安全契约。
// 关键：这个会话是「密码已过、还差第二步」的凭据，必须**真的**校验 OTP。
// 原实现是 `if (user.two_factor_secret && !validate)` —— 用户在等待期间关掉 2FA
// （本人或管理员强制清除）后条件短路成 false，持 session_id 即可免码登录。
// 跑法：npm run test:2fa-flow
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(path.join(ROOT, 'src/services/user.ts'), 'utf8');

let passed = 0; let failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
}
const codeOnly = (s) =>
  s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

const i = src.indexOf('async login2FA(');
const fn = codeOnly(src.slice(i, src.indexOf('async completeLogin(', i)));
check('login2FA 切片非空', fn.length > 0);

// 1) 不能出现「secret 存在才校验」这种短路
check(
  '不存在 if(secret && !validate) 短路写法',
  !/if\s*\(\s*user\.two_factor_secret\s*&&/.test(fn),
  '仍在用 && 短路，secret 为空时会跳过校验',
);

// 2) secret 缺失必须拒绝（而不是放行）
check('secret 缺失时走拒绝分支', /if\s*\(\s*!user\.two_factor_secret\s*\)/.test(fn));
check('  → 清掉一次性会话', /delete\(`user_2fa_/.test(fn));
check('  → 抛错而不是 return token', /throw new AppError/.test(fn));

// 3) 正常路径：必须无条件校验 OTP
// 校验仍然是无条件的，只是换成了会**消费时间片**的 consumeTotp
// （同一个码不能用两次，见 test/totp-replay-contract.mjs）。
check(
  '无条件校验并消费 TOTP',
  /await this\.consumeTotp\(uid, otp, user\.two_factor_secret\)/.test(fn),
  '登录 2FA 必须真的校验验证码',
);

// 4) 校验通过后才删会话并签发（顺序不能反）
{
  const delAt = fn.indexOf('delete(`user_2fa_');
  const lastDel = fn.lastIndexOf('delete(`user_2fa_');
  const returnAt = fn.indexOf('completeLogin(');
  check('签发 token 前删掉了会话', lastDel >= 0 && returnAt > lastDel, 'del@' + lastDel + ' return@' + returnAt);
  check('拒绝分支也在删会话（两处）', delAt >= 0 && lastDel > delAt);
}

// 5) 所有失败路径都要留审计（否则爆破无迹可查）
{
  const audits = (fn.match(/logAudit\(this\.ctx, 'user_login_failed'/g) || []).length;
  check('至少两处失败审计（2fa 关掉 / 验证码错）', audits >= 2, 'found ' + audits);
}

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
