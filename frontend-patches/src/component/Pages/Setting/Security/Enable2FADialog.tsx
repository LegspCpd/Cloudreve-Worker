/**
 * edge 补丁：开启 2FA 前先校验当前密码（S34）。
 *
 * 后端 `PATCH /user/setting` 在 `two_fa_enabled: true` 时要求
 * `current_password`（只凭现有会话就能开启 2FA，被盗令牌可绑一个攻击者
 * 已知密钥的 TOTP 锁死属主）。官方对话框没有密码输入，这里补一步。
 * 上游加了同样能力后删掉这份补丁。
 */
import DraggableDialog from "../../../Dialogs/DraggableDialog.tsx";
import { useTranslation } from "react-i18next";
import { useSnackbar } from "notistack";
import { useAppDispatch, useAppSelector } from "../../../../redux/hooks.ts";
import React, { useEffect, useState } from "react";
import { Box, Button, DialogContent, FormControl, Stack, styled, TextField, Typography, useMediaQuery, useTheme } from "@mui/material";
import { CSSTransition, SwitchTransition } from "react-transition-group";
import AutoHeight from "../../../Common/AutoHeight.tsx";
import FacebookCircularProgress from "../../../Common/CircularProgress.tsx";
import { get2FAInitSecret, sendUpdateUserSetting } from "../../../../api/api.ts";
import { QRCodeSVG } from "qrcode.react";
import SessionManager from "../../../../session";
import { MuiOtpInput } from "mui-one-time-password-input";

export interface Enable2FADialogProps {
  open?: boolean;
  onClose: () => void;
  on2FAEnabled: () => void;
}

const MuiOtpInputStyled = styled(MuiOtpInput)`
  display: flex;
  gap: 8px;
  max-width: 650px;
  margin-inline: auto;
`;

const Enable2FADialog = ({ open, onClose, on2FAEnabled }: Enable2FADialogProps) => {
  const { t } = useTranslation();
  const { enqueueSnackbar } = useSnackbar();
  const dispatch = useAppDispatch();
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("md"));
  const siteTitle = useAppSelector((state) => state.siteConfig.basic.config.title);
  const user = SessionManager.currentLoginOrNull();

  const [loading, setLoading] = useState(false);
  const [code, setCode] = useState("");
  const [secret, setSecret] = useState("");
  const [password, setPassword] = useState("");
  const [stage, setStage] = useState<"password" | "qr">("password");

  useEffect(() => {
    if (open) {
      setLoading(false);
      setCode("");
      setSecret("");
      setPassword("");
      setStage("password");
    }
  }, [open]);

  const startEnable = () => {
    if (!password || loading) return;
    setLoading(true);
    dispatch(get2FAInitSecret())
      .then((res) => {
        setSecret(res);
        setStage("qr");
      })
      .catch(() => {
        setPassword("");
      })
      .finally(() => {
        setLoading(false);
      });
  };

  useEffect(() => {
    if (stage === "qr" && code.length === 6) {
      setLoading(true);
      dispatch(
        sendUpdateUserSetting({
          two_fa_enabled: true,
          two_fa_code: code,
          current_password: password,
        }),
      )
        .then(() => {
          enqueueSnackbar({
            message: t("setting.settingSaved"),
            variant: "success",
          });
          on2FAEnabled();
          onClose();
        })
        .catch(() => {
          setLoading(false);
          setCode("");
        });
    }
  }, [code, stage]);

  return (
    <DraggableDialog
      title={t("application:setting.enable2FA")}
      showCancel
      hideOk
      showActions
      dialogProps={{
        open: !!open,
        onClose: onClose,
        fullWidth: true,
      }}
    >
      <DialogContent>
        <AutoHeight>
          <SwitchTransition>
            <CSSTransition
              addEndListener={(node, done) => node.addEventListener("transitionend", done, false)}
              classNames="fade"
              key={`${loading}-${stage}`}
            >
              <Box>
                {loading && (
                  <Box
                    sx={{
                      pt: 3,
                      height: "100%",
                      display: "flex",
                      justifyContent: "center",
                      alignItems: "center",
                    }}
                  >
                    <FacebookCircularProgress />
                  </Box>
                )}
                {!loading && stage === "password" && (
                  <Stack spacing={2} sx={{ pt: 1 }}>
                    <Typography variant={"body2"}>{t("setting.originalPassword")}</Typography>
                    <FormControl variant="standard" required>
                      <TextField
                        type="password"
                        variant="standard"
                        autoFocus
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") startEnable();
                        }}
                      />
                    </FormControl>
                    <Button variant="contained" disabled={!password} onClick={startEnable}>
                      {t("common:ok")}
                    </Button>
                  </Stack>
                )}
                {!loading && stage === "qr" && (
                  <Stack spacing={1} direction={isMobile ? "column" : "row"}>
                    <Box
                      sx={{
                        minWidth: 176,
                        textAlign: "center",
                        p: 1,
                        backgroundColor: "#fff",
                      }}
                    >
                      <QRCodeSVG
                        size={isMobile ? 144 : 160}
                        value={`otpauth://totp/${siteTitle}:${user?.user?.nickname}?secret=${secret}`}
                      />
                    </Box>
                    <Box>
                      <Typography variant={"body2"} sx={{ mt: 1 }}>
                        {t("setting.2faDescription")}
                      </Typography>
                      <Typography variant={"body2"} sx={{ mt: 1 }}>
                        {t("setting.inputCurrent2FACode")}
                      </Typography>
                      <FormControl variant="standard" margin="normal" required>
                        <MuiOtpInputStyled
                          TextFieldsProps={{ disabled: loading }}
                          autoFocus
                          length={6}
                          value={code}
                          onChange={setCode}
                        />
                      </FormControl>
                    </Box>
                  </Stack>
                )}
              </Box>
            </CSSTransition>
          </SwitchTransition>
        </AutoHeight>
      </DialogContent>
    </DraggableDialog>
  );
};

export default Enable2FADialog;
