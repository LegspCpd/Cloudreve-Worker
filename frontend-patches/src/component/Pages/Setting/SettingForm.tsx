import { Grid2, Typography } from "@mui/material";
import { useEffect } from "react";

// 边缘版没有 Pro 许可，所有 Pro 标记与「升级 Pro」弹窗统一隐藏，避免误导用户。
export const ProChip = (_props: Record<string, unknown>): null => null;

export interface SettingFormProps {
  title?: React.ReactNode;
  children: React.ReactNode;
  lgWidth?: number;
  secondary?: React.ReactNode;
  spacing?: number;
  anchorId?: string;
  noContainer?: boolean;
  pro?: boolean;
}

const SettingForm = ({
  title,
  children,
  lgWidth = 8,
  secondary,
  spacing,
  noContainer,
  anchorId,
}: SettingFormProps) => {
  useEffect(() => {
    if (anchorId && window.location.hash === `#${anchorId}`) {
      const anchor = document.getElementById(`anchor-${anchorId}`);
      if (anchor) {
        anchor.scrollIntoView({ behavior: "smooth" });
        // clear hash, not query
        window.history.replaceState({}, "", window.location.pathname + window.location.search);
      }
    }
  }, [anchorId]);

  // pro 标记在边缘版完全失效：不做 stopPropagation、不弹 ProDialog，
  // 所有被标记 pro 的区块与控件都按普通区块正常渲染和交互。
  const inner = (
    <>
      <Grid2
        sx={{
          boxShadow: anchorId && window.location.hash === `#${anchorId}` ? "0 0 0 3px rgb(255 193 7 / 53%)" : "none",
        }}
        size={{
          md: lgWidth,
          xs: 12,
        }}
      >
        {title && (
          <Typography
            fontWeight={600}
            sx={{ mb: 0.5, display: "flex", alignItems: "center" }}
            variant={"body2"}
            id={anchorId ? `anchor-${anchorId}` : undefined}
          >
            {title}
          </Typography>
        )}
        <div>{children}</div>
      </Grid2>
      {secondary}
    </>
  );
  if (noContainer) {
    return inner;
  }
  return (
    <Grid2 container spacing={spacing ?? 0}>
      {inner}
    </Grid2>
  );
};

export default SettingForm;
