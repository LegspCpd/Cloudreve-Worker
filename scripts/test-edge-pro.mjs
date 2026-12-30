/**
 * 「还原官方 Pro 功能」那批改动的回归测试。
 *
 * 能纯函数化的都真跑一遍（分享白名单、OAuth state 签名、WOPI 另存为文件名）；
 * 必须挂在路由里的（可写分享上传、2FA 二次验证、元数据补扫）做接线断言，
 * 防止有人删掉某一行而没被发现。
 *
 * 跑法：`npm run test:edge-pro`
 */
import { build } from 'esbuild';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cache = path.join(ROOT, 'node_modules', '.cache', 'edgepro');
mkdirSync(cache, { recursive: true });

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

/** 把几个纯模块打成一个 ESM 包再 import —— 和 test-media 的做法一致。 */
const entry = path.join(cache, 'entry.ts');
const { writeFileSync } = await import('node:fs');
writeFileSync(
  entry,
  [
    `export * from ${JSON.stringify(path.join(ROOT, 'src/services/share-rules.ts').replaceAll('\\', '/'))};`,
    `export * from ${JSON.stringify(path.join(ROOT, 'src/lib/oauthState.ts').replaceAll('\\', '/'))};`,
    `export * from ${JSON.stringify(path.join(ROOT, 'src/services/wopi-relative.ts').replaceAll('\\', '/'))};`,
  ].join('\n'),
);
const bundle = path.join(cache, 'bundle.mjs');
await build({
  entryPoints: [entry],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  outfile: bundle,
  logLevel: 'silent',
});
const { shareAclAllows, normalizeShareAcl, signOauthState, verifyOauthState, relativeTargetName } =
  await import(`file://${bundle}?t=${Date.now()}`);

// ---------------------------------------------------------------------------
// [1] 分享访问白名单
// ---------------------------------------------------------------------------
console.log('分享白名单:');
{
  const acl = { users: [7, 9], groups: [3] };
  check('没配白名单 = 公开', shareAclAllows(undefined, null, 1) === true);
  check('空数组 = 公开', shareAclAllows({ users: [], groups: [] }, null, 1) === true);
  check('匿名访客在白名单下被拒', shareAclAllows(acl, null, 1) === false);
  check('名单内的用户放行', shareAclAllows(acl, { id: 7, groupId: 99 }, 1) === true);
  check('名单内的组放行', shareAclAllows(acl, { id: 42, groupId: 3 }, 1) === true);
  check('名单外的人被拒', shareAclAllows(acl, { id: 8, groupId: 4 }, 1) === false);
  check('属主自己不受限', shareAclAllows(acl, { id: 1, groupId: 4 }, 1) === true);
  check('属主匿名态也放行（id 相同）', shareAclAllows(acl, { id: 1 }, 1) === true);

  check('规整：去重 + 丢弃非法值', JSON.stringify(normalizeShareAcl({ users: [1, 1, '2', 0, -3, 'x'], groups: [] })) === '{"users":[1,2],"groups":[]}');
  check('规整：空名单返回 undefined', normalizeShareAcl({ users: [], groups: [] }) === undefined);
  check('规整：非对象返回 undefined', normalizeShareAcl('abc') === undefined);
  check('规整：两边都空但都是非法值 → undefined', normalizeShareAcl({ users: ['x'], groups: null }) === undefined);
  const big = normalizeShareAcl({ users: Array.from({ length: 500 }, (_, i) => i + 1) });
  check('规整：上限 200', big.users.length === 200, String(big.users.length));
}

