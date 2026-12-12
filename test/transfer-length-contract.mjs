// transferOne 的落盘长度契约。
//
// 场景：文件从**明文策略**转到**开启 encryption 的策略**。
// body 被 encryptAeadStream 包成密文流，实际字节数比明文多（每 64KiB +20）。
// 修复前 put() 的第三个参数传的是 content.size（明文），于是：
//   - S3 的 content-length 声明小于实际流；
//   - OneDrive / 又拍云的完整性校验直接抛 "upload incomplete"；
//   - 对象长度与实体 size 对不上，Range 算错帧偏移。
//
// 这里实测三件事：
//   1. 密文流真实字节数 == aeadCipherLength(明文)
//   2. 明文长度 != 密文长度（所以旧写法一定错）
//   3. transferOne 源码里 put() 传的是 storedSize，且它被赋值成 aeadCipherLength
//
// 跑法：npm run test:transfer-length
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(ROOT, '.tmpbuild', 'tlen');
mkdirSync(dir, { recursive: true });
const out = path.join(dir, 'encAead.mjs');
await build({ entryPoints: [path.join(ROOT, 'src/lib/encAead.ts')], bundle: true, format: 'esm', platform: 'node', target: 'node20', outfile: out, logLevel: 'silent' });
const M = await import(pathToFileURL(out).href);

let passed = 0; let failed = 0;
const check = (label, ok, detail) => {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
};

const drain = async (s) => {
  const r = s.getReader(); const chunks = [];
  for (;;) { const { done, value } = await r.read(); if (done) break; chunks.push(value); }
  let n = 0; for (const c of chunks) n += c.byteLength;
  return n;
};

// --- 1. 实测：密文流长度必须等于 aeadCipherLength(明文) ---
for (const size of [0, 1, 65535, 65536, 65537, 200 * 1024, 1024 * 1024]) {
  const plain = new Uint8Array(size).fill(9);
  const meta = M.randomAeadMetadata('1');
  const key = await M.importAeadKey(meta, 'encrypt');
  const actual = await drain(M.encryptAeadStream(new Blob([plain]).stream(), key, meta));
  check(
    '密文长度 ' + size + ' -> ' + actual,
    actual === M.aeadCipherLength(size),
    'formula=' + M.aeadCipherLength(size),
  );
}

// --- 2. 明文 != 密文（所以旧写法必然错）---
{
  const size = 200 * 1024;
  const plain = new Uint8Array(size).fill(9);
  const meta = M.randomAeadMetadata('1');
  const key = await M.importAeadKey(meta, 'encrypt');
  const actual = await drain(M.encryptAeadStream(new Blob([plain]).stream(), key, meta));
  check('明文长度 != 密文长度（旧写法会少声明）', actual !== size, 'both=' + size);
  check('差值正好是帧开销', actual - size === 20 * Math.ceil(size / 65536), 'diff=' + (actual - size));
}

// --- 3. 源码：put() 用的是 storedSize，且加密分支把它算成 aeadCipherLength ---
{
  const src = readFileSync(path.join(ROOT, 'src/services/fs.ts'), 'utf8');
  const code = src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

  check('声明了 storedSize', /let storedSize = content\.size;/.test(code));
  check('put() 的 size 参数传 storedSize', /size: storedSize, mimeType: mime/.test(code));
  check('put() 的第三参传 storedSize', /body,\s*storedSize,\s*\);/.test(code));
  check(
    'put() 不再传 content.size 作为长度',
    !/size: content\.size, mimeType: mime/.test(code) && !/body,\s*content\.size,\s*\);/s.test(code),
  );
  check('导入了 aeadCipherLength', /aeadCipherLength/.test(code));

  // --- 三个分支的长度语义（entity.size 是明文，content.size 是存储字节数）---
  check(
    '密文→明文：storedSize 用实体明文大小',
    /storedSize = Number\(workingEntity\.size\)/.test(code),
  );
  check(
    '明文→密文：storedSize 用 aeadCipherLength(实体明文大小)',
    /storedSize = aeadCipherLength\(Number\(workingEntity\.size\)\)/.test(code),
  );
  check(
    '同态搬运：storedSize 保持 content.size',
    /let storedSize = content\.size;/.test(code),
  );
  check(
    '加密分支不再拿 content.size 算密文长度',
    !/aeadCipherLength\(content\.size\)/.test(code),
  );
  check('CTR 分支不加帧开销（密文等长）', /CTR 是流加密/.test(src));
  check(
    '注释写明 entity.size 是明文、content.size 是存储字节数',
    /entity\.size.*明文.*大小/.test(src) && /content\.size.*实际字节数/.test(src),
  );
}

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
