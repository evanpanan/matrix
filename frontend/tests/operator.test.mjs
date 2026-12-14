import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import {
  SESSION, TTL, activeSession, apiAccess, cookie, flowCookie, issueSession, loginGate,
  operatorConfig, passwordMatches, revoke, sameSite, secureHost, validFlow,
} from "../lib/operator.mjs";

const origin = "https://matrix.example.test:4443";
const password = randomBytes(32).toString("base64url");
const env = {
  OPERATOR_ORIGIN: origin,
  OPERATOR_SECRET_SHA256: createHash("sha256").update(password).digest("hex"),
  OPERATOR_SIGNING_KEY: randomBytes(32).toString("hex"),
};
const cfg = operatorConfig(env);
const request = (extra = {}, method = "GET") => new Request(origin + "/api/v1/accounts", {
  headers: { host: cfg.host, "x-forwarded-proto": "https", ...extra }, method,
});

test("Only an exact HTTPS DNS origin and independent secrets enable remote mode", () => {
  assert.equal(cfg.mode, "private");
  assert.equal(operatorConfig({}).mode, "local");
  assert.equal(operatorConfig({ OPERATOR_ORIGIN: "" }).mode, "invalid");
  assert.equal(operatorConfig({ ...env, OPERATOR_SIGNING_KEY: env.OPERATOR_SECRET_SHA256 }).mode, "invalid");
  for (const bad of [
    "https://localhost", "https://localhost.example.test", "https://127.0.0.1",
    "https://[::1]", "https://MATRIX.example.test", "https://example.test:0",
    "https://example.test:443", "https://example.test:99999", "http://example.test",
    origin + "/", origin + "/abc", origin + "?abc", origin + "#abc", "https://u@example.test",
  ]) {
    assert.equal(operatorConfig({ ...env, OPERATOR_ORIGIN: bad }).mode, "invalid", bad);
  }
  assert(passwordMatches(password, cfg));
  assert(!passwordMatches(password + "-", cfg));
  assert(!passwordMatches({ password }, cfg));
});
test("Remote mode never falls back to loopback; CSRF, forwarded host and TLS gates fail closed", () => {
  assert(secureHost(request(), cfg));
  assert(sameSite(request({ origin }, "POST"), cfg));
  for (const headers of [
    { host: "localhost:3000" }, { host: "evil.example.test" },
    { "x-forwarded-host": "evil.example.test" }, { "x-forwarded-proto": "http" },
    { "x-forwarded-proto": "https,http" }, { "sec-fetch-site": "same-site" },
    { origin: "null" }, { origin: "https://other.example.test:4443" },
  ]) assert.equal(apiAccess(request(headers), cfg), 403);
  assert.equal(apiAccess(request({}, "DELETE"), cfg), 403);
  assert.equal(apiAccess(request({}, "POST"), cfg), 403);
  assert.equal(apiAccess(request(), cfg), 401);
  assert.equal(apiAccess(request(), operatorConfig({})), 403);
  assert.equal(apiAccess(request({ host: "localhost:3000" }), operatorConfig({})), 200);
  assert.equal(apiAccess(request({ host: "localhost:3000" }), operatorConfig({ OPERATOR_ORIGIN: "" })), 503);
});
test("Session tampering, expiry and server-side logout block replay", () => {
  const now = Date.now();
  const value = issueSession(cfg, now);
  const header = SESSION + "=" + value;
  const req = request({ cookie: header });
  const body = activeSession(req, cfg, now);
  assert(body);
  assert.equal(apiAccess(req, cfg), 200);
  assert.equal(apiAccess(request({ origin, cookie: header }, "POST"), cfg), 200);
  assert.equal(activeSession(req, cfg, now + TTL * 1000), null);
  assert.equal(activeSession(request({ cookie: header + "; " + header }), cfg), null);
  assert.equal(activeSession(request({ cookie: header.slice(0, -1) + (header.endsWith("A") ? "B" : "A") }), cfg), null);
  assert.equal(activeSession(req, { ...cfg, key: "f".repeat(64) }), null);
  assert.match(cookie(SESSION, value, TTL), /; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=28800$/);
  revoke(cfg, body);
  assert.equal(activeSession(req, cfg), null);
});
test("A callback must carry its own short-lived state binding and the original session", () => {
  const now = Date.now(), state = randomBytes(32).toString("base64url");
  const raw = "https://x.com/i/oauth2/authorize?" + new URLSearchParams({
    state, redirect_uri: origin + "/api/v1/oauth/callback/x",
  });
  const first = SESSION + "=" + issueSession(cfg, now);
  const second = SESSION + "=" + issueSession(cfg, now);
  const flow = flowCookie(request({ cookie: first }), cfg, raw, now).split(";")[0];
  const callback = (session) => request({ cookie: session + "; " + flow, "sec-fetch-site": "cross-site" });
  assert(validFlow(callback(first), cfg, "x", state, now));
  assert(!validFlow(callback(first), cfg, "reddit", state, now));
  assert(!validFlow(callback(second), cfg, "x", state, now));
  assert(!validFlow(callback(first), cfg, "x", "a".repeat(43), now));
  assert(!validFlow(callback(first), cfg, "x", state, now + 600_001));
  assert.throws(() => flowCookie(request({ cookie: first }), cfg, raw.replace("matrix.", "fake."), now));
  for (const session of [first, second]) revoke(cfg, activeSession(callback(session), cfg));
});
test("Process-level login throttling has a fixed memory and time bound", () => {
  const admit = loginGate();
  for (let i=0; i<12; i++) assert(admit(1));
  assert(!admit(2));
  assert(!admit(60_000));
  assert(admit(60_001));
});
