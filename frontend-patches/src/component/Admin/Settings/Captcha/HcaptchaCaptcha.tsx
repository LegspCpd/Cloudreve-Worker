import { FormControl, Link, Stack } from "@mui/material";
import * as React from "react";
import { Trans, useTranslation } from "react-i18next";
import { DenseFilledTextField } from "../../../Common/StyledComponents.tsx";
import SettingForm from "../../../Pages/Setting/SettingForm.tsx";
import { NoMarginHelperText } from "../Settings.tsx";

/**
 * hCaptcha 管理设置（edge 自建）。
 * 键名与后端 src/settings/defaults.ts / verifyCaptcha 保持一致：
 * captcha_hcaptcha_site_key / captcha_hcaptcha_secret_key。
 */
export interface HcaptchaCaptchaProps {
  values: { [key: string]: string };
  setSettings: (settings: { [key: string]: string }) => void;
}

const Hcaptcha = ({ values, setSettings }: HcaptchaCaptchaProps) => {
  return (
    <Stack spacing={3}>
      <SettingForm title="hCaptcha Site Key" lgWidth={5}>
        <FormControl fullWidth>
          <DenseFilledTextField
            value={values.captcha_hcaptcha_site_key ?? ""}
            onChange={(e) => setSettings({ captcha_hcaptcha_site_key: e.target.value })}
            required
          />
          <NoMarginHelperText>
            <Trans
              i18nKey="settings.siteKeyDes"
              ns="dashboard"
              components={[<Link key={0} href="https://dashboard.hcaptcha.com/" target="_blank" />]}
            />
          </NoMarginHelperText>
        </FormControl>
      </SettingForm>
      <SettingForm title="hCaptcha Secret Key" lgWidth={5}>
        <FormControl fullWidth>
          <DenseFilledTextField
            value={values.captcha_hcaptcha_secret_key ?? ""}
            onChange={(e) => setSettings({ captcha_hcaptcha_secret_key: e.target.value })}
            required
          />
          <NoMarginHelperText>
            <Trans
              i18nKey="settings.siteSecretDes"
              ns="dashboard"
              components={[<Link key={0} href="https://dashboard.hcaptcha.com/" target="_blank" />]}
            />
          </NoMarginHelperText>
        </FormControl>
      </SettingForm>
    </Stack>
  );
};

export default Hcaptcha;
