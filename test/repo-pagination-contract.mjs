// searchUnder / list 的空页兜底契约：翻到越界页时必须仍返回真实总数，
// 且兜底 COUNT 的占位符必须与它的参数数组严格对齐（错位 = Postgres 报
// parameter not found，翻页直接 500）。
// 跑法：node test/repo-pagination-contract.mjs
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
mkdirSync(path.join(ROOT, '.tmpbuild'), { recursive: true });
const dir = mkdtempSync(path.join(ROOT, '.tmpbuild', 'repo-pagination-'));
const stubDir = path.join(dir, 'stubs');
mkdirSync(stubDir, { recursive: true });
// 驱动在 import 期就会建连接池，Node 下会挂住顶层 await；打桩只为跑纯逻辑。
writeFileSync(path.join(stubDir, 'neon.mjs'), `
export function neon() { const s = async () => []; s.transaction = async () => []; s.unsafe = async () => []; return s; }
export const neonConfig = {};
export default { neon, neonConfig };
`, 'utf8');
writeFileSync(path.join(stubDir, 'postgres.mjs'), `
export default function postgres() { const s = async () => []; s.transaction = async () => []; s.unsafe = async () => []; return s; }
export { postgres };
`, 'utf8');
const out = path.join(dir, 'repo-page.mjs');
await build({
  entryPoints: [path.join(ROOT, 'src/db/repo.ts')],
  bundle: true, format: 'esm', platform: 'node', target: 'node20',
  outfile: out, logLevel: 'silent',
  alias: {
    '@neondatabase/serverless': path.join(stubDir, 'neon.mjs'),
    postgres: path.join(stubDir, 'postgres.mjs'),
  },
});
const { FileRepo } = await import(pathToFileURL(out).href);

function makeSql(opts) {
  const calls = [];
  // repo 的调用形态是 `this.sql(text, paramsArray)`（不是 tagged template），
  // 所以参数数组是**单个实参**，这里解包成真正的参数列表。
  const sql = async (strings, ...rest) => {
    const text = Array.isArray(strings) ? strings.join('?') : String(strings);
    const values = Array.isArray(rest[0]) ? rest[0] : rest;
    calls.push({ text, values });
    if (/COUNT\(\*\)::int AS total/i.test(text) && /JOIN scope/i.test(text)) {
      return [{ total: opts.total === undefined ? 60 : opts.total }];
    }
    if (/COUNT\(\*\) OVER \(\)/i.test(text)) return opts.rows || [];
    return [];
  };
  return { sql, calls };
}

function maxPlaceholder(text) {
  const used = [...text.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]));
  return used.length ? Math.max.apply(null, used) : 0;
}

function assertAligned(text, values, label) {
  const max = maxPlaceholder(text);
  assert.ok(max <= values.length, label + '：占位符 $' + max + ' 超出参数个数 ' + values.length);
  return max;
}

const baseFilters = { names: [], metas: [], caseFolding: false, type: null };

// --- searchUnder 越界页：必须补 COUNT，total 不为 0 ---
try {
  const h = makeSql({ rows: [], total: 60 });
  const repo = new FileRepo(h.sql);
  const res = await repo.searchUnder({
    rootId: 7, ownerId: 42, filters: baseFilters,
    page: 6, pageSize: 10, orderBy: 'name', orderDirection: 'asc',
  });
  assert.equal(res.files.length, 0);
  assert.equal(res.total, 60, '越界页 total 不能退化成 0');
  const countCall = h.calls.find((c) => /COUNT\(\*\)::int AS total/i.test(c.text) && /JOIN scope/i.test(c.text));
  assert.ok(countCall, '越界页必须发兜底 COUNT');
  const max = assertAligned(countCall.text, countCall.values, 'searchUnder 兜底 COUNT');
  assert.equal(max, countCall.values.length, '兜底 COUNT 参数应正好用满');
  console.log('ok  searchUnder 越界页 total 兜底 + 占位符对齐');
} catch (e) { console.error('FAIL searchUnder 越界页:', e.message); process.exitCode = 1; }

// --- searchUnder 首页有行：不该多发 COUNT ---
try {
  const h = makeSql({ rows: [{ id: 1, _total: 3 }] });
  const repo = new FileRepo(h.sql);
  const res = await repo.searchUnder({
    rootId: 7, ownerId: 42, filters: baseFilters,
    page: 0, pageSize: 10, orderBy: 'name', orderDirection: 'asc',
  });
  assert.equal(res.total, 3);
  const extra = h.calls.filter((c) => /COUNT\(\*\)::int AS total/i.test(c.text) && /JOIN scope/i.test(c.text));
  assert.equal(extra.length, 0, '有行时不该多发兜底 COUNT');
  console.log('ok  searchUnder 首页单查询');
} catch (e) { console.error('FAIL searchUnder 首页:', e.message); process.exitCode = 1; }

// --- list name 关键字必须转义 LIKE 通配符并带 ESCAPE ---
try {
  const h = makeSql({ rows: [{ id: 1, _total: 1 }] });
  const repo = new FileRepo(h.sql);
  await repo.list({
    parentId: 1, ownerId: 42, page: 0, pageSize: 10,
    orderBy: 'name', orderDirection: 'asc', nameKeyword: 'a_b%',
  });
  const call = h.calls[0];
  assert.ok(/ESCAPE/i.test(call.text), 'name 关键字查询必须带 ESCAPE 子句');
  const kw = call.values.find((v) => typeof v === 'string' && v.indexOf('a') === 0 && v !== 'name' && v !== 'asc');
  assert.ok(kw, '关键字必须作为参数传入');
  assert.equal(kw, 'a\\_b\\%', 'LIKE 通配符必须被转义成字面量');
  console.log('ok  list name 关键字转义通配符');
} catch (e) { console.error('FAIL list 关键字:', e.message); process.exitCode = 1; }

rmSync(dir, { recursive: true, force: true });
if (!process.exitCode) console.log('repo pagination contract: 3 passed');
