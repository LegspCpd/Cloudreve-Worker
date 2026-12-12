// OneDrive 分片上传的完整性契约。
//
// 背景：put() 是逐块 PUT，没有 HTTP 层保证整体长度（S3 那边一次性带
// content-length 发整个流，传输层自己会拦）。若上游流提前结束，
// readAtMost 返回 null 就跳出循环，而微软认为「已收到声明偏移」，
// 把残缺数据 commit 成完整文件 —— 上传返回成功，文件静默截断。
//
// 跑法：npm run test:onedrive-length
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

const src = readFileSync(path.join(ROOT, 'src/storage/onedrive.ts'), 'utf8');
const code = codeOnly(src);

// 1) put 大文件路径必须有长度校验
{
  const i = code.indexOf('async put(');
  const fn = i < 0 ? '' : code.slice(i, code.indexOf('async cancelToken', i) > i ? code.length : i + 4000);
  check('找到 put 方法', fn.length > 0);
  check('有 offset === contentLength 校验', /offset !== contentLength/.test(fn), '缺少长度校验');
  check('校验失败时抛错', /throw new Error\([^)]*incomplete|OneDrive upload incomplete/.test(fn));
  check('错误信息带两个长度值', /expected .*bytes, pushed|\$\{contentLength\}.*\$\{offset\}/.test(fn));
}

// 2) 校验必须在推送循环之后（否则拿不到最终 offset）
{
  const i = code.indexOf('async put(');
  const fn = i < 0 ? '' : code.slice(i, i + 4000);
  const loopEnd = fn.indexOf('reader.releaseLock()');
  const checkAt = fn.indexOf('offset !== contentLength');
  check('校验在流读取循环之后', loopEnd >= 0 && checkAt > loopEnd, 'loop@' + loopEnd + ' check@' + checkAt);
}

// 3) 正常路径不受影响：小文件分支仍在、contentLength 仍被 put 使用
{
  check('保留小文件 SIMPLE_UPLOAD_LIMIT 分支', /SIMPLE_UPLOAD_LIMIT/.test(code));
  check('put 签名仍接收 contentLength', /put\(file: UploadRequest, body: ReadableStream, contentLength: number\)/.test(code));
}

// 4) 分片 PUT 仍带上正确的 Content-Range / Content-Length
{
  check('Content-Range 用 offset..end/file.size', /Content-Range.*bytes \$\{offset\}-\$\{end\}\/\$\{file\.size\}/.test(code));
  check('Content-Length 用实际块长', /'Content-Length': String\(chunk\.byteLength\)/.test(code));
}

// 5) 对照：S3 靠传输层保证，OneDrive 必须自己校验（解释为什么需要这个修复）
{
  const s3 = codeOnly(readFileSync(path.join(ROOT, 'src/storage/s3.ts'), 'utf8'));
  check('S3 put 直接设 content-length（传输层保证）', /'content-length': String\(contentLength\)/.test(s3));
}

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
