// 分享属主私人备注的清洗契约（上游 4.20 / e6f73d5b）。
// sanitizeShareNote 决定 note 能不能进 props、以及超长/换行怎么处置：
//   - 换行（CRLF / CR / LF）折成单个空格，首尾空白去掉；
//   - 空 / 非字符串 = 视作「没传」，返回 undefined（编辑时据此删除备注）；
//   - 非字符串对象、超过 100 字 = 非法，返回 null（调用方报参数错误）。
//
// 跑法：node test/share-note-contract.mjs（checks.yml 的 test/*.mjs 全量循环会自动跑到）
import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(ROOT, '.tmpbuild', 'sharenote');
mkdirSync(dir, { recursive: true });
const out = path.join(dir, 'shareRules.mjs');
await build({
  entryPoints: [path.join(ROOT, 'src/services/share-rules.ts')],
  bundle: true, format: 'esm', platform: 'node', target: 'node20',
  outfile: out, logLevel: 'silent',
});
const { sanitizeShareNote } = await import(pathToFileURL(out).href);

let passed = 0; let failed = 0;
const check = (label, actual, expected) => {
  const ok = Object.is(actual, expected);
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + ' :: got ' + JSON.stringify(actual) + ' expected ' + JSON.stringify(expected)); }
};

// 没传 / 空值 = undefined
check('undefined -> undefined', sanitizeShareNote(undefined), undefined);
check('null -> undefined', sanitizeShareNote(null), undefined);
check('empty string -> undefined', sanitizeShareNote(''), undefined);
check('whitespace only -> undefined', sanitizeShareNote('   \n\t  '), undefined);

// 换行折叠 + trim（对齐上游 strings.NewReplacer + TrimSpace）
check('LF folded', sanitizeShareNote('line1\nline2'), 'line1 line2');
check('CRLF folded', sanitizeShareNote('line1\r\nline2'), 'line1 line2');
check('CR folded', sanitizeShareNote('line1\rline2'), 'line1 line2');
check('leading/trailing trimmed', sanitizeShareNote('  hello\n  '), 'hello');
check('normal note preserved', sanitizeShareNote('private note'), 'private note');
check('unicode preserved', sanitizeShareNote('备份链接 A'), '备份链接 A');

// 非法输入 = null（调用方报 400）
check('number -> null', sanitizeShareNote(123), null);
check('object -> null', sanitizeShareNote({ a: 1 }), null);
check('array -> null', sanitizeShareNote(['x']), null);
check('101 chars -> null', sanitizeShareNote('x'.repeat(101)), null);

// 边界：正好 100 字保留
check('100 chars kept', sanitizeShareNote('x'.repeat(100)), 'x'.repeat(100));

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
