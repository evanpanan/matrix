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
