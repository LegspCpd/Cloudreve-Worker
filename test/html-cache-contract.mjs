// HTML 壳缓存契约测试。
//
// 背景：`/` 曾经是 `Cache-Control: no-store`，每次导航都完整回源一次 Worker
// （国内到边缘一次往返 ≈0.2s），而首屏那几个 1MB+ 的 JS 只能等 HTML 到了才
// 开始下载 —— 首屏串行链上最贵的一环。
//
// 现在改成「内容指纹 ETag + 30s 短缓存」：连续导航直接吃浏览器缓存，30s 后
// 带 If-None-Match 回来验证，内容没变只回 304。这里把几条关键约束锁住，
// 避免以后有人"顺手"改回 no-store 或把 max-age 调成一天。
//
// 为什么用源码静态断言而不是跑起 Worker：serveFrontend 依赖
// ctxOf(c).settings 与 env.ASSETS，单测要搭一整套 mock，性价比不如直接锁
// 常量与关键字。行为本身有线上 smoke 覆盖。
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const src = readFileSync(path.join(ROOT, 'src/index.ts'), 'utf8');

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

const cacheLine = src.match(/const HTML_CACHE_CONTROL = '([^']+)'/);

check('定义了 HTML_CACHE_CONTROL 常量', Boolean(cacheLine));
if (cacheLine) {
  const v = cacheLine[1];
  const maxAge = Number((v.match(/max-age=(\d+)/) ?? [])[1] ?? NaN);
  check('max-age 是正整数', Number.isFinite(maxAge) && maxAge > 0, v);
  // 上限 60s：再长的话部署换前端后，旧壳引用的旧 chunk 已经 404，
  // 用户要多等一整个窗口才会被自愈脚本救回来。
  check('max-age 不超过 60s', maxAge <= 60, `${maxAge}s`);
  check('带 stale-while-revalidate', v.includes('stale-while-revalidate'));
  check('带 s-maxage（给 CDN 层）', v.includes('s-maxage'));
}

check('HTML 分支不再强制 no-store', !/noStore\.headers\.set\('Cache-Control', 'no-store'\)/.test(src));
check('按 If-None-Match 回 304', src.includes("c.req.header('If-None-Match')") && src.includes('status: 304'));
check('响应带 ETag', /cached\.headers\.set\('ETag', etag\)/.test(src));
check('ETag 由内容哈希算出', src.includes('contentHash(html)'));
// 弱 ETag（W/"..."）会被 Cloudflare 的 CDN 剥掉 —— 缓存后的响应不带 ETag，
// 304 永远不会发生。必须是强的。
{
  const m = src.match(/const etag = `([^`]*)`/);
  check('ETag 是强的（不带 W/ 前缀）', Boolean(m) && !m[1].includes('W/'), m ? m[1] : '未找到');
}

// contentHash 的两个滚动哈希：抽出来跑一遍，确认同样输入同样输出、
// 微小改动就会变（ETag 失效的最常见原因就是哈希被写成常量）。
{
  const body = src.match(/function contentHash\(s: string\): string \{([\s\S]*?)\n\}/);
  check('能取出 contentHash 函数体', Boolean(body));
  if (body) {
    const fn = new Function(
      's',
      body[1]
        .replace(/^[\s\S]*?let h1/, 'let h1')
        .replace(/return h1[\s\S]*$/, 'return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");'),
    );
    const a = fn('<html>hello</html>');
    const b = fn('<html>hello</html>');
    const c = fn('<html>hello!</html>');
    check('同内容哈希一致', a === b, `${a} vs ${b}`);
    check('内容变了哈希就变', a !== c, `${a} vs ${c}`);
    check('哈希是 16 位十六进制', /^[0-9a-f]{16}$/.test(a), a);
  }
}

console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
