import { NextRequest, NextResponse } from "next/server";
import { activeSession, operatorConfig, secureHost } from "@/lib/operator.mjs";

// No data endpoint relies on this pre-filter: the API gateway, session and OAuth
// routes each re-check their own origin and authentication rules.
export function proxy(req: NextRequest) {
  const cfg = operatorConfig();
  const path = req.nextUrl.pathname;
  if (cfg.mode === "local") return NextResponse.next();
  const headers = { "Cache-Control": "private, no-store" };
  if (!secureHost(req, cfg))
    return new NextResponse("此工作台仅允许指定的安全入口。", {
      headers, status: cfg.mode === "invalid" ? 503 : 403,
    });
  if (path.startsWith("/api/")) return NextResponse.next();
  const authenticated = activeSession(req, cfg);
  if (!authenticated && path !== "/login") {
    const login = new URL("/login", cfg.origin!);
    if (["/radar","/studio","/schedule","/accounts","/analytics","/settings"].includes(path))
      login.searchParams.set("next", path);
    return NextResponse.redirect(login, { status: 303, headers });
  }
  if (authenticated && path === "/login")
    return NextResponse.redirect(new URL(cfg.origin!), { status: 303, headers });
  return NextResponse.next({ headers });
}

export const config = { matcher: ["/((?!_next/static/|mark\\.svg$|favicon\\.ico$).*)"] };
