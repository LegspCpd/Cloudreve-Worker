/**
 * 边缘运行时脚本：**在浏览器里跑**的 JS，由 `GET /api/v4/site/footer` 顺带返回，
 * 跟着站点自定义页脚的注入通道进页面（`fetch-frontend.mjs` 里的
 * `SITE_SCRIPT_SYNC_SCRIPT` 已经把这套注入逻辑写进产物了）。
 *
 * 为什么不走前端补丁：补丁要重打前端包、重发 Release、重出 EO 产物，一轮下来
 * 二十分钟，而且已经部署的实例还得再部署一次。这里的脚本是后端字符串，改完
 * 立刻对所有实例生效，前端包不用动。
 *
 * 约定：ES5、零依赖、所有入口 try/catch —— 这段代码会插进**所有页面**，包括
 * 登录页和分享页，任何一处抛错都可能影响页面本身。
 */

/**
 * 视频封面抓取。
 *
 * 背景：Workers 跑不了 ffmpeg，服务端拿不到视频帧。唯一能解码的地方是浏览器，
 * 所以让播放器自己截一帧回传，存进 `metadata` 的 `thumb:cover`，之后缩略图接口
 * 直接吐这张图（`DownloadService.thumb`）。
 *
 * 定位当前播放的是哪个文件：mp4 走的是 `art.switchUrl(真实地址)`，那个地址长
 * `https://<站点>/api/v4/file/content/<entityHash>/<speed>/<name>?sign=…`
 * （`DownloadService.buildProxyUrl`），entityHash 就明摆在路径里。m3u8 才用
 * `https://cloudreve_masked/…` 伪协议，而那条路 video.src 会被 hls.js 换成
 * blob:，本来就截不了 —— 所以只认 content 路径。
 *
 * 已知限制：
 * - 存储桶直链播放（策略开了 download_url 之类）地址里没有 entityHash，跳过。
 * - 跨域直链且桶没给 CORS 时 canvas 被污染，`toDataURL` 抛 SecurityError，
 *   直接放弃 —— 宁可没有封面，也不能为了封面去改 `crossOrigin` 把播放弄挂。
 */
