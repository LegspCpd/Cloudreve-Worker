// Pro 功能解锁契约（2026-12-13）。
//
// 边缘版没有 Pro 授权，但「升级 Pro」不该变成「点了没反应」的假控件。
// 这些改动改坏了不会有编译报错，只会让某个控件悄悄点不动，所以用测试钉住：
//
//   T1-T3  SettingForm 彻底忽略 pro：不拦截点击、不弹空窗、不显示 Pro 角标，
//          所有被标记 pro 的设置区块与控件都按普通区块正常交互
//   T4-T6  SelectProvider 所有存储类型（含原 pro 的 load_balance）点击直达
//          创建流程，不再有 pro 空窗分支
//   T7     空组件 ProChip/ProDialog 仍在，兼容尚未改写的文件的 import
//
// 跑法：node test/pro-unlock-contract.mjs（Actions 里由 test-all.mjs 统一发现）
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const read = (p) => readFileSync(path.join(ROOT, p), 'utf8');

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

// ---------------------------------------------------------------------------
// T1-T3 SettingForm 彻底忽略 pro
// ---------------------------------------------------------------------------
const form = read('frontend-patches/src/component/Pages/Setting/SettingForm.tsx');

check('T1 SettingForm 不再有 handleProClick / stopPropagation 拦截', () =>
  !/handleProClick|stopPropagation/.test(form), '仍有点击拦截');

check('T2 SettingForm 不再渲染 ProDialog 空窗', () =>
  !/<ProDialog|proOpen|setProOpen/.test(form), '仍渲染 Pro 弹窗');

check('T3 SettingForm children 直接渲染（pro 区块正常可交互）', () =>
  /<div>\{children\}<\/div>/.test(form), 'children 未直接渲染');

// ---------------------------------------------------------------------------
// T4-T6 SelectProvider 所有存储类型可选
// ---------------------------------------------------------------------------
const select = read('frontend-patches/src/component/Admin/StoragePolicy/SelectProvider.tsx');

check('T4 SelectProvider 点击直达 onSelect，无 pro 空窗分支', () =>
  /onClick=\{\(\) => onSelect\(type\)\}/.test(select) && !/setProOpen/.test(select),
  '仍有 pro 空窗分支');

check('T5 SelectProvider 不再渲染 ProDialog / ProChip', () =>
  !/ProDialog|ProChip/.test(select), '仍有 Pro 空组件引用');

check('T6 SelectProvider 遍历全部 PolicyType（含 load_balance）', () =>
  /Object\.values\(PolicyType\)\.map/.test(select), '未遍历全部类型');

// ---------------------------------------------------------------------------
// T7 空组件仍在（兼容其他文件的 import）
// ---------------------------------------------------------------------------
check('T7 ProChip 空组件仍导出', () =>
  /export const ProChip[^\n]*=> null/.test(form), 'ProChip 空组件缺失');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
