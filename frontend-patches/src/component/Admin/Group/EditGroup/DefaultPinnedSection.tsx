// [edge patch·Pro 对齐] 默认固定分享（group.settings.default_pinned）。
//
// 官方社区前端的 DefaultPinnedSection 是 Pro 展示位：SharesInput 为空壳、
// SettingForm 带 pro 标记。后端 user 响应已合并 default_pinned，这里接入
// 真正可编辑的数字分享 ID 列表并写回 group.settings.default_pinned。
import { FormControl, Link, Typography } from "@mui/material";
import { useContext } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Link as RouterLink } from "react-router-dom";
import SharesInput from "../../Common/SharesInput";
import SettingForm from "../../../Pages/Setting/SettingForm";
import { NoMarginHelperText, SettingSection, SettingSectionContent } from "../../Settings/Settings";
import { AnonymousGroupID } from "../GroupRow";
import { GroupSettingContext } from "./GroupSettingWrapper";

const DefaultPinnedSection = () => {
  const { t } = useTranslation("dashboard");
  const { values, setGroup } = useContext(GroupSettingContext);

  if (values?.id == AnonymousGroupID) {
    return null;
  }

  const defaultPinned = Array.isArray(values?.settings?.default_pinned)
    ? (values.settings!.default_pinned as unknown[]).map((v) => Number(v)).filter((n) => Number.isInteger(n) && n > 0)
    : [];

  return (
    <SettingSection>
      <Typography variant="h6" gutterBottom sx={{ display: "flex", alignItems: "center" }}>
        {t("group.defaultPinned")}
      </Typography>
      <SettingSectionContent>
        <SettingForm lgWidth={5}>
          <FormControl fullWidth>
            <SharesInput
              value={defaultPinned}
              onChange={(ids) =>
                setGroup((p) => ({ ...p, settings: { ...p.settings, default_pinned: ids } }))
              }
            />
            <NoMarginHelperText>
              <Trans
                i18nKey="group.defaultPinnedDes"
                ns={"dashboard"}
                components={[<Link component={RouterLink} to={"/admin/share"} />]}
              />
            </NoMarginHelperText>
          </FormControl>
        </SettingForm>
      </SettingSectionContent>
    </SettingSection>
  );
};

export default DefaultPinnedSection;
