import { NextRequest } from "next/server";
async function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname.slice(4);
  if (!/^\/(settings(\/test)?|accounts(\/[0-9a-f-]+)?|overview)$/.test(path))
    return new Response(null, { status: 404 });
  if (
    req.headers.get("sec-fetch-site") === "cross-site" ||
    (req.method !== "GET" &&
      req.headers.get("content-type") !== "application/json")
  )
    return new Response(null, { status: 403 });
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
    return new Response(await res.text(), {
      status: res.status,
      headers: { "Content-Type": "application/json" },
    });
  } catch {
    return Response.json({ detail: "后端服务未连接" }, { status: 503 });
  }
}
export { proxy as GET, proxy as POST, proxy as PUT, proxy as DELETE };
