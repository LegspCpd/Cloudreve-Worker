// [edge patch] 管理端订单页（对齐官方 Pro 的 /admin/payment）。
// 后端：GET /api/v4/payment/admin/order、GET /order/unfulfilled、
// POST /order/:id/retry（paymentAdminRoutes）。
import {
  Box,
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

interface OrderRow {
  id: number;
  order_no: string;
  product_type: string;
  product_name: string;
  amount: number;
  status: string;
  created_at: string;
  paid_at: string | null;
}

interface OrderList {
  orders: OrderRow[];
  pagination: { page: number; pageSize: number; total: number };
}

const Orders = () => {
  const { enqueueSnackbar } = useSnackbar();
  const [orders, setOrders] = useState<OrderRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(false);
  const pageSize = 20;

  const load = useCallback(() => {
    setLoading(true);
    adminApi<OrderList>("GET", `/payment/admin/order?page=${page + 1}&page_size=${pageSize}`)
      .then((res) => {
        setOrders(res.orders ?? []);
        setTotal(res.pagination?.total ?? 0);
      })
      .catch((e) => enqueueSnackbar(e.message, { variant: "error" }))
      .finally(() => setLoading(false));
  }, [page, enqueueSnackbar]);

  useEffect(load, [load]);

  const retry = (id: number) => {
    adminApi("POST", `/payment/admin/order/${id}/retry`)
      .then(() => {
        enqueueSnackbar("已重试", { variant: "success" });
        load();
      })
      .catch((e) => enqueueSnackbar(e.message, { variant: "error" }));
  };

  return (
    <PageContainer>
      <PageHeader title="订单" />
      <StyledTableContainerPaper>
        <TableContainer>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>订单号</TableCell>
                <TableCell>商品</TableCell>
                <TableCell>金额（分）</TableCell>
                <TableCell>状态</TableCell>
                <TableCell>创建时间</TableCell>
                <TableCell />
              </TableRow>
            </TableHead>
            <TableBody>
              {orders.map((o) => (
                <TableRow key={o.id}>
                  <TableCell>{o.order_no}</TableCell>
                  <TableCell>{o.product_name || o.product_type}</TableCell>
                  <TableCell>{o.amount}</TableCell>
                  <TableCell>
                    <Chip size="small" label={o.status} color={o.status === "fulfilled" ? "success" : "default"} />
                  </TableCell>
                  <TableCell>{new Date(o.created_at).toLocaleString()}</TableCell>
                  <TableCell>
                    {o.status !== "fulfilled" && (
                      <SecondaryButton size="small" onClick={() => retry(o.id)}>
                        重试履行
                      </SecondaryButton>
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
      <Box sx={{ height: 16 }} />
    </PageContainer>
  );
};

export default Orders;
