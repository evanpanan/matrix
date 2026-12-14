"use client";

import { ArrowUpRight, Clock3, Radio, Search } from "lucide-react";
import { useState } from "react";
import { PageTitle } from "@/components/common";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

type Source = {id:string;name:string;focus:string;available:boolean;count:number;fetchedAt:string|null};
type Topic = {title:string;link:string;publishedAt:string|null;source:string};
const format = new Intl.DateTimeFormat("zh-CN", {
  month:"2-digit", day:"2-digit", hour:"2-digit", minute:"2-digit",
  hourCycle:"h23", timeZone:"Asia/Singapore",
});
const displayTime = (iso: string | null) => iso ? format.format(new Date(iso)) : "时间未提供";

export function PublicRadar({sources,items}: {sources:Source[];items:Topic[]}) {
  const [source,setSource] = useState("");
  const [query,setQuery] = useState("");
  const q=query.trim().toLowerCase();
  const seen=new Set<string>();
  const visible=[...items].sort((a,b)=>(b.publishedAt??"").localeCompare(a.publishedAt??""))
    .filter(item => {
      if ((source&&item.source!==source)||(q&&!item.title.toLowerCase().includes(q))||seen.has(item.link)) return false;
      seen.add(item.link);
      return true;
    });
  const fetched=sources.flatMap(x=>x.fetchedAt?[x.fetchedAt]:[]).sort().at(-1);

  return (
    <>
      <PageTitle title="公开选题雷达" subtitle="从公开订阅源发现值得关注的话题，点开直达原文。">
        <span className="inline-flex items-center gap-2 rounded-full bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-900"><Radio size={15} /> 无需登录</span>
      </PageTitle>
      <div aria-label="来源状态" className="grid gap-3 sm:grid-cols-3">
        {sources.map(x=>(
          <div key={x.id} className="panel flex items-start justify-between gap-3 p-4">
            <div><p className="font-semibold text-slate-800">{x.name}</p><p className="hint mt-1">{x.focus}</p></div>
            <span className={cn("shrink-0 rounded-md px-2 py-1 text-xs font-medium",x.available?"bg-emerald-50 text-emerald-800":"bg-amber-50 text-amber-900")}>{x.available?x.count+" 条":"暂不可用"}</span>
          </div>
        ))}
      </div>
      <section aria-labelledby="public-topics" className="panel overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b p-4 sm:p-5">
          <div><h2 id="public-topics" className="section-title">最新选题</h2>
            <p className="hint mt-1 flex flex-wrap items-center gap-1.5"><Clock3 size={14}/>{fetched?"最近拉取 "+displayTime(fetched)+"（UTC+8）":"暂未拉取成功"} · 约 5 分钟缓存</p>
          </div>
          <div className="flex w-full flex-wrap gap-2 sm:w-auto">
            <div className="relative min-w-[140px] flex-1">
              <Search aria-hidden className="pointer-events-none absolute left-3 top-3 size-4 text-slate-400" />
              <Input type="search" value={query} maxLength={100} onChange={e=>setQuery(e.target.value)} aria-label="搜索标题" placeholder="搜索标题" className="pl-9 sm:w-56"/>
            </div>
            <select className="field min-w-[116px] flex-1 sm:w-auto" aria-label="筛选来源" value={source} onChange={e=>setSource(e.target.value)}>
              <option value="">全部来源</option>
              {sources.map(x=><option value={x.id} key={x.id}>{x.name}</option>)}
            </select>
          </div>
        </div>
        {visible.length ? <ul className="divide-y">
          {visible.map((item)=>{
            const publisher=sources.find(x=>x.id===item.source);
            return <li key={item.link}>
              <a href={item.link} target="_blank" rel="noopener noreferrer" className="group flex min-h-16 items-center gap-3 px-4 py-3 transition-colors hover:bg-slate-50 sm:px-5">
                <div className="min-w-0 flex-1">
                  <h3 className="font-semibold leading-6 text-slate-900 [overflow-wrap:anywhere] group-hover:text-emerald-800">{item.title}</h3>
                  <p className="hint mt-0.5">{publisher?.name} · {displayTime(item.publishedAt)}</p>
                </div><ArrowUpRight size={17} aria-hidden className="shrink-0 text-slate-400 group-hover:text-emerald-700" />
              </a>
            </li>;
          })}
        </ul> : <div className="p-8 text-center text-sm leading-6 text-slate-600" role="status">
          {!items.length?"公开来源暂时没有返回内容，请稍后再打开。":"当前条件下没有选题，试试其他来源或搜索词。"}
        </div>}
        <div className="border-t px-4 py-3 text-xs leading-5 text-slate-500 sm:px-5" aria-live="polite">
          显示 {visible.length} 条 · 按来源提供的时间排序，不估算点赞、播放量或爆款指数。
        </div>
      </section>
      <p className="hint">此处仅供浏览公开选题。保存、按账号定位匹配和加入创作队列需要私有工作台。</p>
    </>
  );
}
