import { SaxesParser } from "saxes";

export const feeds = [
  { id: "ithome", name: "IT之家", focus: "中文科技", host: "www.ithome.com", url: "https://www.ithome.com/rss/" },
  { id: "hn", name: "Hacker News", focus: "开发者社区", host: "news.ycombinator.com", url: "https://news.ycombinator.com/rss" },
  { id: "github", name: "GitHub Changelog", focus: "产品更新", host: "blog.github.com", url: "https://blog.github.com/changelog/feed/" },
];
export const MAX_BYTES = 512_000;
const PER_SOURCE = 16;
const clean = (value, max = 300) => value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g," ").replace(/\s+/g," ").trim().slice(0,max);

export function safeFeedLink(raw) {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.username || u.password || u.port || !/\.[a-z]{2,63}$/i.test(u.hostname) ||
        /(?:^|\.)(?:localhost|local|internal|test|invalid)$/i.test(u.hostname)) return null;
    u.hash = "";
    for (const k of [...u.searchParams.keys()]) if (/^utm_/i.test(k)) u.searchParams.delete(k);
    return u.href.length <= 2000 ? u.href : null;
  } catch { return null; }
}

export function parseFeed(xml, source, now = Date.now()) {
  if (typeof xml !== "string" || xml.length > MAX_BYTES) throw Error("feed_size");
  const parser = new SaxesParser({xmlns:false});
  const stack = [], rows = [], seen = new Set();
  let item = null, parent = 0;
  const text = (chunk) => {
    if (!item || stack.length !== parent + 1) return;
    const tag = stack.at(-1);
    if (["title","link","pubdate","published","updated","dc:date"].includes(tag)) {
      item[tag] = ((item[tag] ?? "") + chunk).slice(0,2500);
    }
  };
  parser.on("doctype", () => { throw Error("feed_doctype"); });
  parser.on("error", () => { throw Error("feed_xml"); });
  parser.on("opentag",(tag)=>{
    const name=tag.name.toLowerCase();
    stack.push(name);
    if (stack.length > 45) throw Error("feed_depth");
    if (!item && ((name==="item" && stack.at(-2)==="channel") || (name==="entry" && stack.at(-2)==="feed"))) {
      item={}; parent=stack.length;
    }
    if(item && name==="link" && stack.length===parent+1 && tag.attributes.href &&
       (!tag.attributes.rel || tag.attributes.rel==="alternate")) item.href=tag.attributes.href;
  });
  parser.on("text",text);
  parser.on("cdata",text);
  parser.on("closetag",()=>{
    if(item && stack.length===parent) {
      const title=clean(item.title??"");
      const link=safeFeedLink(item.href??item.link??"");
      const stamp=Date.parse((item.pubdate??item.published??item.updated??item["dc:date"]??"").trim());
      const publishedAt=Number.isFinite(stamp)&&stamp>0&&stamp<=now+300000?new Date(stamp).toISOString():null;
      if(title && link && !seen.has(link)){seen.add(link);rows.push({title,link,publishedAt,source:source.id});}
      item=null;
    }
    stack.pop();
  });
  parser.write(xml).close();
  return rows.sort((a,b)=>(b.publishedAt??"").localeCompare(a.publishedAt??"")).slice(0,PER_SOURCE);
}

export async function readSource(id, request = fetch) {
  const source=feeds.find((s)=>s.id===id);
  if(!source)throw Error("feed_unknown");
  const response=await request(source.url,{
    signal:AbortSignal.timeout(5500),redirect:"error",cache:"no-store",
    headers:{Accept:"application/rss+xml,application/atom+xml,application/xml,text/xml"},
  });
  if(!response.ok||!response.body)throw Error("feed_http");
  const limit=Number(response.headers.get("content-length"));
  if(limit>MAX_BYTES){await response.body.cancel();throw Error("feed_size");}
  const reader=response.body.getReader(), decoder=new TextDecoder("utf-8",{fatal:true});
  let total=0, xml="";
  try{
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      total+=value.byteLength;
      if(total>MAX_BYTES)throw Error("feed_size");
      xml+=decoder.decode(value,{stream:true});
    }
    xml+=decoder.decode();
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  const items=parseFeed(xml,source);
  if(!items.length)throw Error("feed_empty");
  return {items,fetchedAt:new Date().toISOString()};
}