// ---------------------------------------------------------------------------
// [2] OAuth state 签名（防 CSRF）
// ---------------------------------------------------------------------------
console.log('OAuth state:');
{
  const secret = 'site-secret';
  const now = 1_700_000_000_000;
  const state = await signOauthState(secret, 12, 5, now);
  check('格式是 id.ts.hmac', /^12\.\d{13}\.[0-9a-f]{64}$/.test(state), state);
  check('能验回策略 ID', (await verifyOauthState(secret, state, 5, now)) === 12);
  check('换个人提交验不过', (await verifyOauthState(secret, state, 6, now)) === null);
  check('换密钥验不过', (await verifyOauthState('other', state, 5, now)) === null);
  check('超过 15 分钟过期', (await verifyOauthState(secret, state, 5, now + 16 * 60 * 1000)) === null);
  check('14 分钟内仍然有效', (await verifyOauthState(secret, state, 5, now + 14 * 60 * 1000)) === 12);

  const tampered = state.slice(0, -1) + (state.endsWith('0') ? '1' : '0');
  check('改签名验不过', (await verifyOauthState(secret, tampered, 5, now)) === null);
  check('改策略 ID 验不过', (await verifyOauthState(secret, state.replace(/^12\./, '13.'), 5, now)) === null);
  check('旧的裸策略 ID 不再被接受', (await verifyOauthState(secret, '12', 5, now)) === null);
  check('垃圾串返回 null', (await verifyOauthState(secret, 'a.b.c', 5, now)) === null);
  check('空串返回 null', (await verifyOauthState(secret, '', 5, now)) === null);
}

// ---------------------------------------------------------------------------
// [3] WOPI 另存为的文件名
// ---------------------------------------------------------------------------
console.log('WOPI 另存为:');
{
  check('没建议名 → (copy)', relativeTargetName('a.docx', '') === 'a (copy).docx');
  check('无扩展名的原名', relativeTargetName('readme', '') === 'readme (copy)');
  check('只给扩展名 → 换后缀', relativeTargetName('a.docx', '.xlsx') === 'a.xlsx');
  check('星号前缀被去掉', relativeTargetName('a.docx', '*b.docx') === 'b.docx');
  check('星号 + 只给扩展名', relativeTargetName('a.docx', '*.pdf') === 'a.pdf');
  check('完整名字直接用', relativeTargetName('a.docx', '报表 2024.docx') === '报表 2024.docx');
  check('只有星号 → (copy)', relativeTargetName('a.docx', '*') === 'a (copy).docx');
  check('点开头的怪名字不会被当扩展名', relativeTargetName('a.docx', '.hidden/x') === '.hidden/x');
}

