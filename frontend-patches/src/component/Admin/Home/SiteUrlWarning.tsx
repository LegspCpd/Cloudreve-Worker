import { DialogContent, List, ListItemButton, Stack, Typography } from "@mui/material";
import { useTranslation } from "react-i18next";
import { sendSetSetting } from "../../../api/api.ts";
import { useAppDispatch } from "../../../redux/hooks.ts";
import { StyledListItemText } from "../../Common/StyledComponents.tsx";
import DraggableDialog from "../../Dialogs/DraggableDialog.tsx";
import { useState } from "react";

export interface SiteUrlWarningProps {
  open: boolean;
  onClose: () => void;
  existingUrls: string[];
}

const SiteUrlWarning = ({ open, onClose, existingUrls }: SiteUrlWarningProps) => {
  const { t } = useTranslation("dashboard");
  const dispatch = useAppDispatch();
  const [saving, setSaving] = useState(false);

  // The upstream version closes the dialog *before* awaiting the PATCH and never
  // refreshes Home's summary. If the page is reloaded (or summary re-fetched) while
  // the write is still in flight, the stale site_urls reopens this dialog -- it
  // looks like "saved but it didn't stick". Wait for the write to land, then close.
  // On failure keep the dialog open so the user can retry instead of losing the
  // one chance to configure the site URL.
  const setSiteUrl = (isPrimary: boolean) => async () => {
    const urls = [...existingUrls];
    if (isPrimary) {
      urls.unshift(window.location.origin);
    } else {
      urls.push(window.location.origin);
    }
    if (saving) return;
    setSaving(true);
    try {
      await dispatch(
        sendSetSetting({
          settings: {
            siteURL: urls.join(","),
          },
        }),
      );
      onClose();
    } catch {
      // Keep the dialog open on failure; the API layer already surfaces the error.
      setSaving(false);
    }
  };

  return (
    <>
      <DraggableDialog
        dialogProps={{
          open,
          onClose: saving ? undefined : onClose,
          maxWidth: "sm",
          fullWidth: true,
        }}
        title={t("summary.confirmSiteURLTitle")}
      >
        <DialogContent>
          <Stack spacing={1}>
            <Typography variant="body2" color={"textSecondary"}>
              {t("summary.siteURLNotMatch", {
                current: window.location.origin,
              })}
            </Typography>
            <List dense>
              <ListItemButton onClick={setSiteUrl(true)} disabled={saving}>
                <StyledListItemText
                  primary={t("summary.setAsPrimary")}
                  secondary={t("summary.setAsPrimaryDes", {
                    current: window.location.origin,
                  })}
                />
              </ListItemButton>
              <ListItemButton onClick={setSiteUrl(false)} disabled={saving}>
                <StyledListItemText
                  primary={t("summary.setAsSecondary")}
                  secondary={t("summary.setAsSecondaryDes", {
                    current: window.location.origin,
                  })}
                />
              </ListItemButton>
            </List>
            <Typography variant="body2" color={"textSecondary"}>
              {t("summary.siteURLDescription")}
            </Typography>
          </Stack>
        </DialogContent>
      </DraggableDialog>
    </>
  );
};

export default SiteUrlWarning;
