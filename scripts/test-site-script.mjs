// 自定义页脚代码注入脚本的单元测试：从 fetch-frontend.mjs 里抽出
// SITE_SCRIPT_SYNC_SCRIPT，用最小 DOM/mock 执行，验证节点搬运、脚本重建、
// 配置变更时的替换与清空。
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const src = readFileSync(path.join(ROOT, 'scripts/fetch-frontend.mjs'), 'utf8');
const m = src.match(/const SITE_SCRIPT_SYNC_SCRIPT = `([\s\S]*?)`;/);
if (!m) {
  console.error('FAIL: 找不到 SITE_SCRIPT_SYNC_SCRIPT');
  process.exit(1);
}
const script = m[1];

let pass = 0;
let fail = 0;
function check(name, cond, detail) {
  if (cond) {
    pass++;
    console.log('ok   ' + name);
  } else {
    fail++;
    console.log('FAIL ' + name + (detail ? ` — ${detail}` : ''));
  }
}

// ---------------------------------------------------------------------------
// 最小 DOM
// ---------------------------------------------------------------------------

/** 造一个节点。attrs 是 [name, value] 数组，text 是 <script> 的内联内容。 */
function node(tag, attrs = [], text = '') {
  return {
    tagName: tag,
    attributes: attrs.map(([name, value]) => ({ name, value })),
    text,
    textContent: text,
    nextSibling: null,
    parentNode: null,
  };
}

function same(a, b) {
  return a.tagName === b.tagName && a.text === b.text && a.attributes.length === b.attributes.length;
}

/**
 * innerHTML 的解析结果由 fixtures 提供：测试只关心「拿到哪些子节点」，
 * 不需要真的实现 HTML 解析器（生产环境由浏览器解析）。
 */
function makeDocument(fixtures) {
  const body = {
    childNodes: [],
    appendChild(n) {
      n.parentNode = body;
      body.childNodes.push(n);
      return n;
    },
    removeChild(n) {
      const i = body.childNodes.indexOf(n);
      if (i >= 0) body.childNodes.splice(i, 1);
      n.parentNode = null;
      return n;
    },
  };

  const document = {
    readyState: 'loading',
    body,
    listeners: {},
    createElement(tag) {
      if (tag === 'div') {
        const holder = {
          childNodes: [],
          firstChild: null,
          parentNode: null,
          removeChild(n) {
            const i = holder.childNodes.indexOf(n);
            if (i >= 0) holder.childNodes.splice(i, 1);
            relink(holder);
            n.parentNode = null;
            return n;
          },
        };
        Object.defineProperty(holder, 'innerHTML', {
          set(v) {
            holder.childNodes = (fixtures.get(v) ?? []).map((n) => ({ ...n }));
            for (const n of holder.childNodes) n.parentNode = holder;
            relink(holder);
          },
        });
        return holder;
      }
      if (tag === 'script') {
        const el = {
          tagName: 'script',
          attributes: [],
          src: '',
          async: true,
          text: '',
          created: true,
          setAttribute(name, value) {
            el.attributes.push({ name, value });
            if (name === 'src') el.src = value;
          },
        };
        return el;
      }
      return node(tag);
    },
    addEventListener(evt, fn) {
      (document.listeners[evt] ||= []).push(fn);
    },
    dispatch(evt) {
      for (const fn of document.listeners[evt] ?? []) fn();
    },
  };
  return document;
}

function relink(holder) {
  for (let i = 0; i < holder.childNodes.length; i++) {
    holder.childNodes[i].nextSibling = holder.childNodes[i + 1] ?? null;
  }
  holder.firstChild = holder.childNodes[0] ?? null;
}

/** 执行注入脚本；responses 是 fetch 依次返回的 data.script 值。 */
const FOOTER_A = '<footer id="a">A</footer><script>window.A=1</script>';
const FOOTER_B = '<div id="b">B</div><script src="/x.js" defer></script>';

