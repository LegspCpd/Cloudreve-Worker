/**
 * 数据库语义回归（PGlite：编译成 WASM 的真 Postgres）。
 *
 * 为什么需要它：边缘版有一批「读-改-写」换成了单条 JSONB SQL
 * （`mergeSettings` / `patchSettings` / `applyGroupPack` / `clearGroupPack` /
 * `setCredit` / `tryDeductCredit` / `createFoldersIfAbsent`）。这些语句只在
 * Neon 上跑过，而 Neon 是 HTTP 代理，出问题时的报错很难定位。这里用真的
 * Postgres 内核跑一遍，把「语法对不对、语义对不对」变成 CI 能卡住的东西。
 *
 * 顺带验证：`migrations/*.sql` 在**标准 Postgres** 上能整体建库 ——
 * 这条是多数据库支持（Supabase / 自建 / Hyperdrive）的前提。
 *
 * 跑法：`npm run test:sql-semantics`
 */
import { PGlite } from '@electric-sql/pglite';
import { build } from 'esbuild';
import { mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { splitStatements } from '../src/lib/sql-split.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(ROOT, 'node_modules', '.cache', 'sqlsemantics');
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

/**
 * 把 PGlite 包成 repo 需要的 `Sql`：既支持模板标签，也支持
 * `sql(text, params)` 两种调用形式（与 `src/db/index.ts` 的接口一致）。
 */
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

try {
  // -------------------------------------------------------------------------
  // [1] 全部迁移在标准 Postgres 上可执行
  // -------------------------------------------------------------------------
  console.log('\n[1] migrations/*.sql 在标准 Postgres 上建库');
  const files = readdirSync(path.join(ROOT, 'migrations'))
    .filter((f) => f.endsWith('.sql'))
    .sort();
  let applied = 0;
  for (const f of files) {
    const text = readFileSync(path.join(ROOT, 'migrations', f), 'utf8');
    for (const stmt of splitStatements(text)) {
      if (!stmt.trim()) continue;
      await db.exec(stmt);
    }
    applied += 1;
  }
  check(`${applied} 个迁移全部执行成功`, applied === files.length, `${applied}/${files.length}`);

  const tables = await db.query(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`,
  );
  const names = tables.rows.map((r) => r.tablename);
  check('核心表都在', ['users', 'files', 'entities', 'shares', 'gift_codes', 'share_purchases'].every((t) => names.includes(t)), names.join(','));

  // -------------------------------------------------------------------------
  // 准备：打包 repo.ts，用 PGlite 驱动它
  // -------------------------------------------------------------------------
  const bundlePath = path.join(outDir, 'repo.mjs');
  await build({
    entryPoints: [path.join(ROOT, 'src/db/repo.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    outfile: bundlePath,
    logLevel: 'silent',
  });
  const { UserRepo, FileRepo, EntityRepo } = await import(`file://${bundlePath}`);
  const sql = makeSql(db);
  const users = new UserRepo(sql);
  const filesRepo = new FileRepo(sql);
  const entitiesRepo = new EntityRepo(sql);

  // 种子：一个组 + 一个用户
  await db.exec(`INSERT INTO groups (id, name, max_storage, permissions) VALUES (1, '默认', 1000, '\\x00') ON CONFLICT DO NOTHING`);
  await db.exec(`INSERT INTO groups (id, name, max_storage, permissions) VALUES (2, '高级', 2000, '\\x00') ON CONFLICT DO NOTHING`);
  const seeded = await db.query(
    `INSERT INTO users (email, nick, password, group_users, status, storage, settings)
     VALUES ('a@example.com', 'A', NULL, 1, 'active', 0, '{}'::jsonb) RETURNING id`,
  );
  const uid = seeded.rows[0].id;

  const settings = async () => {
    const r = await db.query(`SELECT settings FROM users WHERE id = $1`, [uid]);
    return r.rows[0].settings ?? {};
  };

  // -------------------------------------------------------------------------
  // [2] mergeSettings：只合并指定键
  // -------------------------------------------------------------------------
  console.log('\n[2] mergeSettings 不碰其他键');
  await users.addQuotaPack(uid, { size: 100, expire_at: null });
  await users.adjustCredit(uid, 50);
  await users.mergeSettings(uid, { preferred_theme: 'dark' });
  let s = await settings();
  check('写了 preferred_theme', s.preferred_theme === 'dark');
  check('容量包还在', Array.isArray(s.quota_packs) && s.quota_packs.length === 1);
  check('积分还在', Number(s.credit) === 50, String(s.credit));

  // -------------------------------------------------------------------------
  // [3] patchSettings：合并 patch + 删指定键
  // -------------------------------------------------------------------------
  console.log('\n[3] patchSettings 合并并删键');
  await users.patchSettings(uid, { email_language: 'zh-CN' }, ['preferred_theme']);
  s = await settings();
  check('写了 email_language', s.email_language === 'zh-CN');
  check('删掉了 preferred_theme', !('preferred_theme' in s));
  check('容量包仍在', Array.isArray(s.quota_packs) && s.quota_packs.length === 1);
  // 空 patch + 空删除：不应改变任何东西
  const before = JSON.stringify(s);
  await users.patchSettings(uid, {}, []);
  check('空操作不写库', JSON.stringify(await settings()) === before);

  // -------------------------------------------------------------------------
  // [4] applyGroupPack：一条语句同时写 group_pack 与 group_users
  // -------------------------------------------------------------------------
  console.log('\n[4] applyGroupPack 原子切组');
  await users.applyGroupPack(uid, 2, new Date(Date.now() + 86400000).toISOString());
  s = await settings();
  let row = (await db.query(`SELECT group_users FROM users WHERE id = $1`, [uid])).rows[0];
  check('切到组 2', Number(row.group_users) === 2, String(row.group_users));
  check('group_pack 记了 group_id=2', Number(s.group_pack?.group_id) === 2);
  check('prev_group_id 是原组 1', Number(s.group_pack?.prev_group_id) === 1, String(s.group_pack?.prev_group_id));
  check('容量包没被抹掉', Array.isArray(s.quota_packs) && s.quota_packs.length === 1);
  check('积分没被抹掉', Number(s.credit) === 50);

  // 续费：prev_group_id 必须还是最初的组 1，不能变成 2
  await users.applyGroupPack(uid, 2, null);
  s = await settings();
  check('续费保留最初的 prev_group_id', Number(s.group_pack?.prev_group_id) === 1, String(s.group_pack?.prev_group_id));
  check('expire_at 为 null 时落 JSON null', s.group_pack?.expire_at === null, JSON.stringify(s.group_pack?.expire_at));

  // -------------------------------------------------------------------------
  // [5] clearGroupPack：清记录 + 回退组
  // -------------------------------------------------------------------------
  console.log('\n[5] clearGroupPack 回退');
  await users.clearGroupPack(uid, 1);
  s = await settings();
  row = (await db.query(`SELECT group_users FROM users WHERE id = $1`, [uid])).rows[0];
  check('回退到组 1', Number(row.group_users) === 1);
  check('group_pack 为 null', s.group_pack === null);
  check('容量包仍在', Array.isArray(s.quota_packs) && s.quota_packs.length === 1);

  // -------------------------------------------------------------------------
  // [6] 积分：setCredit / tryDeductCredit 不会扣成负数
  // -------------------------------------------------------------------------
  console.log('\n[6] 积分原子操作');
  await users.setCredit(uid, 100);
  check('setCredit 设为 100', Number((await settings()).credit) === 100);
  const ok1 = await users.tryDeductCredit(uid, 60);
  check('扣 60 成功', ok1 === true);
  check('余额 40', Number((await settings()).credit) === 40);
  const ok2 = await users.tryDeductCredit(uid, 100);
  check('余额不足时返回 false', ok2 === false);
  check('余额没变负', Number((await settings()).credit) === 40, String((await settings()).credit));
  await users.setCredit(uid, 0);
  check('setCredit 可以归零', Number((await settings()).credit) === 0);

  // -------------------------------------------------------------------------
  // [7] 礼品卡：兑换 → 履行失败 → revert 后可再次兑换
  // -------------------------------------------------------------------------
  console.log('\n[7] 礼品卡 revert 后可重用');
  await db.exec(`INSERT INTO gift_codes (code, product_type, product_payload) VALUES ('GCTEST1', 'storage', '{"size":10}'::jsonb)`);
  const gift = (await db.query(`SELECT id FROM gift_codes WHERE code = 'GCTEST1'`)).rows[0];
  const claimed = await db.query(
    `UPDATE gift_codes SET used_by = $1, used_at = now() WHERE code = 'GCTEST1' AND used_by IS NULL RETURNING id`,
    [uid],
  );
  check('第一次兑换成功', claimed.rows.length === 1);
  const again = await db.query(
    `UPDATE gift_codes SET used_by = $1, used_at = now() WHERE code = 'GCTEST1' AND used_by IS NULL RETURNING id`,
    [uid],
  );
  check('已用的卡不能再兑换', again.rows.length === 0);
  // 履行失败 → 清 used_by（这就是 GiftCodeRepo.revert 做的事）
  await db.query(`UPDATE gift_codes SET used_by = NULL, used_at = NULL WHERE id = $1`, [gift.id]);
  const retry = await db.query(
    `UPDATE gift_codes SET used_by = $1, used_at = now() WHERE code = 'GCTEST1' AND used_by IS NULL RETURNING id`,
    [uid],
  );
  check('revert 后能再次兑换', retry.rows.length === 1);

  // -------------------------------------------------------------------------
  // [8] createFoldersIfAbsent：批量建、同名跳过
  // -------------------------------------------------------------------------
  console.log('\n[8] createFoldersIfAbsent');
  const root = await filesRepo.create({
    type: 1,
    name: '',
    ownerId: uid,
    parentId: null,
  });
  await filesRepo.createFoldersIfAbsent(root.id, uid, ['文档', '图片', '文档']);
  let kids = await db.query(`SELECT name FROM files WHERE file_children = $1 ORDER BY name`, [root.id]);
  check('建了 2 个子目录（去重前已过滤）', kids.rows.length === 2, JSON.stringify(kids.rows));
  // 再跑一次：同名跳过
  await filesRepo.createFoldersIfAbsent(root.id, uid, ['文档', '音乐']);
  kids = await db.query(`SELECT name FROM files WHERE file_children = $1 ORDER BY name`, [root.id]);
  check('重复调用不产生重复行', kids.rows.length === 3, JSON.stringify(kids.rows));
  check('新目录也建了', kids.rows.some((r) => r.name === '音乐'));

  // -------------------------------------------------------------------------
  // [9] 付费分享：唯一约束 + 余额条件
  // -------------------------------------------------------------------------
  console.log('\n[9] 分享购买记录幂等');
  await db.exec(`INSERT INTO shares (id, password, views, downloads, expires, remain_downloads, score, props, file_shares, user_shares)
                 VALUES (9001, NULL, 0, 0, NULL, NULL, 10, '{}'::jsonb, NULL, $1)`, [uid]).catch(async () => {
    // shares 表列可能不完全一致，退化为只插必要列
    await db.exec(`INSERT INTO shares (score, file_shares, user_shares) VALUES (10, NULL, ${uid})`);
  });
  const shareRow = (await db.query(`SELECT id FROM shares ORDER BY id DESC LIMIT 1`)).rows[0];
  const p1 = await sql(
    `INSERT INTO share_purchases (share_id, user_id, amount) VALUES ($1, $2, 10) ON CONFLICT (share_id, user_id) DO NOTHING RETURNING id`,
    [shareRow.id, uid],
  );
  check('首次插入成功', p1.length === 1);
  const p2 = await sql(
    `INSERT INTO share_purchases (share_id, user_id, amount) VALUES ($1, $2, 10) ON CONFLICT (share_id, user_id) DO NOTHING RETURNING id`,
    [shareRow.id, uid],
  );
  check('重复插入被唯一约束挡住', p2.length === 0);

  // -------------------------------------------------------------------------
  // [10] reserveStorage：并发预占不会超额
  // -------------------------------------------------------------------------
  console.log('\n[10] 容量预占不超额');
  await db.query(`UPDATE users SET storage = 0 WHERE id = $1`, [uid]);
  const LIMIT = 1000;
  const r1 = await users.reserveStorage(uid, 600, LIMIT);
  check('预占 600 成功', r1 === true);
  const r2 = await users.reserveStorage(uid, 600, LIMIT);
  check('再预占 600 失败（会超 1000）', r2 === false);
  let used = Number((await db.query(`SELECT storage FROM users WHERE id = $1`, [uid])).rows[0].storage);
  check('已用仍是 600，没被失败的预占污染', used === 600, String(used));
  const r3 = await users.reserveStorage(uid, 400, LIMIT);
  check('预占 400 刚好到上限', r3 === true);
  used = Number((await db.query(`SELECT storage FROM users WHERE id = $1`, [uid])).rows[0].storage);
  check('已用 1000', used === 1000, String(used));
  const r4 = await users.reserveStorage(uid, 1, LIMIT);
  check('上限处再预占 1 字节失败', r4 === false);
  // maxTotal 为 null（不限量）时一律成功
  const r5 = await users.reserveStorage(uid, 999999, null);
  check('不限量时预占成功', r5 === true);

  // -------------------------------------------------------------------------
  // [11] 实体引用计数：最后一个引用释放才允许删对象
  // -------------------------------------------------------------------------
  console.log('\n[11] 实体引用计数');
  await db.exec(`INSERT INTO storage_policies (id, name, type) VALUES (1, 'test', 'local') ON CONFLICT DO NOTHING`);
  const ent = await entitiesRepo.create({
    type: 0,
    source: 'objects/a.bin',
    size: 10,
    policyId: 1,
    createdBy: uid,
  });
  check('新建实体引用计数为 1', Number(ent.reference_count) === 1, String(ent.reference_count));

  // bySource：外部目录重复导入时复用实体，避免删一处就把物理对象删掉（#3131）
  const found = await entitiesRepo.bySource(1, 'objects/a.bin');
  check('bySource 能找到同策略同对象键的实体', found?.id === ent.id, String(found?.id));
  check(
    'bySource 不同策略不串',
    (await entitiesRepo.bySource(999, 'objects/a.bin')) === null,
  );
  check('bySource 不同对象键不串', (await entitiesRepo.bySource(1, 'objects/b.bin')) === null);

  // updateSource 的第 4 参数：策略转移时写/清 enc_meta，不传则保持
  await entitiesRepo.updateSource(ent.id, 'objects/a.bin', 1);
  keepMeta: {
    const row = (await db.query(`SELECT enc_meta FROM entities WHERE id = $1`, [ent.id])).rows[0];
    check('updateSource 不传 enc_meta 时保持原值', row.enc_meta === null, String(row.enc_meta));
  }
  await entitiesRepo.updateSource(ent.id, 'objects/a.bin', 1, '{"algorithm":"aes256ctr"}');
  check(
    'updateSource 能写 enc_meta',
    (await db.query(`SELECT enc_meta FROM entities WHERE id = $1`, [ent.id])).rows[0].enc_meta ===
      '{"algorithm":"aes256ctr"}',
  );
  await entitiesRepo.updateSource(ent.id, 'objects/a.bin', 1, null);
  check(
    'updateSource 能清 enc_meta（密文迁到明文策略）',
    (await db.query(`SELECT enc_meta FROM entities WHERE id = $1`, [ent.id])).rows[0].enc_meta === null,
  );
  // 复制：多一个文件共用同一实体
  await entitiesRepo.retain([ent.id]);
  let rc = Number(
    (await db.query(`SELECT reference_count FROM entities WHERE id = $1`, [ent.id])).rows[0]
      .reference_count,
  );
  check('retain 后为 2', rc === 2, String(rc));
  // 删掉一个引用
  let garbage = await entitiesRepo.release([ent.id]);
  check('还留着引用时不算垃圾', garbage.length === 0);
  // 删掉最后一个引用
  garbage = await entitiesRepo.release([ent.id]);
  check('最后一个引用释放后进入待删列表', garbage.length === 1);
  rc = Number(
    (await db.query(`SELECT reference_count FROM entities WHERE id = $1`, [ent.id])).rows[0]
      .reference_count,
  );
  check('计数归零（不会被减成负数）', rc === 0, String(rc));
  // 再释放一次：计数已 0，不该再产出「可删除」，否则并发 purge 会删两次对象
  garbage = await entitiesRepo.release([ent.id]);
  check('计数已 0 时再释放不产出垃圾（防重复删对象）', garbage.length === 0);
  rc = Number(
    (await db.query(`SELECT reference_count FROM entities WHERE id = $1`, [ent.id])).rows[0]
      .reference_count,
  );
  check('计数没有变成 -1', rc === 0, String(rc));
  // 批量释放：同一实体被多个文件引用时 ids 里出现多次，一次 release 要按
  // 出现次数扣减。清空回收站的 purgeMany 就走这条（原实现是逐条 UPDATE）。
  const batch = await entitiesRepo.create({
    type: 0, source: 'objects/batch.bin', size: 10, policyId: 1, createdBy: uid,
  });
  await entitiesRepo.retain([batch.id]);
  await entitiesRepo.retain([batch.id]); // 计数 3
  garbage = await entitiesRepo.release([batch.id, batch.id]); // 一次扣 2 → 剩 1
  check('批量按重复次数扣 2 次后仍不算垃圾', garbage.length === 0);
  garbage = await entitiesRepo.release([batch.id]); // 再扣 1 → 归零
  check('批量释放到零进入待删列表', garbage.length === 1);
  rc = Number(
    (await db.query(`SELECT reference_count FROM entities WHERE id = $1`, [batch.id])).rows[0]
      .reference_count,
  );
  check('批量释放不会扣成负数', rc === 0, String(rc));

  // -------------------------------------------------------------------------
  // [12] 迁移可重放（幂等）
  //
  // `provision()` 的判据是 KV 里的「最后应用的文件名」。标记丢了（换 KV、
  // 手动清缓存）就会从 0001 重放一遍。任何一步不幂等都会直接把存量部署打挂。
  // 这里在建好库、已经有数据的情况下把 17 个迁移再跑一遍。
  // -------------------------------------------------------------------------
  console.log('\n[12] 迁移重放幂等');
  let replayError = null;
  for (const f of files) {
    const text = readFileSync(path.join(ROOT, 'migrations', f), 'utf8');
    for (const stmt of splitStatements(text)) {
      if (!stmt.trim()) continue;
      try {
        await db.exec(stmt);
      } catch (e) {
        replayError = `${f}: ${e instanceof Error ? e.message : e}`;
        break;
      }
    }
    if (replayError) break;
  }
  check('全部迁移可重放', replayError === null, replayError ?? '');
  // 重放不该动业务数据
  const afterReplay = await settings();
  check('重放后积分没变', Number(afterReplay.credit) === 0, String(afterReplay.credit));
  check(
    '重放后容量包没变',
    Array.isArray(afterReplay.quota_packs) && afterReplay.quota_packs.length === 1,
  );

  // -------------------------------------------------------------------------
  // [13] 列表与搜索：动态拼接的 SQL、窗口函数分页、ILIKE 转义
  //
  // `FileRepo.list` 的 WHERE 是运行时拼的（每加一个过滤条件就往 params 里
  // push 一个占位符），最容易出现「参数序号错位」这种只在某种组合下才炸的
  // bug；`searchByName` 的 ILIKE 要给用户输入的 % 和 _ 转义。两条都用真的
  // Postgres 跑一遍。
  // -------------------------------------------------------------------------
  console.log('\n[13] 列表与搜索');
  const root2 = await filesRepo.create({ type: 1, name: 'list-test', ownerId: uid, parentId: null });
  const mk = (name, type) =>
    filesRepo.create({ type, name, ownerId: uid, parentId: root2.id });
  await mk('文档.txt', 0);
  await mk('a_b.txt', 0);
  await mk('axb.txt', 0);
  await mk('子目录', 1);
  await mk('另一个目录', 1);

  const baseArgs = { ownerId: null, orderBy: 'name', orderDirection: 'asc' };
  let r = await filesRepo.list({ ...baseArgs, parentId: root2.id, page: 0, pageSize: 10 });
  check('按父目录列出全部 5 项', r.files.length === 5 && r.total === 5, `${r.files.length}/${r.total}`);
  const allFiles = r.files;

  r = await filesRepo.list({
    ...baseArgs,
    parentId: root2.id,
    page: 0,
    pageSize: 10,
    typeFilter: 1,
  });
  check('只看目录：2 项', r.files.length === 2, String(r.files.length));

  r = await filesRepo.list({
    ...baseArgs,
    parentId: root2.id,
    page: 0,
    pageSize: 10,
    nameKeyword: '目录',
  });
  check('关键字过滤：2 项', r.files.length === 2, String(r.files.length));

  // 分页：pageSize 2，三页各 2/2/1
  const pages = [];
  for (let p = 0; p < 3; p += 1) {
    const page = await filesRepo.list({
      ...baseArgs,
      parentId: root2.id,
      page: p,
      pageSize: 2,
    });
    pages.push(page.files.length);
  }
  check('分页 2/2/1', pages.join(',') === '2,2,1', pages.join(','));
  const totalOnPage1 = (
    await filesRepo.list({ ...baseArgs, parentId: root2.id, page: 0, pageSize: 2 })
  ).total;
  check('窗口函数给出的是过滤后总数 5', totalOnPage1 === 5, String(totalOnPage1));

  // 空页：已知边界 —— 窗口函数扫不到行时 total 退化成 0
  const emptyPage = await filesRepo.list({
    ...baseArgs,
    parentId: root2.id,
    page: 9,
    pageSize: 2,
  });
  check('空页返回 0 行', emptyPage.files.length === 0);

  // ILIKE 转义：搜字面量 a_b 不能命中 axb
  const hitUnder = await filesRepo.searchByName({ ownerId: uid, keyword: 'a_b', offset: 0, limit: 10 });
  const hitNames = hitUnder.files.map((f) => f.name);
  check('搜 a_b 命中字面量', hitNames.includes('a_b.txt'), hitNames.join(','));
  check('搜 a_b 不命中 axb.txt', !hitNames.includes('axb.txt'), hitNames.join(','));
  check('搜索 total 与实际一致', hitUnder.total === hitUnder.files.length);

  // 回收站：moveToTrash 把 name 换成 uuid 并断开父目录
  const trashTarget = allFiles.find((f) => f.name === '文档.txt') ?? null;
  check('完整列表里能找到目标文件', !!trashTarget);
  if (trashTarget) {
    await filesRepo.moveToTrash([trashTarget.id]);
    const trash = await filesRepo.list({
      ...baseArgs,
      parentId: null,
      ownerId: uid,
      trash: true,
      page: 0,
      pageSize: 10,
    });
    check('回收站能列出被删项', trash.files.some((f) => f.id === trashTarget.id));
    const stillThere = await filesRepo.list({
      ...baseArgs,
      parentId: root2.id,
      page: 0,
      pageSize: 10,
    });
    check('原目录里不再列出', !stillThere.files.some((f) => f.id === trashTarget.id));
    check('目录总数相应减少到 4', stillThere.total === 4, String(stillThere.total));

  // -------------------------------------------------------------------------
  // [14] 生成型设置的空值修复（ensureSettings 里的 toFix 语句）
  //
  // `secret_key` 空 = JWT 可伪造；`hash_id_salt` 空 = ID 可枚举。修复语句
  // 必须只补「空值」的行，绝不能碰已经非空的（否则所有现存 ID/链接全部失效）。
  // -------------------------------------------------------------------------
  console.log('\n[14] 生成型设置空值修复');
  // 迁移只建表不插默认值（DEFAULT_SETTINGS 由 ensureSettings 运行时写入），
  // 先种出「siteID/secret_key 非空、hash_id_salt 被清空」的状态。
  await db.query(
    `INSERT INTO settings (name, value) VALUES ('siteID', 'site-123'), ('secret_key', 'sk-abc'), ('hash_id_salt', '')
     ON CONFLICT (name) DO NOTHING`,
  );
  const before = (await db.query(`SELECT name, value FROM settings WHERE name IN ('siteID','secret_key','hash_id_salt')`)).rows;
  const siteIdBefore = before.find((r) => r.name === 'siteID')?.value ?? '';
  const secretBefore = before.find((r) => r.name === 'secret_key')?.value ?? '';

  // 与 provider.ts 的 toFix 相同的语句
  const fixNames = ['siteID', 'secret_key', 'hash_id_salt'];
  for (const name of fixNames) {
    const v = `random-${Math.random().toString(36).slice(2)}`;
    await db.query(
      `UPDATE settings SET value = $1, updated_at = now()
       WHERE name = $2 AND (value IS NULL OR btrim(value) = '')`,
      [v, name],
    );
  }
  const after = (await db.query(`SELECT name, value FROM settings WHERE name IN ('siteID','secret_key','hash_id_salt')`)).rows;
  const byName = new Map(after.map((r) => [r.name, r.value ?? '']));
  check('空的 hash_id_salt 被补上随机值', (byName.get('hash_id_salt') ?? '').startsWith('random-'), byName.get('hash_id_salt'));
  check('非空的 secret_key 原样保留', byName.get('secret_key') === secretBefore);
  check('非空的 siteID 原样保留', byName.get('siteID') === siteIdBefore);
  }

  // -------------------------------------------------------------------------
  // [15] 迁移 0021：旧版播种的 R2 Default 必须清掉，且不能误伤有文件的策略
  // -------------------------------------------------------------------------
  console.log('\n[15] 默认存储策略清理迁移');
  const p21Path = path.join(ROOT, 'migrations', '0021_remove_default_policy.sql');
  const p21Text = readFileSync(p21Path, 'utf8');
  const run0021 = async () => {
    for (const stmt of splitStatements(p21Text)) {
      if (stmt.trim()) await db.exec(stmt);
    }
  };
  await db.query(
    `INSERT INTO groups (id, name) VALUES (9001, 'policy-cleanup-test')
     ON CONFLICT (id) DO NOTHING`,
  );
  await db.query(
    `INSERT INTO users (email, nick, group_users, settings)
     VALUES ('policy-cleanup@example.com', 't', 9001, '{"upload_policy_id": 9002}'::jsonb)
     ON CONFLICT (email) DO NOTHING`,
  );
  await db.query(
    `INSERT INTO storage_policies (id, name, type, settings)
     VALUES (9002, 'R2 Default', 's3', '{"relay": true}'::jsonb)
     ON CONFLICT (id) DO NOTHING`,
  );
  await db.query(
    `INSERT INTO nodes (id, name, type, storage_policy_nodes) VALUES (9001, 't', 'slave', 9002)
     ON CONFLICT (id) DO NOTHING`,
  );
  await db.query(`UPDATE groups SET storage_policy_id = 9002 WHERE id = 9001`);
  await db.query(
    `INSERT INTO group_storage_policies (group_id, policy_id) VALUES (9001, 9002)
     ON CONFLICT DO NOTHING`,
  );

  await run0021();
  const gone = (await db.query(`SELECT deleted_at FROM storage_policies WHERE id = 9002`)).rows[0];
  check('旧默认策略被软删', Boolean(gone?.deleted_at));
  const gAfter = (await db.query(`SELECT storage_policy_id FROM groups WHERE id = 9001`)).rows[0];
  check('系统组解除策略绑定', gAfter?.storage_policy_id == null, String(gAfter?.storage_policy_id));
  const links = (await db.query(`SELECT COUNT(*)::int AS n FROM group_storage_policies WHERE group_id = 9001`)).rows[0];
  check('组策略关联表清空', Number(links?.n) === 0, String(links?.n));
  const nodeAfter = (await db.query(`SELECT storage_policy_nodes FROM nodes WHERE id = 9001`)).rows[0];
  check('节点解除策略绑定', nodeAfter?.storage_policy_nodes == null);
  const userAfter = (await db.query(
    `SELECT settings FROM users WHERE email = 'policy-cleanup@example.com'`,
  )).rows[0];
  check('用户上传偏好被清掉', userAfter?.settings?.upload_policy_id == null);

  // 有文件挂在同名策略上时整组跳过，否则文件会失去策略归属
  await db.query(
    `INSERT INTO storage_policies (id, name, type, settings)
     VALUES (2, 'R2 Default', 's3', '{"relay": true}'::jsonb)
     ON CONFLICT (id) DO NOTHING`,
  );
  await db.query(
    `INSERT INTO files (id, type, name, owner_id, storage_policy_files)
     VALUES (9001, 0, 'keep.txt', (SELECT id FROM users WHERE email = 'policy-cleanup@example.com'), 2)
     ON CONFLICT (id) DO NOTHING`,
  );
  await db.query(
    `INSERT INTO storage_policies (id, name, type, settings)
     VALUES (3, 'R2 Default', 's3', '{"relay": true}'::jsonb)
     ON CONFLICT (id) DO NOTHING`,
  );
  await db.query(`UPDATE groups SET storage_policy_id = 2 WHERE id = 9001`);
  await run0021();
  const kept = (await db.query(`SELECT deleted_at FROM storage_policies WHERE id = 2`)).rows[0];
  check('有文件的同名策略不被误删', !kept?.deleted_at);
  const clean = (await db.query(`SELECT deleted_at FROM storage_policies WHERE id = 3`)).rows[0];
  check('无文件的同名策略照常清掉', Boolean(clean?.deleted_at));
  const gKept = (await db.query(`SELECT storage_policy_id FROM groups WHERE id = 9001`)).rows[0];
  check('有文件的策略仍保持组绑定', Number(gKept?.storage_policy_id) === 2, String(gKept?.storage_policy_id));

  console.log('\n[16] WOPI 锁的原子 CAS（并发 LOCK 只能有一个成功）');
  const lockBundle = path.join(outDir, 'atomicLock.mjs');
  await build({
    entryPoints: [path.join(ROOT, 'src/lib/atomicLock.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    outfile: lockBundle,
    logLevel: 'silent',
  });
  const { readLock, acquireLock, releaseLock } = await import(`file://${lockBundle}`);
  const lockSql = makeSql(db);
  const lockKey = 'wopi_lock:test-file';
  await lockSql`DELETE FROM key_values WHERE key = ${lockKey}`;
  check('初始无锁', (await readLock(lockSql, lockKey)) === null);
  check('第一个 LOCK 成功', await acquireLock(lockSql, lockKey, 'token-A'));
  check('并发的第二个 LOCK 被拒', (await acquireLock(lockSql, lockKey, 'token-B')) === false);
  check('持有者是 token-A', (await readLock(lockSql, lockKey)) === 'token-A');
  check('自己的 REFRESH 成功', await acquireLock(lockSql, lockKey, 'token-A'));
  check('别人的 UNLOCK 被拒', (await releaseLock(lockSql, lockKey, 'token-B')) === false);
  check('自己的 UNLOCK 成功', await releaseLock(lockSql, lockKey, 'token-A'));
  check('释放后无锁', (await readLock(lockSql, lockKey)) === null);
  check('无锁时 UNLOCK 放行（对齐原行为）', await releaseLock(lockSql, lockKey, 'token-C'));
  // 并发抢锁：两个同时发，仅一个拿到
  await lockSql`DELETE FROM key_values WHERE key = ${lockKey}`;
  const results = await Promise.all([
    acquireLock(lockSql, lockKey, 'X'),
    acquireLock(lockSql, lockKey, 'Y'),
  ]);
  check('两个并发 LOCK 恰好一个成功', results.filter(Boolean).length === 1, JSON.stringify(results));
  await lockSql`DELETE FROM key_values WHERE key = ${lockKey}`;
} catch (e) {
  failed += 1;
  console.error('\n  ERROR', e instanceof Error ? e.message : e);
  if (e instanceof Error && e.stack) console.error(e.stack.split('\n').slice(0, 4).join('\n'));
} finally {
  await db.close().catch(() => undefined);
  rmSync(outDir, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
