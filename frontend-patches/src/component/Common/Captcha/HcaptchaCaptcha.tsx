import { Box } from "@mui/material";
import i18next from "i18next";
import { useEffect, useRef } from "react";
import { useAppSelector } from "../../../redux/hooks.ts";
import { CaptchaParams, CaptchaProps } from "./Captcha.tsx";

/**
 * hCaptcha 控件（edge 自建，官方上游没有）。
 *
 * 用官方显式渲染 API（js.hcaptcha.com/1/api.js?render=explicit），脚本只注入
 * 一次；site key 由站点配置下发（公钥，不含 secret）。token 通过 ticket 字段
 * 交给后端 /site/captcha/verify 的 hcaptcha 分支校验。
 */

interface HcaptchaApi {
  render: (
    el: HTMLElement,
    opts: {
      sitekey: string;
      theme?: "light" | "dark";
      size?: "normal" | "compact";
      callback: (token: string) => void;
      "error-callback"?: () => void;
      "expired-callback"?: () => void;
    },
  ) => string;
  reset: (id?: string) => void;
}

declare global {
  interface Window {
    hcaptcha?: HcaptchaApi;
  }
}

const SCRIPT_ID = "edge-hcaptcha-api";

const ensureScript = (onLoad: () => void) => {
  if (window.hcaptcha) {
    onLoad();
    return;
  }
  const existing = document.getElementById(SCRIPT_ID) as HTMLScriptElement | null;
  if (existing) {
    existing.addEventListener("load", onLoad, { once: true });
    return;
  }
  const script = document.createElement("script");
  script.id = SCRIPT_ID;
  script.src = `https://js.hcaptcha.com/1/api.js?render=explicit&hl=${encodeURIComponent(i18next.language)}`;
  script.async = true;
  script.defer = true;
  script.onload = onLoad;
  document.head.appendChild(script);
};

const HcaptchaCaptcha = ({ onStateChange, generation, ...rest }: CaptchaProps) => {
  const container = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string | undefined>(undefined);
  const siteKey = useAppSelector((state) => state.siteConfig.basic.config.hcaptcha_site_key);

  useEffect(() => {
    if (!siteKey || !container.current) return;
    let alive = true;
    const render = () => {
      if (!alive || !window.hcaptcha || !container.current || widgetId.current) return;
      widgetId.current = window.hcaptcha.render(container.current, {
        sitekey: siteKey,
        theme: document.documentElement.classList.contains("dark") ? "dark" : "light",
        size: "normal",
        callback: (token: string) => onStateChange({ ticket: token } as CaptchaParams),
        "error-callback": () => onStateChange({} as CaptchaParams),
        "expired-callback": () => onStateChange({} as CaptchaParams),
      });
    };
    ensureScript(render);
    return () => {
      alive = false;
    };
  }, [siteKey, onStateChange]);

  useEffect(() => {
    // 登录失败/刷新验证码时上游会递增 generation
    if (generation > 0 && widgetId.current) window.hcaptcha?.reset(widgetId.current);
  }, [generation]);

  return (
    <Box sx={{ textAlign: "center" }} {...rest}>
      {siteKey ? <div ref={container} /> : null}
    </Box>
  );
};

export default HcaptchaCaptcha;
