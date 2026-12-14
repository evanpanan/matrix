// This module is used only by the server route, never by a Client Component.
const uuid = "[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}";
const routes = [
  [/^analytics\/metrics\/import$/, ["POST"]],
  [new RegExp("^accounts/" + uuid + "/oauth/start$", "i"), ["POST"]],
  [new RegExp("^drafts/" + uuid + "/render/queue$", "i"), ["POST"]],
  [new RegExp("^studio-jobs/" + uuid + "$", "i"), ["GET"]],
  [
    new RegExp("^accounts/" + uuid + "/connection$", "i"),
    ["GET", "PUT", "DELETE"],
  ],
  [/^topics$/, ["GET", "POST"]],
  [/^topics\/(import|queue)$/, ["POST"]],
  [/^topics\/sources$/, ["GET", "POST"]],
  [new RegExp("^topics/sources/" + uuid + "$", "i"), ["PATCH", "DELETE"]],
  [new RegExp("^topics/sources/" + uuid + "/refresh$", "i"), ["POST"]],
  [new RegExp("^topics/" + uuid + "/queue$", "i"), ["POST"]],
  [/^drafts$/, ["GET"]],
  [new RegExp("^drafts/" + uuid + "$", "i"), ["GET", "PATCH"]],
  [
    new RegExp("^drafts/" + uuid + "/(generate|approve|render)$", "i"),
    ["POST"],
  ],
  [new RegExp("^drafts/" + uuid + "/assets/" + uuid + "$", "i"), ["GET"]],
  [/^schedule$/, ["GET", "POST"]],
  [new RegExp("^schedule/" + uuid + "/handoff(?:/package)?$"), ["GET"]],
  [new RegExp("^schedule/" + uuid + "/attempts$", "i"), ["GET"]],
  [/^schedule\/run$/, ["POST"]],
  [new RegExp("^schedule/" + uuid + "/(cancel|complete)$", "i"), ["POST"]],
  [/^analytics$/, ["GET"]],
  [/^analytics\/metrics$/, ["POST"]],
  [/^analytics\/reviews$/, ["GET", "POST"]],
  [new RegExp("^analytics/reviews/" + uuid + "/apply$", "i"), ["POST"]],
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
  // The default workspace is loopback-only, not an Internet-accessible multiuser service.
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

export function safeQuery(path, params) {
  const result = new URLSearchParams();
  const fields =
    path === "analytics/reviews"
      ? ["account_id", "limit"]
      : path === "analytics"
        ? ["account_id", "days"]
        : path === "topics"
          ? ["q", "account_id", "platform", "min_score", "sort", "limit"]
          : [];
  for (const [key, value] of params) {
    if (!fields.includes(key) || result.has(key) || value.length > 256)
      throw Error("invalid query");
    result.append(key, value);
  }
  return result.size ? "?" + result.toString() : "";
}
export function assetHeaders(input) {
  const type = (input.get("content-type") || "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  const length = Number(input.get("content-length"));
  const ext = {
    "image/png": "png",
    "video/mp4": "mp4",
    "application/x-subrip": "srt",
  }[type];
  if (
    typeof ext !== "string" ||
    !Number.isSafeInteger(length) ||
    length <= 0 ||
    length > 64 * 1024 * 1024
  )
    throw Error("invalid media");
  const headers = new Headers({
    "Content-Type": type,
    "Content-Length": String(length),
    "Cache-Control": "no-store, private",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Content-Disposition":
      (type.startsWith("image/") || type === "video/mp4"
        ? "inline"
        : "attachment") +
      '; filename="matrix.' +
      ext +
      '"',
  });
  const range = input.get("content-range");
  if (range && /^bytes [0-9]+-[0-9]+\/[0-9]+$/.test(range))
    headers.set("Content-Range", range);
  if (input.get("accept-ranges") === "bytes")
    headers.set("Accept-Ranges", "bytes");
  return headers;
}

export function handoffHeaders(input, id) {
  const length = Number(input.get("content-length"));
  const filename = input.get("content-disposition") || "";
  const valid =
    /^attachment; filename="matrix-([0-9a-f]{8})-v[1-9][0-9]{0,9}\.zip"$/.exec(
      filename,
    );
  if (
    input.get("content-type") !== "application/zip" ||
    !valid ||
    valid[1] !== id.slice(0, 8) ||
    !Number.isSafeInteger(length) ||
    length < 22 ||
    length > 96 * 1024 * 1024 ||
    input.has("content-range") ||
    input.has("content-encoding")
  )
    throw Error("invalid archive");
  return new Headers({
    "Content-Type": "application/zip",
    "Content-Length": String(length),
    // Next may switch streamed routes to chunked transfer and drop Content-Length.
    "X-Matrix-Archive-Length": String(length),
    "Content-Disposition": filename,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
  });
}
