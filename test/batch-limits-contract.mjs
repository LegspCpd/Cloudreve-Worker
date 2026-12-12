// 批量端点的上限契约。
//
// 所有接收 uris 数组的端点都必须校验 maxBatchedFile。缺了它，一个请求就能让
// 边缘对每条 URI 各做一次解析/查库/签名：延迟放大、连接占用放大；
// /file/metadata 还是 for 循环逐个写库，放大更严重。
//
// 历史上只有 4 个端点有校验，另外几个没有 —— 其中 /file/url 连「uris 非空」
// 都没校验，body.uris.map() 会直接 TypeError 打成 500。
//
// 跑法：npm run test:batch-limits
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(path.join(ROOT, 'src/routes/file.ts'), 'utf8');
const lines = src.split('\n');

let passed = 0; let failed = 0;
const check = (label, ok, detail) => { if (ok) { passed += 1; console.log('ok  ' + label); } else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); } };

const ROUTE_RE = /fileRoutes\.(get|post|put|patch|delete)\('([^']+)'/;
const URIS_RE = /uris\?:\s*string\[\]/;
const GUARD_RE = /maxBatchedFile/;
const GUARD_LINE_RE = /if \(body\.uris\.length > ctx\.settings\.maxBatchedFile\)/;
const NONEMPTY_RE = /!body\.uris\?\.length/;

const routes = [];
let cur = null;
lines.forEach((l, i) => {
  const m = l.match(ROUTE_RE);
  if (m) {
    if (cur) routes.push(cur);
    cur = { method: m[1].toUpperCase(), path: m[2], line: i + 1, body: [] };
    return;
  }
  if (cur) cur.body.push(l);
});
if (cur) routes.push(cur);

// archive 的 uris 来自 KV 里的**会话**（创建会话时已受上限约束），不是请求体，
// 所以不要求它再校验一次 —— 请求方拿不到这个数组的直接控制权。
const urisRoutes = routes.filter(
  (r) => r.body.some((l) => URIS_RE.test(l)) && !r.path.startsWith('/archive/'),
);
check('找到声明 uris 的请求体路由（应 >= 8）', urisRoutes.length >= 8, 'found ' + urisRoutes.length);

const unguarded = urisRoutes.filter((r) => !r.body.some((l) => GUARD_RE.test(l)));
check('每个 uris 端点都有 maxBatchedFile 守卫', unguarded.length === 0,
  '未守卫: ' + unguarded.map((r) => r.method + ' ' + r.path + '(L' + r.line + ')').join(', '));

for (const pair of [['POST', '/url'], ['PATCH', '/metadata'], ['POST', '/restore'], ['PUT', '/source']]) {
  const r = urisRoutes.find((x) => x.method === pair[0] && x.path === pair[1]);
  if (!r) { check(pair[0] + ' ' + pair[1] + ' 存在', false, 'not found'); continue; }
  check(pair[0] + ' ' + pair[1] + ' 有上限守卫', r.body.some((l) => GUARD_RE.test(l)));
}

{
  const r = urisRoutes.find((x) => x.method === 'POST' && x.path === '/url');
  check('/file/url 有 uris 非空校验', !!r && r.body.some((l) => NONEMPTY_RE.test(l)));
}

{
  let dup = 0;
  for (const r of urisRoutes) {
    const n = r.body.filter((l) => GUARD_LINE_RE.test(l)).length;
    if (n > 1) { dup += 1; console.log('    dup in ' + r.method + ' ' + r.path + ': ' + n); }
  }
  check('没有重复的上限守卫', dup === 0, dup + ' routes with duplicates');
}

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);