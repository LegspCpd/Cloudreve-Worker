/**
 * `/qbittorrent` 页面（Cloudreve 风格，中英双语）。
 *
 * 静态 HTML 由 Worker 直出；所有动态数据走 `/api/v4/qbt/*`（同一套登录态）。
 * 页面本身不含任何动态插值 —— 数据全部由前端 JS 从 API 取，避免 XSS 注入面。
 */

const CSS = `
:root { --primary:#1976d2; --bg:#f5f7fa; --card:#fff; --line:#e6e9ef; --text:#1f2430; --muted:#6b7280; }
* { box-sizing:border-box; margin:0; padding:0; }
body { font-family:Roboto,"Noto Sans SC","PingFang SC","Microsoft YaHei",sans-serif; background:var(--bg); color:var(--text); min-height:100vh; }
header { background:var(--primary); color:#fff; padding:14px 24px; display:flex; align-items:center; gap:16px; box-shadow:0 2px 6px rgba(0,0,0,.15); }
header h1 { font-size:18px; font-weight:600; flex:1; }
header a, header button.link { color:#fff; opacity:.92; font-size:13px; text-decoration:none; background:none; border:none; cursor:pointer; font-family:inherit; }
main { max-width:880px; margin:24px auto; padding:0 16px; display:flex; flex-direction:column; gap:16px; }
.card { background:var(--card); border-radius:10px; box-shadow:0 1px 4px rgba(0,0,0,.08); padding:18px 20px; }
.card h2 { font-size:15px; font-weight:600; margin-bottom:12px; display:flex; align-items:center; gap:8px; }
.row { display:flex; gap:10px; align-items:center; flex-wrap:wrap; }
textarea, input[type=text] { width:100%; border:1px solid var(--line); border-radius:8px; padding:10px 12px; font-size:14px; font-family:inherit; outline:none; }
textarea:focus, input:focus { border-color:var(--primary); }
.btn { background:var(--primary); color:#fff; border:none; border-radius:8px; padding:10px 20px; font-size:14px; cursor:pointer; font-family:inherit; }
.btn:disabled { opacity:.5; cursor:default; }
.btn.ghost { background:transparent; color:var(--primary); border:1px solid var(--primary); }
.muted { color:var(--muted); font-size:13px; }
.badge { display:inline-block; padding:2px 10px; border-radius:999px; font-size:12px; }
.badge.ok { background:#e8f5e9; color:#2e7d32; }
.badge.err { background:#ffebee; color:#c62828; }
.badge.run { background:#e3f2fd; color:#1565c0; }
table { width:100%; border-collapse:collapse; font-size:14px; }
th { text-align:left; color:var(--muted); font-weight:500; padding:8px 6px; border-bottom:1px solid var(--line); white-space:nowrap; }
td { padding:10px 6px; border-bottom:1px solid var(--line); vertical-align:middle; word-break:break-all; }
.bar { height:6px; background:#e8eaf0; border-radius:999px; overflow:hidden; min-width:120px; }
.bar > div { height:100%; background:var(--primary); border-radius:999px; transition:width .4s; }
.pct { font-size:12px; color:var(--muted); min-width:44px; text-align:right; }
.error-text { color:#c62828; font-size:12px; margin-top:4px; }
.login-box { text-align:center; padding:48px 24px; }
.login-box .btn { margin-top:16px; text-decoration:none; display:inline-block; }
.spacebar { height:8px; background:#e8eaf0; border-radius:999px; overflow:hidden; margin-top:8px; }
.spacebar > div { height:100%; background:var(--primary); }
.dot { width:8px; height:8px; border-radius:50%; display:inline-block; margin-right:6px; }
`;

