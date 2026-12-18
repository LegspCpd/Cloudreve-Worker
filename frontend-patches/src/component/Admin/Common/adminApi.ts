// 管理端页面共用的小型 API fetcher（与 VAS.tsx 同款：直接带 session token 调 /api/v4）。
export async function adminApi<T>(method: string, path: string, body?: unknown): Promise<T> {
  const session = JSON.parse(localStorage.getItem("cloudreve_session") || "{}");
  const first = Object.values(session?.sessions ?? {})[0] as
    | { token?: { access_token?: string } }
    | undefined;
  const token = first?.token?.access_token ?? "";
  const res = await fetch("/api/v4" + path, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      Authorization: "Bearer " + token,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const json = await res.json();
  if (json.code !== undefined && json.code !== 0) throw new Error(json.msg || "request failed");
  return json.data as T;
}
