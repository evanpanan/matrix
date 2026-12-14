// Run against an isolated tokenless production build or the deployed public site.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import portable from "@sparticuz/chromium";
const raw=process.env.PUBLIC_RADAR_URL;
if(!raw)throw Error("Set PUBLIC_RADAR_URL");
const host=new URL(raw);
if(host.origin!==raw||!(host.protocol==="https:"||host.hostname==="127.0.0.1"))throw Error("Use an exact origin");
const browser=await chromium.launch({
  executablePath:process.env.CHROMIUM_PATH || await portable.executablePath(),
  args:["--no-sandbox","--disable-dev-shm-usage"],headless:true,
});
try {
  const page=await browser.newPage({viewport:{width:390,height:844}});
  page.setDefaultTimeout(18000);
  const privateRequests=[], errors=[];
  page.on("request",r=>{if(r.url().includes("/api/v1/")) privateRequests.push(r.url());});
  page.on("pageerror",e=>errors.push(e.message));
  await page.goto(raw+"/");
  await page.getByRole("link",{name:"打开公开选题雷达"}).click();
  await page.getByRole("heading",{name:"公开选题雷达"}).waitFor();
  const list=page.getByRole("region",{name:"最新选题"});
  await list.locator("li").first().waitFor();
  const initial=await list.locator("li").count();
  assert(initial>0);
  const head = await list.locator("h3").first().textContent();
  await page.getByRole("searchbox",{name:"搜索标题"}).fill(head.slice(0,15));
  assert((await list.locator("li").count())>=1 && (await list.locator("li").count())<initial);
  await page.getByRole("searchbox",{name:"搜索标题"}).fill("");
  const src=await list.locator("li p").first().innerText();
  const id=src.startsWith("IT之家")?"ithome":src.startsWith("Hacker News")?"hn":"github";
  await page.getByRole("combobox",{name:"筛选来源"}).selectOption(id);
  assert((await list.locator("li p").allTextContents()).every(x=>x.startsWith(src.split(" · ")[0])));
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.goto(raw+"/studio");
  await page.getByRole("heading",{name:"此功能需要私有工作台"}).waitFor();
  assert.deepEqual(privateRequests,[]);
  assert.deepEqual(errors,[]);
  console.log(`PASS public homepage → live radar (${initial} real entries), search, filters, mobile, private-workspace gate.`);
} finally { await browser.close(); }
