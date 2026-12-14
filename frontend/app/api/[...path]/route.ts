import { NextRequest } from "next/server";
export const maxDuration = 120;
async function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname.slice(4);
  if (
    !/^\/(settings(\/test)?|accounts(\/[0-9a-f-]+)?|overview|studio\/[a-z]+(?:\/[0-9a-f-]+)?)$/.test(
      path,
    )
  )
    return new Response(null, { status: 404 });
  if (
    req.headers.get("sec-fetch-site") === "cross-site" ||
    (req.method !== "GET" &&
      req.headers.get("content-type") !== "application/json")
  )
    return new Response(null, { status: 403 });
  if (
    process.env.VERCEL &&
    (!process.env.API_URL ||
      !process.env.INTERNAL_TOKEN ||
      !process.env.STUDIO_PASSWORD)
  )
    return Response.json(
      { detail: "云端后端或访问密码尚未配置" },
      { status: 503 },
    );
  try {
    const res = await fetch(
      (process.env.API_URL || "http://127.0.0.1:8000") +
        path +
        req.nextUrl.search,
      {
        method: req.method,
        cache: "no-store",
        headers: {
          "Content-Type": "application/json",
          "X-Studio-Token": process.env.INTERNAL_TOKEN || "",
        },
        body: req.method === "GET" ? undefined : await req.text(),
      },
    );
    return new Response(res.body, {
      status: res.status,
      headers: {
        "Content-Type": res.headers.get("content-type") || "application/json",
        "Cache-Control": "private, no-store",
      },
    });
  } catch {
    return Response.json({ detail: "后端服务未连接" }, { status: 503 });
  }
}
export { proxy as GET, proxy as POST, proxy as PUT, proxy as DELETE };
