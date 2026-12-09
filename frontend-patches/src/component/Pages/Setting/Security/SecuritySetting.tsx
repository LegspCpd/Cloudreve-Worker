/**
 * edge 补丁：敏感操作 2FA 二次验证。
 *
 * 后端在改密码时校验站点设置 `reauth_2fa`（services/user.ts assertReauth），
 * 但官方表单没有验证码输入框。这里在改密码表单里补一个：站点开关打开时
 * 显示「两步验证码」输入，随 PATCH /user/setting 以 two_fa_code 字段提交。
 * 上游加了同样能力后删掉这份补丁。
 */
import { Icon } from "@iconify/react";
import { LoadingButton } from "@mui/lab";
import {
  Avatar,
  Box,
  Collapse,
  List,
  ListItem,
  ListItemAvatar,
  ListItemSecondaryAction,
  Stack,
  styled,
  useMediaQuery,
  useTheme,
} from "@mui/material";
import { useSnackbar } from "notistack";
import React, { useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { sendRevokeOAuthGrant, sendUpdateUserSetting } from "../../../../api/api.ts";
import { OAuthGrant, Passkey, UserSettings } from "../../../../api/user.ts";
import { useAppDispatch, useAppSelector } from "../../../../redux/hooks.ts";
import { confirmOperation } from "../../../../redux/thunks/dialog.ts";
import { updateSiteConfig } from "../../../../redux/thunks/site.ts";
import SessionManager from "../../../../session";
import { DefaultCloseAction } from "../../../Common/Snackbar/snackbar.tsx";
import {
  DenseFilledTextField,
  SecondaryButton,
  SquareChip,
  StyledListItemText,
} from "../../../Common/StyledComponents.tsx";
import TimeBadge from "../../../Common/TimeBadge.tsx";
import AppsListOutlined from "../../../Icons/AppsListOutlined.tsx";
import Dismiss from "../../../Icons/Dismiss.tsx";
import Edit from "../../../Icons/Edit.tsx";
import Open from "../../../Icons/Open.tsx";
import { ProfileSettingProps } from "../ProfileSetting.tsx";
import SettingForm from "../SettingForm.tsx";
import Disable2FADialog from "./Disable2FADialog.tsx";
import Enable2FADialog from "./Enable2FADialog.tsx";
import PasskeyList from "./PasskeyList.tsx";
import dayjs from "dayjs";

export interface SecuritySettingProps {
  setting: UserSettings;
  setSetting: (setting: UserSettings) => void;
}

const StyledOAuthGrantListItem = styled(ListItem)(({ theme }) => ({
  borderRadius: theme.shape.borderRadius,
  border: `1px solid ${theme.palette.mode === "light" ? "rgba(0, 0, 0, 0.23)" : "rgba(255, 255, 255, 0.23)"}`,
  marginTop: theme.spacing(1),
  paddingBottom: theme.spacing(0.5),
  paddingTop: theme.spacing(0.5),
}));

const isUrl = (str: string) =>
  str.startsWith("http://") || str.startsWith("https://") || str.startsWith("data:") || str.startsWith("/");

const OAuthGrantItem = ({ grant, onRevoked }: { grant: OAuthGrant; onRevoked: (clientId: string) => void }) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const dispatch = useAppDispatch();
  const [loading, setLoading] = useState(false);

  const onRevoke = () => {
    dispatch(confirmOperation(t("setting.revokeOAuthGrantConfirm"))).then(() => {
      setLoading(true);
      dispatch(sendRevokeOAuthGrant(grant.client_id))
        .then(() => {
          onRevoked(grant.client_id);
        })
        .finally(() => {
          setLoading(false);
        });
    });
  };

  const renderIcon = () => {
    if (!grant.client_logo) {
      return (
        <Avatar sx={{ bgcolor: theme.palette.primary.main }}>
          <AppsListOutlined />
        </Avatar>
      );
    }

    if (isUrl(grant.client_logo)) {
      return (
        <Box
          component="img"
          src={grant.client_logo}
          sx={{
            width: 40,
            display: "block",
            height: 40,
            maxWidth: 40,
            maxHeight: 40,
            objectFit: "contain",
            borderRadius: 1,
            bgcolor: theme.palette.background.paper,
          }}
        />
      );
    }

    return (
      <Avatar sx={{ bgcolor: theme.palette.primary.main }}>
        <Icon icon={grant.client_logo} style={{ fontSize: 24 }} />
      </Avatar>
    );
  };

  return (
    <StyledOAuthGrantListItem sx={{ pr: "150px" }}>
      <ListItemAvatar>{renderIcon()}</ListItemAvatar>
      <StyledListItemText
        primary={t(grant.client_name)}
        secondaryTypographyProps={{
          variant: "caption",
          sx: {
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          },
        }}
        secondary={
          <Box
            component="span"
            sx={{
              color:
                grant.last_used_at && dayjs().diff(dayjs(grant.last_used_at), "day") < 7
                  ? theme.palette.success.main
                  : theme.palette.text.secondary,
            }}
          >
            {grant.last_used_at ? (
              <Trans
                i18nKey={"setting.oauthGrantLastUsed"}
                ns={"application"}
                components={[<TimeBadge datetime={grant.last_used_at} variant={"inherit"} />]}
              />
            ) : (
              t("setting.neverUsed")
            )}
          </Box>
        }
      />
      <ListItemSecondaryAction>
        <LoadingButton
          loading={loading}
          variant={"outlined"}
          onClick={onRevoke}
          startIcon={<Dismiss />}
          color={"error"}
        >
          <span>{t("setting.revokeOAuthGrant")}</span>
        </LoadingButton>
      </ListItemSecondaryAction>
    </StyledOAuthGrantListItem>
  );
};

