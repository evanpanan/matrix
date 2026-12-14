// Server only: do not import from Client Components. No account names or data
// travel in the session. An explicit HTTPS origin switches off the local bypass.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isAllowedOrigin } from "./gateway.mjs";

export const SESSION = "__Host-OmniOperator";
export const FLOW = "__Host-OmniFlow";
export const TTL = 8 * 3600;
const hostname = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const secret = /^[a-f0-9]{64}$/;
const digest = (input) => createHash("sha256").update(input).digest("hex");
const mac = (cfg, purpose, input) =>
  createHmac("sha256", Buffer.from(cfg.key, "hex"))
    .update([purpose, cfg.origin, cfg.hash, input].join("\n"))
    .digest("base64url");
function equal(a, b) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
export function operatorConfig(env = process.env) {
  const origin = env.OPERATOR_ORIGIN;
  const hash = env.OPERATOR_SECRET_SHA256;
  const key = env.OPERATOR_SIGNING_KEY;
  if (origin == null && hash == null && key == null) return { mode: "local" };
  try {
    const url = new URL(origin);
    if (
      url.protocol === "https:" && url.origin === origin &&
      url.hostname.length <= 253 && hostname.test(url.hostname) &&
      !url.hostname.split(".").includes("localhost") &&
      url.port !== "0" && secret.test(hash) && secret.test(key) && hash !== key
    ) return { mode: "private", origin, host: url.host, hash, key };
  } catch { /* An incomplete or malformed configuration must never fall back to localhost. */ }
  return { mode: "invalid" };
}

export function secureHost(req, cfg) {
  const headers = req.headers;
  const forwarded = headers.get("x-forwarded-host");
  return cfg.mode === "private" &&
    headers.get("host")?.toLowerCase() === cfg.host &&
    (forwarded === null || forwarded.toLowerCase() === cfg.host) &&
    headers.get("x-forwarded-proto") === "https";
}

// CSRF: require a literal, non-null Origin for all mutations, including login.
// Never infer the only allowed origin from client-supplied forwarding headers.
export function sameSite(req, cfg) {
  if (!secureHost(req, cfg)) return false;
  const site = req.headers.get("sec-fetch-site");
  const origin = req.headers.get("origin");
  if (site !== null && site !== "same-origin" && site !== "none") return false;
  return origin === cfg.origin || (origin === null && req.method === "GET");
}

export function passwordMatches(candidate, cfg) {
  return cfg.mode === "private" && typeof candidate === "string" &&
    /^[a-zA-Z0-9_-]{43}$/.test(candidate) && equal(digest(candidate), cfg.hash);
}

export function loginGate() {
  const attempts = [];
  return function admit(now = Date.now()) {
    while (attempts.length && attempts[0] <= now - 60_000) attempts.shift();
    if (attempts.length >= 12) return false;
    attempts.push(now);
    return true;
  };
}

export function cookie(name, value, maxAge) {
  // Lax is required for provider-initiated top-level OAuth callback GET.
  return name + "=" + value + "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=" + maxAge;
}
function readCookie(req, name) {
  const fields = (req.headers.get("cookie") ?? "").split(";").map(part => part.trim())
    .filter(part => part.startsWith(name + "="));
  return fields.length === 1 ? fields[0].slice(name.length + 1) : "";
}

// Tiny single-host allowlist, not a database or an unbounded revoked-token list.
// Both Proxy and Route Handlers see the same files even in distinct JS realms.
// Only keyed opaque markers exist on disk; no secret, cookie, or user metadata.
function sessionDir(cfg) {
  return join(tmpdir(), "omni-session-" + mac(cfg, "folder", "v1"));
}
function marker(cfg, body) {
  return join(sessionDir(cfg), body.split(".")[0] + "-" + mac(cfg, "marker", body));
}
export function issueSession(cfg, now = Date.now()) {
  if (cfg.mode !== "private") throw Error("private access only");
  const dir = sessionDir(cfg);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || (stat.mode & 0o077) !== 0 ||
      (process.getuid && stat.uid !== process.getuid())) throw Error("unsafe session store");
  const files = readdirSync(dir).filter(n => /^\d{13}-[A-Za-z0-9_-]{43}$/.test(n)).sort();
  for (const [i, filename] of files.entries()) {
    if (i <= files.length - 16 || Number(filename.slice(0, 13)) <= now) {
      try { unlinkSync(join(dir, filename)); }
      catch (e) { if (e.code !== "ENOENT") throw e; }
    }
  }
  const body = (now + TTL * 1000) + "." + randomBytes(32).toString("base64url");
  writeFileSync(marker(cfg, body), "", { flag: "wx", mode: 0o600 });
  return body + "." + mac(cfg, "session", body);
}
export function activeSession(req, cfg, now = Date.now()) {
  if (!secureHost(req, cfg)) return null;
  const value = readCookie(req, SESSION);
  if (!/^\d{13}\.[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/.test(value)) return null;
  const [expires, nonce, signature] = value.split(".");
  const body = expires + "." + nonce;
  if (Number(expires) <= now || Number(expires) > now + TTL * 1000 ||
      !equal(mac(cfg, "session", body), signature) || !existsSync(marker(cfg, body))) return null;
  return body;
}
export function revoke(cfg, session) {
  if (!session) return;
  try { unlinkSync(marker(cfg, session)); }
  catch (e) { if (e.code !== "ENOENT") throw e; }
}
export function apiAccess(req, cfg) {
  if (cfg.mode === "local") return isAllowedOrigin(req) ? 200 : 403;
  if (cfg.mode === "invalid") return 503;
  if (!sameSite(req, cfg)) return 403;
  return activeSession(req, cfg) ? 200 : 401;
}

// Bind the OAuth state returned by the backend to the signed-in browser session.
// The backend additionally verifies and consumes its own state exactly once.
export function flowCookie(req, cfg, raw, now = Date.now()) {
  const session = activeSession(req, cfg, now);
  const url = new URL(raw);
  const state = url.searchParams.get("state") ?? "";
  const callback = url.searchParams.get("redirect_uri") ?? "";
  const platform = callback.split("/").pop();
  if (!session || !/^[A-Za-z0-9_-]{43}$/.test(state) ||
      !["x","youtube","reddit"].includes(platform) ||
      callback !== cfg.origin + "/api/v1/oauth/callback/" + platform) throw Error("invalid flow");
  const expires = now + 600_000;
  const value = mac(cfg, "oauth", [session, platform, expires, state].join(":"));
  return cookie(FLOW, expires + "." + value, 600);
}
export function validFlow(req, cfg, platform, state, now = Date.now()) {
  const session = activeSession(req, cfg, now);
  const value = readCookie(req, FLOW);
  if (!session || !["x","youtube","reddit"].includes(platform) ||
      !/^[A-Za-z0-9_-]{43}$/.test(state) || !/^\d{13}\.[A-Za-z0-9_-]{43}$/.test(value)) return false;
  const [expires, signature] = value.split(".");
  return Number(expires) > now && Number(expires) <= now + 600_000 &&
    equal(signature, mac(cfg, "oauth", [session, platform, expires, state].join(":")));
}
