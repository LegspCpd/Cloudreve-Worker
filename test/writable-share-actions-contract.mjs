// 可写分享的操作按钮契约测试。
//
// 背景：官方前端把分享页写死成只读——空白菜单的「新建文件夹」要求 parent.owned
// （访客恒 false），右键菜单的 updatable 要求 target.owned && fs() != share。
// 后端按 activeShare.writable 下发 create_file/upload_file/rename_file/soft_delete
// 能力位，前端补丁两处改成都听能力位。任一侧退化，访客就看不到上传/新建/删除/
// 重命名按钮，可写分享等于半残。这里把整条链路钉住：
//   1. 前端补丁两处硬编码确实去掉，改听能力位；
//   2. 后端写位只在可写分享里加，只读分享初始位不含写；
//   3. activeShare 唯一写入点是 resolveShare，列目录/写操作先解析再判位；
//   4. 补丁已在构建链里（不在 patches-optional 这种不参与构建的目录）。
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

let pass = 0;
let fail = 0;
function check(name, cond, detail) {
  if (cond) {
    pass += 1;
    console.log('ok   ' + name);
  } else {
    fail += 1;
    console.log('FAIL ' + name + (detail ? ` — ${detail}` : ''));
  }
}

const ACTION = 'frontend-patches/src/component/FileManager/ContextMenu/useActionDisplayOpt.ts';
const actionRaw = read(ACTION);
// 头部注释会引用原始硬编码（parent.owned / fs() != share）解释补丁背景，
// 代码断言要排除它，只看真正的实现。
const action = actionRaw.replace(/^\/\*[\s\S]*?\*\//, '');

// --- 前端：空白菜单（新建文件夹 / 上传）听 create_file 能力位 ---
check(
  '新建文件夹听 create_file 而非 parent.owned',
  /showCreateFolder\s*=\s*parentCap\.enabled\(NavigatorCapability\.create_file\)/.test(action) &&
    !/showCreateFolder[^\n]*parent\.owned/.test(action),
);
check(
  '上传按钮跟随新建文件夹能力位',
  /showUpload\s*=\s*display\.showCreateFile/.test(action),
);

// --- 前端：右键菜单在分享目录里听 rename_file，别处仍听 owned ---
check(
  '分享目录的 updatable 听 rename_file 能力位',
  /parentUrl\.fs\(\)\s*==\s*Filesystem\.share[\s\S]{0,140}?NavigatorCapability\.rename_file/.test(action),
);
check(
  '非分享目录的 updatable 仍听 owned（只读分享不误放行）',
  /\?\s*new Boolset\(target\.capability[\s\S]{0,200}?:\s*target\.owned/.test(action),
);
check(
  '官方硬编码 fs() != share 已移除',
  !/parentUrl\.fs\(\)\s*!=\s*Filesystem\.share/.test(action),
);

// --- 后端：写位只在可写分享里加 ---
const fsSrc = read('src/services/fs.ts');
const shareStart = fsSrc.lastIndexOf('case FileSystemType.Share:');
const shareBranch = fsSrc.slice(
  shareStart,
  fsSrc.indexOf('case FileSystemType.Trash:', shareStart),
);
check(
  '写位条件绑定 activeShare.writable',
  /if \(this\.activeShare\?\.writable\)/.test(shareBranch),
);
check(
  '可写分享补齐 create/rename/upload/delete/soft_delete',
  /flags\.push\(NC\.CreateFile, NC\.RenameFile, NC\.UploadFile, NC\.DeleteFile, NC\.SoftDelete\)/.test(
    shareBranch,
  ),
);
check(
  '只读分享的初始能力位不含写',
  !/DownloadFile,\s*NC\.ListChildren[\s\S]{0,200}?NC\.UploadFile/.test(
    shareBranch.slice(0, shareBranch.indexOf('if (this.activeShare')),
  ),
);

// --- 后端：activeShare 唯一写入点 + 写操作闸门 ---
const writePoints = fsSrc.match(/this\.activeShare\s*=/g) || [];
check('activeShare 只有一个写入点', writePoints.length === 1, `found ${writePoints.length}`);
const resolveShareBody = fsSrc.slice(shareStart - 400, shareStart);
check(
  'writable 来自 share.props.writable',
  /writable:\s*share\.props\?\.writable\s*===\s*true/.test(fsSrc),
);
check(
  '写操作闸门校验 activeShare 的 id 与 writable',
  /active\.id !== shareId \|\| !active\.writable/.test(fsSrc),
);

// --- 补丁在构建链里，不是待命草稿 ---
check(
  '补丁在参与构建的 frontend-patches/ 下',
  existsSync(path.join(ROOT, ACTION)),
);
check(
  '未退化成 patches-optional 里的待命草稿',
  !existsSync(path.join(ROOT, 'patches-optional', ACTION.replace('frontend-patches/', ''))),
);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
