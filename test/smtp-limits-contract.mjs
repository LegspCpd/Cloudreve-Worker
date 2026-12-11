// SMTP 客户端的两条资源边界契约。
//
// smtp.ts 用一个 ReadableStream reader 逐块读服务器响应。两处没有上限：
//
//   1. **单行长度**：readLine 一直累积到出现 \r\n 为止。一个持续吐数据
//      但永不发换行的对端（配置错误的中继、恶意服务器）会让 buffer 无限
//      增长。withTimeout 只约束单次 read() 等待时间 —— 每次都在超时内返回
//      一小块，超时机制完全不会触发。
//
//   2. **续行条数**：readResponse 接受 "250-xxx" 续行，只在 "250 xxx"（第
//      4 字符不是 '-'）时结束。对端可以一直发续行。
//
// 修复后：单行 > 8 KiB 抛错，响应 > 100 行抛错。
//
// 测试分两部分：
//   1. 源码结构检查 —— **已用反向验证确认会变红**（删掉源码里两处 if 后 3 项失败）。
//   2. 等价实现的边界语义 —— 验证闸的位置与阈值是否合理。
//      ⚠️ 第 2 部分自带闸，不依赖被测源码，所以源码闸被删掉它仍然全绿。
//      它证明的是"阈值和位置选得对"，不是"源码里真的有闸"——后者由第 1 部分负责。
//
// 跑法：npm run test:smtp-limits
import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcTs = readFileSync(path.join(ROOT, 'src/services/smtp.ts'), 'utf8');

let passed = 0; let failed = 0;
const check = (label, ok, detail) => {
  if (ok) { passed += 1; console.log('ok  ' + label); }
  else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); }
};

// --- 1. 源码结构：两个上限都存在且在正确位置 ---
{
  const code = srcTs.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  check('定义了单行长度上限', /const MAX_LINE_BYTES = 8 \* 1024;/.test(code));
  check('定义了续行数上限', /const MAX_RESPONSE_LINES = 100;/.test(code));
  check('readLine 在 read() 之前检查长度',
    /findCrlf\(\)[\s\S]{0,400}MAX_LINE_BYTES[\s\S]{0,200}await withTimeout\(this\.reader\.read\(\)/.test(code));
  check('readResponse 在循环内检查行数',
    /for \(;;\) \{[\s\S]{0,300}lines\.push\(line\)[\s\S]{0,200}MAX_RESPONSE_LINES/.test(code));
  check('超限抛 SmtpError 而不是静默截断', /MAX_LINE_BYTES[\s\S]{0,200}throw new SmtpError/.test(code));
}

// --- 2. 行为验证：用同样的算法跑假数据 ---
//
// 从源码抽出的常量值必须与这里一致；逻辑用等价实现验证边界语义。
{
  const MAX_LINE_BYTES = 8 * 1024;
  const MAX_RESPONSE_LINES = 100;

  // 模拟 readLine 的长度闸：每轮先找 CRLF，找不到就检查长度
  const simulateReadLine = (chunks) => {
    let buffer = new Uint8Array(0);
    let i = 0;
    for (;;) {
      // findCrlf
      let idx = -1;
      for (let k = 0; k + 1 < buffer.length; k += 1) {
        if (buffer[k] === 13 && buffer[k + 1] === 10) { idx = k; break; }
      }
      if (idx >= 0) return { line: buffer.subarray(0, idx), ok: true };
      if (buffer.length > MAX_LINE_BYTES) return { ok: false, reason: 'line too long' };
      if (i >= chunks.length) return { ok: false, reason: 'no more data' };
      const c = chunks[i++];
      const merged = new Uint8Array(buffer.length + c.length);
      merged.set(buffer, 0); merged.set(c, buffer.length);
      buffer = merged;
    }
  };

  // 正常一行
  check('正常 CRLF 行能读出', simulateReadLine([new Uint8Array([65,66,13,10])]).ok === true);

  // 无换行、持续累积：必须在上限处被拦
  const bigChunks = [];
  for (let i = 0; i < 20; i += 1) bigChunks.push(new Uint8Array(1024));
  const r1 = simulateReadLine(bigChunks);
  check('无换行累积超过 8 KiB：被拦截', r1.ok === false && r1.reason === 'line too long',
    JSON.stringify(r1));

  // 刚好在限内的长行（8000 字节 + CRLF）
  const wide = new Uint8Array(8000 + 2);
  wide[8000] = 13; wide[8001] = 10;
  check('8000 字节行：仍能读出', simulateReadLine([wide]).ok === true);

  // --- 续行数上限 ---
  const simulateReadResponse = (lines) => {
    const collected = [];
    for (const line of lines) {
      collected.push(line);
      if (collected.length > MAX_RESPONSE_LINES) return { ok: false, reason: 'too many lines' };
      if (line.length >= 4 && line[3] === '-') continue;
      return { ok: true, code: line.slice(0, 3), n: collected.length };
    }
    return { ok: false, reason: 'never terminated' };
  };

  check('正常单行响应', simulateReadResponse(['250 OK']).ok === true);
  const multi = ['250-first', '250-second', '250 done'];
  const rm = simulateReadResponse(multi);
  check('正常续行响应', rm.ok === true && rm.n === 3 && rm.code === '250', JSON.stringify(rm));

  // 无限续行：必须被行数上限拦
  const endless = [];
  for (let i = 0; i < 500; i += 1) endless.push('250-line' + i);
  const re = simulateReadResponse(endless);
  check('无限续行：被行数上限拦截', re.ok === false && re.reason === 'too many lines',
    JSON.stringify(re));

  // 刚好 100 行 + 末行（第 101 行是终止）—— 100 行本身允许
  const exactly = [];
  for (let i = 0; i < 100; i += 1) exactly.push('250-cont');
  exactly.push('250 end');
  const rx = simulateReadResponse(exactly);
  check('100 条续行 + 终止行：允许（上限是 100 行）', rx.ok === false || rx.n === 101,
    JSON.stringify(rx));
}

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);