const JS = `
const I18N = {
  zh: {
    title: "离线下载", back: "返回网盘", add: "新建下载", urlLabel: "磁力链接 / 种子地址（每行一条）",
    urlPh: "magnet:?xt=urn:btih:... 或 https://.../file.torrent", dstLabel: "保存到", dstPh: "cloudreve://my/种子下载",
    submit: "添加下载", tasks: "任务列表", status: "网关状态", configured: "已连接", notConfigured: "未配置",
    gatewayHint: "管理员需在设置中开启 torrent_gateway_enabled 并填写网关账号（默认 Seedr，免费注册即可）。",
    gatewaySpace: "网关空间", name: "名称", state: "状态", progress: "进度", action: "操作", cancel: "取消",
    st_queued: "排队/下载中", st_processing: "写入网盘", st_completed: "已完成", st_error: "失败", st_canceled: "已取消",
    loginRequired: "请先登录网盘后再使用离线下载。", goLogin: "去登录", empty: "还没有任务",
    added: "已创建下载任务", none: "不限", confirmCancel: "确定取消这个任务吗？网关上的下载也会一并停止。",
  },
  en: {
    title: "Offline Download", back: "Back to drive", add: "New download", urlLabel: "Magnet / torrent URL (one per line)",
    urlPh: "magnet:?xt=urn:btih:... or https://.../file.torrent", dstLabel: "Save to", dstPh: "cloudreve://my/torrents",
    submit: "Add", tasks: "Tasks", status: "Gateway status", configured: "Connected", notConfigured: "Not configured",
    gatewayHint: "Admin must enable torrent_gateway_enabled and fill in a gateway account (Seedr by default, free sign-up).",
    gatewaySpace: "Gateway space", name: "Name", state: "State", progress: "Progress", action: "Actions", cancel: "Cancel",
    st_queued: "Downloading", st_processing: "Writing to drive", st_completed: "Completed", st_error: "Failed", st_canceled: "Canceled",
    loginRequired: "Please sign in to the drive first.", goLogin: "Sign in", empty: "No tasks yet",
    added: "Download task created", none: "Unlimited", confirmCancel: "Cancel this task? The gateway download will be stopped as well.",
  },
};
let lang = localStorage.getItem("qbt_lang") || "zh";
const t = (k) => (I18N[lang] && I18N[lang][k]) || I18N.zh[k] || k;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c]));
const fmtSize = (n) => n == null ? "-" : n >= 1073741824 ? (n/1073741824).toFixed(2)+" GB" : n >= 1048576 ? (n/1048576).toFixed(1)+" MB" : (n/1024).toFixed(0)+" KB";

async function api(path, opts) {
  const res = await fetch("/api/v4/qbt/" + path, Object.assign({ headers: { "Content-Type": "application/json" } }, opts));
  const json = await res.json().catch(() => ({ code: -1, msg: "bad response" }));
  if (json.code !== 0) throw new Error(json.msg || ("HTTP " + res.status));
  return json.data;
}

async function loadStatus() {
  const box = $("statusBody");
  try {
    const st = await api("status");
    if (!st.configured) {
      box.innerHTML = '<span class="badge err">' + esc(t("notConfigured")) + '</span><div class="muted" style="margin-top:8px">' + esc(t("gatewayHint")) + "</div>";
      $("addBtn").disabled = true;
      return;
    }
    let spaceHtml = "";
    if (st.account && st.account.total > 0) {
      const pct = Math.min(100, Math.round((st.account.used / st.account.total) * 100));
      spaceHtml = '<div class="muted" style="margin-top:8px">' + esc(t("gatewaySpace")) + "：" + esc(fmtSize(st.account.used)) + " / " + esc(fmtSize(st.account.total)) +
        '<div class="spacebar"><div style="width:' + pct + '%"></div></div></div>';
    }
    box.innerHTML = '<span class="badge ok">' + esc(t("configured")) + " · " + esc(st.provider) + '</span>' +
      '<span class="muted" style="margin-left:10px">' + (lang === "zh" ? "单文件上限" : "Per-file limit") + "：" + esc(fmtSize(st.max_file_size)) + "</span>" + spaceHtml;
    $("addBtn").disabled = false;
  } catch (e) {
    box.innerHTML = '<span class="badge err">' + esc(e.message) + "</span>";
  }
}

async function add() {
  const url = $("urlBox").value.trim();
  const dst = $("dstBox").value.trim();
  if (!url || !dst) return;
  $("addBtn").disabled = true;
  try {
    const r = await api("add", { method: "POST", body: JSON.stringify({ url, dst }) });
    $("urlBox").value = "";
    if (r.errors && r.errors.length) alert(r.errors.join("\\n"));
    renderTasks();
  } catch (e) { alert(e.message); }
  $("addBtn").disabled = false;
}

const STATUS_BADGE = { queued: "run", processing: "run", completed: "ok", error: "err", canceled: "err" };

async function renderTasks() {
  const tbody = $("taskRows");
  let tasks = [];
  try { tasks = await api("tasks"); } catch (e) { return; }
  if (!tasks.length) {
    tbody.innerHTML = '<tr><td colspan="5" class="muted" style="text-align:center;padding:24px">' + esc(t("empty")) + "</td></tr>";
    return;
  }
  tbody.innerHTML = tasks.map((task) => {
    const pct = task.progress && task.progress.percent != null ? Math.round(task.progress.percent) : null;
    const bar = pct != null
      ? '<div class="row"><div class="bar" style="flex:1"><div style="width:' + pct + '%"></div></div><span class="pct">' + pct + "%</span></div>"
      : '<span class="muted">-</span>';
    const sizeText = task.progress && task.progress.total ? esc(fmtSize(task.progress.downloaded)) + " / " + esc(fmtSize(task.progress.total)) : "-";
    const err = task.error ? '<div class="error-text">' + esc(task.error) + "</div>" : "";
    const cancellable = task.status === "queued" || task.status === "processing";
    const name = task.magnet ? esc(task.name) : '<a href="' + esc(task.name) + '" target="_blank" rel="noopener" style="color:var(--primary);word-break:break-all">' + esc(task.name) + "</a>";
    return "<tr>" +
      '<td style="max-width:280px">' + name + err + "</td>" +
      '<td><span class="badge ' + (STATUS_BADGE[task.status] || "run") + '">' + esc(t("st_" + task.status) || task.status) + "</span></td>" +
      "<td>" + bar + "</td>" +
      '<td style="white-space:nowrap">' + sizeText + "</td>" +
      '<td style="white-space:nowrap">' + (cancellable ? '<button class="btn ghost" style="padding:4px 12px;font-size:12px" onclick="cancelTask(\\'' + task.id + '\\')">' + esc(t("cancel")) + "</button>" : "-") + "</td>" +
      "</tr>";
  }).join("");
}

async function cancelTask(id) {
  if (!confirm(t("confirmCancel"))) return;
  try { await api("tasks/" + id + "/cancel", { method: "POST", body: "{}" }); renderTasks(); }
  catch (e) { alert(e.message); }
}

function applyLang() {
  document.documentElement.lang = lang;
  document.querySelectorAll("[data-i18n]").forEach((el) => { el.textContent = t(el.getAttribute("data-i18n")); });
  $("urlBox").placeholder = t("urlPh");
  $("dstBox").placeholder = t("dstPh");
  $("langBtn").textContent = lang === "zh" ? "English" : "中文";
}

function toggleLang() {
  lang = lang === "zh" ? "en" : "zh";
  localStorage.setItem("qbt_lang", lang);
  applyLang(); renderTasks();
}

applyLang();
loadStatus();
renderTasks();
setInterval(renderTasks, 5000);
`;

