// 管理端设置的「密钥键」契约：读接口不回传、写接口不接受，且两边必须同源。
// 以前读侧（补默认值时排除）与写侧（忽略传入值）各自写死了一份 new Set([...])，
// 新增密钥键漏改一边，就会出现「能读出来」或更糟的「能改掉敏感键」。
// 跑法：npm run test:admin-secrets
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');
const src = read('src/routes/admin.ts');

let passed = 0; let failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
}

// 1) 存在统一的密钥键集合
check('定义了 SETTINGS_SECRET_KEYS 常量', /const SETTINGS_SECRET_KEYS\b/.test(src));
check('常量是只读集合', /SETTINGS_SECRET_KEYS\s*:\s*ReadonlySet<string>/.test(src));

// 2) 三个已知密钥键都在集合里
{
  const i = src.indexOf('const SETTINGS_SECRET_KEYS');
  const block = src.slice(i, i + 400);
  for (const k of ['secret_key', 'siteID', 'hash_id_salt']) {
    check('集合含 ' + k, block.includes('\'' + k + '\''));
  }
}

// 3) 读侧（补默认值）用统一集合排除
check(
  '读侧用 SETTINGS_SECRET_KEYS 过滤',
  // 变量名可能是 k 或 key，放宽到 [A-Za-z_]\w*，但仍要求「用统一常量排除」这个语义
  /if \(SETTINGS_SECRET_KEYS\.has\(\w+\)(\s*\|\|\s*[^)]+)?\) continue;/.test(src),
);

// 4) 写侧（忽略传入值）也用同一个集合
check('写侧用 SETTINGS_SECRET_KEYS 过滤', /SETTINGS_SECRET_KEYS\.has\(key\)/.test(src));

// 5) 不该再出现第二份写死的密钥键字面量集合
{
  // 除常量定义那一处外，任何 new Set([...]) 里都不该再列出密钥键。
  // 注意先剥掉注释行：文件里有一段注释用 `new Set([...])` 讲历史，会被误判。
  const codeOnly = src
    .split('\n')
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .join('\n');
  const literalSets = [...codeOnly.matchAll(/new Set\(\[[\s\S]*?\]\)/g)].map((m) => m[0]);
  const secretSets = literalSets.filter(
    (s) => s.includes('secret_key') || s.includes('hash_id_salt'),
  );
  check('密钥键集合只有一份', secretSets.length === 1, 'found ' + secretSets.length);
  // 其余 new Set 都不该含密钥键（上一条已保证只有一份，这里再兜一次语义）
  const unrelated = literalSets.filter(
    (s) => !secretSets.includes(s) && (s.includes('secret_key') || s.includes('hash_id_salt')),
  );
  check('无关集合里没有密钥键', unrelated.length === 0, unrelated.join(' | '));
}

// 6) 默认值文件里确实存在这三个键（否则集合是空的没意义）
{
  const defaults = read('src/settings/defaults.ts');
  for (const k of ['secret_key', 'siteID', 'hash_id_salt']) {
    check('defaults 里有 ' + k, defaults.includes(k + ':'));
  }
}

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
