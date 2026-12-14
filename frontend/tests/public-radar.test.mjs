import assert from "node:assert/strict";
import test from "node:test";
import { feeds, MAX_BYTES, parseFeed, readSource, safeFeedLink } from "../lib/public-radar.mjs";
import { isPublicWorkspace } from "../lib/public-workspace.mjs";
const now=Date.parse("2026-12-14T06:20:00Z");
const sample=`<rss><channel>
<item><title><![CDATA[新消息 & 实测]]></title><link>https://example.com/a?utm_source=rss#x</link><pubDate>Mon, 14 Dec 2026 06:00:00 GMT</pubDate></item>
<item><title>duplicate</title><link>https://example.com/a</link></item>
<item><title>Title &amp; detail</title><link>https://example.com/b</link></item>
<item><title>Wrong scheme</title><link>javascript:alert(1)</link></item>
<item><title>Future</title><link>https://example.com/c</link><pubDate>2000-01-01X</pubDate></item>
</channel></rss>`;

test("public fallback does not replace a configured or misconfigured private workspace",()=>{
  assert(isPublicWorkspace({}));
  for(const key of ["APP_API_TOKEN","OPERATOR_ORIGIN","OPERATOR_SECRET_SHA256","OPERATOR_SIGNING_KEY"])assert(!isPublicWorkspace({[key]:"present"}));
});
test("RSS returns safe attributed headlines, canonical links and unknown dates",()=>{
  const rows=parseFeed(sample,feeds[0],now);
  assert.equal(rows.length,3);
  assert.deepEqual(rows[0],{title:"新消息 & 实测",link:"https://example.com/a",publishedAt:"2026-12-14T06:00:00.000Z",source:"ithome"});
  assert.equal(rows[1].title,"Title & detail");
  assert.equal(rows[2].publishedAt,null);
});
test("Atom and XML errors, DTD, unsafe links and depth are bounded",()=>{
  assert.equal(parseFeed('<feed><entry><title>New</title><link href="https://example.com/a" rel="alternate"/><updated>2026-12-13T00:00:00Z</updated></entry></feed>',feeds[2],now)[0].title,"New");
  assert.throws(()=>parseFeed('<!DOCTYPE doc SYSTEM "https://example.com/prv"><rss/>',feeds[0]),/doctype/);
  assert.throws(()=>parseFeed("<rss><item>",feeds[0]),/xml/);
  assert.throws(()=>parseFeed("<x>".repeat(50)+"</x>".repeat(50),feeds[0]),/depth/);
  for(const url of ["http://example.com","https://localhost","https://169.254.1.1/","https://user@example.com","https://service.internal","https://x.co:3000"])assert.equal(safeFeedLink(url),null);
});
test("only fixed sources are fetched, with no redirects or oversized payload",async()=>{
  let called=false;
  await assert.rejects(readSource("localhost",()=>{called=true;}),/unknown/);
  assert.equal(called,false);
  const rows=await readSource("hn",async(url,options)=>{
    assert.equal(url,"https://news.ycombinator.com/rss");
    assert.equal(options.redirect,"error");
    assert.equal(options.headers.Cookie,undefined);
    return new Response(sample);
  });
  assert.equal(rows.items.length,3);
  await assert.rejects(readSource("hn",async()=>new Response("x".repeat(MAX_BYTES+1))),/size/);
  await assert.rejects(readSource("hn",async()=>new Response("fail",{status:503})),/http/);
});
