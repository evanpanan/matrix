// This test writes only to a disposable local workspace. Real providers and automatic generation must be disabled.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright-core";
import portable from "@sparticuz/chromium";
const base = process.env.OMNI_E2E_URL;
if (
  process.env.OMNI_E2E_DISPOSABLE !== "1" ||
  !/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(base ?? "")
)
  throw Error(
    "Provide an isolated loopback deployment, OMNI_E2E_URL and OMNI_E2E_DISPOSABLE=1.",
  );
const request = async (path, data) => {
  const r = await fetch(base + "/api/v1/" + path, {
    method: data ? "POST" : "GET",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify(data),
  });
  assert.ok(r.ok, path + ": " + r.status);
  return await r.json();
};
assert.equal(
  (await request("llm-configs")).length,
  0,
  "Do not test against a configured workspace",
);
const suffix = crypto.randomUUID().slice(0, 8);
const name = "测试账号" + suffix,
  title = "AI 内容工作流 " + suffix;
await request("accounts", {
  platform: "x",
  display_name: name,
  handle: "test_" + suffix,
  keywords: ["AI", "内容", "工作流"],
  audience: "本地测试",
  persona_prompt: "清楚简洁，注明来源",
  benchmark_accounts: [],
});
const browser = await chromium.launch({
  executablePath:
    process.env.CHROMIUM_PATH || (await portable.executablePath()),
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
  headless: true,
});
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const button = (name) => page.getByRole("button", { name, exact: true });
const dialog = page.getByRole("dialog"),
  finished = () => dialog.waitFor({ state: "hidden" });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("response", (r) => {
  if (r.status() >= 400 && r.url().includes("/api/v1/"))
    errors.push(r.status() + " " + new URL(r.url()).pathname);
});
await page.route("**/*", (route) =>
  route
    .request()
    .url()
    .startsWith(base + "/")
    ? route.continue()
    : route.abort(),
);
page.setDefaultTimeout(20000);
await mkdir("test-results", { recursive: true });
const screenshot = async (id) => {
  await page.screenshot({
    path: "test-results/" + id + ".png",
    fullPage: true,
  });
  assert(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
    "horizontal overflow on " + id,
  );
};
try {
  await page.goto(base + "/accounts");
  await button("管理授权 " + name).click();
  await button("前往 X 授权").waitFor();
  assert.equal(await page.getByRole("checkbox", { name: /允许任务按需续期授权/ }).isChecked(), false);
  await page.keyboard.press("Escape");
  await finished();
  await page.goto(base + "/radar");
  await button("录入选题").click();
  await dialog.locator('[name="title"]').fill(title);
  await dialog
    .locator('[name="source_url"]')
    .fill("https://example.com/" + suffix);
  await dialog.locator('[name="likes"]').fill("23");
  await dialog.locator('[name="views"]').fill("1000");
  await button("导入选题").click();
  await finished();
  await page.getByLabel("选择 " + title, { exact: true }).check();
  await screenshot("radar");
  await button("加入创作队列").click();
  await dialog
    .locator("label")
    .filter({ hasText: name })
    .getByRole("checkbox")
    .check();
  const response = page.waitForResponse((r) =>
    r.url().endsWith("/api/v1/topics/queue"),
  );
  await button("确认加入队列").click();
  await finished();
  const draft = (await (await response).json()).drafts[0];
  await page.goto(base + "/studio?draft=" + draft.id);
  await button("生成或改写").click();
  await button("生成本地初稿").click();
  await finished();
  await page.getByText("v1", { exact: true }).first().waitFor();
  await page.getByLabel("标题", { exact: true }).fill(title + " · 已校订");
  await button("保存修改").click();
  await page.getByText("v2", { exact: true }).first().waitFor();
  await button("制作素材").click();
  await button("开始制作").click();
  await dialog.waitFor({ state: "hidden", timeout: 90000 });
  await page.waitForFunction(
    () => document.querySelector('img[alt^="组图预览"]')?.naturalWidth > 0,
  );
  await screenshot("studio");
  await page.goto(base + "/");
  const inbox = page.getByRole("region", { name: "待我处理" });
  const reviewLink = inbox.getByRole("link", { name: new RegExp(title + " · 已校订") });
  await reviewLink.waitFor();
  await screenshot("decision-inbox");
  await reviewLink.click();
  await page.waitForURL(base + "/studio?draft=" + draft.id);
  await button("审核此版本").click();
  await button("确认审核 v3").click();
  await finished();
  await page.getByRole("link", { name: "安排发布" }).click();
  await button("创建人工交接任务").click();
  await finished();
  const row = page
    .getByRole("button")
    .filter({ hasText: title + " · 已校订" })
    .first();
  await row.waitFor();
  await screenshot("schedule");
  const task = (await request("schedule")).find((t) => t.draft_id === draft.id);
  assert.equal(task.method, "manual_handoff");
  await page.goto(base + "/schedule?task=" + task.id);
  await dialog.waitFor();
  await button("取消任务").click();
  await button("确认取消任务").click();
  await finished();
  assert.equal(
    (await request("schedule")).find((t) => t.id === task.id).status,
    "cancelled",
  );
  if (process.env.OMNI_E2E_SKIP_ANALYTICS !== "1") {
    await page.goto(base + "/analytics");
    await button("生成复盘").click();
    await button("生成本地总结").click();
    await finished();
    await page.getByText("本地数据总结", { exact: true }).first().waitFor();
    await screenshot("analytics");
  }
  await page.setViewportSize({ width: 390, height: 844 });
  for (const path of [
    "",
    "radar",
    "studio",
    "schedule",
    ...(process.env.OMNI_E2E_SKIP_ANALYTICS === "1" ? [] : ["analytics"]),
  ]) {
    await page.goto(base + "/" + path);
    await page.locator("main h1").waitFor();
    await page.waitForLoadState("networkidle");
    await screenshot((path || "overview") + "-mobile");
  }
  assert.deepEqual(errors, []);
  console.log(
    "Workflow passed: connection panel, topic import, queue, local copy, edit, PNG, exact revision approval, manual task, cancel, responsive layouts" +
      (process.env.OMNI_E2E_SKIP_ANALYTICS === "1" ? "" : ", local review"),
  );
} catch (error) {
  console.error(
    "Workflow failed at " + page.url(),
    errors,
    await page.getByRole("alert").allTextContents(),
  );
  throw error;
} finally {
  await browser.close();
}
