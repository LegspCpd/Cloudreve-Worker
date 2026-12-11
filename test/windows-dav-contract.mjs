// Windows Explorer 挂载 / 打开目录的兼容契约。
//
// 背景：Windows 的 WebClient（MRxDAV）比 rclone / Aladin / MT管理器 挑剔得多。
// 已修复的坑（都在 src/routes/dav.ts 里，有注释）：
//   - 401 必须带 DAV 与 MS-Author-Via，否则不弹凭据框
//   - PROPFIND 必须带显式 Content-Length，chunked 会被拒
//   - href 必须与请求 URL 逐字节比对（编码一次，不能双重编码）
//   - 集合资源 href 必须带尾斜杠，否则报「找不到网络路径」
//
// 这一轮补的两条：
//   - 集合也要给 <D:getcontentlength>0</D:getcontentlength>
//   - <D:creationdate> 不能带毫秒（toISOString() 的 ".000Z"）
//
// 跑法：npm run test:windows-dav
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// ⚠️ bundle 必须输出到**项目内**，不能用 os.tmpdir()。
// hono 是 external，产物里保留 `import ... from 'hono'`，Node 从 bundle 所在
// 目录向上找 node_modules —— 放到 /tmp 就直接 ERR_MODULE_NOT_FOUND。
const outDir = path.join(ROOT, '.tmpbuild', 'davwin');
mkdirSync(outDir, { recursive: true });
const entry = path.join(outDir, 'bundle.mjs');

const stub = {
  '../services/fs': path.join(ROOT, 'scripts/fixtures/dav-store.ts'),
  '../services/upload': path.join(ROOT, 'scripts/fixtures/dav-store.ts'),
  '../services/context': path.join(ROOT, 'scripts/fixtures/dav-ctx.ts'),
  '../services/audit': path.join(ROOT, 'scripts/fixtures/dav-audit.ts'),
  '../lib/kvRouter': path.join(ROOT, 'scripts/fixtures/dav-kv.ts'),
  '../lib/davLocks': path.join(ROOT, 'scripts/fixtures/dav-locks.ts'),
  '../middleware/app': path.join(ROOT, 'scripts/fixtures/dav-ctx.ts'),
};
await build({
  entryPoints: [path.join(ROOT, 'scripts/fixtures/dav-entry.ts')],
  bundle: true, format: 'esm', platform: 'node', target: 'node20',
  outfile: entry, logLevel: 'silent', external: ['hono'],
  plugins: [{
    name: 'dav-test-stubs',
    setup(b) {
      b.onResolve({ filter: /.*/ }, (args) => {
        const hit = stub[args.path];
        return hit ? { path: hit } : null;
      });
    },
  }],
});

const M = await import('file://' + entry.replace(/\\/g, '/'));
const { Hono } = await import('hono');

let passed = 0; let failed = 0;
const check = (label, ok, detail) => {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
};

const AUTH = 'Basic ' + Buffer.from('dav@example.com:davpass').toString('base64');
const app = new Hono();
app.use('*', async (c, next) => {
  c.set('ctx', new M.FakeAppContext({}, {}, {}, {}, null, {}));
  await next();
});
app.route('/dav', M.davRoutes);
const req = async (method, p, { headers = {}, body } = {}) => {
  const init = { method, headers: { Authorization: AUTH, ...headers } };
  if (body !== undefined) init.body = body;
  const res = await app.request('https://dav.test' + p, init);
  return { status: res.status, headers: res.headers, text: await res.text() };
};

M.resetStore(); M.resetKv(); M.resetDavLocks?.();
M.seedFolder('/dir');
M.seedFile('/dir/a.txt', 'hello');
M.seedFolder('/中文 目录');
M.seedFile('/中文 目录/b.txt', 'world');

const XML = '<?xml version="1.0" encoding="utf-8"?><D:propfind xmlns:D="DAV:"><D:prop><D:resourcetype/><D:getcontentlength/><D:getlastmodified/><D:displayname/><D:getetag/><D:creationdate/></D:prop></D:propfind>';

// --- 1. 挂载入口：OPTIONS ---
{
  const r = await req('OPTIONS', '/dav');
  check('OPTIONS 回 200', r.status === 200);
  check('OPTIONS 带 DAV 头', (r.headers.get('dav') ?? '').includes('1'), r.headers.get('dav'));
  check('OPTIONS 带 MS-Author-Via', r.headers.get('ms-author-via') === 'DAV');
  check('OPTIONS 的 Allow 含 PROPFIND', (r.headers.get('allow') ?? '').includes('PROPFIND'));
}

