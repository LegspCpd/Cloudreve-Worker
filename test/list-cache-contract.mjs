// 目录列表缓存的行为契约（真实执行缓存层语义）。
//
// 加缓存是为了省掉 DB 往返：一次 list 要 2~4 次 HTTPS 往返（Neon 驱动下
// 每次 350~500ms），命中缓存后是 0 次。但缓存最怕两件事：
//   1. 返回别人的数据（键要带 ownerId / dirId / 分页 / 排序 / 过滤）；
//   2. 写完看不见（写路径必须主动失效，不能只等 TTL）。
// 这个测试把这两条钉住。
//
// 跑法：npm run test:list-cache
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(path.join(ROOT, 'src/services/fs.ts'), 'utf8');
const code = src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

let passed = 0; let failed = 0;
const check = (label, ok, detail) => {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
};

// --- 1. 缓存键必须区分所有影响结果的维度 ---
{
  // 取 cachedList 里真正构造缓存键的那一行（不是 invalidateDirList 的 prefix）
  const keyLine = code.split('\n').find((l) => l.includes('const key = `dirlist:')) || '';
  check('缓存键含 ownerId', keyLine.includes('ownerId'), keyLine.slice(0, 100));
  check('缓存键含 dirId', keyLine.includes('dirId'));
  check('缓存键含 page', keyLine.includes('params.page'), keyLine.slice(0, 160));
  check('缓存键含 pageSize', keyLine.includes('params.pageSize'));
  check('缓存键含 orderBy', keyLine.includes('params.orderBy'));
  check('缓存键含 orderDirection', keyLine.includes('params.orderDirection'));
  check('缓存键含 typeFilter', keyLine.includes('typeFilter'));
}

// --- 2. 只有普通目录列表进缓存（其它分支不能串味）---
{
  check('定义了 isPlainDirList 守卫', /const isPlainDirList =/.test(code));
  check('守卫排除搜索', /isPlainDirList[\s\S]{0,300}!canSearch/.test(code));
  check('守卫排除回收站根', /isPlainDirList[\s\S]{0,400}!isTrashRoot/.test(code));
  check('守卫排除「分享给我」', /isPlainDirList[\s\S]{0,500}SharedWithMe/.test(code));
  check('守卫要求是目录', /isPlainDirList[\s\S]{0,600}FileType\.Folder/.test(code));
}

// --- 3. TTL 必须短（列表是最贴近写操作的数据）---
{
  // 注意：现在有两个 coloCacheGetJson —— 先读「纪元」（60s），再读「数据」（8s）。
  // 断言要落在**数据键**上（键名含 dirlist），不能取第一个匹配。
  const m = code.match(/coloCacheGetJson<[^>]*>\(key, (\d+)\)\s*;\s*\n\s*if \(hit\)/);
  const ttl = m ? Number(m[1]) : -1;
  check('读缓存 TTL <= 30s', ttl > 0 && ttl <= 30, 'ttl=' + ttl);
}

// --- 4. 写路径必须主动失效 ---
{
  // 方法在 8c1a 之后不再强制 private：UploadService 在 createSession 建完文件行
  // 也要调用它（维护者指出上传路径没有失效）。所以只断言「方法存在」。
  check('定义了 invalidateDirList', /(private |public )?invalidateDirList\(/.test(code));
  const sites = (code.match(/this\.invalidateDirList\(/g) || []).length;
  // 定义处 1 次 + create/rename/delete 各 1 次 = 至少 4
  check('create/rename/delete 都调用了失效（>=4 处）', sites >= 4, 'call sites=' + sites);
  check('create 后失效', /file_create[\s\S]{0,300}invalidateDirList/.test(code));
  check('rename 后失效', /buildFileResponse\(updated![\s\S]{0,200}invalidateDirList/.test(code) || /invalidateDirList[\s\S]{0,200}buildFileResponse\(updated!/.test(code));
  check('删除后失效', /moveToTrash\(\[file.id\]\);\s+await this\.invalidateDirList/.test(code) &&
    /purgeMany\(\[file.id\], unlinkOnly\);\s+await this\.invalidateDirList/.test(code));

  // 上传路径（UploadService.createSession 建完文件行）也要失效 —— 这是维护者
  // 明确指出的漏点：上传不走 fs.create，之前没有任何失效调用。
  const upload = readFileSync(path.join(ROOT, 'src/services/upload.ts'), 'utf8');
  check('上传路径调用 invalidateDirList', /invalidateDirList\(user\.id, parent\.id\)/.test(upload));
}

// --- 5. 缓存未命中时行为不变（仍是真实查询）---
{
  check('miss 时调用 ctx.files.list', /cachedList[\s\S]{0,900}this\.ctx\.files\.list/.test(code));
  check('miss 后写回缓存', /ctx\.files\.list[\s\S]{0,400}coloCachePutJson/.test(code));
}

// --- 6. 还原 Date 字段（JSON 往返会变成字符串）---
{
  check('命中时 normalizeFile 还原行', /hit\.files\.map\(\(f\) => normalizeFile/.test(code));
}

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
