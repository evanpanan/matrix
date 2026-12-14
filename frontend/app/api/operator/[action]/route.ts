import {
  activeSession, cookie, FLOW, issueSession, loginGate, operatorConfig,
  passwordMatches, revoke, sameSite, SESSION, TTL,
} from "@/lib/operator.mjs";
import { readJsonBody } from "@/lib/gateway.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const admit = loginGate();
type Context = { params: Promise<{ action: string }> };

export async function POST(req: Request, { params }: Context) {
  const cfg = operatorConfig();
  const { action } = await params;
  const headers = new Headers({ "Cache-Control": "no-store, private" });
  const fail = (status: number, detail: string) => Response.json({ detail }, { status, headers });
  if (cfg.mode !== "private" || !["login", "logout"].includes(action))
    return fail(404, "此入口不可用。");
  if (!sameSite(req, cfg)) return fail(403, "请从工作台本身发起操作。");
  if (action === "logout") {
    try { revoke(cfg, activeSession(req, cfg)); }
    catch { return fail(503, "暂时无法退出，请重试。"); }
    headers.append("Set-Cookie", cookie(SESSION, "", 0));
    headers.append("Set-Cookie", cookie(FLOW, "", 0));
    return new Response(null, { status: 204, headers });
  }

  if (!admit()) {
    headers.set("Retry-After", "60");
    return fail(429, "尝试次数过多，请一分钟后再试。");
  }
  let input: unknown;
  try { input = JSON.parse(await readJsonBody(req)); }
  catch { return fail(400, "请输入访问密钥。"); }
  if (typeof input !== "object" || input === null ||
      !("secret" in input) || !passwordMatches(input.secret, cfg))
    return fail(401, "密钥不正确，请重新输入。");
  try {
    revoke(cfg, activeSession(req, cfg));
    headers.append("Set-Cookie", cookie(SESSION, issueSession(cfg), TTL));
    headers.append("Set-Cookie", cookie(FLOW, "", 0));
    return new Response(null, { status: 204, headers });
  } catch { return fail(503, "暂时无法建立会话，请联系工作台管理员。"); }
}
