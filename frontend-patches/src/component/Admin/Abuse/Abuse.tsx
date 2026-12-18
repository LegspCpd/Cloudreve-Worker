// [edge patch] 管理端分享举报页（对齐官方 Pro 的 /admin/abuse）。
// 后端：GET /api/v4/admin/share/report、POST /api/v4/admin/share/report/:id。
import {
  Chip,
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

interface ReportRow {
  id: number;
  share_id: string;
  reporter_id: string;
  reason: string;
  detail: string;
  status: string;
  created_at: string;
  handled_at: string | null;
}

interface ReportList {
  reports: ReportRow[];
  pagination: { page: number; pageSize: number; total: number };
}

const Abuse = () => {
  const { enqueueSnackbar } = useSnackbar();
  const [reports, setReports] = useState<ReportRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(false);
  const pageSize = 20;

  const load = useCallback(() => {
    setLoading(true);
    adminApi<ReportList>("GET", `/admin/share/report?page=${page + 1}&page_size=${pageSize}`)
      .then((res) => {
        setReports(res.reports ?? []);
        setTotal(res.pagination?.total ?? 0);
      })
      .catch((e) => enqueueSnackbar(e.message, { variant: "error" }))
      .finally(() => setLoading(false));
  }, [page, enqueueSnackbar]);

  useEffect(load, [load]);

  const handle = (id: number, status: "resolved" | "ignored") => {
    adminApi("POST", `/admin/share/report/${id}`, { status })
      .then(() => {
        enqueueSnackbar("已处理", { variant: "success" });
        load();
      })
      .catch((e) => enqueueSnackbar(e.message, { variant: "error" }));
  };

  return (
    <PageContainer>
      <PageHeader title="举报" />
      <StyledTableContainerPaper>
        <TableContainer>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>分享 ID</TableCell>
                <TableCell>举报人</TableCell>
                <TableCell>原因</TableCell>
                <TableCell>详情</TableCell>
                <TableCell>状态</TableCell>
                <TableCell>时间</TableCell>
                <TableCell />
              </TableRow>
            </TableHead>
            <TableBody>
              {reports.map((r) => (
                <TableRow key={r.id}>
                  <TableCell>{r.share_id}</TableCell>
                  <TableCell>{r.reporter_id}</TableCell>
                  <TableCell>{r.reason}</TableCell>
                  <TableCell sx={{ maxWidth: 360, wordBreak: "break-all" }}>{r.detail}</TableCell>
                  <TableCell>
                    <Chip size="small" label={r.status} />
                  </TableCell>
                  <TableCell>{new Date(r.created_at).toLocaleString()}</TableCell>
                  <TableCell>
                    {r.status === "pending" && (
                      <Stack direction="row" spacing={1}>
                        <SecondaryButton size="small" onClick={() => handle(r.id, "resolved")}>
                          已处理
                        </SecondaryButton>
                        <SecondaryButton size="small" onClick={() => handle(r.id, "ignored")}>
                          忽略
                        </SecondaryButton>
                      </Stack>
                    )}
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

export default Abuse;
