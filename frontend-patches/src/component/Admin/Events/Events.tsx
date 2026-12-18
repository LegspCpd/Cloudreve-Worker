// [edge patch] 管理端事件/审计日志页（对齐官方 Pro 的 /admin/event）。
// 后端：POST /api/v4/admin/audit/log（分页列表）。
import {
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from "@mui/material";
import { useCallback, useEffect, useState } from "react";
import { useSnackbar } from "notistack";
import { SecondaryButton, StyledTableContainerPaper } from "../../Common/StyledComponents.tsx";
import PageContainer from "../../Pages/PageContainer.tsx";
import PageHeader from "../../Pages/PageHeader.tsx";
import { adminApi } from "../Common/adminApi.ts";

interface AuditRow {
  id: number;
  created_at: string;
  user_id: number | null;
  type: number;
  meta: Record<string, unknown>;
}

interface AuditList {
  audit_logs: AuditRow[];
  pagination: { page: number; page_size: number; total_items: number };
}

const Events = () => {
  const { enqueueSnackbar } = useSnackbar();
  const [logs, setLogs] = useState<AuditRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(false);
  const pageSize = 20;

  const load = useCallback(() => {
    setLoading(true);
    adminApi<AuditList>("POST", "/admin/audit/log", { page, page_size: pageSize })
      .then((res) => {
        setLogs(res.audit_logs ?? []);
        setTotal(res.pagination?.total_items ?? 0);
      })
      .catch((e) => enqueueSnackbar(e.message, { variant: "error" }))
      .finally(() => setLoading(false));
  }, [page, enqueueSnackbar]);

  useEffect(load, [load]);

  return (
    <PageContainer>
      <PageHeader title="事件" />
      <StyledTableContainerPaper>
        <TableContainer>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>时间</TableCell>
                <TableCell>用户</TableCell>
                <TableCell>类型</TableCell>
                <TableCell>详情</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {logs.map((l) => (
                <TableRow key={l.id}>
                  <TableCell>{new Date(l.created_at).toLocaleString()}</TableCell>
                  <TableCell>{l.user_id ?? "-"}</TableCell>
                  <TableCell>{l.type}</TableCell>
                  <TableCell sx={{ maxWidth: 480, wordBreak: "break-all" }}>
                    {JSON.stringify(l.meta ?? {})}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
        <Stack direction="row" spacing={2} sx={{ p: 2, alignItems: "center" }}>
          <SecondaryButton disabled={page <= 0 || loading} onClick={() => setPage((p) => p - 1)}>
            上一页
          </SecondaryButton>
          <Typography variant="body2">
            第 {page + 1} 页 / 共 {total} 条
          </Typography>
          <SecondaryButton
            disabled={(page + 1) * pageSize >= total || loading}
            onClick={() => setPage((p) => p + 1)}
          >
            下一页
          </SecondaryButton>
        </Stack>
      </StyledTableContainerPaper>
    </PageContainer>
  );
};

export default Events;
