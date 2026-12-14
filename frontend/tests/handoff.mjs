// Local integration only: never issue real publications or use a configured LLM.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import portable from "@sparticuz/chromium";
import { mkdir, readFile } from "node:fs/promises";

const base = process.env.OMNI_E2E_URL;
if (
  !/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(base ?? "") ||
  process.env.OMNI_E2E_DISPOSABLE !== "1"
)
  throw Error(
    "Requires an isolated loopback instance and OMNI_E2E_DISPOSABLE=1.",
  );

async function request(path, data, method = data ? "POST" : "GET") {
  const r = await fetch(base + "/api/v1/" + path, {
    method,
    headers: { Origin: base, "Content-Type": "application/json" },
    body: data ? JSON.stringify(data) : undefined,
  });
  assert.ok(
    r.ok,
    path + ": " + r.status + (r.ok ? "" : " " + (await r.text())),
  );
  return r.json();
}
assert.equal((await request("llm-configs")).length, 0);
const id = crypto.randomUUID().slice(0, 8);
const work = "test-results/handoff";
await mkdir(work, { recursive: true });
const title = "少一点重复，多一点创作",
  body = "从审核稿直接到发布页。\n#创作 #效率 #创作";
async function seed(platform, media_type) {
  const account = await request("accounts", {
    platform,
    display_name: "矩阵编辑部 " + id,
    handle: "demo_" + id,
    keywords: ["创作", "媒体", "流程"],
    audience: "创作者",
    persona_prompt: "清晰、有条理",
    benchmark_accounts: [],
  });
  const topic = await request("topics", {
    title: "创作交接 " + platform,
    source_url: "https://example.invalid/" + id + "/" + platform,
    source_platform: "web",
  });
  const q = await request(
    "topics/" + (topic.topics?.[0] ?? topic).id + "/queue",
    {
      account_ids: [account.id],
      media_type,
    },
  );
  const path = "drafts/" + q.drafts[0].id;
  let d = await request(path + "/generate", {
    expected_revision: 0,
    mode: "template",
  });
  d = await request(
    path,
    { expected_revision: d.current_revision, title, body },
    "PATCH",
  );
  if (media_type === "image_set")
    d = await request(path + "/render", {
      expected_revision: d.current_revision,
      kind: media_type,
    });
  d = await request(path + "/approve", {
    expected_revision: d.current_revision,
  });
  return request("schedule", {
    draft_id: d.id,
    revision: d.current_revision,
    idempotency_key: crypto.randomUUID(),
    method: "manual_handoff",
  });
}
const xhs = await seed("xiaohongshu", "image_set");
const wechat = await seed("wechat_mp", "text");
const browser = await chromium.launch({
  executablePath:
    process.env.CHROMIUM_PATH || (await portable.executablePath()),
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
  headless: true,
});
const context = await browser.newContext({
  locale: "zh-CN",
  permissions: ["clipboard-read", "clipboard-write"],
  timezoneId: "Asia/Singapore",
});
const page = await context.newPage();
const errors = [];
const writes = [];
page.setDefaultTimeout(10000);
page.on("pageerror", (e) => errors.push(e.message));
await context.route("**/*", (route) => {
  const req = route.request();
  if (req.method() !== "GET" && req.url().startsWith(base + "/api/"))
    writes.push(req.url());
  return req.url().startsWith(base + "/") ? route.continue() : route.abort();
});
const drawer = page.getByRole("dialog");
const button = (name) => drawer.getByRole("button", { name, exact: true });
const gotoTask = async (task) => {
  await page.goto(base + "/schedule?task=" + task.id);
  await drawer.waitFor();
  await button("下载交接包 ZIP").waitFor();
};
const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
try {
  await gotoTask(xhs);
  for (const width of [1440, 390, 320]) {
    await page.setViewportSize({ width, height: 860 });
    await page.waitForTimeout(300);
    assert(
      await drawer.evaluate((el) =>
        [el, ...el.querySelectorAll("section,form")].every(
          (n) => n.scrollWidth <= n.clientWidth + 1,
        ),
      ),
      "drawer overflow at " + width,
    );
    await page.screenshot({ path: work + "/drawer-" + width + ".png" });
  }
  assert.equal(writes.length, 0, "deep link must not mutate anything");
  assert.equal(
    await drawer.getByRole("link", { name: /打开小红书/ }).getAttribute("href"),
    "https://creator.xiaohongshu.com/",
  );
  for (const [part, expected] of [
    ["标题", title],
    ["正文", body],
    ["标签", "#创作 #效率"],
    ["全文", title + "\n\n" + body],
  ]) {
    await button("复制" + part).click();
    await drawer.getByText(part + "已复制。", { exact: true }).waitFor();
    assert.equal(await clipboard(), expected);
  }
  const download = page.waitForEvent("download");
  await button("下载交接包 ZIP").click();
  const file = await download;
  assert.equal(
    file.suggestedFilename(),
    "matrix-" + xhs.id.slice(0, 8) + "-v" + xhs.revision + ".zip",
  );
  await file.saveAs(work + "/xhs.zip");
  const raw = await readFile(work + "/xhs.zip");
  assert.equal(raw.subarray(0, 2).toString(), "PK");
  assert(
    raw.includes(Buffer.from("image-01.png")) &&
      raw.includes(Buffer.from(body)),
  );
  assert.equal(writes.length, 0, "copy/download must not publish");
  await drawer.getByText(/预览并单独下载素材/).click();
  await page.waitForFunction(
    () => document.querySelector('[role="dialog"] img')?.naturalWidth > 0,
  );
  await drawer
    .locator('input[name="url"]')
    .fill("https://www.xiaohongshu.com/explore/" + id);
  await drawer.getByRole("checkbox", { name: /已在对应平台/ }).check();
  const dt = new Date(Date.now() - 90 * 60000);
  dt.setUTCSeconds(0, 0);
  await drawer
    .locator('input[name="published_at"]')
    .fill(new Date(dt.getTime() + 8 * 3600000).toISOString().slice(0, 16));
  assert(
    await button("确认已发布").isDisabled(),
    "must re-confirm after changing time",
  );
  await drawer.getByRole("checkbox", { name: /已在对应平台/ }).check();
  await button("确认已发布").click();
  await drawer.waitFor({ state: "hidden" });
  const completed = (await request("schedule")).find((t) => t.id === xhs.id);
  assert.equal(completed.status, "succeeded");
  assert.equal(Date.parse(completed.published_at), dt.getTime());
  assert.deepEqual(writes, [base + "/api/v1/schedule/" + xhs.id + "/complete"]);
  await page.goto(base + "/schedule?task=" + xhs.id);
  await drawer.getByText("人工核对并登记了作品链接").waitFor();
  assert.equal(await button("下载交接包 ZIP").count(), 0);
  await gotoTask(wechat);
  await button("复制公众号排版正文").click();
  await drawer.getByText("排版正文已复制。").waitFor();
  assert.equal(await clipboard(), body);
  const html = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    return (await item.getType("text/html")).text();
  });
  assert(html.includes("从审核稿直接到发布页。") && !html.includes(title));
  await request("schedule/" + wechat.id + "/cancel", {});
  await button("复制标题").click();
  await drawer.getByRole("alert").first().waitFor();
  assert.equal(
    await clipboard(),
    body,
    "stale copy must not overwrite clipboard",
  );
  await page.goto(base + "/schedule?task=" + crypto.randomUUID());
  await page.getByText(/没有找到该发布任务/).waitFor();
  assert.equal(await drawer.count(), 0);
  assert.deepEqual(errors, []);
  console.log(
    "PASS: task deep links, no side effects, copy ZIP and images, 320/390/1440, actual time, rich WeChat, stale cancellation",
  );
} catch (error) {
  console.error(
    page.url(),
    await page.getByRole("alert").allTextContents(),
    errors,
  );
  await page.screenshot({ path: work + "/failure.png" });
  throw error;
} finally {
  await browser.close();
}
