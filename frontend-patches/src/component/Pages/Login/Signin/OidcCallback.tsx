import { Alert, Box, Button, CircularProgress, TextField, Typography } from "@mui/material";
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { send2FALogin, sendOidcCallback } from "../../../../api/api.ts";
import { AppError, Code } from "../../../../api/request.ts";
import { LoginResponse } from "../../../../api/user.ts";
import { useAppDispatch } from "../../../../redux/hooks.ts";
import { refreshUserSession } from "../../../../redux/thunks/session.ts";
import { useQuery } from "../../../../util/index.ts";

/**
 * 第三方登录（OIDC，edge 自建）回调页。
 *
 * 后端 `/session/oidc/login` → IdP → 这里（带 code & state）。
 * 拿到后调 `/session/oidc/callback` 换本站 token，再走与密码登录一致的
 * `refreshUserSession` 落地，最后跳回 return_to（默认 /home）。
 *
 * 账号开了两步验证时后端回 203（Code.Continue）而不是 token —— 这里接住
 * 转入 TOTP 输入，拿一次性 2FA 会话 + 验证码调 /session/token/2fa 再落地
 * （与密码登录的 2FA 流程同款，不能因为走了 OIDC 就绕过 2FA）。
 */
const OidcCallback = () => {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();
  const query = useQuery();
  const [error, setError] = useState<string | null>(null);
  const [twoFaSession, setTwoFaSession] = useState<string | null>(null);
  const [otp, setOtp] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const started = useRef(false);

  const finishLogin = useCallback(
    (res: LoginResponse & { return_to?: string }) => {
      const to = res?.return_to && res.return_to.startsWith("/") ? res.return_to : "/home";
      dispatch(refreshUserSession(res, to));
    },
    [dispatch],
  );

  useEffect(() => {
    if (started.current) return;
    started.current = true;

    const code = query.get("code");
    const state = query.get("state");
    const errorParam = query.get("error");

    if (errorParam) {
      setError(`第三方登录失败：${errorParam}`);
      return;
    }
    if (!code || !state) {
      setError("缺少 code 或 state 参数");
      return;
    }

    dispatch(sendOidcCallback({ code, state }))
      .then((res) => finishLogin(res))
      .catch((e: unknown) => {
        if (e instanceof AppError && e.code === Code.Continue) {
          setTwoFaSession(String(e.response?.data ?? ""));
          return;
        }
        setError(e instanceof Error ? e.message : String(e));
      });
  }, []);

  const submit2FA = useCallback(() => {
    if (!twoFaSession || otp.trim().length === 0) return;
    setSubmitting(true);
    dispatch(send2FALogin({ otp: otp.trim(), session_id: twoFaSession }))
      .then((res) => finishLogin(res))
      .catch((e: unknown) => {
        setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => setSubmitting(false));
  }, [dispatch, finishLogin, otp, twoFaSession]);

  return (
    <Box
      sx={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 2,
        pt: 10,
        pb: 9,
      }}
    >
      {!error && !twoFaSession && <CircularProgress />}
      {!error && !twoFaSession && <Typography variant="body2">正在完成登录…</Typography>}
      {twoFaSession && (
        <>
          <Typography variant="body2">该账号已开启两步验证，请输入身份验证器中的 6 位验证码</Typography>
          <TextField
            autoFocus
            size="small"
            label="验证码"
            value={otp}
            onChange={(e) => setOtp(e.target.value.replace(/[^0-9]/g, "").slice(0, 6))}
            onKeyDown={(e) => {
              if (e.key === "Enter") submit2FA();
            }}
            sx={{ width: 220 }}
          />
          <Button variant="contained" disabled={submitting || otp.trim().length === 0} onClick={submit2FA}>
            {submitting ? "验证中…" : "验证"}
          </Button>
        </>
      )}
      {error && (
        <>
          <Alert severity="error" sx={{ maxWidth: 420 }}>
            {error}
          </Alert>
          <Typography
            variant="body2"
            sx={{ cursor: "pointer", textDecoration: "underline" }}
            onClick={() => navigate("/session", { replace: true })}
          >
            返回登录页
          </Typography>
        </>
      )}
    </Box>
  );
};

export default OidcCallback;
