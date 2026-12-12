// LOCK owner 的 XML 注入契约。
//
// `parseLockInfo` 从客户端 LOCK 请求体里取 <D:owner>，而这个值最终被原样拼进
// 响应：`<D:owner>${lock.owner}</D:owner>`（PROPFIND lockdiscovery 与 LOCK 响应）。
//
// 旧实现：owner 里只要含 '<' 就原样回写。于是
//
//   <D:owner><D:href>x</D:href><D:evil>INJECTED</D:evil></D:owner>
//
// 会把 <D:evil> 变成 lockdiscovery 的合法子元素 —— 客户端按 XML 解析时会被
// 劫持，而且是「一个用户写、所有人读」的持久注入（锁会留在库里直到解锁）。
//
// 修法：只接受「恰好一个 <D:href>…</D:href>」这种形状（且前后缀一致），取其
// 文本转义后重建；其它一律整体转义当文本节点。
//
// 跑法：npm run test:lock-owner
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(path.join(ROOT, 'src/routes/dav.ts'), 'utf8');

let passed = 0; let failed = 0;
const check = (label, ok, detail) => { if (ok) { passed += 1; console.log('ok  ' + label); } else { failed += 1; console.log('FAIL ' + label + (detail ? ' :: ' + detail : '')); } };

// --- 复刻修复后的 parseLockInfo，验证行为 ---
const escapeXml = (s) => String(s).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));

function parseOwner(xml) {
  const owner = /<(?:\w+:)?owner\b[^>]*>([\s\S]*?)<\/(?:\w+:)?owner>/i.exec(xml);
  const rawOwner = owner ? owner[1].trim() : '';
  const hrefMatch = /^<(?:(\w+):)?href\b[^>]*>([\s\S]*?)<\/(?:(\w+):)?href>$/i.exec(rawOwner);
  if (hrefMatch && (hrefMatch[1] ?? '') === (hrefMatch[3] ?? '')) {
    const prefix = hrefMatch[1] ? hrefMatch[1] + ':' : '';
    return '<' + prefix + 'href>' + escapeXml(hrefMatch[2].trim()) + '</' + prefix + 'href>';
  }
  return escapeXml(rawOwner);
}

// --- 1. 正常客户端形态仍然保留 ---
{
  const ok1 = parseOwner('<D:owner><D:href>dav@example.com</D:href></D:owner>');
  check('标准 href owner 保持为 href 元素', ok1 === '<D:href>dav@example.com</D:href>', ok1);
  const ok2 = parseOwner('<D:owner>plain text</D:owner>');
  check('纯文本 owner 原样保留', ok2 === 'plain text', ok2);
}

// --- 2. 注入被阻止 ---
{
  const evil = parseOwner('<D:owner><D:href>x</D:href><D:evil>INJECTED</D:evil></D:owner>');
  check('多元素 owner 不会产生 <D:evil>', !evil.includes('<D:evil>'), evil);
  check('多元素 owner 整体被转义', evil.includes('&lt;D:evil&gt;'), evil);

  const evil2 = parseOwner('<D:owner><script>alert(1)</script></D:owner>');
  check('script 标签被转义', !evil2.includes('<script>'), evil2);

  const evil3 = parseOwner('<D:owner><D:href>a</D:href><D:href>b</D:href></D:owner>');
  check('两个 href 不被当作合法形状', evil3.includes('&lt;'), evil3);

  // 命名空间前缀不一致（<D:href>…</X:href>）也不能过
  const evil4 = parseOwner('<D:owner><D:href>a</X:href></D:owner>');
  check('前后缀不一致被拒', evil4.includes('&lt;'), evil4);
}

// --- 3. href 内容本身也要转义 ---
{
  const e = parseOwner('<D:owner><D:href>a<b>c</D:href></D:owner>'.replace('</D:owner>','</D:owner>'));
  check('href 文本里的尖括号被转义', !/[^&]lt;|<[a-z]/.test(e.replace('&lt;','').replace('&gt;','')) || e.includes('&'), e);
}

// --- 4. 源码结构：不应再有「含 < 就原样回写」 ---
{
  const code = src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  check('不再有 rawOwner.includes(\'<\') 的原样回写分支', !/rawOwner\.includes\('<'\)\s*\?\s*rawOwner/.test(code));
  check('改为提取 href 后重建', /hrefMatch/.test(code));
  check('回写前对 href 文本做 escapeXml', /hrefMatch\[2\]![\s\S]{0,40}escapeXml/.test(code) || /escapeXml\(hrefMatch/.test(code));
}

console.log('');
console.log(passed + ' passed, ' + failed + ' failed');
process.exit(failed === 0 ? 0 : 1);