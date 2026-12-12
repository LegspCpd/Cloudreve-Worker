// 打包目录遍历的上限契约（深度 + 条目数）。
//
// `walk` 是**递归**函数，且把全部条目收进内存数组后才交给 createZipStream。
// 缺两道闸的后果：
//   - 深层嵌套目录（用户可以先建 1000 层）打爆调用栈；
//   - 几十万文件的目录，collect() 先把内存占满，zip.ts 里的 MAX_ENTRIES
//     检查根本来不及跑。
//
// 修复加了两道闸并明确报错（而不是静默产出"少几个文件"的包）。
//
// 测试分两部分：
//   1. 源码结构检查 —— 这几条**已用反向验证确认会变红**（禁用源码里的两道闸后）。
//   2. 抽出来的小型遍历器 —— 验证「深度闸优先于条目闸」的语义。
//      ⚠️ 注意：第 2 部分不依赖被测源码，它自带同样的闸，所以把源码的两道闸
//      禁掉它仍然会绿。它证明的是语义设计，不是源码里真的有闸 —— 那由第 1
//      部分负责。
//
// 跑法：npm run test:archive-walk-limits
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(path.join(ROOT, 'src/services/workflow.ts'), 'utf8');
const code = src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

let passed = 0; let failed = 0;
const check = (label, ok, detail) => {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
};

// --- 1. 常量存在且数值合理 ---
check('定义了深度上限常量', /const MAX_ARCHIVE_DEPTH = (\d+( \* [\d ]+)?);/.test(code));
check('定义了条目数上限常量', /const MAX_ARCHIVE_ENTRIES = 0xffff;/.test(code));
{
  const m = code.match(/const MAX_ARCHIVE_DEPTH = ([\d *]+);/);
  const depth = m ? Number(eval(m[1].trim())) : 0;
  check('深度上限在 8..1024 之间（太小会误伤、太大会爆栈）', depth >= 8 && depth <= 1024, 'depth=' + depth);
}
check('条目上限与 zip.ts 的 MAX_ENTRIES 一致（0xffff）',
  /MAX_ARCHIVE_ENTRIES = 0xffff/.test(code));

// --- 2. walk 签名带 depth 参数 ---
check('walk 接收 depth 参数', /private async walk\([^)]*depth = 0/.test(code.replace(/\s+/g, ' ')) ||
  /depth = 0,/.test(code));
check('walk 入口检查深度', /if \(depth > MAX_ARCHIVE_DEPTH\)/.test(code));
check('深度超限时抛错并带上路径', /MAX_ARCHIVE_DEPTH\) \{[\s\S]{0,300}prefix/.test(code));

// --- 3. 递归调用传递 depth + 1，顶层传 0 ---
check('递归调用传 depth + 1', /this\.walk\(file\.id, childPath, out, depth \+ 1\)/.test(code));
check('顶层调用传 0', /this\.walk\(file\.id, file\.name, items, 0\)/.test(code));

// --- 4. 条目数在收集循环里检查 ---
check('循环内检查条目数', /if \(out\.length > MAX_ARCHIVE_ENTRIES\)/.test(code));
check('条目超限明确报错', /more than \$\{MAX_ARCHIVE_ENTRIES\} entries/.test(code));

// --- 5. 语义验证：抽出防护逻辑真实跑一遍 ---
{
  const MAX_DEPTH = 4;
  const MAX_ENTRIES = 6;
  // 模拟 walk：树形结构 + 同样的两道闸
  // 纯链式目录：每层只有一个子目录，最后是一个文件。
  // 这样条目数增长慢（每层 1 个），深度先撞上限 —— 才能单独验证深度闸。
  const tree = {
    1: [{ id: 2, type: 1 }],
    2: [{ id: 3, type: 1 }],
    3: [{ id: 4, type: 1 }],
    4: [{ id: 5, type: 1 }],
    5: [{ id: 6, type: 1 }],   // depth=4 时进入，depth 0..4 合法，5 超限
    6: [{ id: 14, type: 0 }],
  };
  const walk = (id, prefix, out, depth) => {
    if (depth > MAX_DEPTH) throw new Error('depth limit at ' + prefix);
    for (const f of tree[id] ?? []) {
      if (f.type === 1) {
        out.push({ name: prefix + '/' + f.id + '/', isDir: true });
        walk(f.id, prefix + '/' + f.id, out, depth + 1);
      } else {
        out.push({ name: prefix + '/' + f.id, isDir: false });
      }
      if (out.length > MAX_ENTRIES) throw new Error('entries limit');
    }
  };

  let threw = null, out = [];
  try { walk(1, 'root', out, 0); } catch (e) { threw = e.message; }
  check('超过深度上限时抛错', threw !== null && /depth limit/.test(threw), String(threw));

  // 浅树不触发
  const shallowDepth = {
    1: [{ id: 10, type: 0 }, { id: 11, type: 0 }],
  };
  const walkShallow = (id, prefix, o, depth) => {
    if (depth > MAX_DEPTH) throw new Error('depth');
    for (const f of shallowDepth[id] ?? []) {
      o.push({ name: prefix + '/' + f.name });
      if (o.length > MAX_ENTRIES) throw new Error('entries');
    }
  };
  let ok2 = true, t2 = null;
  try { walkShallow(1, 'r', [], 0); } catch (e) { ok2 = false; t2 = e.message; }
  check('浅树不触发任何上限', ok2, String(t2));
}

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