const VIDEO_COVER_SCRIPT = `(function () {
  if (window.__edgeVideoCover) return;
  window.__edgeVideoCover = 1;
  var ENDPOINT = '/api/v4/file/videocover';
  var RE_ENTITY = new RegExp('/file/content/([A-Za-z0-9_-]{4,64})/');
  var MAXW = 640;
  var QUALITY = 0.72;
  var auth = '';
  var done = {};
  var tries = {};

  function lower(k) { return String(k || '').toLowerCase(); }

  function entityOf(s) {
    var m = RE_ENTITY.exec(String(s || ''));
    return m ? m[1] : '';
  }

  function headerOf(h, name) {
    try {
      if (!h) return '';
      if (typeof h.get === 'function') return h.get(name) || '';
      if (typeof h === 'object' && h.length !== undefined) {
        for (var i = 0; i < h.length; i++) {
          if (lower(h[i][0]) === name) return h[i][1];
        }
        return '';
      }
      for (var k in h) if (lower(k) === name) return h[k];
    } catch (e) {}
    return '';
  }

  // 直接抄前端已经发出去的 Authorization 头：比猜 localStorage 里 session 的
  // 结构稳（那边是 { sessions: {...} } 的嵌套，键名随版本变）。
  function remember(v) {
    // 反斜杠要写两遍：整段脚本装在模板字符串里，单个反斜杠的 s 会被吃成 s
    if (v && /^bearer\\s/i.test(String(v))) auth = String(v);
  }
  if (window.fetch) {
    var realFetch = window.fetch;
    window.fetch = function (input, init) {
      try {
        remember(headerOf(init && init.headers, 'authorization'));
        if (window.Request && input instanceof window.Request) {
          remember(headerOf(input.headers, 'authorization'));
        }
      } catch (e) {}
      return realFetch.apply(this, arguments);
    };
  }
  try {
    var setHeader = XMLHttpRequest.prototype.setRequestHeader;
    XMLHttpRequest.prototype.setRequestHeader = function (k, v) {
      try {
        if (lower(k) === 'authorization') remember(v);
      } catch (e) {}
      return setHeader.apply(this, arguments);
    };
  } catch (e) {}

  try {
    // 浏览器里 window.HTMLMediaElement 和裸的 HTMLMediaElement 是同一个东西；
    // 两路都试是为了在没把它挂到 window 上的环境里也能跑（单测就是这样）。
    var proto = window.HTMLMediaElement ? window.HTMLMediaElement.prototype : HTMLMediaElement.prototype;
    var desc = proto && Object.getOwnPropertyDescriptor(proto, 'src');
    if (desc && desc.set) {
      Object.defineProperty(proto, 'src', {
        configurable: true,
        enumerable: desc.enumerable,
        get: desc.get,
        set: function (v) {
          try {
            var ent = entityOf(v);
            if (ent) this.__crEntity = ent;
          } catch (e) {}
          return desc.set.call(this, v);
        }
      });
    }
  } catch (e) {}

  // 有的播放器用 setAttribute 而不是 .src 赋值。DOM 规范里 setAttribute
  // **不会**走 prototype 上的 setter，上面那个钩子就抓不到，所以再来一条。
  try {
    var elProto = window.Element ? window.Element.prototype : Element.prototype;
    var setAttr = elProto && elProto.setAttribute;
    if (setAttr) {
      elProto.setAttribute = function (name, value) {
        try {
          if (this && String(this.tagName).toUpperCase() === 'VIDEO' && lower(name) === 'src') {
            var ea = entityOf(value);
            if (ea) this.__crEntity = ea;
          }
        } catch (e) {}
        return setAttr.apply(this, arguments);
      };
    }
  } catch (e) {}

  /** 截一帧。返回 null 表示这个元素没法截（尺寸没出来）。 */
  function grab(video) {
    var vw = video.videoWidth;
    var vh = video.videoHeight;
    if (!vw || !vh) return null;
    var w = Math.min(MAXW, vw);
    var h = Math.round((vh * w) / vw);
    if (h < 2) return null;
    var cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    var g = cv.getContext('2d');
    if (!g) return null;
    g.drawImage(video, 0, 0, w, h);

    // 很多视频开头的第 0 帧是纯黑，存下来等于没有封面。小画布上算平均亮度，
    // 太暗就让调用方往后跳一点再截一次。
    var probe = document.createElement('canvas');
    probe.width = 24;
    probe.height = Math.max(1, Math.round((h * 24) / w));
    var pg = probe.getContext('2d');
    var dark = false;
    if (pg) {
      pg.drawImage(cv, 0, 0, probe.width, probe.height);
      var px = pg.getImageData(0, 0, probe.width, probe.height).data;
      var sum = 0;
      for (var i = 0; i < px.length; i += 4) {
        sum += (px[i] * 299 + px[i + 1] * 587 + px[i + 2] * 114) / 1000;
      }
      dark = sum / (px.length / 4) < 10;
    }
    return { data: cv.toDataURL('image/jpeg', QUALITY), dark: dark };
  }

  function upload(entity, data) {
    done[entity] = 1;
    var headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
    if (auth) headers.Authorization = auth;
    var send = window.fetch;
    if (!send) return;
    send(ENDPOINT, {
      method: 'POST',
      headers: headers,
      body: JSON.stringify({ entity: entity, data: data }),
      credentials: 'same-origin'
    })
      .then(function (r) {
        if (r && r.ok) return;
        // 没登进来、被限速、封面已经存在之外的失败都允许下次再试
        done[entity] = 0;
      })
      .catch(function () { done[entity] = 0; });
  }

  function attach(video) {
    if (video.__crHook) return;
    video.__crHook = 1;
    var seeked = false;

    function attempt() {
      var ent = video.__crEntity;
      if (!ent || done[ent]) return;
      if (!video.videoWidth) return;
      if ((tries[ent] = (tries[ent] || 0) + 1) > 6) {
        done[ent] = 1;
        return;
      }
      var shot;
      try {
        shot = grab(video);
      } catch (e) {
        // canvas 被跨域内容污染 —— 这个文件放弃
        done[ent] = 1;
        return;
      }
      if (!shot) return;
      if (shot.dark && !seeked && video.duration > 2) {
        seeked = true;
        try { video.currentTime = Math.min(1, video.duration / 10); } catch (e) {}
        return; // seeked 事件会再调一次
      }
      upload(ent, shot.data);
    }

    var events = ['loadeddata', 'seeked', 'playing'];
    for (var i = 0; i < events.length; i++) {
      video.addEventListener(events[i], attempt, true);
    }
    if (video.readyState >= 2) attempt();
  }

  function scan() {
    var list = document.getElementsByTagName('video');
    for (var i = 0; i < list.length; i++) attach(list[i]);
  }

  var timer = null;
  function schedule() {
    if (timer) return;
    timer = setTimeout(function () {
      timer = null;
      scan();
    }, 300);
  }

  function boot() {
    scan();
    var MO = window.MutationObserver || (typeof MutationObserver === 'function' ? MutationObserver : null);
    if (MO) {
      new MO(schedule).observe(document.documentElement, {
        childList: true,
        subtree: true
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();`;

/**
 * 拼出要注入页面的运行时脚本（已带 `<script>` 标签，按需开关）。
 *
 * 页脚注入通道每次都会把整段 HTML 重新解析、重建 script 节点，所以这里可以
 * 直接返回标签；重复注入由脚本自身的 `window.__edge*` 幂等标记兜住。
 */
export function edgeRuntimeScripts(settings: { getBool(key: string, def?: boolean): boolean }): string {
  const parts: string[] = [];
  if (settings.getBool('thumb_video_cover_enabled', true)) {
    parts.push(`<script data-edge-runtime="video-cover">${VIDEO_COVER_SCRIPT}</script>`);
  }
  return parts.join('');
}

/** 给测试用：拿到未包裹的脚本源码。 */
export const __videoCoverScript = VIDEO_COVER_SCRIPT;