const SecuritySetting = ({ setting, setSetting }: ProfileSettingProps) => {
  const { t } = useTranslation();
  const theme = useTheme();
  const dispatch = useAppDispatch();
  const isMobile = useMediaQuery(theme.breakpoints.down("md"));
  const { enqueueSnackbar } = useSnackbar();
  const navigate = useNavigate();

  const authEnabled = useAppSelector((s) => s.siteConfig.login.config.authn);

  const resetPwdFormRef = React.createRef<HTMLFormElement>();
  const [showResetPassword, setShowResetPassword] = useState(false);
  const [resetLoading, setResetLoading] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [repeatPassword, setRepeatPassword] = useState("");
  // 站点开了 reauth_2fa 时，改密码要附两步验证码（后端 assertReauth 校验）
  const [twoFaCode, setTwoFaCode] = useState("");
  const [enable2FAOpen, setEnable2FAOpen] = useState(false);
  const [disable2FAOpen, setDisable2FAOpen] = useState(false);

  const submitResetPassword = () => {
    if (!resetPwdFormRef.current) {
      return;
    }
    if (!resetPwdFormRef.current.checkValidity()) {
      resetPwdFormRef.current.reportValidity();
      return;
    }

    if (newPassword !== repeatPassword) {
      enqueueSnackbar({
        variant: "warning",
        message: t("login.passwordNotMatch"),
        action: DefaultCloseAction,
      });
      return;
    }

    setResetLoading(true);
    dispatch(
      sendUpdateUserSetting({
        current_password: currentPassword,
        new_password: newPassword,
        // 类型定义里没这个字段（上游没有此功能）；后端 PATCH /user/setting 会读
        two_fa_code: twoFaCode || undefined,
      } as any),
    )
      .then(() => {
        SessionManager.signOutCurrent();
        dispatch(updateSiteConfig());
        navigate("/session");
        setShowResetPassword(false);
        enqueueSnackbar({
          variant: "success",
          message: t("login.passwordReset"),
          action: DefaultCloseAction,
        });
      })
      .finally(() => {
        setResetLoading(false);
      });
  };

  const on2FAChange = (enabled: boolean) => () => {
    setSetting({
      ...setting,
      two_fa_enabled: enabled,
    });
  };

  const onPasskeyAdded = (passkey: Passkey) => {
    setSetting({
      ...setting,
      passkeys: setting.passkeys ? [...setting.passkeys, passkey] : [passkey],
    });
  };

  const onPasskeyDeleted = (passkeyID: string) => {
    setSetting({
      ...setting,
      passkeys: setting.passkeys?.filter((p) => p.id !== passkeyID),
    });
  };

  const onOAuthGrantRevoked = (clientId: string) => {
    setSetting({
      ...setting,
      oauth_grants: setting.oauth_grants?.filter((x) => x.client_id != clientId),
    });
  };

  // 站点设置 reauth_2fa 由 /user/setting 下发（edge 扩展字段）；UserSettings
  // 类型没有它，走 any 读取。
  const reauthRequired = !!(setting as any)?.reauth_2fa;

  return (
    <Stack spacing={3}>
      <SettingForm title={t("login.password")} lgWidth={5}>
        <Collapse in={!showResetPassword}>
          <SecondaryButton
            sx={{ mt: 1 }}
            onClick={() => setShowResetPassword(true)}
            variant={"contained"}
            startIcon={<Edit />}
          >
            {t("login.resetPassword")}
          </SecondaryButton>
        </Collapse>
        <Collapse in={showResetPassword} sx={{ mt: 2 }} unmountOnExit>
          <form ref={resetPwdFormRef}>
            <Stack spacing={2}>
              <DenseFilledTextField
                required
                label={t("setting.originalPassword")}
                fullWidth
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                inputProps={{
                  type: "password",
                  minLength: 4,
                  maxLength: 64,
                }}
              />
              <DenseFilledTextField
                required
                label={t("login.newPassword")}
                fullWidth
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                inputProps={{
                  type: "password",
                  minLength: 6,
                  maxLength: 128,
                }}
              />
              <DenseFilledTextField
                required
                label={t("login.repeatPassword")}
                fullWidth
                value={repeatPassword}
                onChange={(e) => setRepeatPassword(e.target.value)}
                inputProps={{
                  type: "password",
                  minLength: 6,
                  maxLength: 128,
                }}
              />
              {reauthRequired && (
                <DenseFilledTextField
                  label={"两步验证码（打开验证器 App 查看）"}
                  fullWidth
                  required
                  value={twoFaCode}
                  onChange={(e) => setTwoFaCode(e.target.value.trim())}
                  inputProps={{
                    inputMode: "numeric",
                    pattern: "[0-9]{6}",
                    minLength: 6,
                    maxLength: 8,
                    autoComplete: "one-time-code",
                  }}
                />
              )}
              <Box>
                <LoadingButton variant={"contained"} onClick={submitResetPassword} loading={resetLoading}>
                  <span>{t("fileManager.save")}</span>
                </LoadingButton>
              </Box>
            </Stack>
          </form>
        </Collapse>
      </SettingForm>
      <SettingForm
        title={
          <Box>
            {t("setting.2fa")}
            {setting.two_fa_enabled && (
              <SquareChip
                sx={{
                  ml: 1,
                  height: "initial",
                  fontSize: (theme) => theme.typography.caption.fontSize,
                }}
                color={"success"}
                size={"small"}
                variant={"outlined"}
                label={t("setting.enabled")}
              />
            )}
          </Box>
        }
        lgWidth={5}
      >
        <SecondaryButton
          sx={{ mt: 1 }}
          onClick={() => (setting.two_fa_enabled ? setDisable2FAOpen(true) : setEnable2FAOpen(true))}
          variant={"contained"}
          startIcon={<Open />}
        >
          {t(`setting.${setting.two_fa_enabled ? "disable" : "enable"}2FA`)}
        </SecondaryButton>
      </SettingForm>
      {authEnabled && (
        <SettingForm title={t("setting.hardwareAuthenticator")}>
          <PasskeyList setting={setting} onPasskeyAdded={onPasskeyAdded} onPasskeyDeleted={onPasskeyDeleted} />
        </SettingForm>
      )}
      {setting.oauth_grants && setting.oauth_grants.length > 0 && (
        <SettingForm title={t("setting.externalApps")}>
          <List disablePadding>
            {setting.oauth_grants.map((grant) => (
              <OAuthGrantItem key={grant.client_id} grant={grant} onRevoked={onOAuthGrantRevoked} />
            ))}
          </List>
        </SettingForm>
      )}
      <Enable2FADialog open={enable2FAOpen} onClose={() => setEnable2FAOpen(false)} on2FAEnabled={on2FAChange(true)} />
      <Disable2FADialog
        open={disable2FAOpen}
        onClose={() => setDisable2FAOpen(false)}
        on2FADisabled={on2FAChange(false)}
      />
    </Stack>
  );
};

export default SecuritySetting;
