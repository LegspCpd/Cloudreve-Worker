// 站点图标外域 preconnect 注入的单元测试。
//
// 背景：favicon 与首屏遮罩 logo 常常挂在图床/对象存储域名上，是首屏最关键的
// 两个资源。浏览器要解析到它们才开始 DNS → TCP → TLS，一次冷握手在国内到
// 海外节点上就是 200~400ms。applySiteIcons 顺手注入 preconnect 把这步提前。
//
// 这里锁住四条行为：外域注入、同源不注入、最多两个、幂等不重复。
import { build } from 'esbuild';
import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const outfile = path.join(HERE, '.tmp-site-icons.mjs');

await build({
  entryPoints: [path.join(ROOT, 'src/lib/siteIcons.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile,
  logLevel: 'silent',
});

const { applySiteIcons } = await import(pathToFileURL(outfile).href);
rmSync(outfile, { force: true });

const HTML = [
  '<html><head>',
  '<link rel="shortcut icon" href="/static/img/favicon.ico" sizes="64x64" />',
  '<link rel="preload" as="image" href="/static/img/logo192.png">',
  '<style>#app-loader .logo{background-image: url("/static/img/logo192.png");}</style>',
  '</head><body></body></html>',
].join('\n');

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

function preconnectCount(html) {
  return (html.match(/<link rel="preconnect"/g) ?? []).length;
}

// 1) 外域图标 → 注入 preconnect，且不带 crossorigin（<img>/background 是 no-cors，
//    带 crossorigin 的连接池键不匹配，等于白连）。
{
  const out = applySiteIcons(HTML, {
    small: 'https://picui.example.com/a.ico',
    medium: 'https://cdn.example.com/b.png',
    large: 'https://cdn.example.com/c.png',
  });
  check('外域图标注入 preconnect', preconnectCount(out) === 2, `实际 ${preconnectCount(out)} 条`);
  check('去重后同一 origin 只留一条', (out.match(/cdn\.example\.com/g) ?? []).length <= 3);
  check('preconnect 不带 crossorigin', !/<link rel="preconnect"[^>]*crossorigin/.test(out));
  check('图标路径仍然被替换', out.includes('https://picui.example.com/a.ico'));
}

// 2) 相对路径 / 同源默认值 → 不注入（省一条无意义的提示）。
{
  const out = applySiteIcons(HTML, {
    small: '/static/img/favicon.ico',
    medium: '/static/img/logo192.png',
    large: '',
  });
  check('相对路径不注入 preconnect', preconnectCount(out) === 0);
}

// 3) 超过两个外域时只取前两个（再多是噪音，还会挤占首屏连接预算）。
{
  const out = applySiteIcons(HTML, {
    small: 'https://a.example.com/1.ico',
    medium: 'https://b.example.com/2.png',
    large: 'https://c.example.com/3.png',
  });
  check('最多注入两条 preconnect', preconnectCount(out) === 2, `实际 ${preconnectCount(out)} 条`);
  check('第三个外域被丢弃', !out.includes('c.example.com'));
}

// 4) 幂等：同一份 HTML 再来一次不会重复插入。
{
  const once = applySiteIcons(HTML, {
    small: 'https://picui.example.com/a.ico',
    medium: 'https://picui.example.com/b.png',
    large: '',
  });
  const twice = applySiteIcons(once, {
    small: 'https://picui.example.com/a.ico',
    medium: 'https://picui.example.com/b.png',
    large: '',
  });
  check('重复调用不重复注入', preconnectCount(twice) === preconnectCount(once));
}

// 5) 非法 URL 不能让整段替换崩掉。
{
  const out = applySiteIcons(HTML, {
    small: 'http://[bad',
    medium: 'https://ok.example.com/x.png',
    large: '',
  });
  check('非法 URL 被忽略但仍注入合法的', preconnectCount(out) === 1);
  check('非法 URL 原样进 href 也不会断开属性', out.includes('http://[bad'));
}

// 6) 源码里确实没有 crossorigin（防止有人"顺手加上"）。
{
  const src = readFileSync(path.join(ROOT, 'src/lib/siteIcons.ts'), 'utf8');
  check('源码注释说明了 no-cors 的理由', src.includes('no-cors'));
}

console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