// ---------------------------------------------------------------------------
// [4] 接线断言
// ---------------------------------------------------------------------------
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
console.log('接线:');
{
  // --- 可写分享上传 ---
  const upload = read('src/services/upload.ts');
  check('上传会话区分分享来源', upload.includes('createShareSession'));
  check('分享会话以属主身份执行', /this\.ctx\.withUser\(owner\)/.test(upload));
  check(
    '分享分片必须带回调密钥 + 访客本人 + 分享仍可写（S15）',
    /if \(session\.viaShare\) \{[\s\S]{0,400}timingSafeEqual\(session\.callbackSecret, callbackSecret\)[\s\S]{0,400}session\.visitorId !== this\.ctx\.user\.id[\s\S]{0,200}assertShareSessionWritable\(session\)/.test(
      upload,
    ),
  );
  check('会话结构里有 viaShare 标记', read('src/storage/types.ts').includes('viaShare?: boolean'));
  const fsSrc = read('src/services/fs.ts');
  check('导航器提供 shareWriteOwner', /async shareWriteOwner\(uri: URI/.test(fsSrc));
  check('白名单闸门在密码校验之前', fsSrc.indexOf('shareAclAllows(') > 0 && fsSrc.indexOf('shareAclAllows(') < fsSrc.indexOf('share.password && !isOwner'));

  // --- WOPI 另存为 ---
  const fileSrc = read('src/routes/file.ts');
  check('PUT_RELATIVE 被分发', /PUT_RELATIVE/.test(fileSrc) && /wopiPutRelative/.test(fileSrc));
  check('重名回 409 + X-WOPI-Result', /FileAlreadyExists/.test(fileSrc));
  check('另存为给出了新会话地址', /access_token=\$\{encodeURIComponent\(token\)\}/.test(fileSrc));

  // --- 视频封面 ---
  check('封面脚本按开关注入', read('src/services/edge-runtime.ts').includes("thumb_video_cover_enabled"));

  // --- 元数据补扫 ---
  const admin = read('src/routes/admin.ts');
  check('管理端有补扫接口', /post\('\/media\/backfill'/.test(admin));
  check('三个开关全关时直接报错', /All media_meta_\* switches are off/.test(admin));
  const backfill = read('src/services/media/backfill.ts');
  check('补扫只挑没抽过的文件', backfill.includes('NOT EXISTS (SELECT 1 FROM metadata'));
  check('补扫单批上限 200', /Math\.min\(Math\.max\(Number\(opts\.limit \?\? 20\) \|\| 20, 1\), 200\)/.test(backfill));
  check('补扫返回 remaining', backfill.includes('remaining: Number(left[0]?.n ?? 0)'));

  // --- 2FA 二次验证 ---
  const user = read('src/services/user.ts');
  check('UserService 有 assertReauth', /async assertReauth\(code: string \| undefined\)/.test(user));
  check('改密码前要验码', /await this\.assertReauth\(patch\.two_fa_code\)/.test(user));
  check('销号前要验码', read('src/routes/user.ts').includes("assertReauth(c.req.query('two_fa_code'))"));
  check('开关进了默认设置', /reauth_2fa:\s*'0'/.test(read('src/settings/defaults.ts')));

  // --- OAuth state ---
  check('发起授权时签名', /signOauthState/.test(admin));
  check('回调时验签', /verifyOauthState\(/.test(admin));
  check('OneDrive 的 state 不再是裸 ID', !read('src/storage/onedrive.ts').includes('String(this.policy.id)'));

  // --- 分享白名单 ---
  const share = read('src/services/share.ts');
  check('创建分享接收 acl', /acl\?: unknown/.test(share));
  check('创建时写入 props.acl', /\.\.\.\(acl \? \{ acl \} : \{\}\)/.test(share));
  check('编辑时写入 props.acl', /nextProps\.acl = acl/.test(share));
  check('编辑不冲掉旧的 writable', /if \(params\.writable !== undefined\) nextProps\.writable/.test(share));
  check('分享详情拒绝名单外的人', /shareAclAllows\(/.test(share));
  // 服务层接了没用 —— 路由不把 body.acl 透传下来的话，这个功能等于不存在
  check('路由透传 acl', /acl: body\.acl/.test(read('src/routes/share.ts')));
  check('属主能看到自己配的白名单', /res\.acl = \{/.test(share) && /encodeUserID/.test(share));

  // --- 可写分享的按钮显隐 ---
  // 前端完全靠 capability 位决定显示哪些按钮，后端不补位的话分享页永远只读
  const shareStart = fsSrc.lastIndexOf('case FileSystemType.Share:');
  const shareBranch = fsSrc.slice(
    shareStart,
    fsSrc.indexOf('case FileSystemType.Trash:', shareStart),
  );
  check(
    '写能力位只在可写分享里加',
    /if \(this\.activeShare\?\.writable\) \{\s*flags\.push\(NC\.CreateFile, NC\.RenameFile, NC\.UploadFile/.test(
      shareBranch,
    ),
  );
  check('只读分享的初始能力位不含写', !/DownloadFile,\s*NC\.ListChildren[\s\S]{0,200}?NC\.UploadFile/.test(
    shareBranch.slice(0, shareBranch.indexOf('if (this.activeShare')),
  ));

  // --- 高级搜索 ---
  // 前端 AdvanceSearch 把条件编进 URI 调 /file/list。常量表抄了不消费等于没做。
  check('URI 搜索参数有解析器', /parseSearchFilters/.test(read('src/lib/searchQuery.ts')));
  check('列表接上了搜索分支', /parseSearchFilters\(uri\.query\)/.test(fsSrc));
  check('repo 有递归子树查询', /WITH RECURSIVE scope/.test(read('src/db/repo.ts')));
  check('搜索进了 CI', /advanced-search/.test(read('package.json')));

  // --- 杂项修复 ---
  check('WOPI 会话 TTL 读设置', /viewer_session_timeout/.test(read('src/routes/file.ts')));
  // 上游 2026-12-02 discussion #3635：OnlyOffice 服务端回调 wopisrc，拿不到
  // 前端 session.access_token；端点要求 token，不带就 checkFileInfo 403。
  check(
    'wopisrc 带 access_token',
    /file\/wopi\/\$\{[^}]+\}\?access_token=\$\{encodeURIComponent\(token\)\}/.test(read('src/routes/file.ts')),
  );
  check('share/save 密码也限速', (share.match(/hitRateLimit/g) || []).length >= 2);
  check('mime_mapping 进设置', /mime_mapping: '\{\}'/.test(read('src/settings/defaults.ts')));
  check('MIME 合并自定义映射', /applyMimeMapping/.test(read('src/lib/mime.ts')));
  check('cron 有实体回收', /collectStaleEntities/.test(read('src/services/cron.ts')));

  // --- 资源分类（侧栏 图片/视频/音乐/文档）---
  // URI ?category=image → 分类查询串整体替换（上游 operation.go:72）。之前不认
  // category，点分类退化成普通列表，整个分类入口是死的。
  check('category 参数有解析', /SearchQueryKeys\.category/.test(fsSrc) && /resolveSearchFilters/.test(fsSrc));
  check('未知分类拒绝', /unknown category/.test(fsSrc));
  check('defaults 种了四个分类查询串', ['image','video','audio','document'].every((c) => read('src/settings/defaults.ts').includes(`explorer_category_${c}_query`)));

  // --- 搜索结果的深层路径 ---
  // searchUnder 返回子树任意深度的行，path/操作 URI 必须按真实深度拼。
  // 以前拿「搜索目录 + 文件名」拼，深层文件点开/下载/改名全部 404。
  check('repo 有批量祖先路径查询', /ancestorPaths/.test(read('src/db/repo.ts')));
  check('列表搜索分支用了真实路径', /ancestorPaths/.test(fsSrc));
  check('搜索子项 URI 清掉搜索参数', /withQuery\(\s*new URLSearchParams\(\)\s*,?\s*\)/.test(read('src/services/fs.ts')));
  check('回收站整体禁搜索', /fsType !== FileSystemType\.Trash/.test(fsSrc));
  check('目录分享转存明确拒绝', /Saving a shared folder is not supported/.test(read('src/services/share.ts')));
  const save = read('src/db/repo.ts').split('async saveSharedFile(')[1]?.split('  async ')[0] ?? '';
  check('转存写入与两项扣减在同一条 SQL 内', (save.match(/this\.sql`/g) ?? []).length === 1 &&
    save.includes('UPDATE users') && save.includes('UPDATE shares') && save.includes('INSERT INTO files'));

  // --- 转存（/share/save）必须与导航器同权限 ---
  // resolveShareSource 是 saveToMyFiles 取源文件的唯一入口，原来只判有效期和
  // 密码，漏了「访问白名单」和「分享下载」两道闸门 —— 名单外的人（或被停用
  // ShareDownload 的用户组）能把整个文件转存进自己网盘再从自己空间下载。
  {
    const shareSrc = read('src/services/share.ts');
    const fnBody = shareSrc.slice(
      shareSrc.indexOf('async resolveShareSource('),
      shareSrc.indexOf('async saveToMyFiles('),
    );
    check('resolveShareSource 判访问白名单', /shareAclAllows\(/.test(fnBody));
    check('resolveShareSource 判分享下载权限', /GroupPermission\.ShareDownload/.test(fnBody));
    check('resolveShareSource 传入当前用户身份', /groupId: this\.ctx\.user\.group\.id/.test(fnBody));
  }
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
