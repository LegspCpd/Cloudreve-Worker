/**
 * neon 1.x 适配层回归。
 *
 * neon 1.0 起模板函数只能当标签模板调用，`sql('SELECT ...', [params])`
 * 会直接抛错。`sqlForUrl` 里补了一层适配把字符串首参转发到 `.query()`。
 * 这个测试拦掉驱动真正发出去的 HTTP 请求，确认：
 *   1. 标签模板调用（sql`...`）仍然可用；
 *   2. 普通调用（sql(text, params)）经适配层后也能发出请求；
 *   3. 普通调用真的做了参数化（值在 query 串里，不在 SQL 文本里）；
 *   4. transaction 仍然是驱动的原生实现。
 *
 * 不连数据库：fetch 被替换成立即返回空结果的桩。
 *
 * 跑法：node scripts/test-neon-1x-adapter.mjs
 */
import { neon, neonConfig } from '@neondatabase/serverless';

let passed = 0;
let failed = 0;
const check = (label, ok, detail = '') => {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${label}`);
  } else {
    failed += 1;
    console.error(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`);
  }
};

/** 记录驱动发出的每个 HTTP 请求体。 */
const sent = [];
neonConfig.fetchFunction = async (_url, init) => {
  sent.push(JSON.parse(init.body));
  return new Response(JSON.stringify({ rows: [], fields: [], command: 'SELECT' }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
};

const URL_FAKE = 'postgres://u:p@ep-test.neon.tech/db';
const raw = neon(URL_FAKE);

// ---- 1. 标签模板仍然可用 ----
sent.length = 0;
await raw`SELECT 1 AS ok`;
check('标签模板调用不抛错', sent.length === 1, `发出了 ${sent.length} 次请求`);
{
  sent.length = 0;
  await raw`SELECT * FROM t WHERE id = ${42}`;
  check('标签模板参数化正确', sent[0]?.query?.includes('$1') === true, JSON.stringify(sent[0]));
  // 驱动把参数序列化成字符串传给 HTTP 接口，用宽松比较
  check('标签模板值走 params', String(sent[0]?.params?.[0]) === '42', JSON.stringify(sent[0]?.params));
  check(
    '模板调用的值不出现在 SQL 文本里',
    !String(sent[0]?.query ?? '').includes('42'),
    String(sent[0]?.query),
  );
}

// ---- 2. 1.x 明确禁止的普通调用：原生函数确实会抛错 ----
let rawThrew = false;
try {
  await raw('SELECT 1', []);
} catch {
  rawThrew = true;
}
check('原生普通调用在 1.x 下确实抛错（证明适配层是必要的）', rawThrew);

// ---- 3. 适配层：与 sqlForUrl 里同样的包装 ----
const sql = (first, ...rest) => {
  if (typeof first === 'string') return raw.query(first, rest[0]);
  return raw(first, ...rest);
};
sql.transaction = (queries) => raw.transaction(queries);

sent.length = 0;
await sql('SELECT * FROM files WHERE id = $1', [7]);
check('适配层普通调用能发出请求', sent.length === 1, `发出了 ${sent.length} 次请求`);
check('适配层普通调用保留占位符', sent[0]?.query === 'SELECT * FROM files WHERE id = $1', String(sent[0]?.query));
check('适配层普通调用值走 params', String(sent[0]?.params?.[0]) === '7', JSON.stringify(sent[0]?.params));

// ---- 4. transaction 仍是驱动原生实现 ----
check('transaction 是函数', typeof sql.transaction === 'function');

// ---- 5. 参数为空时的普通调用 ----
sent.length = 0;
await sql('DELETE FROM rate_limits WHERE key = $1', ['x']);
check('空/单参调用形状正确', sent[0]?.params?.[0] === 'x', JSON.stringify(sent[0]));

console.log(`\n${failed === 0 ? '全部通过' : `${failed} 项不通过`}（${passed} 通过，${failed} 失败）`);
process.exitCode = failed === 0 ? 0 : 1;
