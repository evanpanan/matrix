import { canForward, isAllowedOrigin, readJsonBody } from "@/lib/gateway.mjs";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const noStore = { "Cache-Control": "no-store, private" };
const error = (detail: string, status: number) =>
  Response.json({ detail }, { status, headers: noStore });
type Context = { params: Promise<{ path: string[] }> };

async function proxy(request: Request, { params }: Context) {
  const { path } = await params;
  if (!canForward(request.method, path)) return error("不支持此操作。", 404);
  if (!isAllowedOrigin(request))
    return error("仅允许从本机工作台发起请求。", 403);
  const token = process.env.APP_API_TOKEN;
  if (!token) return error("请为前端服务配置 APP_API_TOKEN。", 503);

  let body: string | undefined;
  if (["POST", "PUT", "PATCH"].includes(request.method)) {
    try {
      body = await readJsonBody(request);
    } catch {
      return error("请求正文需要有效的 JSON 对象，大小不得超过 64 KiB。", 400);
    }
  }
  const base = (process.env.API_BASE_URL || "http://127.0.0.1:8000").replace(
    /\/+$/,
    "",
  );
  try {
    const response = await fetch(base + "/api/v1/" + path.join("/"), {
      method: request.method,
      headers: {
        Authorization: "Bearer " + token,
        Accept: "application/json",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body,
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(35000),
    });
    if (response.status === 204)
      return new Response(null, { status: 204, headers: noStore });
    if (response.status === 401 || response.status === 403)
      return error("服务未授权，请检查前后端令牌。", 503);
    if (response.status >= 500)
      return error("工作台服务暂时无法完成请求，请稍后重试。", 502);
    const data = await response.json();
    // Do not echo validation arrays, which can contain submitted secret inputs.
    if (!response.ok)
      return error(
        typeof data.detail === "string" ? data.detail : "请检查输入内容。",
        response.status,
      );
    return new Response(
      JSON.stringify(data, (key, value) =>
        /^(?:api_key|api_key_ciphertext|token|authorization)$/i.test(key)
          ? undefined
          : value,
      ),
      {
        status: response.status,
        headers: {
          ...noStore,
          "Content-Type": "application/json; charset=utf-8",
        },
      },
    );
  } catch {
    return error("连接服务失败，请检查 API 地址与运行状态。", 502);
  }
}
export {
  proxy as GET,
  proxy as PUT,
  proxy as POST,
  proxy as PATCH,
  proxy as DELETE,
};
