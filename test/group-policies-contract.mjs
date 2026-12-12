// groupPolicies 的一致性契约。
// 原来空结果时按「调用方传没传 user」分叉：不传 → [默认策略]，传了 → []，
// 于是同一个用户在两个入口看到两份不同的策略集（上传放行的策略与列表展示
// 的对不上，且兜底会把用户本不该有的默认策略当成「允许」）。
// 跑法：npm run test:group-policies
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(path.join(ROOT, 'src/services/context.ts'), 'utf8');

let passed = 0; let failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
}
/** 去掉注释行：说明文字里会引用旧代码，不能当成实现。 */
const codeOnly = (s) =>
  s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

const i = src.indexOf('async groupPolicies(');
const body = codeOnly(src.slice(i, src.indexOf('async assertPolicyAllowed(')));
check('groupPolicies 切片非空', body.length > 0);

// 1) 空结果不再按 user 参数分叉
check('空结果分支不再依赖 user 参数', !/if\s*\(!user\)\s*return/.test(body));

// 2) 空结果统一回落到默认链
check('空结果回落到 resolvePolicy(null)', /return \[await this\.resolvePolicy\(null\)\];/.test(body));

// 3) 全方法体只允许一处 resolvePolicy(null) 兜底（不能两处各自为政）
{
  const n = (body.match(/resolvePolicy\(null\)/g) || []).length;
  check('兜底只有一处', n === 1, 'found ' + n);
}

// 4) assertPolicyAllowed 必须基于当前用户（不能无参落入兜底）
{
  const a = src.indexOf('async assertPolicyAllowed(');
  const fn = codeOnly(src.slice(a, src.indexOf('pickPreferredPolicy(', a)));
  check('assertPolicyAllowed 传当前用户', /groupPolicies\(this\.requireUser\(\)\)/.test(fn));
  check('assertPolicyAllowed 不再无参调用', !/groupPolicies\(\)/.test(fn));
}

// 5) resolvePolicy(null) 自己仍保留默认链兜底（否则上面的回落会抛错）
{
  const r = src.indexOf('async resolvePolicy(');
  const fn = codeOnly(src.slice(r, src.indexOf('async groupPolicies(', r)));
  check('resolvePolicy 有 defaultPolicy 兜底', /defaultPolicy\(\)/.test(fn));
  check('resolvePolicy 兜底时抛明确错误', /No storage policy is configured/.test(fn));
}

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
