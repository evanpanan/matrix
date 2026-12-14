import test from "node:test";
import assert from "node:assert/strict";
import { canForward, handoffHeaders, safeQuery } from "../lib/gateway.mjs";
const id = "0a4e6d20-dad4-4fb9-80f2-2631cb24ff64";
const url = "schedule/" + id + "/handoff";
test("handoff: exact UUID-bound GET routes only", () => {
  for (const path of [url, url + "/package"]) {
    assert.ok(canForward("GET", path.split("/")));
    for (const verb of ["POST", "PATCH", "DELETE", "PUT"])
      assert.equal(canForward(verb, path.split("/")), false);
    assert.throws(() => safeQuery(path, new URLSearchParams("revision=8")));
    assert.throws(() => safeQuery(path, new URLSearchParams("file=foo")));
  }
  for (const path of [
    url.replace(id, "wrong"),
    url + "/extra",
    url + "/package/files",
  ])
    assert.equal(canForward("GET", path.split("/")), false);
});
test("handoff: reject partial, unbounded, wrong-task or unsafe ZIP responses", () => {
  const headers = (overrides = {}) =>
    new Headers({
      "content-type": "application/zip",
      "content-length": "127",
      "content-disposition": 'attachment; filename="matrix-0a4e6d20-v10.zip"',
      "set-cookie": "not-forwarded",
      "x-internal": "private",
      ...overrides,
    });
  const h = handoffHeaders(headers(), id);
  assert.equal(h.get("content-type"), "application/zip");
  assert.equal(h.get("x-matrix-archive-length"), "127");
  assert.match(h.get("cache-control"), /no-store/);
  assert.ok(!h.has("x-internal") && !h.has("set-cookie"));
  assert.throws(() =>
    handoffHeaders(headers(), "12345678-bbbb-cccc-dddd-eeeeeeeeeeee"),
  );
  for (const invalid of [
    { "content-type": "text/html" },
    { "content-length": "0" },
    { "content-length": "foo" },
    { "content-length": String(96 * 1024 * 1024 + 1) },
    { "content-disposition": 'attachment; filename="../../file.zip"' },
    { "content-range": "bytes 0-100/128" },
    { "content-encoding": "gzip" },
  ])
    assert.throws(() => handoffHeaders(headers(invalid), id));
});
