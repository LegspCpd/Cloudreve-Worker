// 前端 i18n 补丁的契约测试。
//
// 背景：上游 i18n.ts 把 `dashboard` 也写进 `ns` 数组，而它在中文/英文下分别是
// 108KB / 130KB —— 三个 namespace 里最大的一个。实际上 dashboard 的引用**全部**
// 在 component/Admin/**（懒加载的后台 bundle）里，未登录访客一次都不碰。
// 放进 ns 数组等于每次首屏白下一个 108KB 的 JSON。
//
// 补丁把它挪到空闲时预取，顺带关掉上游写死的 `debug: true`。
// 这里锁住：ns 不含 dashboard、debug 已关、空闲预取代码还在、语言列表没被截断。
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const src = readFileSync(path.join(ROOT, 'frontend-patches/src/i18n.ts'), 'utf8');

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

const ns = src.match(/ns:\s*\[([^\]]+)\]/);
check('定义了 ns 数组', Boolean(ns));
if (ns) {
  const list = ns[1].split(',').map((s) => s.trim().replace(/^["']|["']$/g, ''));
  check('首屏加载 common', list.includes('common'));
  check('首屏加载 application', list.includes('application'));
  check('首屏不加载 dashboard', !list.includes('dashboard'), list.join(','));
}

check('debug 已关闭', /debug:\s*false/.test(src) && !/debug:\s*true/.test(src));
check('保留 currentOnly（不重复拉 fallback 语言）', src.includes('load: "currentOnly"'));
check('保留 fallbackLng', src.includes('fallbackLng: "en-US"'));

// 空闲预取：requestIdleCallback，没有则 setTimeout 兜底。
check('空闲时预取 dashboard', src.includes('loadNamespaces(IDLE_NAMESPACES)'));
check('优先 requestIdleCallback', src.includes('requestIdleCallback'));
check('有 setTimeout 兜底', /setTimeout\(prefetch/.test(src));
check('预取失败不抛错', /loadNamespaces\([^)]*\)\.catch\(\(\)\s*=>\s*\{\}\)/.test(src));

// 切语言后要重新补拉 dashboard，否则后台会一直是上一个语言。
check('语言切换后重新预取', src.includes('hasLoadedNamespace("dashboard")'));

// 语言列表必须完整：13 种，少一个就是"设置里选不到"的回归。
{
  const codes = src.match(/code:\s*"[a-z]{2}-[A-Z]{2}"/g) ?? [];
  check('语言列表 13 项', codes.length === 13, `实际 ${codes.length}`);
  for (const must of ['zh-CN', 'zh-TW', 'en-US', 'ja-JP']) {
    check(`包含 ${must}`, src.includes(`code: "${must}"`));
  }
}

// 上游语言包目录必须真有这些语言（选了但没文件 = 404 + 界面显示 key）。
// dist/locales 是构建产物，只跑测试的流水线没有它 —— 那时跳过这一段。
{
  const localesDir = path.join(ROOT, 'dist/locales');
  let avail = null;
  try {
    avail = readdirSync(localesDir);
  } catch {
    // 不存在
  }
  if (!avail || avail.length === 0) {
    console.log('SKIP 语言包目录比对（dist/locales 不存在，先跑 npm run build）');
  } else {
    const declared = (src.match(/code:\s*"([a-z]{2}-[A-Z]{2})"/g) ?? []).map((s) =>
      s.replace(/^code:\s*"|"$/g, ''),
    );
    const missing = declared.filter((c) => !avail.includes(c));
    check('每个声明出来的语言都有语言包', missing.length === 0, missing.join(', '));
    // 反过来：有语言包但没在列表里，用户在设置里就选不到（也算回归）。
    const orphan = avail.filter((d) => !declared.includes(d));
    check('语言包目录没有漏进列表的语言', orphan.length === 0, orphan.join(', '));
  }
}

console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
