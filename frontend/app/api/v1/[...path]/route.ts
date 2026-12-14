import { apiAccess, flowCookie, operatorConfig } from "@/lib/operator.mjs";
import {
  safeQuery,
  assetHeaders,
  handoffHeaders,
  canForward,
  readJsonBody,
} from "@/lib/gateway.mjs";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const noStore = { "Cache-Control": "no-store, private" };
const error = (detail: string, status: number) =>
  Response.json({ detail }, { status, headers: noStore });
type Context = { params: Promise<{ path: string[] }> };

async function proxy(request: Request, { params }: Context) {
  const { path } = await params;
  if (!canForward(request.method, path)) return error("不支持此操作。", 404);
  const cfg = operatorConfig();
  const access = apiAccess(request, cfg);
  if (access !== 200)
    return error(
      access === 401 ? "会话已过期，请重新登录。" :
      cfg.mode === "local" ? "仅允许从本机工作台发起请求。" : "请从工作台的安全入口发起请求。",
      access,
    );
  const endpoint = path.join("/");
  const media = path[0] === "drafts" && path[2] === "assets";
  const archive = path[0] === "schedule" && path[3] === "package";
  const range = media ? request.headers.get("range") : null;
  if (range && !/^bytes=(?:[0-9]{1,10}-[0-9]{0,10}|-[0-9]{1,10})$/.test(range))
    return error("无效的媒体范围。", 416);
  let query = "";
  try {
    query = safeQuery(
      request.method === "GET" ? endpoint : "",
      new URL(request.url).searchParams,
    );
  } catch {
    return error("无效的查询参数。", 400);
  }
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
    const response = await fetch(base + "/api/v1/" + endpoint + query, {
      method: request.method,
      headers: {
        Authorization: "Bearer " + token,
        Accept: archive
          ? "application/zip"
          : media
            ? "image/png,video/mp4,application/x-subrip"
            : "application/json",
        ...(range ? { Range: range } : {}),
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body,
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(
        path.includes("render")
          ? 300000
          : path[0] === "drafts" ||
              path[0] === "analytics" ||
              path[0] === "schedule"
            ? 120000
            : 45000,
      ),
    });
    if (archive && response.ok) {
      try {
        if (response.status !== 200 || !response.body)
          throw Error("invalid archive");
        return new Response(response.body, {
          headers: handoffHeaders(response.headers, path[1]),
        });
      } catch {
        await response.body?.cancel();
        return error("交接包格式或大小不符合要求。", 415);
      }
    }
    if (media && response.ok) {
      try {
        return new Response(response.body, {
          status: response.status,
          headers: assetHeaders(response.headers),
        });
      } catch {
        await response.body?.cancel();
        return error("此文件类型或大小不支持预览。", 415);
      }
    }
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
    const outputHeaders = new Headers({ ...noStore, "Content-Type": "application/json; charset=utf-8" });
    if (cfg.mode === "private" && endpoint.endsWith("/oauth/start")) {
      outputHeaders.append("Set-Cookie", flowCookie(request, cfg, data.authorization_url));
    }
    return new Response(
      JSON.stringify(data, (key, value) =>
        /^(?:api_key|api_key_ciphertext|access_token|refresh_token|token|authorization|secret|password|cookie|cookies|client_secret|.*_ciphertext)$/i.test(
          key,
        )
          ? undefined
          : value,
      ),
      {
        status: response.status,
        headers: outputHeaders,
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
