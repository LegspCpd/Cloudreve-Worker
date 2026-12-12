// 分片式上传驱动的长度完整性契约（覆盖全部 storage 驱动）。
//
// 背景：不同驱动的长度保证机制不同，漏掉的那个就会静默截断：
//   - S3：分片 PUT 带 content-length，传输层保证
//   - R2：mpu.uploadPart 由绑定保证，complete 时校验 part
//   - nodeRelay：转发给从节点，由接收方校验
//   - OneDrive：逐块 PUT，**必须自己校验累计 offset**
//   - 又拍云：整流入内存后一次 PUT，**必须自己校验 buf.length**
//
// 跑法：npm run test:upload-length
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0; let failed = 0;
function check(label, ok, detail) {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
}
const codeOnly = (s) =>
  s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
const read = (p) => codeOnly(readFileSync(path.join(ROOT, p), 'utf8'));

// 1) OneDrive：逐块累加，必须校验最终 offset
{
  const t = read('src/storage/onedrive.ts');
  check('OneDrive 校验 offset === contentLength', /offset !== contentLength/.test(t));
  check('OneDrive 抛明确错误', /OneDrive upload incomplete/.test(t));
}

// 2) 又拍云：整流入内存，必须校验 buf.length
{
  const t = read('src/storage/upyun.ts');
  check('又拍云 writeChunk 校验长度', /buf\.length !== length/.test(t));
  check('又拍云 put 校验长度', /buf\.length !== contentLength/.test(t));
  check('又拍云抛明确错误', /Upyun upload incomplete/.test(t));
  check('又拍云仍是一次 PUT（无分片）', /chunkSize = resolveChunkSize\(this\.settings, 0\) \|\| 0/.test(t));
}

// 3) S3 / R2 / nodeRelay 靠协议或对端保证 —— 确认它们的机制仍在
{
  const s3 = read('src/storage/s3.ts');
  check('S3 分片 PUT 带 content-length', /'content-length': String\(length\)/.test(s3));
  const r2 = read('src/storage/r2.ts');
  check('R2 用 uploadPart', /mpu\.uploadPart\(index \+ 1, body\)/.test(r2));
  check('R2 complete 时传 parts', /mpu\.complete\(parts\)/.test(r2));
  const relay = read('src/storage/nodeRelay.ts');
  check('nodeRelay 转发给从节点', /upload\/\$\{session\.id\}\?chunk=\$\{index\}/.test(relay));
}

// 4) 校验不能误伤：length/0 时跳过（单分片语义里 0 表示「整文件」）
{
  const t = read('src/storage/upyun.ts');
  check('又拍云 length > 0 才校验', /if \(length > 0 &&/.test(t));
  check('又拍云 contentLength > 0 才校验', /if \(contentLength > 0 &&/.test(t));
}

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
