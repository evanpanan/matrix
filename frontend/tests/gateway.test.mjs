import test from "node:test";
import assert from "node:assert/strict";
import { canForward, isAllowedOrigin, readJsonBody } from "../lib/gateway.mjs";
test("proxy: exact route/method pairs", () => {
  for (const [method, path] of [
    ["GET", "overview"],
    ["GET", "accounts"],
    ["PATCH", "accounts/11111111-1111-4111-8111-111111111111"],
    ["PUT", "llm-configs/copy"],
    ["POST", "llm-configs/review/test"],
    ["DELETE", "llm-configs/vision"],
  ]) {
    assert(canForward(method, path.split("/")));
  }
  for (const [method, path] of [
    ["DELETE", "accounts"],
    ["PUT", "accounts/1"],
    ["GET", "overview/../healthz"],
    ["POST", "llm-configs/vision"],
    ["POST", "llm-configs/vision/test/"],
    ["PUT", "llm-configs/tts"],
  ]) {
    assert(!canForward(method, path.split("/")));
  }
});
test("proxy: reject cross-site writes, unknown hosts and missing origins", () => {
  function req(headers, method = "POST") {
    return new Request("http://localhost:3000/", {
      headers: { host: "localhost:3000", ...headers },
      method,
    });
  }
  assert(isAllowedOrigin(req({}, "GET")));
  assert(
    isAllowedOrigin(
      req({ origin: "http://localhost:3000", "sec-fetch-site": "same-origin" }),
    ),
  );
  assert(!isAllowedOrigin(req({})));
  assert(!isAllowedOrigin(req({ origin: "http://localhost:3001" })));
  assert(
    !isAllowedOrigin(
      req({ origin: "http://localhost:3000", "sec-fetch-site": "cross-site" }),
    ),
  );
  assert(
    !isAllowedOrigin(
      req({ host: "example.test", origin: "https://example.test" }),
    ),
  );
});
test("proxy: reject oversized, non-JSON and non-object bodies", async () => {
  function req(body, type = "application/json") {
    return new Request("http://localhost/", {
      method: "POST",
      headers: { "content-type": type },
      body,
    });
  }
  assert.equal(await readJsonBody(req('{"ok":true}')), '{"ok":true}');
  await assert.rejects(readJsonBody(req("{}", "text/plain")));
  await assert.rejects(readJsonBody(req("[]")));
  await assert.rejects(
    readJsonBody(req(JSON.stringify({ x: "大".repeat(40000) }))),
  );
});

import { assetHeaders, safeQuery } from "../lib/gateway.mjs";
import { authorizationLink } from "../lib/authorization.mjs";
test("workflow paths are method- and resource-specific", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  for (const [method, path] of [
    ["POST", "topics/queue"],
    ["POST", "topics/sources/" + id + "/refresh"],
    ["PUT", "accounts/" + id + "/connection"],
    ["POST", "accounts/" + id + "/oauth/start"],
    ["GET", "drafts/" + id + "/assets/" + id],
    ["POST", "drafts/" + id + "/render/queue"],
    ["GET", "studio-jobs/" + id],
    ["POST", "schedule/" + id + "/cancel"],
    ["GET", "schedule/" + id + "/attempts"],
    ["POST", "analytics/metrics/import"],
    ["POST", "analytics/reviews/" + id + "/apply"],
  ]) {
    assert(canForward(method, path.split("/")), path);
    assert(!canForward("PATCH", path.split("/")), path);
  }
  for (const path of [
    "oauth/callback/x",
    "accounts/1/connection",
    "topics/" + id + "/refresh",
    "topics/sources/../refresh",
    "drafts/" + id + "/assets/not-a-uuid",
    "drafts/" + id + "/assets/" + id + "%2fmore",
    "studio-jobs/x",
    "analytics/reviews/apply",
    "schedule/run",
  ]) {
    assert(!canForward("GET", path.split("/")), path);
  }
});
test("proxy query keys and duplicates rejected; values escaped", () => {
  const q = (path, value) => safeQuery(path, new URLSearchParams(value));
  assert.equal(
    q("topics", "q=x%26limit%3D500&sort=score"),
    "?q=x%26limit%3D500&sort=score",
  );
  assert.equal(q("analytics", "days=30"), "?days=30");
  for (const [path, data] of [
    ["accounts", "q=private"],
    ["topics", "q=one&q=two"],
    ["analytics", "redirect=https://example.com"],
    ["analytics/reviews", "days=2"],
    ["topics", "q=" + "a".repeat(257)],
  ])
    assert.throws(() => q(path, data));
});
test("only bounded PNG, MP4 and subtitle media responses", () => {
  const headers = (type, size) =>
    assetHeaders(
      new Headers({
        "content-type": type,
        "content-length": String(size),
        "set-cookie": "no",
        "x-api-key": "no",
        "content-range": "bytes 0-23/100",
      }),
    );
  const h = headers("video/mp4", 24);
  assert.equal(h.get("content-range"), "bytes 0-23/100");
  assert(!h.has("set-cookie"));
  assert(!h.has("x-api-key"));
  assert.match(
    headers("application/x-subrip; charset=utf-8", 100).get(
      "content-disposition",
    ),
    /^attachment/,
  );
  assert.match(
    headers("image/png", 64 * 1024 * 1024).get("content-disposition"),
    /^inline/,
  );
  for (const [type, len] of [
    ["image/svg+xml", 100],
    ["constructor", 123],
    ["text/html", 1],
    ["image/png", 0],
    ["video/mp4", NaN],
    ["video/mp4", 64 * 1024 * 1024 + 1],
  ])
    assert.throws(() => headers(type, len));
});
test("OAuth starts only on an expected provider path, without credentials or fragments", () => {
  const x = "https://x.com/i/oauth2/authorize?state=test";
  assert.equal(authorizationLink("x", x), x);
  assert.throws(() => authorizationLink("reddit", x));
  for (const raw of [
    "http://x.com/i/oauth2/authorize?state=test",
    "https://x.com.example.com/i/oauth2/authorize?state=test",
    "https://u@x.com/i/oauth2/authorize?state=test",
    x + "#fragment",
    x.split("?")[0],
    "https://x.com/login?state=test",
  ])
    assert.throws(() => authorizationLink("x", raw));
});
