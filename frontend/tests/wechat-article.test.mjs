import assert from "node:assert/strict";
import test from "node:test";
import { articleFragment, copyArticle } from "../lib/wechat-article.mjs";

function clipboard(t, write) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const item = Object.getOwnPropertyDescriptor(globalThis, "ClipboardItem");
  Object.defineProperty(globalThis, "navigator", {
    configurable: true, value: { clipboard: { write } },
  });
  Object.defineProperty(globalThis, "ClipboardItem", {
    configurable: true, value: class { constructor(data) { this.data = data; } },
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "navigator", original);
    else delete globalThis.navigator;
    if (item) Object.defineProperty(globalThis, "ClipboardItem", item);
    else delete globalThis.ClipboardItem;
  });
}

test("article export: all input is inert; no dynamic styles, links or images", () => {
  const body = '<svg onload="bad">\r\n<a href="https://invalid.example">x</a>\n &lt; ✓ 🎵';
  const fragment = articleFragment(body);
  assert.deepEqual(fragment.match(/<[^>]*>/g).map((tag) => tag.split(" ")[0]),
    ["<p", "<br>", "<br>", "</p>"]);
  assert(fragment.includes("&lt;svg onload=&quot;bad&quot;&gt;"));
  assert(fragment.includes("&amp;lt; ✓ 🎵"));
  assert.throws(() => articleFragment(null));
});

test("article copy: start in the gesture, wait for exact approved text in both formats", async (t) => {
  const { promise, resolve } = Promise.withResolvers();
  const body = "  保留换行\r\n\r\n'测试'   & <tag>🎵\n";
  let invoked = false, done = false;
  clipboard(t, async ([item]) => {
    invoked = true;
    const html = await item.data["text/html"], text = await item.data["text/plain"];
    assert.equal(text.type, "text/plain");
    assert.equal(html.type, "text/html");
    assert.equal(await text.text(), body);
    assert.equal(await html.text(), articleFragment(body));
    done = true;
  });
  const write = copyArticle(promise);
  assert.equal(invoked, true);
  assert.equal(done, false);
  resolve(body);
  await write;
  assert.equal(done, true);
});

test("article copy: cancelled approval, unsupported clipboard and permission denial reject", async (t) => {
  clipboard(t, async () => { throw Error("permission denied"); });
  await assert.rejects(copyArticle(Promise.reject(Error("approval changed"))), /approval changed/);
  await assert.rejects(copyArticle("approved"), /permission denied/);
  await assert.rejects(copyArticle("   "), /正文不可用/);
  globalThis.navigator.clipboard.write = undefined;
  await assert.rejects(copyArticle(Promise.resolve("approved")), /下载交接包/);
});
