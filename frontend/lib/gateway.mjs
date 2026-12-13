// This module is used only by the server route, never by a Client Component.
const uuid = "[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}";
const routes = [
  [/^overview$/, ["GET"]],
  [/^accounts$/, ["GET", "POST"]],
  [new RegExp("^accounts/" + uuid + "$", "i"), ["PATCH", "DELETE"]],
  [/^llm-configs$/, ["GET"]],
  [/^llm-configs\/(copy|vision|review)$/, ["PUT", "DELETE"]],
  [/^llm-configs\/(copy|vision|review)\/test$/, ["POST"]],
];
export function canForward(method, parts) {
  if (!parts.length || parts.some((p) => !/^[a-z0-9-]+$/i.test(p)))
    return false;
  return routes.some(
    ([pattern, methods]) =>
      pattern.test(parts.join("/")) && methods.includes(method),
  );
}
export function isAllowedOrigin(request) {
  const host = request.headers.get("host")?.toLowerCase();
  // Phase 1 is loopback-only, not an Internet-accessible multiuser service.
  if (!host || !/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/.test(host))
    return false;
  const origin = request.headers.get("origin");
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return false;
  if (!origin) return request.method === "GET";
  try {
    const source = new URL(origin);
    return (
      ["http:", "https:"].includes(source.protocol) &&
      source.origin === origin &&
      source.host === host
    );
  } catch {
    return false;
  }
}
export async function readJsonBody(request) {
  if (
    !/^application\/json(?:\s*;|$)/i.test(
      request.headers.get("content-type") ?? "",
    )
  )
    throw Error("type");
  const max = 65536;
  if (Number(request.headers.get("content-length")) > max || !request.body)
    throw Error("size");
  let bytes = 0,
    raw = "";
  const reader = request.body.getReader(),
    decoder = new TextDecoder("utf-8", { fatal: true });
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > max) {
        await reader.cancel();
        throw Error("size");
      }
      raw += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
  const json = JSON.parse(raw + decoder.decode());
  if (!json || typeof json !== "object" || Array.isArray(json))
    throw Error("invalid");
  return JSON.stringify(json);
}
