// [edge patch·Pro 对齐] 可用节点多选。
//
// 官方社区前端里该组件是空壳（无选项 / 无 onChange / 无 value），
// 导致「组 → 可用节点」配置项无法真正设置。这里接上 /admin/node 列表，
// 把选中的节点数字 ID 写入 group.settings.allowed_nodes（后端 tasks
// 分派时按这个列表过滤）。
import { Checkbox, ListItemText, MenuItem } from "@mui/material";
import { useCallback, useContext, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { getNodeList } from "../../../../api/api";
import { useAppDispatch } from "../../../../redux/hooks";
import { DenseSelect } from "../../../Common/StyledComponents";
import { GroupSettingContext } from "./GroupSettingWrapper";

interface NodeOption {
  id: number;
  name: string;
}

const MultipleNodeSelectionInput = () => {
  const { t } = useTranslation("dashboard");
  const dispatch = useAppDispatch();
  const { values, setGroup } = useContext(GroupSettingContext);
  const [nodes, setNodes] = useState<NodeOption[]>([]);

  useEffect(() => {
    let cancelled = false;
    dispatch(
      getNodeList({
        page: 0,
        page_size: 100,
        order_by: "id",
        order_direction: "asc",
      }) as never,
    )
      .then((res: unknown) => {
        if (cancelled) return;
        const list = ((res as { nodes?: Array<Record<string, unknown>> })?.nodes ?? []);
        setNodes(
          list.map((n) => ({
            id: Number(n.id),
            name: String(n.name ?? `#${n.id}`),
          })),
        );
      })
      .catch(() => {
        /* 列表为空时仍可保存空选择（= 全部节点） */
      });
    return () => {
      cancelled = true;
    };
  }, [dispatch]);

  const selected = Array.isArray(values.settings?.allowed_nodes)
    ? (values.settings!.allowed_nodes as unknown[]).map((v) => Number(v)).filter((n) => Number.isInteger(n) && n > 0)
    : [];

  const onChange = useCallback(
    (e: { target: { value: unknown } }) => {
      const raw = Array.isArray(e.target.value)
        ? e.target.value
        : String(e.target.value ?? "").split(",");
      const ids = raw
        .map((v) => Number(v))
        .filter((n) => Number.isInteger(n) && n > 0);
      setGroup((p) => ({ ...p, settings: { ...p.settings, allowed_nodes: ids } }));
    },
    [setGroup],
  );

  return (
    <DenseSelect
      multiple
      displayEmpty
      value={selected}
      onChange={onChange as never}
      sx={{ minHeight: 39 }}
      renderValue={(sel) => {
        const ids = Array.isArray(sel) ? (sel as number[]).map(Number) : [];
        if (ids.length === 0) return <em>{t("group.allNodes")}</em>;
        return nodes
          .filter((n) => ids.includes(n.id))
          .map((n) => n.name)
          .join(", ");
      }}
    >
      {nodes.map((n) => (
        <MenuItem key={n.id} value={n.id}>
          <Checkbox checked={selected.includes(n.id)} />
          <ListItemText primary={n.name} />
        </MenuItem>
      ))}
    </DenseSelect>
  );
};

export default MultipleNodeSelectionInput;