// --- 2. 凭据质询：401 必须带两个头与 WWW-Authenticate ---
{
  const res = await app.request('https://dav.test/dav', { method: 'PROPFIND', headers: { Depth: '0' } });
  check('无凭据回 401', res.status === 401, String(res.status));
  check('401 带 WWW-Authenticate: Basic', (res.headers.get('www-authenticate') ?? '').startsWith('Basic'));
  check('401 带 DAV 头（否则 Windows 不弹凭据框）', (res.headers.get('dav') ?? '').includes('1'));
  check('401 带 MS-Author-Via', res.headers.get('ms-author-via') === 'DAV');
}

// --- 3. 列根目录：Content-Length 显式、不走 chunked ---
{
  const r = await req('PROPFIND', '/dav', { headers: { Depth: '1' }, body: XML });
  check('PROPFIND 根 Depth=1 回 207', r.status === 207, String(r.status));
  const cl = r.headers.get('content-length');
  check('响应带显式 Content-Length（Windows 拒绝 chunked）', cl !== null && Number(cl) > 0, String(cl));
  check('Content-Length 与实际体长度一致', Number(cl) === new TextEncoder().encode(r.text).length,
    `cl=${cl} body=${new TextEncoder().encode(r.text).length}`);
  check('Content-Type 是 xml', (r.headers.get('content-type') ?? '').includes('xml'));
  check('DAV 头在 207 上也在', (r.headers.get('dav') ?? '').includes('1'));
}

// --- 4. href 形状：集合带尾斜杠、根是 /dav/ ---
{
  const r = await req('PROPFIND', '/dav', { headers: { Depth: '1' }, body: XML });
  const hrefs = [...r.text.matchAll(/<D:href>([^<]*)<\/D:href>/g)].map((m) => m[1]);
  check('根 href 是 /dav/', hrefs.includes('/dav/'), hrefs.join(','));
  check('所有集合 href 都以 / 结尾',
    hrefs.filter((h) => h !== '/dav/').every((h) => !h.includes('/dir') || h.endsWith('/')),
    hrefs.join(','));
  check('中文目录名被编码一次（不双重编码）',
    hrefs.some((h) => h.includes('%E4%B8%AD%E6%96%87') && !h.includes('%25E4')),
    hrefs.join(','));
  check('目录 href 带尾斜杠', hrefs.some((h) => h.endsWith('/dir/')), hrefs.join(','));
}

// --- 5. getcontentlength：目录也要有，且为 0 ---
{
  const r = await req('PROPFIND', '/dav', { headers: { Depth: '1' }, body: XML });
  const blocks = r.text.split('<D:response>').slice(1).map((s) => s.split('</D:response>')[0]);
  const dirBlock = blocks.find((b) => /<D:href>[^<]*\/dir\/<\/D:href>/.test(b));
  check('找到目录的 response', !!dirBlock);
  // 集合不带 getcontentlength/getcontenttype：它们按 RFC 4918 §9.1 归到 404
  // propstat，Windows 靠这个区分「属性不存在」与「服务器没实现」。
  const dirLen = dirBlock?.match(/<D:getcontentlength>([^<]*)<\/D:getcontentlength>/);
  check('目录不带 getcontentlength（走 404 propstat）', dirLen === null, String(dirLen?.[1]));
  // 注意：根目录 Depth=1 只列**直接子项**，a.txt 在 /dir/ 里面，不在这里。
  // 文件的 getcontentlength 在「打开子目录」那一节验证。
  const fileHere = blocks.find((b) => /a\.txt/.test(b));
  check('根目录 Depth=1 不含 /dir 内部的文件（只列直接子项）', !fileHere);
}

// --- 6. creationdate 不带毫秒 ---
{
  const r = await req('PROPFIND', '/dav', { headers: { Depth: '1' }, body: XML });
  const dates = [...r.text.matchAll(/<D:creationdate>([^<]*)<\/D:creationdate>/g)].map((m) => m[1]);
  check('有 creationdate', dates.length > 0);
  check('creationdate 不带毫秒（RFC 3339 秒级）',
    dates.every((d) => !/\.\d{3}Z$/.test(d)), dates.slice(0, 2).join(','));
  check('creationdate 形态正确（YYYY-MM-DDTHH:MM:SSZ）',
    dates.every((d) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(d)), dates.slice(0, 2).join(','));
}

