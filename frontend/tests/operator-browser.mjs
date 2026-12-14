// Run after npm run build. All servers, identities and keys are disposable;
// no real account, DNS service, backend, paid provider or social platform is used.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import portable from "@sparticuz/chromium";

const temp = mkdtempSync(join(tmpdir(), "omni-access-test-"));
const services = [], workers = [];
let browser, origin, callbackCount = 0, accountReads = 0, port;
const token = randomBytes(36).toString("base64url");
const state = randomBytes(32).toString("base64url");
const password = randomBytes(32).toString("base64url");
const listen = async (srv) => {
  srv.listen(0, "127.0.0.1");
  await once(srv, "listening");
  services.push(srv);
  return srv.address().port;
};
function getStatus(port, path, headers = {}, method = "GET", body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname:"127.0.0.1", port, path, headers, method }, res => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on("error", reject);
    req.end(body);
  });
}

try {
  const apiPort = await listen(http.createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/api/v1/oauth/callback/x") {
      assert.equal(url.searchParams.get("state"), state);
      assert.equal(url.searchParams.get("error"), "denied");
      assert.equal(req.headers.authorization, undefined);
      assert.equal(req.headers.cookie, undefined);
      callbackCount++;
      res.writeHead(303, { Location: origin + "/accounts?oauth=denied" });
      return res.end();
    }
    assert.equal(req.headers.authorization, "Bearer " + token);
    res.setHeader("Content-Type", "application/json");
    if (url.pathname === "/api/v1/accounts") {
      accountReads++;
      return res.end("[]");
    }
    if (url.pathname.endsWith("/oauth/start")) {
      const query = new URLSearchParams({ state, redirect_uri: origin + "/api/v1/oauth/callback/x" });
      return res.end(JSON.stringify({ authorization_url:"https://x.com/i/oauth2/authorize?" + query }));
    }
    res.statusCode = 404;
    res.end("{}");
  }));
  const start = async (extra) => {
    const probe = http.createServer();
    const p = await listen(probe);
    probe.close();
    const env = {
      PATH: process.env.PATH, HOME: temp, TMPDIR:temp, NEXT_TELEMETRY_DISABLED:"1",
      NODE_ENV:"production", PORT:String(p), HOSTNAME:"127.0.0.1", APP_API_TOKEN:token,
      API_BASE_URL:"http://127.0.0.1:" + apiPort, ...extra,
    };
    const worker = spawn(process.execPath, [".next/standalone/server.js"], { env, stdio:"inherit" });
    workers.push(worker);
    for (let i=0; i<80; i++) {
      if (worker.exitCode != null) throw Error("Next.js exited");
      try { await getStatus(p, "/mark.svg"); return p; }
      catch { await delay(125); }
    }
    throw Error("Next.js startup timeout");
  };
  cpSync("public", ".next/standalone/public", { recursive:true });
  cpSync(".next/static", ".next/standalone/.next/static", { recursive:true });
  const local = await start({});
  assert.equal(await getStatus(local, "/api/v1/accounts"), 200);
  assert.equal(await getStatus(local, "/api/v1/accounts", { host:"unlisted.example.test" }), 403);
  assert.equal(await getStatus(local, "/api/operator/login", {}, "POST"), 404);
  assert.equal(await getStatus(local, "/accounts"), 200);
  execFileSync("openssl", ["req","-x509","-newkey","rsa:2048","-nodes","-days","1",
    "-subj","/CN=127.0.0.1","-keyout","key.pem","-out","cert.pem"],
    { cwd: temp, stdio:"ignore" });
  const server = https.createServer({
    key: readFileSync(join(temp, "key.pem")), cert: readFileSync(join(temp, "cert.pem")),
  }, (req, res) => {
    // Bind no test domain on the public network. Act as a test-only virtual host,
    // translating *only* the exact front-door Origin and redirects for this fixture.
    if (req.headers.host !== new URL(frontDoor).host) return res.writeHead(403).end();
    const headers = { ...req.headers, host, "x-forwarded-proto":"https", "x-forwarded-host":host };
    if (headers.origin === frontDoor) headers.origin = origin;
    const upstream = http.request({
      hostname:"127.0.0.1", port, method:req.method, path:req.url,
      headers,
    }, r => {
      if (r.headers.location?.startsWith(origin + "/")) {
        r.headers.location = frontDoor + r.headers.location.slice(origin.length);
      }
      res.writeHead(r.statusCode, r.headers);
      r.pipe(res);
    });
    upstream.on("error", () => { res.writeHead(502); res.end(); });
    req.pipe(upstream);
  });
  const frontPort = await listen(server);
  const host = "matrix.example.test:" + frontPort;
  const frontDoor = "https://127.0.0.1:" + frontPort;
  origin = "https://" + host;
  port = await start({
    OPERATOR_ORIGIN:origin,
    OPERATOR_SECRET_SHA256:createHash("sha256").update(password).digest("hex"),
    OPERATOR_SIGNING_KEY:randomBytes(32).toString("hex"),
  });
  const tls = { host, "x-forwarded-proto":"https" };
  assert.equal(await getStatus(port, "/accounts"), 403);
  assert.equal(await getStatus(port, "/accounts", tls), 303);
  assert.equal(await getStatus(port, "/api/v1/accounts", tls), 401);
  assert.equal(await getStatus(port, "/api/operator/login", tls, "POST"), 403);
  assert.equal(await getStatus(port, "/api/operator/login", { ...tls, origin:"https://unrelated.test" }, "POST"), 403);
  assert.equal(accountReads, 1);

  browser = await chromium.launch({
    executablePath:process.env.CHROMIUM_PATH || (await portable.executablePath()),
    args:["--no-sandbox","--disable-dev-shm-usage","--no-proxy-server"],
  });
  for (const width of [390, 1280]) {
    const context = await browser.newContext({
      ignoreHTTPSErrors:true, viewport:{ width, height:844 }, hasTouch:width < 700,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(14000);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.route("**/*", route => route.request().url().startsWith(frontDoor + "/")
      ? route.continue() : route.abort());
    await page.goto(frontDoor + "/accounts");
    await page.getByRole("heading", { name:"登录工作台" }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    const enter = async key => {
      await page.getByLabel("访问密钥").fill(key);
      await page.getByRole("button", { name:"进入工作台" }).click();
    };
    await enter("wrong");
    await page.getByText("密钥不正确，请重新输入。").waitFor();
    await enter(password);
    await page.waitForURL(frontDoor + "/accounts");
    await page.getByRole("heading", { name:"账号矩阵", exact:true }).first().waitFor();
    const cookie = (await context.cookies()).find(c => c.name === "__Host-OmniOperator");
    assert(cookie?.secure && cookie?.httpOnly && cookie?.sameSite === "Lax");
    const sessionHeaders = { ...tls, cookie:cookie.name + "=" + cookie.value };
    assert.equal(await getStatus(port, "/api/v1/accounts", sessionHeaders), 200);
    assert.equal(await getStatus(port, "/api/v1/accounts", { ...sessionHeaders, origin:"https://evil.example.test" }, "POST"), 403);
    assert.equal(await getStatus(port, "/api/operator/logout", sessionHeaders, "POST"), 403);
    assert.equal(await page.evaluate(() => document.cookie.includes("OmniOperator")), false);
    if (width === 390) {
      const started = await page.evaluate(async () => {
        const r = await fetch("/api/v1/accounts/11111111-1111-4111-8111-111111111111/oauth/start", {
          method:"POST", headers:{"Content-Type":"application/json"}, body:"{}",
        });
        return r.status;
      });
      assert.equal(started, 200);
      const denial = frontDoor + "/api/v1/oauth/callback/x?state=" + state + "&error=access_denied";
      await page.goto(denial);
      await page.getByText("已取消授权。").waitFor();
      assert.equal(callbackCount, 1);
      await page.goto(denial);
      await page.getByText("授权失败，请核对服务配置与平台账号后重试。").waitFor();
      assert.equal(callbackCount, 1);
      await page.getByRole("button", { name:"打开导航" }).click();
    }
    await page.getByRole("button", { name:"退出登录" }).click();
    await page.waitForURL(frontDoor + "/login");
    assert.equal(await getStatus(port, "/api/v1/accounts", sessionHeaders), 401);
    assert.equal(await getStatus(port, "/accounts", sessionHeaders), 303);
    assert.deepEqual(errors, []);
    await context.close();
    console.log("HTTPS sign-in, protected accounts, CSRF, logout and replay verified:", width);
  }
  console.log("Local mode, private HTTPS and callback denial/replay passed; no providers called.");
} finally {
  await browser?.close();
  for (const worker of workers) worker.kill("SIGTERM");
  for (const srv of services) { srv.closeAllConnections(); srv.close(); }
  rmSync(temp, { recursive:true, force:true });
}
