// [edge patch·Pro 对齐] 分享数字 ID 输入框。
//
// 官方社区前端里 SharesInput 是空壳（options 恒空、无 value 绑定、无 onChange），
// 导致「默认固定分享」「初始分享快捷方式」两个 Pro 设置项无法编辑。
// 这里改成受控输入：value 为分享数字 ID 数组，onChange 回调给调用方写回
// 对应的 setting（用户组 settings.default_pinned / 站点 default_symbolics）。
// 支持逗号、空格、换行分隔的数字 ID；非数字忽略。
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { DenseFilledTextField } from "../../Common/StyledComponents";

export interface SharesInputProps {
  value?: number[];
  onChange?: (ids: number[]) => void;
}

const parseIds = (raw: string): number[] => {
  const out: number[] = [];
  for (const part of raw.split(/[\s,，]+/)) {
    const n = Number(part.trim());
    if (Number.isInteger(n) && n > 0 && !out.includes(n)) out.push(n);
  }
  return out;
};

const SharesInput = (props: SharesInputProps) => {
  const { t } = useTranslation("dashboard");
  const normalized = useMemo(
    () =>
      (Array.isArray(props.value) ? props.value : [])
        .map((v) => Number(v))
        .filter((n) => Number.isInteger(n) && n > 0),
    [props.value],
  );
  const [text, setText] = useState("");

  useEffect(() => {
    setText(normalized.join(", "));
  }, [normalized]);

  return (
    <DenseFilledTextField
      fullWidth
      placeholder={t("settings.searchShare")}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        props.onChange?.(parseIds(e.target.value));
      }}
    />
  );
};

export default SharesInput;