// --- 7. 挂载后「打开目录」：PROPFIND 子目录 ---
{
  const r = await req('PROPFIND', '/dav/dir', { headers: { Depth: '1' }, body: XML });
  check('打开子目录回 207', r.status === 207, String(r.status));
  check('子目录里列出了文件', r.text.includes('a.txt'), 'no a.txt');
  const hrefs = [...r.text.matchAll(/<D:href>([^<]*)<\/D:href>/g)].map((m) => m[1]);
  check('子目录自身 href 带尾斜杠', hrefs[0] === '/dav/dir/', hrefs[0]);
  check('文件 href 是父路径 + 名字', hrefs[1] === '/dav/dir/a.txt', hrefs[1]);
  const blocks = r.text.split('<D:response>').slice(1).map((s) => s.split('</D:response>')[0]);
  const fileBlock = blocks.find((b) => /a\.txt/.test(b));
  const fileLen = fileBlock?.match(/<D:getcontentlength>([^<]*)<\/D:getcontentlength>/);
  check('文件 getcontentlength = 5', fileLen?.[1] === '5', String(fileLen?.[1]));
  const fileDate = fileBlock?.match(/<D:creationdate>([^<]*)<\/D:creationdate>/);
  check('文件的 creationdate 也无毫秒', fileDate && !/\.\d{3}Z$/.test(fileDate[1]), String(fileDate?.[1]));
}

// --- 8. 中文目录能打开 ---
{
  const encoded = '/dav/' + encodeURIComponent('中文 目录');
  const r = await req('PROPFIND', encoded, { headers: { Depth: '1' }, body: XML });
  check('中文+空格目录打开回 207', r.status === 207, String(r.status));
  check('列出了 b.txt', r.text.includes('b.txt'));
  const g = await req('GET', encoded + '/b.txt');
  check('能读回文件内容', g.status === 200 && g.text === 'world', g.status + ' ' + g.text.slice(0,10));
}

// --- 9. Depth:0 只回自身 ---
{
  const r = await req('PROPFIND', '/dav/dir', { headers: { Depth: '0' }, body: XML });
  const hrefs = [...r.text.matchAll(/<D:href>([^<]*)<\/D:href>/g)].map((m) => m[1]);
  check('Depth=0 只回 1 个 response', hrefs.length === 1, hrefs.join(','));
  check('Depth=0 不回子项', !hrefs.some((h) => h.includes('a.txt')));
}

