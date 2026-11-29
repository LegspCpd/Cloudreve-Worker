/**
 * 视频封面抓取脚本的回归测试。
 *
 * 这段脚本是由 `GET /api/v4/site/footer` 返回、跟着页脚注入通道进浏览器的，
 * 不进前端包，所以只能在这一层测：
 *   1. 语法必须是 ES5（老 WebView 也要跑）；
 *   2. masked src 能被 setter 钩到、记在当前 video 元素上；
 *   3. Authorization 头是从页面已发出的请求里抄的，不靠猜 localStorage；
 *   4. 黑场首帧会往后 seek 一次再截；
 *   5. canvas 被污染 / 上传失败时不炸、不重复传。
 *
 * 跑法：`npm run test:video-cover`
 */
import { build } from 'esbuild';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(ROOT, 'node_modules', '.cache', 'videocover');
mkdirSync(outDir, { recursive: true });

let passed = 0;
let failed = 0;
function check(label, ok, detail = '') {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${label}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${label}${detail ? ` → ${detail}` : ''}`);
  }
}

const bundlePath = path.join(outDir, 'edge-runtime.mjs');
await build({
  entryPoints: [path.join(ROOT, 'src/services/edge-runtime.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  outfile: bundlePath,
  logLevel: 'silent',
});
const mod = await import(`file://${bundlePath}?t=${Date.now()}`);
const SCRIPT = mod.__videoCoverScript;

// ---------------------------------------------------------------------------
// [1] 语法约束：ES5 + 无外部依赖
// ---------------------------------------------------------------------------
console.log('语法:');
{
  check('没有箭头函数', !SCRIPT.includes('=>'));
  check('没有 const/let', !/\b(const|let)\s/.test(SCRIPT));
  check('没有模板字符串', !SCRIPT.includes('`'));
  check('没有 class', !/\bclass\s/.test(SCRIPT));
  check('没引入 import/require', !/\b(import|require)\s*\(/.test(SCRIPT) && !SCRIPT.includes('import '));
  check('函数体可被构造（语法合法）', (() => {
    try {
      new Function('window', 'document', SCRIPT);
      return true;
    } catch {
      return false;
    }
  })());
  // 整段脚本装在 TS 模板字符串里，单反斜杠会被当转义吃掉（`\s` → `s`），
  // 正则悄悄变成另一个东西。这里钉一下转义还在。
  check('模板字符串里的反斜杠没被吃掉', SCRIPT.includes('/^bearer\\s/i'), SCRIPT.slice(SCRIPT.indexOf('bearer') - 12, SCRIPT.indexOf('bearer') + 12));
}

// ---------------------------------------------------------------------------
// 最小 DOM / 媒体元素 / canvas
// ---------------------------------------------------------------------------
const contentUrl = (hash, name = 'a.mp4') =>
  `https://pan.test/api/v4/file/content/${hash}/0/${name}?sign=x`;

/**
 * @param {object} opt
 * @param {boolean} opt.tainted  canvas.toDataURL 抛 SecurityError
 * @param {number}  opt.luma     平均亮度（<10 会被判定为黑场）
 */
function makeWorld(opt = {}) {
  const state = { luma: opt.luma ?? 120, tainted: !!opt.tainted, posts: [], calls: [], drawW: 0 };

  // --- <video> ---
  // 真实 DOM 里 HTMLMediaElement 继承 Element，所以 setAttribute 也挂得上；
  // 这里照抄这条原型链，才能测到 setAttribute 那条兜底路径。
  function Element() {}
  Element.prototype.setAttribute = function (name, value) {
    // 规范里 setAttribute 不走 prototype 上的 setter，这里照做
    if (name === 'src') this._src = value;
    else this['_attr_' + name] = value;
  };
  function HTMLMediaElement() {}
  Object.setPrototypeOf(HTMLMediaElement.prototype, Element.prototype);
  Object.defineProperty(HTMLMediaElement.prototype, 'src', {
    configurable: true,
    enumerable: true,
    get() {
      return this._src ?? '';
    },
    set(v) {
      this._src = v;
    },
  });
  const videos = [];
  function makeVideo() {
    const v = Object.create(HTMLMediaElement.prototype);
    v.tagName = 'VIDEO';
    v.listeners = {};
    v.videoWidth = 1280;
    v.videoHeight = 720;
    v.duration = 60;
    v.readyState = 4;
    v.currentTime = 0;
    v.addEventListener = (evt, fn) => {
      (v.listeners[evt] ||= []).push(fn);
    };
    v.emit = (evt) => {
      for (const fn of v.listeners[evt] ?? []) fn();
    };
    videos.push(v);
    return v;
  }

  // --- canvas ---
  function makeCtx() {
    return {
      drawImage: () => {},
      getImageData: (_x, _y, w, h) => {
        const data = new Uint8ClampedArray(w * h * 4);
        for (let i = 0; i < data.length; i += 4) {
          data[i] = state.luma;
          data[i + 1] = state.luma;
          data[i + 2] = state.luma;
          data[i + 3] = 255;
        }
        return { data };
      },
    };
  }

  const document = {
    readyState: 'complete',
    documentElement: {},
    createElement(tag) {
      if (tag === 'canvas') {
        const cv = {
          width: 0,
          height: 0,
          getContext: () => makeCtx(),
          toDataURL() {
            if (state.tainted) {
              const e = new Error('tainted');
              e.name = 'SecurityError';
              throw e;
            }
            return 'data:image/jpeg;base64,AAAA';
          },
        };
        return cv;
      }
      return {};
    },
    getElementsByTagName: (tag) => (tag === 'video' ? videos.slice() : []),
    addEventListener: () => {},
  };

  const window = {
    Request: undefined,
    fetch: (input, init) => {
      state.calls.push({ input, init });
      if (init && init.method === 'POST') {
        state.posts.push({ url: input, body: JSON.parse(init.body), headers: init.headers });
        return Promise.resolve({ ok: state.ok !== false });
      }
      return Promise.resolve({ ok: true });
    },
  };

  function XMLHttpRequest() {}
  XMLHttpRequest.prototype.setRequestHeader = function () {};

  // MutationObserver：只记住回调，测试里手动触发（模拟播放器把 <video> 插进来）
  const observers = [];
  function MutationObserver(cb) {
    observers.push(cb);
  }
  MutationObserver.prototype.observe = function () {};

  // 预置的 <video> 要在脚本执行前就在 DOM 里，boot() 的首轮 scan 才会挂上
  const pre = [];
  for (let i = 0; i < (opt.videos ?? 0); i++) pre.push(makeVideo());

  const sandbox = {
    window,
    document,
    HTMLMediaElement,
    Element,
    XMLHttpRequest,
    MutationObserver,
    JSON,
    setTimeout,
    console,
  };
  new Function(...Object.keys(sandbox), SCRIPT)(...Object.values(sandbox));

  return {
    state,
    window,
    document,
    makeVideo,
    video: pre[0],
    /** 手动触发一次 MutationObserver 链路（模拟播放器后插入 <video>） */
    mutate: () => observers.forEach((cb) => cb()),
  };
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = () => new Promise((r) => setTimeout(r, 400));

// ---------------------------------------------------------------------------
// [2] 基本链路：content 地址 → 记 entity → loadeddata → 回传封面
// ---------------------------------------------------------------------------
console.log('封面回传:');
{
  const w = makeWorld({ videos: 1 });
  const video = w.video;
  // 页面自身的一次请求（脚本从里面抄 Authorization）
  w.window.fetch('/api/v4/file', { headers: { Authorization: 'Bearer app-token' } });
  await tick();

  video.src = contentUrl('EaAAaa11', 'a.mp4');
  check('content 地址里的 entity 被记下', video.__crEntity === 'EaAAaa11', String(video.__crEntity));

  video.emit('loadeddata');
  await tick();
  check('截到一帧并回传', w.state.posts.length === 1, `posts=${w.state.posts.length}`);
  const post = w.state.posts[0];
  check('回传地址是 /api/v4/file/videocover', post?.url === '/api/v4/file/videocover', String(post?.url));
  check('带上了 entity', post?.body?.entity === 'EaAAaa11', JSON.stringify(post?.body?.entity));
  check('带上了页面自己的 Authorization', post?.headers?.Authorization === 'Bearer app-token', String(post?.headers?.Authorization));
  check('是 JPEG data URL', String(post?.body?.data).startsWith('data:image/jpeg;base64,'));

  // 同一个 URI 再触发一次不该重复传
  video.emit('playing');
  await tick();
  check('同一文件不重复回传', w.state.posts.length === 1, `posts=${w.state.posts.length}`);

  // 换视频时 entity 要跟着换（否则第二个文件会顶掉第一个的封面）
  video.src = contentUrl('EbBBbb22', 'b.mp4');
  check('换视频后 entity 跟着换', video.__crEntity === 'EbBBbb22', String(video.__crEntity));
}

// ---------------------------------------------------------------------------
// [3] 黑场首帧：往后 seek 一次再截
// ---------------------------------------------------------------------------
console.log('黑场处理:');
{
  const w = makeWorld({ luma: 2, videos: 1 });
  const video = w.video;
  video.src = contentUrl('EcCCcc33', 'c.mp4');
  video.emit('loadeddata');
  await tick();
  check('全黑首帧不回传', w.state.posts.length === 0, `posts=${w.state.posts.length}`);
  check('自动 seek 到 1s', video.currentTime === 1, String(video.currentTime));

  w.state.luma = 120;
  video.emit('seeked');
  await tick();
  check('seek 之后截到了', w.state.posts.length === 1, `posts=${w.state.posts.length}`);
}

// ---------------------------------------------------------------------------
// [4] canvas 被污染：放弃并保持安静
// ---------------------------------------------------------------------------
console.log('跨域污染:');
{
  const w = makeWorld({ tainted: true, videos: 1 });
  const video = w.video;
  video.src = contentUrl('EdDDdd44', 'd.mp4');
  let threw = false;
  try {
    video.emit('loadeddata');
    await tick();
  } catch {
    threw = true;
  }
  check('不抛异常', !threw);
  check('污染时不上传', w.state.posts.length === 0, `posts=${w.state.posts.length}`);
}

// ---------------------------------------------------------------------------
// [5] 上传失败：允许下次重试
// ---------------------------------------------------------------------------
console.log('失败重试:');
{
  const w = makeWorld({ videos: 1 });
  w.state.ok = false;
  const video = w.video;
  video.src = contentUrl('EeEEee55', 'e.mp4');
  video.emit('loadeddata');
  await tick();
  check('第一次回传失败', w.state.posts.length === 1, `posts=${w.state.posts.length}`);

  w.state.ok = true;
  video.emit('playing');
  await tick();
  check('失败后允许再次回传', w.state.posts.length === 2, `posts=${w.state.posts.length}`);
}

// ---------------------------------------------------------------------------
// [6] 播放器后插入：靠 MutationObserver 补挂
// ---------------------------------------------------------------------------
console.log('后插入的播放器:');
{
  const w = makeWorld();
  const video = w.makeVideo(); // 脚本已经跑完，这条是后加的
  video.src = contentUrl('EfFFff66', 'f.mp4');
  video.emit('loadeddata');
  await tick();
  check('没扫到之前不动作', w.state.posts.length === 0, `posts=${w.state.posts.length}`);
  w.mutate();
  await settle();
  check('扫到之后补挂上了', video.__crHook === 1);
}

// ---------------------------------------------------------------------------
// [7] 非视频页：什么都不做
// ---------------------------------------------------------------------------
console.log('空页面:');
{
  const w = makeWorld();
  await tick();
  check('没有 video 元素时不发请求', w.state.posts.length === 0);
}

// ---------------------------------------------------------------------------
// [8] setAttribute 赋值：不走 src setter 也能认出来
// ---------------------------------------------------------------------------
console.log('setAttribute 赋值:');
{
  const w = makeWorld({ videos: 1 });
  const video = w.video;
  video.setAttribute('src', contentUrl('EgGGgg77', 'g.mp4'));
  check(
    'setAttribute 也记下 entity',
    video.__crEntity === 'EgGGgg77',
    String(video.__crEntity),
  );
  video.emit('loadeddata');
  await tick();
  check('setAttribute 的地址照样回传', w.state.posts.length === 1, `posts=${w.state.posts.length}`);
}

// ---------------------------------------------------------------------------
// [9] 认不出的地址：直链 / 伪协议都不动作
// ---------------------------------------------------------------------------
console.log('认不出的地址:');
{
  const w = makeWorld({ videos: 1 });
  const video = w.video;
  video.src = 'https://bucket.oss-cn-hangzhou.aliyuncs.com/videos/x.mp4?Expires=1';
  check('直链不记 entity', !video.__crEntity, String(video.__crEntity));
  video.emit('loadeddata');
  await tick();
  check('直链不上传', w.state.posts.length === 0, `posts=${w.state.posts.length}`);

  const w2 = makeWorld({ videos: 1 });
  w2.video.src = 'https://cloudreve_masked/cloudreve://my/y.m3u8';
  check('m3u8 伪协议不记 entity', !w2.video.__crEntity, String(w2.video.__crEntity));
}

// ---------------------------------------------------------------------------
// [10] 静态接线检查
// ---------------------------------------------------------------------------
console.log('接线:');
{
  const fileSrc = readFileSync(path.join(ROOT, 'src/routes/file.ts'), 'utf8');
  check(
    'POST /videocover 支持 uri',
    /post\('\/videocover'[\s\S]{0,900}body\.uri/.test(fileSrc),
  );
  check(
    'uri 走导航器解析（顺带判权）',
    /new FileSystemService\(ctx\)\.resolve\(URI\.parse\(body\.uri\)\)/.test(fileSrc),
  );
  check('POST /videocover 有大小上限', /bytes\.byteLength > 256 \* 1024/.test(fileSrc));
  check(
    'GET /videocover 按实体哈希签名出图',
    /get\('\/videocover\/:id\/:name'/.test(fileSrc),
  );

  const siteSrc = readFileSync(path.join(ROOT, 'src/routes/site.ts'), 'utf8');
  check(
    '/site/footer 拼上运行时脚本',
    /edgeRuntimeScripts\(ctx\.settings\)\s*\+\s*ctx\.settings\.siteScript/.test(siteSrc),
  );

  const defaults = readFileSync(path.join(ROOT, 'src/settings/defaults.ts'), 'utf8');
  check('开关进了默认设置', /thumb_video_cover_enabled:\s*'1'/.test(defaults));

  const dl = readFileSync(path.join(ROOT, 'src/services/download.ts'), 'utf8');
  check('缩略图接口会优先用存下的封面', dl.includes("thumb:cover") && dl.includes('thumb_video_cover_enabled'));
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
