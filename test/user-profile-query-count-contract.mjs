// 用户响应（`/user`、登录响应）的查询次数契约（防性能回归）。
//
// 背景：用户组设置 `default_pinned` 是一串分享 ID，`buildUserResponse` 要把
// 它们翻成 `pined` 列表。旧实现在循环里逐条 `shares.byId()` + `files.byId()`，
// 也就是 **2N 次串行查询**；这段代码在每次登录和首屏的 `/user` 上都会跑，
// 配了 5 个默认固定项就是 10 次 Neon HTTPS 往返（冷态每次 200~500ms）。
//
// 现在钉住的状态：固定项数无论多少，固定成本都是 2 条 IN 查询
// （分享一条、文件一条）。有人把循环改回来，这里会立刻红。
//
// 跑法：npm run test:user-profile-query-count
import { PGlite } from '@electric-sql/pglite';
import { build } from 'esbuild';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(ROOT, '.tmpbuild', 'userprofileqc');
mkdirSync(dir, { recursive: true });
const DOLLAR = String.fromCharCode(36);

let passed = 0;
let failed = 0;
const check = (label, ok, detail) => {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
};

const db = new PGlite();
let sqlCount = 0;
const sql = async (first, ...rest) => {
  let text; let params;
  if (Array.isArray(first)) {
    params = rest; let acc = '';
    for (let k = 0; k < first.length; k += 1) { acc += first[k]; if (k < params.length) acc += DOLLAR + (k + 1); }
    text = acc;
  } else { text = first; params = Array.isArray(rest[0]) ? rest[0] : rest; }
  sqlCount += 1;
  const r = await db.query(text, params);
  return r.rows;
};
sql.unsafe = sql;

const migDir = path.join(ROOT, 'migrations');
for (const f of readdirSync(migDir).filter((x) => x.endsWith('.sql')).sort()) {
  const content = readFileSync(path.join(migDir, f), 'utf8');
  for (const stmt of content.split(/;\s*$/m)) {
    const s = stmt.trim();
    if (s) { try { await db.exec(s); } catch { /* PGlite 不支持的语句跳过 */ } }
  }
}

// Node 加载不了 `cloudflare:sockets`：用空模块替掉，只要类型对得上就能打包。
const cfStub = path.join(dir, 'cf-sockets-stub.mjs');
writeFileSync(cfStub, 'export const connect = () => { throw new Error("cloudflare:sockets is not available in this test"); };\n');
const out = path.join(dir, 'svc.mjs');
await build({
  entryPoints: [path.join(ROOT, 'src/services/user.ts')],
  bundle: true, format: 'esm', platform: 'node', target: 'node20',
  alias: { 'cloudflare:sockets': cfStub },
  outfile: out, logLevel: 'silent',
});
const M = await import(pathToFileURL(out).href);
const { UserService } = M;
check('UserService 可导出', typeof UserService === 'function');

const repoOut = path.join(dir, 'repo.mjs');
await build({
  entryPoints: [path.join(ROOT, 'src/db/repo.ts')],
  bundle: true, format: 'esm', platform: 'node', target: 'node20',
  alias: { 'cloudflare:sockets': cfStub },
  outfile: repoOut, logLevel: 'silent',
});
const R = await import(pathToFileURL(repoOut).href);

await sql("INSERT INTO groups (id, name, permissions, settings) VALUES (1, $1, decode('00000000','hex'), $2::jsonb)",
  ['g', JSON.stringify({})]);
await sql('INSERT INTO users (id, email, nick, status, group_users) VALUES (1, $1, $2, $3, 1)',
  ['a@b.c', 'u', 'active']);
await sql('INSERT INTO users (id, email, nick, status, group_users) VALUES (2, $1, $2, $3, 1)',
  ['other@b.c', 'other', 'active']);
const mkFile = async (name) => {
  const r = await sql('INSERT INTO files (name, type, owner_id, file_children) VALUES ($1, 0, 1, NULL) RETURNING id', [name]);
  return r[0].id;
};
const mkShare = async (fileId, ownerId) => {
  const r = await sql('INSERT INTO shares (file_shares, user_shares) VALUES ($1, $2) RETURNING id', [fileId, ownerId]);
  return r[0].id;
};

