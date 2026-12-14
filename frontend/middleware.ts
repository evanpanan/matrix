import { NextRequest, NextResponse } from "next/server";
export function middleware(req: NextRequest) {
  const password = process.env.STUDIO_PASSWORD;
  if (!password) return NextResponse.next();
  const auth = req.headers.get("authorization") || "";
  if (auth === "Basic " + btoa("admin:" + password)) return NextResponse.next();
  return new NextResponse("请登录矩阵工作台", {
    status: 401,
    headers: { "WWW-Authenticate": 'Basic realm="OmniMedia"' },
  });
}
export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
