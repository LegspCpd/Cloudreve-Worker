// Range 头语义契约：区分「不支持的 Range」与「不可满足的 Range」。
//
// RFC 7233 §3.1：服务器可以忽略 Range 直接回 200 + 完整内容；416 只留给
// 「语法正确但范围不可满足」。多区间 bytes=0-99,200-299 我们没有实现多段
// 响应，所以按 RFC 忽略它，而不是回 416。
//
// 这条以前是错的：所有解析失败都 416，多线程下载器（aria2 / IDM）的探测
// 请求一上来就被判成文件损坏，直接放弃下载。
//
// 跑法：npm run test:range-semantics
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(path.join(ROOT, 'src/services/download.ts'), 'utf8');

let passed = 0; let failed = 0;
const check = (label, ok, detail) => {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
};

// 从源码里抽出函数体，剥掉 TS 类型后真实执行 —— 避免复制一份实现来「验证」自己。
function load(name, params) {
  const start = src.indexOf('function ' + name + '(');
  if (start < 0) throw new Error('not found: ' + name);
  // 参数列表结束于第一个 ')'。之后是返回类型，可能自带花括号
  // （`{ start: number; end: number } | null`），所以函数体的 '{' 取
  // **该行最后一个 '{'** —— 返回类型里的花括号都在它之前。
  const parenEnd = src.indexOf(')', start);
  const lineEnd = src.indexOf('\n', parenEnd);
  const i = src.lastIndexOf('{', lineEnd);
  if (i < parenEnd) throw new Error('cannot locate body of ' + name);
  // 从该 '{' 起配对花括号，得到完整函数体
  let j = i, d = 0;
  for (; j < src.length; j += 1) {
    if (src[j] === '{') d += 1;
    else if (src[j] === '}') { d -= 1; if (d === 0) { j += 1; break; } }
  }
  const body = src.slice(i, j);
  return new Function('function ' + name + '(' + params + ')' + body + '; return ' + name + ';')();
}

const parseRangeStartEnd = load('parseRangeStartEnd', 'range, totalSize');
const rangeIsUnsupported = load('rangeIsUnsupported', 'range');

// 1) 正常 Range 仍被正确解析（改了语义不能弄坏好路径）
check('bytes=0-99', JSON.stringify(parseRangeStartEnd('bytes=0-99', 1000)) === '{"start":0,"end":99}');
check('bytes=100-', JSON.stringify(parseRangeStartEnd('bytes=100-', 1000)) === '{"start":100,"end":999}');
check('bytes=-100 suffix', JSON.stringify(parseRangeStartEnd('bytes=-100', 1000)) === '{"start":900,"end":999}');
check('bytes=999- 最后一字节', JSON.stringify(parseRangeStartEnd('bytes=999-', 1000)) === '{"start":999,"end":999}');

// 2) 多区间：解析不了，但必须判为「不支持」（应回 200 全量，不是 416）
check('多区间解析为 null', parseRangeStartEnd('bytes=0-99,200-299', 1000) === null);
check('多区间 -> 不支持', rangeIsUnsupported('bytes=0-99,200-299') === true);

// 3) 其它不认识的形态同属「不支持」
for (const h of ['bytes=0-99, 200-299', 'items=0-99', 'bytes=abc', 'bytes=0-99,', 'bytes=--5', 'bytes=-']) {
  check('不支持: ' + h, rangeIsUnsupported(h) === true);
}

// 4) 语法对但不可满足 -> 416（不能被误判成「不支持」而回整个文件）
check('越界 start -> 不可满足', rangeIsUnsupported('bytes=5000-') === false);
check('反向区间 -> 不可满足', rangeIsUnsupported('bytes=900-100') === false);
check('suffix 0 -> 不可满足', rangeIsUnsupported('bytes=-0') === false);
check('越界 start 解析为 null', parseRangeStartEnd('bytes=5000-', 1000) === null);
check('反向区间解析为 null', parseRangeStartEnd('bytes=900-100', 1000) === null);
check('空对象 suffix 解析为 null', parseRangeStartEnd('bytes=-100', 0) === null);

// 5) 调用点必须先分流再抛 416
check(
  '调用点先判 rangeIsUnsupported 再抛 416',
  /if \(rangeIsUnsupported\(range\)\)[\s\S]{0,600}throw new RangeNotSatisfiable/.test(src),
);

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
