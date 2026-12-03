/**
 * 高级搜索回归（PGlite 真 Postgres）。
 *
 * 背景：官方前端「高级搜索」把条件编进 URI（`cloudreve://my/x?name=*.png&…`）
 * 调 `/file/list`。此前这些参数被整体忽略 —— 用户提交后看到原目录全部内容，
 * 条件静默失效。修法：`lib/searchQuery.ts` 解析 URI query → `FileRepo.searchUnder`
 * 递归 CTE 子树查询。本测试把「名字语义（引号/通配/折叠）、类型、metadata、
 * size、时间区间、递归范围」全部跑成真 SQL 断言。
 *
 * 跑法：`npm run test:advanced-search`
 */
import { PGlite } from '@electric-sql/pglite';
import { build } from 'esbuild';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { splitStatements } from '../src/lib/sql-split.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(ROOT, 'node_modules', '.cache', 'advsearch');
mkdirSync(outDir, { recursive: true });

let passed = 0;
let failed = 0;
function check(label, ok, detail = '') {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${label}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${label}${detail ? ` → ${detail}` : ''}`);
  }
}

function makeSql(db) {
  const run = async (text, values) => {
    const res = await db.query(text, values ?? []);
    return res.rows;
  };
  const sql = async (first, ...rest) => {
    if (typeof first === 'string') {
      const values = Array.isArray(rest[0]) ? rest[0] : rest;
      return run(first, values);
    }
    let text = '';
    for (let i = 0; i < first.length; i += 1) {
      text += first[i];
      if (i < rest.length) text += `$${i + 1}`;
    }
    return run(text, rest);
  };
  return sql;
}

const db = new PGlite();

// [0] 资源分类：category → 分类查询串整体替换（上游 operation.go:72-81）
console.log('\n[0] 分类查询');
{
  const bundle = path.join(outDir, 'sq0.mjs');
  await build({
    entryPoints: [path.join(ROOT, 'src/lib/searchQuery.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    outfile: bundle,
    logLevel: 'silent',
  });
  const { CATEGORY_QUERIES, parseSearchFilters } = await import(`file://${bundle}`);

  check('四个分类都有默认查询串', Object.keys(CATEGORY_QUERIES).sort().join(',') === 'audio,document,image,video');
  for (const [cat, q] of Object.entries(CATEGORY_QUERIES)) {
    const f = parseSearchFilters(new URLSearchParams(q));
    check(
      `${cat} 查询串解析出 type=file + 一组 *.ext 通配`,
      f !== null && f.type === 0 && f.names.length > 3 && f.names.every((n) => n.pattern.startsWith('%.')),
      f === null ? 'null' : `type=${f.type} names=${f.names.length}`,
    );
    check(`${cat} 带 use_or`, f?.nameOpOr === true);
  }
  // 与上游 inventory/setting.go 默认值的形状一致：name 通配分支走大小写敏感 LIKE
  const img = parseSearchFilters(new URLSearchParams(CATEGORY_QUERIES.image));
  check('image 里有 *.png', img.names.some((n) => n.pattern === '%.png'));
  // 未知分类会被 fs.resolveSearchFilters 拒掉（那里抛参数错），这里只验证表覆盖不到
  check('未知分类不在表里', !('foo' in CATEGORY_QUERIES));
  // defaults.ts 也种了这四个键（后台「搜索」设置页可改）
  const defaults = readFileSync(path.join(ROOT, 'src/settings/defaults.ts'), 'utf8');
  check(
    'defaults 种了 explorer_category_*_query',
    ['image', 'video', 'audio', 'document'].every((c) => defaults.includes(`explorer_category_${c}_query`)),
  );

  // 搜索结果 URI 的拼装原语：join 变参多段、withQuery 清搜索参数、保留分享身份
  const ub = path.join(outDir, 'uri.mjs');
  await build({
    entryPoints: [path.join(ROOT, 'src/services/uri.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    outfile: ub,
    logLevel: 'silent',
  });
  const { URI: U } = await import(`file://${ub}`);
  const share = U.parse('cloudreve://abc123:pw@share/photos?category=image');
  const joined = share.join('nested', 'deep.jpg').withQuery(new URLSearchParams());
  check(
    'join 多段保留分享身份且清掉搜索参数',
    joined.toString() === 'cloudreve://abc123:pw@share/photos/nested/deep.jpg',
    joined.toString(),
  );
  const my = U.my('/photos').join('nested', 'a.png');
  check('my join 多段', my.toString() === 'cloudreve://my/photos/nested/a.png', my.toString());
}

// [1] 纯函数：名字模式转换（上游 file_utils.go:36-56 的语义）
console.log('\n[1] buildNamePattern');
{
  const bundle = path.join(outDir, 'sq.mjs');
  await build({
    entryPoints: [path.join(ROOT, 'src/lib/searchQuery.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    outfile: bundle,
    logLevel: 'silent',
  });
  const { buildNamePattern, parseSearchFilters } = await import(`file://${bundle}`);

  check('引号 → 转义后的包含匹配', buildNamePattern('"a_b.txt"', false).pattern === '%a\\_b.txt%');
  check('通配在尾部不重复包裹', buildNamePattern('report*', false).pattern === 'report%');
  check('通配在头部不重复包裹', buildNamePattern('*.png', false).pattern === '%.png');
  check('通配在中间 → 包一层', buildNamePattern('fo*o', false).pattern === '%fo%o%');
  check('普通词 → 包含匹配', buildNamePattern('hello', false).pattern === '%hello%');
  check('字面 % 被转义', buildNamePattern('50%off', false).pattern === '%50\\%off%');

  // parseSearchFilters：无任何键返回 null；全键解析
  const empty = parseSearchFilters(new URLSearchParams(''));
  check('无搜索键 → null', empty === null);
  const q = new URLSearchParams(
    'name=*.png&name=*.jpg&name_op_or&case_folding&type=0&size_gte=100&size_lte=500&created_gte=1700000000&updated_lte=1800000000&meta_x=foo&exact_meta_tag=v1',
  );
  const f = parseSearchFilters(q);
  check('全键解析出过滤器', f !== null);
  if (f) {
    check('两个名字条件', f.names.length === 2, JSON.stringify(f.names));
    check('OR 连接', f.nameOpOr === true);
    check('大小写折叠', f.caseFolding === true);
    check('type=file', f.type === 0);
    check('size 区间', f.sizeGte === 100 && f.sizeLte === 500);
    check('时间区间', f.createdGte === 1700000000 && f.updatedLte === 1800000000);
    check('metadata 两条件', f.metas.length === 2);
    check('exact 标记正确', f.metas.some((m) => m.exact) && f.metas.some((m) => !m.exact));
  }
}

// [2] 真库：递归 CTE 搜索
console.log('\n[2] searchUnder（PGlite）');
{
  for (const f of readdirSync(path.join(ROOT, 'migrations')).filter((x) => x.endsWith('.sql')).sort()) {
    const text = readFileSync(path.join(ROOT, 'migrations', f), 'utf8');
    for (const stmt of splitStatements(text)) {
      if (!stmt.trim()) continue;
      await db.exec(stmt);
    }
  }

  const bundle = path.join(outDir, 'repo.mjs');
  await build({
    entryPoints: [path.join(ROOT, 'src/db/repo.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    outfile: bundle,
    logLevel: 'silent',
  });
  const { FileRepo } = await import(`file://${bundle}`);
  const repo = new FileRepo(makeSql(db));

  // 种子树：先建组 + 用户 7（FK 需要），再建文件
  await db.query(`INSERT INTO groups (id, name, max_storage, permissions) VALUES (1,'g',0,'\\x00') ON CONFLICT (id) DO NOTHING`);
  await db.query(
    `INSERT INTO users (id, email, nick, password, status, group_users) VALUES (7,'t@t.t','T','x','active',1) ON CONFLICT (id) DO NOTHING`,
  );
  const rootRow0 = await db.query(
    `INSERT INTO files (type,name,owner_id,size) VALUES (1,'',7,0) RETURNING id`,
  );
  const rootId0 = rootRow0.rows[0].id;
  const mk = async (parentId, type, name, size) => {
    const r = await db.query(
      `INSERT INTO files (type, name, owner_id, size, file_children) VALUES ($1,$2,7,$3,$4) RETURNING id`,
      [type, name, size, parentId ?? rootId0],
    );
    return r.rows[0].id;
  };
  const photos = await mk(null, 1, 'photos', 0);
  const nested = await mk(photos, 1, 'nested', 0);
  const docs = await mk(null, 1, 'docs', 0);
  const aPng = await mk(photos, 0, 'a.png', 1024);
  await mk(photos, 0, 'B.PNG', 2048);
  const deep = await mk(nested, 0, 'deep.jpg', 3000);
  const report = await mk(docs, 0, 'report.pdf', 500);
  await mk(null, 0, 'solo.txt', 10);
  await db.query(`INSERT INTO metadata (name, value, file_id, is_public) VALUES ('tag','vacation',$1,TRUE),('tag','2024',$2,TRUE)`, [aPng, report]);
  // 私有元数据不能被搜索命中
  await db.query(`INSERT INTO metadata (name, value, file_id, is_public) VALUES ('secret','x',$1,FALSE)`, [aPng]);

  const noFilters = { names: [], nameOpOr: false, caseFolding: false, type: null, metas: [], sizeGte: null, sizeLte: null, createdGte: null, createdLte: null, updatedGte: null, updatedLte: null };
  const search = (filters, extra = {}) =>
    repo.searchUnder({ rootId: rootId0, ownerId: 7, filters: { ...noFilters, ...filters }, page: 0, pageSize: 100, orderBy: 'name', orderDirection: 'asc', ...extra });


  const rootId = rootId0;

  {
    // 通配 + 大小写敏感（上游 LIKE）
    const r = await search({ names: [{ pattern: '%.png', quoted: false }] });
    check('通配 %.png 大小写敏感只命中 a.png', r.total === 1, JSON.stringify(r.files.map((f) => f.name)));
    // case_folding → ILIKE，B.PNG 也命中
    const r2 = await search({ names: [{ pattern: '%.png', quoted: false }], caseFolding: true });
    check('折叠后命中 2 个（B.PNG 同名不同 case……种子本来就是 2 个）', r2.total === 2, String(r2.total));
    // 名字含中间通配
    const r3 = await search({ names: [{ pattern: '%deep%', quoted: false }] });
    check('深层文件被递归找到', r3.total === 1 && r3.files[0].name === 'deep.jpg');
    // 类型过滤
    const r4 = await search({ type: 1 });
    check('type=folder 只返回目录', r4.total === 3, JSON.stringify(r4.files.map((f) => f.name)));
    // size 区间
    const r5 = await search({ sizeGte: 1000, sizeLte: 2500 });
    check('size 区间命中 a.png/B.PNG', r5.total === 2, JSON.stringify(r5.files.map((f) => f.name)));
    // metadata 非精确
    const r6 = await search({ metas: [{ key: 'tag', value: 'vac', exact: false }] });
    check('metadata 包含匹配', r6.total === 1 && r6.files[0].name === 'a.png');
    // metadata 精确
    const r7 = await search({ metas: [{ key: 'tag', value: '2024', exact: true }] });
    check('metadata 精确匹配', r7.total === 1 && r7.files[0].name === 'report.pdf');
    // 私有元数据搜不到
    const r8 = await search({ metas: [{ key: 'secret', value: 'x', exact: true }] });
    check('私有元数据搜不到', r8.total === 0);
    // OR 名字
    const r9 = await search({ names: [{ pattern: '%.pdf', quoted: false }, { pattern: '%solo%', quoted: false }], nameOpOr: true });
    check('OR 名字命中 2 个', r9.total === 2, JSON.stringify(r9.files.map((f) => f.name)));
    // AND 名字（两个不相交模式 → 0）
    const r10 = await search({ names: [{ pattern: '%.pdf', quoted: false }, { pattern: '%solo%', quoted: false }] });
    check('AND 名字命中 0 个', r10.total === 0);
    // 分页
    const r11 = await repo.searchUnder({ rootId, ownerId: 7, filters: noFilters, page: 1, pageSize: 2, orderBy: 'name', orderDirection: 'asc' });
    check('分页 total 是全量 8（文件夹3+文件5）', r11.total === 8, String(r11.total));
    check('第二页 2 行', r11.files.length === 2);
    // 指定子目录范围：photos 下搜不到 report.pdf
    const r12 = await repo.searchUnder({ rootId: photos, ownerId: null, filters: { ...noFilters, names: [{ pattern: '%report%', quoted: false }] }, page: 0, pageSize: 10, orderBy: 'name', orderDirection: 'asc' });
    check('子树范围限制生效', r12.total === 0);
    // 深度：nested 下的 deep.jpg 在 photos 子树里能找到
    const r13 = await repo.searchUnder({ rootId: photos, ownerId: null, filters: { ...noFilters, names: [{ pattern: '%deep%', quoted: false }] }, page: 0, pageSize: 10, orderBy: 'name', orderDirection: 'asc' });
    check('photos 子树能找到 nested/deep.jpg', r13.total === 1);
    // 回收站行（file_children IS NULL）不会被搜到
    await db.query(`INSERT INTO files (type,name,owner_id,size) VALUES (0,'TRASH_y',7,1)`);
    const r14 = await search({ names: [{ pattern: '%TRASH%', quoted: false }] });
    check('回收站行搜不到', r14.total === 0);
    // 时间过滤
    const r15 = await search({ createdGte: 99999999999 });
    check('created_gte 未来时间 → 0', r15.total === 0);

    // ancestorPaths：搜索结果的深层真实路径
    const paths = await repo.ancestorPaths([deep, aPng, report, photos]);
    check('深层文件路径按真实深度拼', paths.get(deep) === '/photos/nested/deep.jpg', paths.get(deep));
    check('浅层文件路径', paths.get(aPng) === '/photos/a.png', paths.get(aPng));
    check('兄弟目录文件', paths.get(report) === '/docs/report.pdf', paths.get(report));
    check('目录行自身', paths.get(photos) === '/photos', paths.get(photos));
    const missing = await repo.ancestorPaths([]);
    check('空输入返回空表', missing.size === 0);
    // deep.jpg 的 id 引用还在（防 lint 未使用）
    void deep;
  }
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