const BODY = `
<header>
  <h1 data-i18n="title">离线下载</h1>
  <button class="link" id="langBtn" onclick="toggleLang()">English</button>
  <a href="/" data-i18n="back">返回网盘</a>
</header>
<main>
  <div class="card">
    <h2 data-i18n="status">网关状态</h2>
    <div id="statusBody"><span class="muted">…</span></div>
  </div>
  <div class="card">
    <h2 data-i18n="add">新建下载</h2>
    <div style="display:flex;flex-direction:column;gap:12px">
      <textarea id="urlBox" rows="3"></textarea>
      <div class="row">
        <input type="text" id="dstBox" style="flex:1;min-width:220px" />
        <button class="btn" id="addBtn" onclick="add()" data-i18n="submit">添加下载</button>
      </div>
      <div class="muted">Seedr · magnet / .torrent → 网盘 → 你的空间（占配额，空间不够会提前拦下）</div>
    </div>
  </div>
  <div class="card">
    <h2 data-i18n="tasks">任务列表</h2>
    <table>
      <thead><tr>
        <th data-i18n="name">名称</th><th data-i18n="state">状态</th>
        <th data-i18n="progress">进度</th><th>…</th><th data-i18n="action">操作</th>
      </tr></thead>
      <tbody id="taskRows"></tbody>
    </table>
  </div>
</main>
`;

export function qbtPageHtml(opts: { authenticated: boolean }): string {
  if (!opts.authenticated) {
    return `<!DOCTYPE html><html lang="zh"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Offline Download · Login required</title><style>${CSS}</style></head>
<body><main style="margin-top:10vh"><div class="card login-box">
<h2 style="justify-content:center">🔐 Offline Download</h2>
<p class="muted" style="margin-top:10px">请先登录网盘后再使用离线下载。Please sign in to the drive first.</p>
<a class="btn" href="/?redirect=/qbittorrent">登录 / Sign in</a>
</div></main></body></html>`;
  }

  return `<!DOCTYPE html><html lang="zh"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Offline Download</title><style>${CSS}</style></head>
<body>${BODY}<script>${JS}</script></body></html>`;
}