const user = (await sql('SELECT * FROM users WHERE id = 1'))[0];
const groupRow = (await sql('SELECT * FROM groups WHERE id = 1'))[0];

const ctx = {
  env: {},
  user: null,
  codec: {
    encodeUserID: (id) => 'u' + id,
    encodeGroupID: (id) => 'g' + id,
    encodeShareID: (id) => 's' + id,
  },
  shares: new R.ShareRepo(sql),
  files: new R.FileRepo(sql),
  groups: new R.GroupRepo(sql),
  settings: { get: () => undefined, getJson: (_k, d) => d },
};
const svc = new UserService(ctx);

const pinnedGroup = (ids) => ({ ...groupRow, settings: { default_pinned: ids } });

// --- 4 个默认固定分享 ---
const ids = [];
const names = [];
for (let i = 0; i < 4; i += 1) {
  const fid = await mkFile('pin-' + i + '.txt');
  names.push('pin-' + i + '.txt');
  ids.push(await mkShare(fid, 1));
}
sqlCount = 0;
const res = await svc.buildUserResponse(user, true, pinnedGroup(ids));
check('4 个默认固定项只发 2 条 SQL（分享 1 + 文件 1）', sqlCount === 2, 'SQL=' + sqlCount);
check('4 项全部出现在 pined 里', res.pined && res.pined.length === 4, 'len=' + (res.pined ? res.pined.length : 'none'));
check('pined 保持管理端配置顺序且带文件名',
  JSON.stringify(res.pined && res.pined.map((p) => p.name)) === JSON.stringify(names),
  JSON.stringify(res.pined));

// --- 项数翻倍，查询数不涨（N+1 回归红线）---
const many = [];
for (let i = 0; i < 8; i += 1) {
  const fid = await mkFile('many-' + i + '.txt');
  many.push(await mkShare(fid, 1));
}
sqlCount = 0;
const resMany = await svc.buildUserResponse(user, true, pinnedGroup(many));
check('8 个默认固定项仍是 2 条 SQL', sqlCount === 2, 'SQL=' + sqlCount);
check('8 项全部返回', resMany.pined && resMany.pined.length === 8, 'len=' + (resMany.pined ? resMany.pined.length : 'none'));

// --- 单条 / 空列表的边界 ---
sqlCount = 0;
const resOne = await svc.buildUserResponse(user, true, pinnedGroup([many[0]]));
check('1 个默认固定项仍是 2 条 SQL', sqlCount === 2, 'SQL=' + sqlCount);
check('1 项返回', resOne.pined && resOne.pined.length === 1);

sqlCount = 0;
const resNone = await svc.buildUserResponse(user, true, pinnedGroup([]));
check('没有默认固定项时 0 条额外 SQL', sqlCount === 0, 'SQL=' + sqlCount);
check('pined 为 undefined', resNone.pined === undefined);

// --- 已删除 / 非法的 ID 被跳过，且不额外查询 ---
const gone = await mkShare(await mkFile('gone.txt'), 1);
await sql('UPDATE shares SET deleted_at = now() WHERE id = $1', [gone]);
sqlCount = 0;
const resGone = await svc.buildUserResponse(user, true, pinnedGroup([...ids, gone, 0, -5, 'x']));
check('已删除/非法 ID 被跳过且仍是 2 条 SQL', sqlCount === 2, 'SQL=' + sqlCount);
check('只返回仍然存在的 4 项', resGone.pined && resGone.pined.length === 4, 'len=' + (resGone.pined ? resGone.pined.length : 'none'));

// --- 用户自己固定的分享（settings.pined）不受影响 ---
const selfPinned = { ...user, settings: { pined: [{ uri: 'cloudreve://s' + many[0] + '@share', name: 'mine' }] } };
sqlCount = 0;
const resDup = await svc.buildUserResponse(selfPinned, true, pinnedGroup([...many]));
check('与自己固定的项去重后不重复出现',
  resDup.pined && resDup.pined.length === 8, 'len=' + (resDup.pined ? resDup.pined.length : 'none'));
check('第一条是自己的固定项', resDup.pined && resDup.pined[0].name === 'mine', JSON.stringify(resDup.pined && resDup.pined[0]));

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
