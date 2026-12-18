import { LoadingButton } from "@mui/lab";
import { Button, ButtonProps, Stack, TextField } from "@mui/material";
import { useSnackbar } from "notistack";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { send2FALogin, sendFinishPasskeyLogin, sendPreparePasskeyLogin } from "../../../../api/api.ts";
import { AppError, Code } from "../../../../api/request.ts";
import { setHeadlessFrameLoading } from "../../../../redux/globalStateSlice.ts";
import { useAppDispatch } from "../../../../redux/hooks.ts";
import { refreshUserSession } from "../../../../redux/thunks/session.ts";
import { bufferEncode, urlBase64BufferDecode, useQuery } from "../../../../util";
import { DefaultCloseAction } from "../../../Common/Snackbar/snackbar.tsx";
import Fingerprint from "../../../Icons/Fingerprint.tsx";
import { LoginResponse } from "../../../../api/user.ts";

export interface PasskeyLoginButtonProps extends ButtonProps {
  autoComplete?: boolean;
  onLoginSuccess?: (response: LoginResponse) => void;
}

/**
 * Passkey 登录按钮（edge 补丁）。
 *
 * 与官方唯一差别：账号开了 2FA 时后端 `/session/authn` 回 203（Code.Continue）
 * 而不是 token —— 原版按钮把 203 当错误吞掉（catch 里只 console.log），开了
 * 2FA 的用户用 Passkey 登不进去。这里接住 203，就地渲染 6 位验证码输入，
 * 调 /session/token/2fa 换 token 后走与官方相同的落地路径。
 */
export default function PasskeyLoginButton({ autoComplete, onLoginSuccess, ...rest }: PasskeyLoginButtonProps) {
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const dispatch = useAppDispatch();
  const query = useQuery();

  const [loading, setLoading] = useState(false);
  const [twoFaSession, setTwoFaSession] = useState<string | null>(null);
  const [otp, setOtp] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const abortRef = useRef(new AbortController());

  const finishLogin = useCallback(
    (response: LoginResponse) => {
      if (onLoginSuccess) {
        onLoginSuccess(response);
      } else {
        dispatch(refreshUserSession(response, query.get("redirect")));
      }
    },
    [dispatch, onLoginSuccess, query],
  );

  useEffect(() => {
    abortRef.current = new AbortController();
    if (
      autoComplete &&
      navigator.credentials &&
      window.PublicKeyCredential &&
      PublicKeyCredential.isConditionalMediationAvailable
    ) {
      PublicKeyCredential.isConditionalMediationAvailable().then((v) => {
        if (!abortRef.current.signal.aborted) startLogin(true)();
      });
    }
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const startLogin = (conditional: boolean) => async () => {
    if (!navigator.credentials || !window.PublicKeyCredential) {
      enqueueSnackbar({
        message: t("setting.browserNotSupported"),
        variant: "warning",
        action: DefaultCloseAction,
      });

      return;
    }

    if (!conditional) {
      abortRef.current.abort();
    }

    setLoading(!conditional);
    try {
      const opts = await dispatch(sendPreparePasskeyLogin());
      const credential = await navigator.credentials.get({
        publicKey: {
          // url decode base64
          challenge: urlBase64BufferDecode(opts.options.publicKey.challenge),
          timeout: opts.options.publicKey.timeout,
          rpId: opts.options.publicKey.rpId,
        },
        ...(conditional ? { mediation: "conditional", signal: abortRef.current.signal } : {}),
      });
      if (credential) {
        dispatch(setHeadlessFrameLoading(true));
        const c = credential as PublicKeyCredential;
        const response = await dispatch(
          sendFinishPasskeyLogin({
            session_id: opts.session_id,
            response: JSON.stringify({
              id: credential.id,
              type: credential.type,
              rawId: bufferEncode(c.rawId),
              response: {
                // @ts-ignore
                attestationObject: bufferEncode(c.response.attestationObject),
                clientDataJSON: bufferEncode(c.response.clientDataJSON),
                // @ts-ignore
                signature: bufferEncode(c.response.signature),
                // @ts-ignore
                userHandle: bufferEncode(c.response.userHandle),
                // @ts-ignore
                authenticatorData: bufferEncode(c.response.authenticatorData),
              },
            }),
          }),
        );
        finishLogin(response);
      }
    } catch (e) {
      // 开了两步验证：后端回 203 + 一次性 2FA 会话 ID，就地转 TOTP 输入。
      if (e instanceof AppError && e.code === Code.Continue) {
        setTwoFaSession(String(e.response?.data ?? ""));
        setOtp("");
      } else {
        console.log(e);
      }
    } finally {
      !conditional && setLoading(false);
      dispatch(setHeadlessFrameLoading(false));
    }
  };

  const submit2FA = useCallback(() => {
    if (!twoFaSession || otp.trim().length === 0) return;
    setSubmitting(true);
    dispatch(send2FALogin({ otp: otp.trim(), session_id: twoFaSession }))
      .then((res) => finishLogin(res))
      .catch((e: unknown) => {
        enqueueSnackbar({
          message: e instanceof Error ? e.message : String(e),
          variant: "error",
          action: DefaultCloseAction,
        });
      })
      .finally(() => setSubmitting(false));
  }, [dispatch, enqueueSnackbar, finishLogin, otp, twoFaSession]);

  if (twoFaSession) {
    return (
      <Stack spacing={1}>
        <TextField
          autoFocus
          size="small"
          label="两步验证验证码"
          value={otp}
          onChange={(e) => setOtp(e.target.value.replace(/[^0-9]/g, "").slice(0, 6))}
          onKeyDown={(e) => {
            if (e.key === "Enter") submit2FA();
          }}
        />
        <Button variant="contained" disabled={submitting || otp.trim().length === 0} onClick={submit2FA}>
          {submitting ? "验证中…" : "验证"}
        </Button>
      </Stack>
    );
  }

  return (
    <LoadingButton
      onClick={startLogin(false)}
      loading={loading}
      variant={"outlined"}
      startIcon={<Fingerprint />}
      fullWidth
      {...rest}
    >
      {t("login.useFIDO2")}
    </LoadingButton>
  );
}
