// Optional isolated-browser check. No system browser profile, external URL,
// platform credentials or third-party clipboard content is used.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { chromium } from "playwright-core";
import portable from "@sparticuz/chromium";

const title = '文章预览</h1><meta http-equiv="refresh" content="0;url=https://invalid.example">';
const body =
  '第一段 🎵\r\n\r\n第二段 & <img src="https://invalid.example/i" onerror="alert(1)">\n' +
  '<a href="https://invalid.example/">x</a>\n<script>alert(1)</script>\n' +
  "超长连续文字".repeat(300);
const preview = execFileSync("python3", [
  "-c",
  "import json, sys; from app.wechat_article import article_html; sys.stdout.buffer.write(article_html(*json.load(sys.stdin)).encode())",
], { cwd: new URL("../../backend/", import.meta.url), input: JSON.stringify([title, body]) });
const script = readFileSync(new URL("../lib/wechat-article.mjs", import.meta.url));
const server = createServer((req, res) => {
  if (req.url === "/preview") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return res.end(preview);
  }
  if (req.url === "/formatter.mjs") {
    res.writeHead(200, { "Content-Type": "text/javascript" });
    return res.end(script);
  }
  if (req.url === "/") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return res.end('<button>复制排版正文</button>');
  }
  res.writeHead(404);
  res.end();
});
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || (await portable.executablePath()),
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});
try {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  const page = await ctx.newPage(), unexpected = [];
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      unexpected.push(url.href);
      return route.abort();
    }
    return route.continue();
  });
  await page.goto(origin + "/preview");
  assert.equal(await page.locator("h1").textContent(), title);
  assert.equal(await page.locator("p").innerText(), body.replaceAll("\r\n", "\n"));
  assert.equal(await page.locator("script, video, a, img, iframe, svg, link").count(), 0);
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.goto(origin + "/");
  await page.evaluate(async (text) => {
    const { copyArticle } = await import("/formatter.mjs");
    document.querySelector("button").onclick = async () => {
      const ready = new Promise((resolve) => setTimeout(() => resolve(text), 100));
      await copyArticle(ready);
      document.title = "copied";
    };
  }, body);
  await page.getByRole("button").click();
  await page.waitForFunction(() => document.title === "copied", undefined, { timeout: 5000 });
  const result = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    const rich = await (await item.getType("text/html")).text();
    const plain = await (await item.getType("text/plain")).text();
    const doc = new DOMParser().parseFromString(rich, "text/html");
    return {
      plain,
      count: doc.querySelectorAll("a,script,video,iframe,svg,img,link").length,
      breaks: doc.querySelectorAll("br").length,
    };
  });
  assert.equal(result.count, 0);
  assert.equal(result.breaks, 5);
  assert.equal(result.plain.replaceAll("\r\n", "\n"), body.replaceAll("\r\n", "\n"));
  assert.deepEqual(unexpected, []);
  console.log("PASS 390px article preview, plain + HTML clipboard, no remote requests.");
} finally {
  await browser.close();
  server.close();
}
