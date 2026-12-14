// Uses a private fixture by default. A real integration test requires an isolated disposable database.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { setTimeout as pause } from "node:timers/promises";
import { chromium } from "playwright-core";
import portable from "@sparticuz/chromium";
const external = process.env.OMNI_E2E_URL;
if (
  external &&
  (process.env.OMNI_E2E_DISPOSABLE !== "1" ||
    !/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(external))
)
  throw Error("Only an empty disposable local E2E instance is allowed.");
const canary = "fictional-test-only-no-credential";
const url = external || "http://127.0.0.1:13462";
let fixture, server, browser;
const listen = (server, port) =>
  new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
const id = "11111111-1111-4111-8111-111111111111";
const accountTime = new Date().toISOString();
let accounts = [],
  configs = [],
  tests = 0;
function stub() {
  return createServer(async (req, res) => {
    const path = req.url.replace("/api/v1/", "");
    const send = (data, code = 200) => {
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(data === undefined ? undefined : JSON.stringify(data));
    };
    if (req.headers.authorization !== "Bearer fixture-session-secret")
      return send({}, 403);
    let body = "";
    for await (const chunk of req) body += chunk;
    const input = body ? JSON.parse(body) : {};
    if (path === "overview")
      return send({
        accounts_total: accounts.length,
        llm_configs_total: configs.length,
        drafts_total: 0,
        queued_tasks_total: 0,
        platform_counts: accounts.map((a) => ({
          platform: a.platform,
          count: 1,
        })),
        recent_drafts: [],
        upcoming_tasks: [],
        decisions: { review: 0, reconcile: 0, handoff: 0, items: [] },
      });
    if (path === "accounts" && req.method === "GET") return send(accounts);
    if (path === "accounts" && req.method === "POST") {
      accounts = [
        {
          ...input,
          id,
          auth_status: "unconnected",
          created_at: accountTime,
          updated_at: accountTime,
        },
      ];
      return send(accounts[0], 201);
    }
    if (path === "accounts/" + id && req.method === "PATCH") {
      accounts = [{ ...accounts[0], ...input }];
      return send(accounts[0]);
    }
    if (path === "accounts/" + id && req.method === "DELETE") {
      accounts = [];
      return send(undefined, 204);
    }
    if (path === "llm-configs" && req.method === "GET") return send(configs);
    if (path === "llm-configs/copy/test" && req.method === "POST") {
      tests++;
      return send({ ok: true, latency_ms: 11, message: "模拟请求成功" });
    }
    if (path === "llm-configs/copy" && req.method === "PUT") {
      if (!configs.length && input.api_key !== canary)
        return send({ detail: "缺少密钥" }, 422);
      configs = [
        {
          scenario: "copy",
          base_url: input.base_url,
          model: input.model,
          has_api_key: true,
          updated_at: accountTime,
        },
      ];
      return send(configs[0]);
    }
    if (path === "llm-configs/copy" && req.method === "DELETE") {
      configs = [];
      return send(undefined, 204);
    }
    return send({}, 404);
  });
}
try {
  if (!external) {
    fixture = stub();
    await listen(fixture, 13463);
    server = spawn(
      process.execPath,
      [
        "node_modules/next/dist/bin/next",
        "start",
        "-H",
        "127.0.0.1",
        "-p",
        "13462",
      ],
      {
        env: {
          ...process.env,
          NEXT_TELEMETRY_DISABLED: "1",
          APP_API_TOKEN: "fixture-session-secret",
          API_BASE_URL: "http://127.0.0.1:13463",
        },
        stdio: "inherit",
      },
    );
  }
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(url + "/api/v1/overview")).ok) break;
    } catch {}
    await pause(120);
  }
  const configRes = await fetch(url + "/api/v1/llm-configs");
  assert.equal(configRes.status, 200, "check loopback Host and API access");
  const existing = await configRes.json();
  assert(
    !existing.some((x) => x.scenario === "copy"),
    "Refusing to overwrite an existing copy config.",
  );
  browser = await chromium.launch({
    executablePath:
      process.env.CHROMIUM_PATH || (await portable.executablePath()),
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
    headless: true,
  });
  await mkdir("test-results", { recursive: true });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  page.setDefaultTimeout(8500);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const find = (name) => page.getByRole("button", { name, exact: true });
  const wait = (name) =>
    page.getByText(name, { exact: true }).first().waitFor();
  const config = (id) => page.locator("#" + id);
  const goto = async (path) => {
    await page.goto(url + path);
  };
  const shot = async (name) => {
    await page.screenshot({
      path: "test-results/" + name + ".png",
      fullPage: true,
    });
  };
  const assertWidth = async () =>
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      "unexpected horizontal overflow",
    );
  await goto("/");
  await wait("平台分布");
  await assertWidth();
  await shot("overview");
  await page.getByRole("link", { name: "添加账号" }).click();
  await wait("创建档案");
  await page.locator('[name="platform"]').selectOption("youtube");
  for (const [k, v] of Object.entries({
    display_name: "未来媒体编辑部",
    handle: "studio-smoke-test",
    audience: "关注应用的创作者",
    persona_prompt: "耐心拆解一个具体问题",
    benchmark_accounts: "Demo A\nDemo B",
  }))
    await page.locator('[name="' + k + '"]').fill(v);
  await config("keywords").fill("产品，产品，产品");
  await find("创建档案").click();
  await page.getByText(/请输入 3–5/).waitFor();
  await config("keywords").fill("人工智能，内容设计，摄影");
  await shot("account-editor");
  await find("创建档案").click();
  await find("编辑 未来媒体编辑部").waitFor();
  await shot("accounts");
  await find("编辑 未来媒体编辑部").click();
  await page.locator('[name="display_name"]').fill("未来媒体工作室");
  await find("保存修改").click();
  await find("编辑 未来媒体工作室").waitFor();
  await page.reload();
  await find("编辑 未来媒体工作室").waitFor();
  await page.getByRole("searchbox").fill("关键词无匹配");
  await wait("清除筛选");
  await find("清除筛选").click();
  await goto("/settings");
  await config("model-id").fill("demo-model");
  await config("api-key").fill(canary);
  if (!external) {
    await find("测试连接").click();
    await page.getByText(/连接成功/).waitFor();
    assert.equal(tests, 1);
  }
  await find("保存配置").click();
  await wait("文案生成配置已保存。");
  assert.equal(await config("api-key").inputValue(), "");
  await config("model-id").fill("demo-model-2");
  await find("保存配置").click();
  await wait("文案生成配置已保存。");
  await page.reload();
  await page.waitForFunction(
    () => document.querySelector("#model-id")?.value === "demo-model-2",
  );
  assert.equal(await config("api-key").inputValue(), "");
  assert(
    !(await (await fetch(url + "/api/v1/llm-configs")).text()).includes(canary),
  );
  await shot("settings");
  await config("base-url").fill("https://example.com/v1");
  assert(await config("api-key").evaluate((n) => n.required));
  await page.reload();
  for (const width of [320, 390, 768, 1024]) {
    await page.setViewportSize({ width, height: 820 });
    for (const [path, label] of [
      ["/", "平台分布"],
      ["/accounts", "未来媒体工作室"],
      ["/settings", "文案生成模型"],
    ]) {
      await goto(path);
      await wait(label);
      await assertWidth();
      if (width === 390) await shot("mobile-" + (path.slice(1) || "home"));
    }
  }
  await find("移除").click();
  await find("确认移除").click();
  await wait("已移除该场景的模型配置。");
  await goto("/accounts");
  await find("归档 未来媒体工作室").click();
  await find("确认归档").click();
  await wait("账号已归档。");
  await page.reload();
  await page
    .getByRole("heading", { name: /账号档案/ })
    .first()
    .waitFor();
  assert.equal(await find("编辑 未来媒体工作室").count(), 0);
  assert.deepEqual(errors, []);
  console.log(
    "PASS overview, 7-platform account validation/create/edit/archive, settings key retention/update/remove, responsive layout 320/390/768/1024/1440" +
      (external
        ? " (external API, no real LLM requests)"
        : " and mock connectivity"),
  );
} finally {
  if (browser) await browser.close();
  if (server) server.kill("SIGTERM");
  if (fixture) {
    fixture.close();
    fixture.closeAllConnections();
  }
}
