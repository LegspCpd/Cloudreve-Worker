// 目录列表缓存的失效完备性（纪元方案）。
//
// 维护者指出的缺口：原实现按「页 × 页大小 × 排序 × 方向 × typeFilter」穷举删除
// 键，但组合不可能穷尽 —— `typeFilter` 有 0/1/null 三种，而 invalidateDirList
// 只删了以 ':-' 结尾的键，于是文件/文件夹分类视图在写完之后继续返回旧结果
// 直到 TTL。页大小同理（用户可控）。
//
// 修法：每个目录一个纪元号，缓存键带上它。写操作只 +1，所有历史键立刻作废，
// 不需要知道它们长什么样。这个测试验证「任何组合都会失效」。
//
// 跑法：npm run test:dir-epoch
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(path.join(ROOT, 'src/services/fs.ts'), 'utf8');
const code = src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

let passed = 0; let failed = 0;
const check = (label, ok, detail) => { if (ok) { passed += 1; console.log('ok  ' + label); } else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); } };

// --- 1. 结构：不再有穷举组合，改用纪元 ---
{
  check('不再有穷举 combos 的删除循环', !/const combos: string\[\] = \[\]/.test(code));
  check('不再有 for (const k of combos) 删除', !/for \(const k of combos\)/.test(code));
  check('定义了 dirEpoch 表', /const dirEpoch = new Map<string, number>\(\)/.test(code));
  check('有 dirEpochKey / dirEpochOf 辅助', /dirEpochKey\(/.test(code) && /dirEpochOf\(/.test(code));
  check('invalidateDirList 递增纪元', /invalidateDirList[\s\S]{0,900}dirEpoch\.set\(key, next\)/.test(code));
}

// --- 2. 缓存键必须带纪元 ---
{
  const keyLine = code.split('\n').find((l) => l.includes('const key = `dirlist:')) || '';
  check('缓存键含 epoch', keyLine.includes('${epoch}'), keyLine.slice(0, 140));
  check('缓存键仍含 typeFilter', keyLine.includes('typeFilter'));
  check('缓存键仍含 pageSize', keyLine.includes('params.pageSize'));
  check('epoch 来自 dirEpochOf', /const epoch = await this\.dirEpochOf\(/.test(code));
}

// --- 3. 行为模拟：任意组合在纪元递增后都 miss ---
{
  // 复刻键构造
  const dirKey = (owner, dir, epoch, p) =>
    'dirlist:' + (owner ?? '-') + ':' + (dir ?? '-') + ':' + epoch + ':' + p.page + ':' +
    p.pageSize + ':' + p.orderBy + ':' + p.orderDirection + ':' + (p.typeFilter ?? '-');

  const base = { page: 0, pageSize: 100, orderBy: 'name', orderDirection: 'asc', typeFilter: null };
  const variants = [
    { ...base, typeFilter: 0 },        // 只看文件 —— 原实现漏掉的
    { ...base, typeFilter: 1 },        // 只看目录 —— 原实现漏掉的
    { ...base, typeFilter: null },
    { ...base, page: 5 },              // 深页 —— 原实现漏掉的
    { ...base, pageSize: 333 },        // 非标准页大小 —— 原实现漏掉的
    { ...base, orderBy: 'size', orderDirection: 'desc' },
  ];

  const before = variants.map((v) => dirKey(1, 10, 0, v));
  const after = variants.map((v) => dirKey(1, 10, 1, v));

  check('纪元递增后所有变体的键都变了',
    before.every((k, i) => k !== after[i]),
    before.length + ' variants');
  check('变体之间键互不相同', new Set(before).size === before.length);
  check('typeFilter=0 与 =null 是不同键', before[0] !== before[2]);

  // 关键：没有一个 before 键等于任何 after 键（否则旧值会被复用）
  check('旧键与新键无交集（旧缓存不可能被命中）',
    before.every((b) => !after.includes(b)));
}

// --- 4. 写路径都要调用失效 ---
{
  const sites = (code.match(/this\.invalidateDirList\(/g) || []).length;
  check('fs 内部调用点 >= 4（create/rename/delete/moveOrCopy）', sites >= 4, 'sites=' + sites);
  const upload = readFileSync(path.join(ROOT, 'src/services/upload.ts'), 'utf8');
  check('上传路径也调用', /invalidateDirList\(user\.id, parent\.id\)/.test(upload));
}

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);