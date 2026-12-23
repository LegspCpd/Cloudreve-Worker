// 存储策略的「文件名约束」必须在**所有**落地入口生效。
//
// 原来只写在 `UploadService.createSession` 里，于是：
//   1. WebDAV PUT 新建文件走 `fs.create` + `overwriteContent` —— 先建行后校验，
//      被策略拒绝时留下 0 字节空文件行，错误码 40050 也没映射，客户端看到 500；
//   2. 重命名（`fs.rename`）与 COPY/MOVE 带改名（`fs.moveOrCopy` 的 destName）
//      只做 `validateName` 语法校验 —— 「先传 a.txt，再改名 a.exe」直接绕开
//      管理员设的扩展名黑名单。
//
// 这里既跑运行时用例（helper 本身），也做源码级断言（四条入口都接上了）。
//
// 跑法：node test/policy-name-contract.mjs
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, readFileSync } from 'node:fs';
import { build } from 'esbuild';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const outDir = path.join(ROOT, 'node_modules', '.cache', 'policy-name');
mkdirSync(outDir, { recursive: true });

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

const entry = path.join(outDir, 'policyName.mjs');
await build({
  entryPoints: [path.join(ROOT, 'src/lib/policyName.ts')],
  outfile: entry,
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  mainFields: ['module', 'main'],
  logLevel: 'silent',
});
const { assertPolicyNameAllowed } = await import(`file://${entry}?t=${Date.now()}`);

const codeOf = (fn) => {
  try {
    fn();
    return 0;
  } catch (e) {
    return e?.code ?? 'thrown-without-code';
  }
};

// --- 扩展名黑白名单 --------------------------------------------------------
const denyExe = { settings: { file_type: ['.exe', 'scr'], is_file_type_deny_list: true } };
check('deny list blocks .exe', codeOf(() => assertPolicyNameAllowed(denyExe, 'setup.EXE')) === 40050);
check(
  'deny list blocks a listed ext without dot (scr)',
  codeOf(() => assertPolicyNameAllowed(denyExe, 'run.scr')) === 40050,
);
check('deny list lets other names through', codeOf(() => assertPolicyNameAllowed(denyExe, 'notes.txt')) === 0);

const allowImages = { settings: { file_type: ['jpg', 'png'], is_file_type_deny_list: false } };
check('allow list lets .jpg through', codeOf(() => assertPolicyNameAllowed(allowImages, 'a.jpg')) === 0);
check('allow list blocks .txt', codeOf(() => assertPolicyNameAllowed(allowImages, 'a.txt')) === 40050);

// 大小写不应影响判定（Windows/macOS 客户端会传 `Photo.JPG`）
check('allow list is case-insensitive', codeOf(() => assertPolicyNameAllowed(allowImages, 'photo.JPG')) === 0);
check('deny list is case-insensitive', codeOf(() => assertPolicyNameAllowed(denyExe, 'Setup.Exe')) === 40050);

// --- 名称正则 --------------------------------------------------------------
const denyBat = { settings: { file_regexp: '\\.bat$', is_name_regexp_deny_list: true } };
check('regexp deny list blocks matching name', codeOf(() => assertPolicyNameAllowed(denyBat, 'x.bat')) === 40050);
check('regexp deny list allows non-matching name', codeOf(() => assertPolicyNameAllowed(denyBat, 'x.txt')) === 0);

const onlyTxt = { settings: { file_regexp: '^[a-z0-9]+\\.txt$', is_name_regexp_deny_list: false } };
check('regexp allow list passes match', codeOf(() => assertPolicyNameAllowed(onlyTxt, 'abc123.txt')) === 0);
check('regexp allow list rejects mismatch', codeOf(() => assertPolicyNameAllowed(onlyTxt, 'abc123.txt.exe')) === 40050);

// --- 空策略 / 无策略 -------------------------------------------------------
check('no policy at all is a no-op', codeOf(() => assertPolicyNameAllowed(null, 'x.exe')) === 0);
check('undefined settings is a no-op', codeOf(() => assertPolicyNameAllowed({}, 'x.exe')) === 0);
check('bare settings object is accepted', codeOf(() => assertPolicyNameAllowed({ file_type: ['exe'], is_file_type_deny_list: true }, 'x.exe')) === 40050);

// --- 回溯爆炸：形状被拒 → 按「不匹配」处理，且必须立刻返回 ------------------
{
  const evil = { settings: { file_regexp: '(a+)+$', is_name_regexp_deny_list: true } };
  const subject = 'a'.repeat(60) + '!';
  const started = Date.now();
  const code = codeOf(() => assertPolicyNameAllowed(evil, subject));
  const elapsed = Date.now() - started;
  check('catastrophic pattern is neutralised (no throw, returns fast)', code === 0, `code=${code}`);
  check('catastrophic pattern does not burn CPU', elapsed < 500, `${elapsed}ms`);
}

// --- 源码级：四条落地入口都接上了 ------------------------------------------
const fsSrc = readFileSync(path.join(ROOT, 'src/services/fs.ts'), 'utf8');
const uploadSrc = readFileSync(path.join(ROOT, 'src/services/upload.ts'), 'utf8');
const davSrc = readFileSync(path.join(ROOT, 'src/routes/dav.ts'), 'utf8');
const createIdx = fsSrc.indexOf('if (type === \'file\') assertPolicyNameAllowed(policy, name);');
const rowCreateIdx = fsSrc.indexOf('const file = await actor.files.create({');
check('fs.create enforces the policy', createIdx > 0);
check('fs.create checks before writing the row', createIdx > 0 && rowCreateIdx > createIdx);
check(
  'fs.rename enforces the policy',
  /if \(file\.type === FileType\.File\) \{\s*\n\s*const policy =[\s\S]{0,400}?assertPolicyNameAllowed\(policy, newName\);/.test(fsSrc),
);
check(
  'COPY / MOVE with a new name enforces the policy',
  fsSrc.includes('if (finalName !== src.name && src.type === FileType.File) {') &&
    fsSrc.includes('assertPolicyNameAllowed(srcPolicy, finalName);'),
);
check('upload session creation reuses the shared helper', uploadSrc.includes('assertPolicyNameAllowed(policy, name);'));
check(
  'upload.ts no longer keeps a second copy of the extension logic',
  !uploadSrc.includes('is_file_type_deny_list'),
);
check(
  'DAV PUT maps a policy name rejection to 403',
  davSrc.includes('code === CodePolicyNotAllowed || code === CodeFileTypeNotAllowed'),
);

console.log(`\n${pass} passed, ${fail} failed`);
assert.equal(fail, 0, `${fail} assertion(s) failed`);
