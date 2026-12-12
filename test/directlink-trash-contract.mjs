// 直链在文件进回收站后必须断链的契约。
//
// 背景：回收站判定是「file_children IS NULL 且 name != ''」（moveToTrash 把
// name 改成随机 uuid、file_children 置 NULL，行还在）。而 direct_links 只在
// **彻底删除**（purgeBatch）时才 deleteByFileIds —— 软删除路径不清直链。
// 于是「删进回收站」之后 /f/<hashid> 与 /d/<slug> 仍能下载，用户以为删掉了。
//
// 跑法：npm run test:directlink-trash
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const download = readFileSync(path.join(ROOT, 'src/services/download.ts'), 'utf8');
const fsSrc = readFileSync(path.join(ROOT, 'src/services/fs.ts'), 'utf8');
let passed = 0; let failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
}
const codeOnly = (s) =>
  s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
const dl = codeOnly(download);

// 1) resolveDirectLinkTarget 里必须有回收站判断
{
  const i = dl.indexOf('private async resolveDirectLinkTarget(');
  const fn = i < 0 ? '' : dl.slice(i, dl.indexOf('async archiveDownload(', i));
  check('找到 resolveDirectLinkTarget', fn.length > 0);
  check('检查了回收站（file_children null 且 name 非空）',
    /file\.file_children === null && file\.name !== ''/.test(fn),
    '缺少回收站判定');
  check('回收站文件直接抛 404', /throw new AppError\(404/.test(fn));
}

// 2) 判定必须发生在取实体/签地址之前（否则已经下发直链）
{
  const i = dl.indexOf('private async resolveDirectLinkTarget(');
  const fn = i < 0 ? '' : dl.slice(i, dl.indexOf('async archiveDownload(', i));
  const trashAt = fn.indexOf("file.name !== ''");
  const entityAt = fn.indexOf('entities.byId(');
  check('回收站检查在取实体之前', trashAt >= 0 && entityAt > trashAt, 'trash@' + trashAt + ' entity@' + entityAt);
  const srcAt = fn.indexOf('driver.source(');
  check('回收站检查在签发直链之前', trashAt >= 0 && srcAt > trashAt, 'trash@' + trashAt + ' src@' + srcAt);
}

// 3) 事实前提：软删除路径确实不清直链（否则这个修复无意义）
{
  const fsCode = codeOnly(fsSrc);
  const sd = fsCode.indexOf('private async softDeleteFile(');
  const softFn = sd < 0 ? '' : fsCode.slice(sd, fsCode.indexOf('private async purgeMany(', sd));
  check('找到 softDeleteFile', softFn.length > 0);
  check('softDeleteFile 不删直链（bug 前提成立）', !/directLinks\.delete/.test(softFn));
  const pb = fsCode.indexOf('private async purgeBatch(');
  const purgeFn = pb < 0 ? '' : fsCode.slice(pb, pb + 3000);
  check('只有 purgeBatch（彻底删除）才删直链', /directLinks\.deleteByFileIds/.test(purgeFn));
}

// 4) 回收站判定与 fs.ts 的 isInTrash 语义一致
{
  const fsCode = codeOnly(fsSrc);
  const i = fsCode.indexOf('isInTrash(file: FileRow)');
  const fn = i < 0 ? '' : fsCode.slice(i, i + 200);
  check('isInTrash 用同一判定', /file_children === null && file\.name !== ''/.test(fn));
}

// 5) 还原后直链应恢复可用（不能顺手把记录删了）
check('修复没有删除直链记录（只是拒绝访问）',
  !/directLinks\.(softDelete|deleteByFileIds)/.test(dl.slice(
    dl.indexOf('private async resolveDirectLinkTarget('),
    dl.indexOf('async archiveDownload('),
  )));

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
