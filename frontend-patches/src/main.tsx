import React from "react";
import ReactDOM from "react-dom/client";
import { Provider } from "react-redux";
import { store } from "./redux/store.ts";
import { router } from "./router";
import { RouterProvider } from "react-router-dom";
import "@fontsource/roboto/300.css";
import "@fontsource/roboto/400.css";
import "@fontsource/roboto/500.css";
import "@fontsource/roboto/700.css";
import { NuqsAdapter } from "nuqs/adapters/react-router/v6";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <Provider store={store}>
    <NuqsAdapter>
      <RouterProvider router={router}></RouterProvider>
    </NuqsAdapter>
  </Provider>,
);

// ---------------------------------------------------------------------------
// 边缘版补丁：部署后懒加载 chunk 的「崩溃 → 手动刷新才能恢复」问题
//
// 现象：部署新前端后，还停在旧页面的用户点「管理面板」等懒加载入口时，
// 有概率整页报错（白屏/错误页），手动刷新一次才能进。原因：
//   1. Service Worker（vite-pwa，skipWaiting）装好新版本后立刻接管，
//      旧预缓存被清；
//   2. 此时旧页面里的代码去 import 懒加载 chunk（旧文件名）——SW 预缓存里
//      没有它，回源也 404（部署已换掉旧产物）；
//   3. vite:preloadError 没人拦截 → 直接抛错 → React 边界报错。
//
// Vite 官方推荐的处理：拦截事件 preventDefault 并整页刷新一次 —— 刷新后
// 拿到的就是新壳 + 新 chunk，用户无感恢复。用会话级时间戳防刷新死循环
// （10 秒内只刷一次，真缺文件时不会无限打转）。
// ---------------------------------------------------------------------------
let lastPreloadReload = Number(sessionStorage.getItem("cr_preload_reload") ?? 0);
window.addEventListener("vite:preloadError", (event) => {
  event.preventDefault();
  const now = Date.now();
  if (now - lastPreloadReload > 10_000) {
    lastPreloadReload = now;
    sessionStorage.setItem("cr_preload_reload", String(now));
    window.location.reload();
  }
});
