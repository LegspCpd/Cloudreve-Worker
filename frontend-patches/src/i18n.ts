import i18n from "i18next";
import { initReactI18next } from "react-i18next";

import Backend from "i18next-http-backend";
// eslint-disable-next-line @typescript-eslint/ban-ts-ignore
// @ts-ignore
import LanguageDetector from "i18next-browser-languagedetector";
import ChainedBackend from "i18next-chained-backend";
import LocalStorageBackend from "i18next-localstorage-backend";

/**
 * 首屏只加载 common / application 两个 namespace。
 *
 * 上游把 `dashboard` 也写进 `ns` 数组，而它在中文/英文下分别是 108KB / 130KB，
 * 是三个 namespace 里最大的一个。实际上 dashboard 的 156 处引用**全部**在
 * `component/Admin/**`（懒加载的后台 bundle）里，未登录访客和普通文件管理页
 * 一次都不碰它 —— 等于每次首屏都白下一个 108KB 的 JSON。
 *
 * 改成首屏渲染完成、浏览器空闲时再补拉。进后台时它大概率已经在
 * LocalStorageBackend 缓存里；没赶上就由 react-i18next 的 Suspense 兜住
 * （Admin 路由本来就在 Suspense 里）。
 */
const IDLE_NAMESPACES = ["dashboard"];

// eslint-disable-next-line @typescript-eslint/ban-ts-ignore
// @ts-ignore
i18n
  .use(ChainedBackend)
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    fallbackLng: "en-US",
    // 上游写死 true：每次切语言/加载 namespace 都往控制台打一串调试日志，
    // 生产环境纯噪音（还会让 i18next 多跑一遍日志格式化）。
    debug: false,
    ns: ["common", "application"],
    load: "currentOnly",
    defaultNS: "application",
    interpolation: {
      escapeValue: false,
    },
    backend: {
      backends: process.env.NODE_ENV === "development" ? [Backend] : [LocalStorageBackend, Backend],
      backendOptions: [
        {
          expirationTime: 7 * 24 * 60 * 60 * 1000, // 7 days
          loadPath: "/locales/{{lng}}/{{ns}}.json",
        },
      ],
    },
  })
  .then(() => {
    // 空闲时补拉后台用的 namespace。失败无所谓：真正用到时 i18next 会自己再请求。
    const prefetch = () => {
      i18n.loadNamespaces(IDLE_NAMESPACES).catch(() => {});
    };
    const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, o?: unknown) => void })
      .requestIdleCallback;
    if (typeof ric === "function") ric(prefetch, { timeout: 4000 });
    else setTimeout(prefetch, 2500);
  })
  .catch(() => {
    /* 初始化失败由上层兜底，这里只吞掉 then 的 rejection */
  });

i18n.on("languageChanged", (lng) => {
  document.documentElement.setAttribute("lang", lng);
  // 切语言后 dashboard 这份缓存作废，重新补拉一次（同样是空闲时）。
  if (!i18n.hasLoadedNamespace("dashboard")) {
    setTimeout(() => i18n.loadNamespaces(IDLE_NAMESPACES).catch(() => {}), 200);
  }
});

export const languages = [
  {
    code: "en-US",
    displayName: "English",
  },
  {
    code: "zh-CN",
    displayName: "简体中文",
  },
  {
    code: "zh-TW",
    displayName: "繁體中文",
  },
  {
    code: "ja-JP",
    displayName: "日本語",
  },
  {
    code: "ru-RU",
    displayName: "Русский",
  },
  {
    code: "de-DE",
    displayName: "Deutsch",
  },
  {
    code: "fr-FR",
    displayName: "Français",
  },
  {
    code: "es-ES",
    displayName: "Español",
  },
  {
    code: "pt-BR",
    displayName: "Português",
  },
  {
    code: "it-IT",
    displayName: "Italiano",
  },
  {
    code: "ko-KR",
    displayName: "한국어",
  },
  {
    code: "pl-PL",
    displayName: "Polski",
  },
  {
    code: "ar-AR",
    displayName: "العربية",
  },
];

export default i18n;
