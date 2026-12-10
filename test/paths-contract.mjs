// safeDecodePath 的路径结构保持契约。
//
// 该函数按 `/` 切段后逐段 decodeURIComponent，但**解码前是段、解码后可能不是段**：
// 文件名里合法的字面量 `a%2Fb.txt`（validateName 只禁字面 `/`，不禁 `%2F`）
// 会被解成 `a/b.txt`，凭空多出一级目录 —— 对象键层级与库里路径结构对不上。
// `%2E` 同理会让 `%2E%2E` 变成 `..`。
//
// 跑法：npm run test:paths
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { mkdirSync, rmSync } from 'node:fs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dir = path.join(ROOT, '.tmpbuild', 'paths');
mkdirSync(dir, { recursive: true });
const out = path.join(dir, 'paths.mjs');
await build({
  entryPoints: [path.join(ROOT, 'src/lib/paths.ts')],
  bundle: true, format: 'esm', platform: 'node', target: 'node20',
  outfile: out, logLevel: 'silent',
});
const { safeDecodePath } = await import(pathToFileURL(out).href);

let passed = 0; let failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
}

// 1) 非结构性转义正常解码（原意图不能丢）
for (const [input, want] of [
  ['music/Windows%20XP', 'music/Windows XP'],
  ['50%25off', '50%off'],
  ['dir%20name/file.txt', 'dir name/file.txt'],
]) {
  check('解码 ' + JSON.stringify(input), safeDecodePath(input) === want, safeDecodePath(input));
}

// 2) 结构性转义必须保留 —— 这是本次修的核心
for (const [input, want] of [
  ['a%2Fb/c', 'a%2Fb/c'],
  ['a%2fb/c', 'a%2Fb/c'],
  ['a/..%2F..%2Fetc', 'a/..%2F..%2Fetc'],
  ['%2e%2e/%2e%2e', '%2E%2E/%2E%2E'],
  ['a%5Cb', 'a%5Cb'],
]) {
  const got = safeDecodePath(input);
  check('不解码结构性转义 ' + JSON.stringify(input), got === want, got);
}

// 3) 段数必须保持不变（结构性判定的本质）
{
  const samples = ['a%2Fb/c', 'a/..%2F..%2Fetc', '%2e%2e/%2e%2e', 'a%5Cb', 'x%2Fy%2Fz'];
  let ok = true;
  for (const s of samples) {
    const before = s.split('/').length;
    const after = safeDecodePath(s).split('/').length;
    if (before !== after) { ok = false; console.log('  段数变了: ' + s + ' ' + before + ' -> ' + after); }
  }
  check('解码不改变路径段数', ok);
}

// 4) 不能引入 '..' 段（穿越风险）
{
  let ok = true;
  for (const s of ['%2e%2e/%2e%2e', '..%2F..', 'a/%2E%2E/b']) {
    const got = safeDecodePath(s);
    if (got.split('/').some((seg) => seg === '..')) { ok = false; console.log('  产生 .. 段: ' + s + ' -> ' + got); }
  }
  check('不产生 .. 穿越段', ok);
}

// 5) 健壮性：坏转义不抛、原样保留
for (const bad of ['50%off', '%', '%zz', '%2', 'a%%b']) {
  let ok = true; let got = '';
  try { got = safeDecodePath(bad); } catch { ok = false; }
  check('坏转义不抛 ' + JSON.stringify(bad), ok, got);
}

// 6) 边界输入
for (const edge of ['', '/', 'a//b', 'normal/file.txt']) {
  check('边界 ' + JSON.stringify(edge) + ' 不变', safeDecodePath(edge) === edge, safeDecodePath(edge));
}

rmSync(dir, { recursive: true, force: true });
console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