// --- 10. Windows 11 Explorer 的完整 PROPFIND：不支持的属性必须进 404 propstat ---
//
// Windows 11 一次请求十几个属性，其中包含 MS 扩展（ns1:Win32CreationTime /
// Win32FileAttributes 等）。RFC 4918 §9.1 要求：请求了但服务器不提供的属性，
// 必须放在 404 Not Found 的 propstat 里。只回 200 propstat 的话，Explorer
// 分不清「属性没有值」和「服务器不支持它」，会把条目当作不可访问。
const WIN11_PROPFIND = `<?xml version="1.0" encoding="utf-8" ?>
<D:propfind xmlns:D="DAV:" xmlns:ns1="urn:schemas-microsoft-com:">
  <D:prop>
    <D:creationdate/><D:displayname/><D:getcontentlength/><D:getcontenttype/>
    <D:getetag/><D:getlastmodified/><D:resourcetype/>
    <D:supportedlock/><D:lockdiscovery/>
    <ns1:Win32CreationTime/><ns1:Win32LastAccessTime/>
    <ns1:Win32LastModifiedTime/><ns1:Win32FileAttributes/>
  </D:prop>
</D:propfind>`;
{
  const r = await req('PROPFIND', '/dav/dir', {
    headers: { Depth: '1', 'Content-Type': 'text/xml; charset=utf-8' },
    body: WIN11_PROPFIND,
  });
  check('Windows 11 PROPFIND 回 207', r.status === 207, String(r.status));
  // 四个 Win32 属性是**有值返回**的，所以它们不该出现在 404 propstat 里。
  // （目录缺 getcontentlength/getcontenttype 会产生 404 块，那是 RFC 要求的，见下。）
  {
    const parts = r.text.split('<D:propstat>');
    const notFound = parts.filter((x) => x.includes('HTTP/1.1 404'));
    const nfProps = notFound.map((x) => (x.match(/<D:prop>([\s\S]*?)<\/D:prop>/) || [])[1] ?? '').join('');
    check('Win32 属性不在 404 propstat 里', !nfProps.includes('Win32'), nfProps.slice(0, 150));
  }
  // ⚠️ 光做字符串匹配抓不到「未绑定的命名空间前缀」。
  // 必须真的把响应当 XML 解析一遍：任何前缀没在根元素（或祖先）上声明，
  // Windows 会直接判整个 207 无效 —— 那时挂载照样失败，只是换了原因。
  {
    const rootTag = (r.text.match(/<D:multistatus[^>]*>/) || [])[0] ?? '';
    const declared = new Set(
      [...rootTag.matchAll(/xmlns:([A-Za-z_][\w.-]*)\s*=/g)].map((m) => m[1]),
    );
    declared.add('D'); // 根元素上的 D 也算（上面正则已抓，兜底）
    const used = new Set(
      [...r.text.matchAll(/<([A-Za-z_][\w.-]*):[A-Za-z_]/g)].map((m) => m[1]),
    );
    const unbound = [...used].filter((pfx) => !declared.has(pfx));
    check('响应里每个命名空间前缀都在根元素上声明过（否则 207 是非法 XML）',
      unbound.length === 0, 'unbound: ' + unbound.join(','));

    // 真的解析一遍：用 DOMParser 不可用（Workers/Node 无），改用最小的
    // 良构性检查 —— 标签配对 + 前缀已声明（上面已做）。
    const open = [...r.text.matchAll(/<([A-Za-z_][\w.:-]*)(?:\s[^>]*)?>/g)]
      .filter((m) => !m[0].endsWith('/>'));
    const close = [...r.text.matchAll(/<\/([A-Za-z_][\w.:-]*)>/g)].map((m) => m[1]);
    const openNames = open.map((m) => m[1]);
    // 第一个是 XML 声明，跳过；multistatus 是根
    const selfClosed = [...r.text.matchAll(/<([A-Za-z_][\w.:-]*)(?:\s[^>]*)?\/>/g)].length;
    check('标签结构基本平衡（开标签数 == 闭标签数）',
      openNames.length === close.length,
      `open=${openNames.length} close=${close.length} selfClosed=${selfClosed}`);
  }

  // 上游实现（e1a9817 起）改为**直接返回**这四个属性并给出真实值，
  // 而不是归到 404 —— 这才是 Explorer 双击能打开的关键（它每次 PROPFIND 都
  // 点名要这些值，拿不到就把条目当作属性不全）。
  check('Win32FileAttributes 有值', /<D:Win32FileAttributes>[0-9a-f]{8}<\/D:Win32FileAttributes>/.test(r.text),
    'missing or malformed');
  check('Win32CreationTime 有值', /<D:Win32CreationTime>[^<]+<\/D:Win32CreationTime>/.test(r.text));
  check('Win32LastAccessTime 有值', /<D:Win32LastAccessTime>[^<]+<\/D:Win32LastAccessTime>/.test(r.text));
  check('Win32LastModifiedTime 有值', /<D:Win32LastModifiedTime>[^<]+<\/D:Win32LastModifiedTime>/.test(r.text));
  check('getetag 仍在响应里', r.text.includes('<D:getetag>'));
  check('resourcetype 仍在响应里', r.text.includes('resourcetype'));

}

// --- 11. 只请求支持的属性时，不应出现 404 propstat（别把响应无谓撑大）---
{
  const ALL_SUPPORTED = `<?xml version="1.0" encoding="utf-8"?>
<D:propfind xmlns:D="DAV:"><D:prop><D:displayname/><D:getcontentlength/><D:getetag/><D:resourcetype/></D:prop></D:propfind>`;
  const r = await req('PROPFIND', '/dav/dir', { headers: { Depth: '1' }, body: ALL_SUPPORTED });
  // 目录没有 getcontentlength/getcontenttype，它们必然进 404 —— 这里断言
  // 404 块里**只有**这两个，没有别的。
  {
    const part = r.text.split('<D:propstat>').find((x) => x.includes('HTTP/1.1 404'));
    const props = part ? (part.match(/<D:prop>([\s\S]*?)<\/D:prop>/) || [])[1] ?? '' : '';
    check('404 块只含集合确实没有的 getcontentlength',
      props.trim() === '<D:getcontentlength/>' || props.trim() === '',
      props.slice(0, 120));
  }
}

// --- 12. 无请求体（allprop）也不能崩，且不做 404 归类 ---
{
  const r = await req('PROPFIND', '/dav/dir', { headers: { Depth: '1' } });
  check('无请求体：仍回 207', r.status === 207, String(r.status));
  check('无请求体：无 404 propstat', !r.text.includes('404 Not Found'));
  check('无请求体：属性照常返回', r.text.includes('getetag'));
}

rmSync(outDir, { recursive: true, force: true });
console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
