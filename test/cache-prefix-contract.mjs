// 缓存清单的「前缀必须能真的匹配到键」契约。
//
// ⚠️ 关键机制：kvRouter 的 list() 会把**角色前缀**叠到调用方传的 prefix 前面
// （kvRouter.ts case 'list'）。所以 cacheRegistry 里的 prefix 是「角色之后的
// 那一段」，写成 'session:' 实际会查 'session:session:*'，永远匹配不到
// 'session:oauth_code_xxx' 这类真实键。
//
// 跑法：npm run test:cache-prefix
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { mkdirSync, rmSync, readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dir = path.join(ROOT, '.tmpbuild', 'cacheprefix');
mkdirSync(dir, { recursive: true });
const out = path.join(dir, 'cacheWarmer.mjs');
await build({
  entryPoints: [path.join(ROOT, 'src/services/cacheWarmer.ts')],
  bundle: true, format: 'esm', platform: 'node', target: 'node20',
  outfile: out, logLevel: 'silent',
  alias: { '@neondatabase/serverless': path.join(dir, 'neon-stub.mjs') },
}).catch(() => {});

let passed = 0; let failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
}

// 1) 源码契约：oneshot-session 的 prefix 不能是 'session:'
{
  const src = readFileSync(path.join(ROOT, 'src/lib/cacheRegistry.ts'), 'utf8');
  const i = src.indexOf("id: 'oneshot-session'");
  const block = i < 0 ? '' : src.slice(i, i + 900);
  check('找到 oneshot-session 条目', i >= 0);
  check(
    "prefix 不是 'session:'（否则多叠一层永远匹配不上）",
    !/prefix:\s*'session:'/.test(block),
    "仍是 prefix: 'session:'",
  );
  check('prefix 是空串', /prefix:\s*''/.test(block));
}

// 2) 语义验证：空前缀（角色层）能覆盖所有一次性会话键
const ROLE = 'session';
const realKeys = [
  'oauth_code_abc',
  'oidc_state_def',
  'authn_session_ghi',
  'user_reset_1',
  'jwt_revoke_xyz',
  'user_2fa_uuid',
  '2fa_init_1',
  'captcha:ticket',
  'user:v2:1',
  'policy:v1:3',
];
const full = realKeys.map((k) => `${ROLE}:${k}`);
const match = (rolePrefix, entryPrefix) =>
  full.filter((k) => k.startsWith(`${rolePrefix}:${entryPrefix}`));

// 错误写法：prefix 'session:' → 实际查 session:session:*
{
  const hit = match(ROLE, 'session:');
  check('错误前缀什么都匹配不到（复现 bug）', hit.length === 0, 'matched ' + hit.length);
}

// 正确写法：空前缀 → 覆盖整个角色
{
  const hit = match(ROLE, '');
  check('空前缀覆盖全部 10 个键', hit.length === 10, 'matched ' + hit.length);
  for (const k of ['oauth_code_', 'oidc_state_', 'authn_session_', 'user_reset_', 'jwt_revoke_', 'user_2fa_', '2fa_init_']) {
    check('空前缀能清到 ' + k, hit.some((x) => x.includes(k)));
  }
}

// 3) flag 角色必须仍然不被清理（不能因为改了别的条目就误伤）
{
  const src = readFileSync(path.join(ROOT, 'src/lib/cacheRegistry.ts'), 'utf8');
  const i = src.indexOf("id: 'flag'");
  const block = i < 0 ? '' : src.slice(i, i + 500);
  check('flag 条目仍是 purge: false', /purge:\s*false/.test(block));
}

rmSync(dir, { recursive: true, force: true });
console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
