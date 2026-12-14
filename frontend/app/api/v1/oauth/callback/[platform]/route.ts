import { cookie, FLOW, operatorConfig, secureHost, validFlow } from "@/lib/operator.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ platform: string }> };

export async function GET(req: Request, { params }: Context) {
  const cfg = operatorConfig();
  const headers = new Headers({ "Cache-Control": "no-store, private", "Referrer-Policy": "no-referrer" });
  if (!secureHost(req, cfg)) return new Response(null, { status: 403, headers });
  const { platform } = await params;
  const q = new URL(req.url).searchParams;
  const state = q.get("state") ?? "";
  const finish = (result = "failed") => {
    headers.set("Location", cfg.origin + "/accounts?oauth=" + result);
    return new Response(null, { status: 303, headers });
  };
  // Only this GET permits a cross-site navigation; browsers must bring both
  // the signed operator session and the state cookie from the original window.
  if (q.getAll("state").length !== 1 || !validFlow(req, cfg, platform, state))
    return finish();
  headers.append("Set-Cookie", cookie(FLOW, "", 0));
  const code = q.get("code") ?? "";
  const query = new URLSearchParams({ state });
  if (q.has("error")) query.set("error", "denied");
  else if (q.getAll("code").length === 1 && /^[!-~]{1,2048}$/.test(code)) query.set("code", code);
  else return finish();
  try {
    const base = (process.env.API_BASE_URL || "http://127.0.0.1:8000").replace(/\/+$/, "");
    const r = await fetch(base + "/api/v1/oauth/callback/" + platform + "?" + query, {
      cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(45000),
    });
    await r.body?.cancel();
    if (r.status === 303)
      for (const result of ["connected", "denied", "failed"])
        if (r.headers.get("location") === cfg.origin + "/accounts?oauth=" + result)
          return finish(result);
  } catch { /* Never reflect provider errors, codes or query strings. */ }
  return finish();
}