function run(responses) {
  const fixtures = new Map([
    [FOOTER_A, [node('footer', [['id', 'a']], 'A'), node('script', [], 'window.A=1')]],
    [FOOTER_B, [node('div', [['id', 'b']], 'B'), node('script', [['src', '/x.js'], ['defer', '']])]],
    ['', []],
  ]);
  const document = makeDocument(fixtures);
  const queue = [...responses];
  const fetchMock = () =>
    Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ code: 0, data: { script: queue.length ? queue.shift() : '' } }),
    });
  const window = { fetch: fetchMock };
  const sandbox = { document, window, fetch: fetchMock, JSON, String, Promise, console };
  new Function(...Object.keys(sandbox), script)(...Object.values(sandbox));
  return { document, body: document.body, FOOTER_A, FOOTER_B };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

// ---------------------------------------------------------------------------
// [1] 有页脚代码：节点搬进 body，script 被重建执行
// ---------------------------------------------------------------------------
{
  const { document, body } = run([FOOTER_A]);
  check('加载完成前不插入', body.childNodes.length === 0);
  document.dispatch('DOMContentLoaded');
  await tick();
  const tags = body.childNodes.map((n) => n.tagName);
  check('DOMContentLoaded 后插入两个节点', tags.length === 2, JSON.stringify(tags));
  check('普通节点保序在前', tags[0] === 'footer');
  check('script 节点在最后', tags[1] === 'script');
  const el = body.childNodes[1];
  check('script 是重建的（不是 innerHTML 里那个惰性节点）', el !== undefined && el.created === true);
  check('内联脚本内容被保留', el.text === 'window.A=1', String(el.text));
}

// ---------------------------------------------------------------------------
// [2] 配置改成空：上一次插入的节点全部撤掉
// ---------------------------------------------------------------------------
{
  const { document, body } = run([FOOTER_A, '']);
  document.dispatch('DOMContentLoaded');
  await tick();
  check('先插入成功', body.childNodes.length === 2);
  document.dispatch('DOMContentLoaded');
  await tick();
  check('页脚代码清空后节点被移除', body.childNodes.length === 0, String(body.childNodes.length));
}

// ---------------------------------------------------------------------------
// [3] 配置换了：旧节点撤掉、新节点生效，且不重复堆叠
// ---------------------------------------------------------------------------
{
  const { document, body } = run([FOOTER_A, FOOTER_B]);
  document.dispatch('DOMContentLoaded');
  await tick();
  document.dispatch('DOMContentLoaded');
  await tick();
  const tags = body.childNodes.map((n) => n.tagName);
  check('替换后只剩新配置的节点', tags.join(',') === 'div,script', JSON.stringify(tags));
  const el = body.childNodes[1];
  check('外部脚本保留 src 且 async=false 保序', el.src === '/x.js' && el.async === false);
  check('外部脚本带了原有属性', el.attributes.some((a) => a.name === 'defer'));
}

// ---------------------------------------------------------------------------
// [4] 幂等：同一份配置重复拉取不会重复插入
// ---------------------------------------------------------------------------
{
  const { document, body } = run([FOOTER_A, FOOTER_A]);
  document.dispatch('DOMContentLoaded');
  await tick();
  document.dispatch('DOMContentLoaded');
  await tick();
  check('同一份配置不重复插入', body.childNodes.length === 2, String(body.childNodes.length));
}

// ---------------------------------------------------------------------------
// [5] 接线检查：后端接口、缓存规则、注入位置
// ---------------------------------------------------------------------------
{
  const siteSrc = readFileSync(path.join(ROOT, 'src/routes/site.ts'), 'utf8');
  check(
    'site.ts 暴露 /footer 并返回 siteScript',
    /siteRoutes\.get\('\/footer'[\s\S]{0,220}settings\.siteScript/.test(siteSrc),
  );
  const cacheSrc = readFileSync(path.join(ROOT, 'src/middleware/cachePublic.ts'), 'utf8');
  check('页脚接口进公共边缘缓存', cacheSrc.includes("'/api/v4/site/footer'"));
  check(
    '注入标记写在 </body> 之前',
    /footerTag[^\n]*\n[\s\S]{0,200}replace\('<\/body>'/.test(
      readFileSync(path.join(ROOT, 'scripts/fetch-frontend.mjs'), 'utf8'),
    ),
  );
}

console.log(`\n${pass} checks passed${fail ? `, ${fail} FAILED` : ''}`);
if (fail) process.exit(1);
