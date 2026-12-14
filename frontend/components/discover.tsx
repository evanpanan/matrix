"use client";
import { Creator, Post } from "./creation";
import Link from "next/link";
import { useState, useEffect, FormEvent, useRef } from "react";
import {
  ArrowUpRight,
  Search,
  LoaderCircle,
  Copy,
  Check,
  Sparkles,
  Settings2,
  ChevronDown,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { api, cn, Account } from "@/lib/utils";
const names: Record<string, string> = {
  youtube: "YouTube",
  douyin: "抖音",
  x: "X",
  xiaohongshu: "小红书",
};
type Story = {
  title: string;
  url: string;
  rank: number;
  kind: string;
  media?: Post["media"];
  metrics: Record<string, string | number>;
  author?: string;
  published_at?: string;
};
type Board = {
  platform: string;
  label: string;
  source: string;
  link?: string;
  at: string;
  retrieved: boolean;

  items: Story[];
};
type Result = {
  pictures?: boolean;
  sources?: Post[];
  warnings?: string[];

  terms: string[];
  boards: Board[];
  errors: string[];
  links: Record<string, string>;
};
const stamp = (s: string) =>
  new Date(s).toLocaleString("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Shanghai",
  });
function Chart({ board: b }: { board: Board }) {
  const [all, expand] = useState(false),
    [copied, copy] = useState("");
  const old = Date.now() - Date.parse(b.at) > 86400000;
  return (
    <section className="panel divide-y self-start overflow-hidden">
      <div className="px-5 py-4 space-y-2">
        <div className="row">
          <h2 className="flex items-center gap-2">
            <span
              className={cn(
                "w-2.5 h-2.5 rounded-full",
                b.platform === "douyin"
                  ? "bg-cyan-500"
                  : b.platform === "x"
                    ? "bg-slate-900"
                    : "bg-rose-500",
              )}
            />
            {b.label}
          </h2>
          <span className="chip">{b.items.length} 条</span>
        </div>
        <div className="row text-xs text-slate-500">
          {b.link ? (
            <a
              className="hover:text-emerald-700"
              href={b.link}
              rel="noreferrer"
              target="_blank"
            >
              {b.source}
              <ArrowUpRight className="inline" size={13} />
            </a>
          ) : (
            <span>{b.source}</span>
          )}
          <span className={old ? "text-amber-700" : ""}>
            {old ? "历史榜单 · " : b.retrieved ? "抓取于 " : "榜单时间 "}
            {stamp(b.at)}
          </span>
        </div>
      </div>
      {!b.items.length && <p className="text-center py-6">{"没有匹配结果"}</p>}
      {b.items.slice(0, all ? undefined : 6).map((s) => (
        <article
          key={s.rank + s.url}
          className="flex gap-3 py-4 px-4 sm:px-5 items-start hover:bg-slate-50"
        >
          <span
            className={cn(
              "tabular-nums font-bold text-xs w-5 mt-1 shrink-0",
              s.rank <= 3 ? "text-emerald-600" : "text-slate-400",
            )}
          >
            {String(s.rank).padStart(2, "0")}
          </span>
          <div className="min-w-0 flex-1">
            <a
              href={s.url}
              target="_blank"
              rel="noreferrer"
              className="font-medium leading-6 hover:text-emerald-700 break-words"
            >
              {s.title}{" "}
              <ArrowUpRight className="inline text-slate-400" size={14} />
            </a>
            <div className="flex flex-wrap gap-x-3 gap-y-1 items-center text-xs text-slate-500 mt-1.5">
              <span className="text-emerald-700">{s.kind}</span>
              {s.author && <span>{s.author}</span>}
              {s.published_at && <span>{stamp(s.published_at)}</span>}
              {Object.entries(s.metrics).map(([k, v]) => (
                <span key={k}>
                  {k} {typeof v === "number" ? v.toLocaleString("zh-CN") : v}
                </span>
              ))}
            </div>
          </div>
          <button
            type="button"
            aria-label="复制标题和链接"
            title="复制标题和链接"
            className="p-1 text-slate-400 hover:text-emerald-600"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(s.title + "\n" + s.url);
                copy(s.url);
              } catch {
                alert("请手动复制标题和链接");
              }
            }}
          >
            {copied === s.url ? <Check size={16} /> : <Copy size={16} />}
          </button>
        </article>
      ))}
      {b.items.length > 6 && (
        <button
          className="py-3 text-sm text-slate-600 w-full hover:bg-slate-50"
          onClick={() => expand(!all)}
        >
          {all ? "收起" : "查看全部 " + b.items.length + " 条"}{" "}
          <ChevronDown
            size={14}
            className={cn("inline", all && "rotate-180")}
          />
        </button>
      )}
    </section>
  );
}
function preview(query: string, p: string, boards: Board[]): Result {
  const encoded = encodeURIComponent(query);
  const links: Record<string, string> = {
    youtube: "https://www.youtube.com/results?search_query=" + encoded,
    douyin: "https://www.douyin.com/search/" + encoded + "?type=video",
    x: "https://x.com/search?q=" + encoded + "&src=typed_query&f=top",
    xiaohongshu: "https://www.xiaohongshu.com/search_result?keyword=" + encoded,
  };
  return {
    terms: [query],
    errors: [],
    links: p ? { [p]: links[p] } : links,
    boards: boards
      .filter((b) => !p || b.platform === p)
      .map((b) => ({
        ...b,
        items: b.items.filter((i) =>
          i.title.toLowerCase().includes(query.toLowerCase()),
        ),
      })),
  };
}

async function readLive(
  query: string,
  platform: string,
  ai: boolean,
  pictures: boolean,
  signal: AbortSignal,
  receive: (event: {
    result?: Result;

    sources?: Post[];
    errors?: string[];
    stage?: string;
  }) => void,
) {
  const r = await fetch("/api/studio/live", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, ai, pictures, platform: platform || null }),
    signal,
  });
  if (!r.ok || !r.body)
    throw Error(
      (await r.json().catch(() => null))?.detail || "搜索服务暂不可用",
    );
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "",
    finished = false;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    const lines = buffer.split("\n");
    buffer = lines.pop() || "";
    for (const line of lines) {
      if (!line.trim()) continue;
      const e = JSON.parse(line);
      if (e.error) throw Error(e.error);
      if (e.stage === "done") finished = true;
      receive(e);
    }
  }
  if (!finished) throw Error("搜索连接中断，已保留收到的结果");
}

export default function Discover({
  auto = false,
  accounts = [],
  onSaved,
}: {
  auto?: boolean;
  accounts?: Account[];
  onSaved?: () => void;
}) {
  const [text, edit] = useState(""),
    [platform, choose] = useState(""),
    [busy, lock] = useState(""),
    [result, update] = useState<Result | null>(null),
    [error, notify] = useState(""),
    [model, mark] = useState<string>();
  const active = useRef<{ key: string; controller: AbortController } | null>(
    null,
  );
  const charts = useRef<Board[]>([]);
  const cache = useRef(new Map<string, { at: number; data: Result }>());
  const [cached, setCached] = useState(false);
  async function search(
    query: string,
    ai = false,
    p = platform,
    refresh = false,
    pictures = false,
  ) {
    const key = JSON.stringify([p, query, ai, pictures]);
    if (active.current?.key === key) return;
    active.current?.controller.abort();
    const controller = new AbortController();
    const { signal } = controller;
    active.current = { key, controller };
    notify("");
    setCached(false);
    const hit = cache.current.get(key);
    if (!refresh && hit && Date.now() - hit.at < 300000) {
      active.current = null;
      lock("");
      update(hit.data);
      setCached(true);
      return;
    }
    lock(ai ? "正在搜索「" + query + "」的公开作品…" : "正在读取公开榜单…");
    let current = { ...preview(query, p, charts.current), pictures };
    update(query ? current : null);
    const timer = setTimeout(() => controller.abort(), 95000);
    try {
      if (!query) {
        const data = await api("studio/discover", "POST", {
          query,
          ai: false,
          platform: p || null,
        });
        if (!p) charts.current = data.boards;
        if (!signal.aborted) update(data);
        return;
      }
      await readLive(query, p, ai, pictures, signal, (e) => {
        if (signal.aborted) return;

        if (e.sources)
          current = {
            ...current,
            sources: [...(current.sources || []), ...e.sources],
            warnings: [...(current.warnings || []), ...(e.errors || [])],
          };
        if (e.result) current = { ...current, ...e.result, terms: [query] };

        update(current);
      });
      if (
        !signal.aborted &&
        current.sources?.length &&
        !current.warnings?.length
      ) {
        if (cache.current.size >= 10)
          cache.current.delete(cache.current.keys().next().value!);
        cache.current.set(key, { at: Date.now(), data: current });
      }
    } catch (e) {
      if (active.current?.controller === controller)
        notify(
          signal.aborted ? "搜索超时，已保留收到的结果" : (e as Error).message,
        );
    } finally {
      clearTimeout(timer);
      if (active.current?.controller === controller) {
        active.current = null;
        lock("");
      }
    }
  }
  useEffect(() => {
    api("settings")
      .then((c) => mark(c.configured ? c.copy_model : ""))
      .catch(() => mark(undefined));
    if (auto) search("");
    return () => {
      active.current?.controller.abort();
      active.current = null;
    };
  }, [auto]);
  function submit(e: FormEvent) {
    e.preventDefault();
    const q = text.trim();
    search(q, !!q && model !== "" && platform !== "youtube");
  }
  const posts = [...(result?.sources || [])];
  for (const b of result?.boards || [])
    for (const item of b.items) {
      if (item.kind === "笔记" && !posts.some((v) => v.url === item.url))
        posts.push({
          platform: b.platform,
          media: item.media || "图文",
          url: item.url,
          title: item.title,
          date: "",
          metrics: item.metrics,
        });
    }
  const boards = result?.boards.filter((b) => b.items.length) || [];
  return (
    <div className="space-y-5">
      <section className="panel p-5 sm:p-6 space-y-4">
        <div className="flex gap-x-5 gap-y-2 flex-wrap">
          {Object.entries({ "": "全部平台", ...names }).map(([id, n]) => (
            <button
              key={id}
              aria-pressed={id === platform}
              className={cn(
                "font-medium border-b-2 pb-2",
                id === platform
                  ? "text-emerald-700 border-emerald-500"
                  : "text-slate-500 border-transparent",
              )}
              onClick={() => {
                if (id !== platform) {
                  choose(id);
                  search(text.trim(), false, id);
                }
              }}
            >
              {n}
            </button>
          ))}
        </div>
        <form onSubmit={submit} className="flex gap-2 flex-wrap">
          <div className="flex-1 min-w-40 relative">
            <Search
              className="absolute left-3.5 top-3.5 text-slate-400 hidden sm:block"
              size={19}
            />
            <input
              aria-label="关键词或账号定位"
              enterKeyHint="search"
              placeholder="输入关键词或账号定位，回车搜索"
              value={text}
              maxLength={120}
              onChange={(e) => edit(e.target.value)}
              className="h-12 sm:pl-11"
            />
          </div>
          <Button type="submit" className="h-12">
            {busy ? (
              <LoaderCircle className="animate-spin" size={16} />
            ) : (
              <Sparkles size={16} />
            )}
            {text.trim()
              ? platform === "youtube"
                ? "搜视频"
                : model !== ""
                  ? "AI 搜热点"
                  : "筛热榜"
              : "看热榜"}
          </Button>
        </form>
        <div className="row text-xs flex-wrap gap-3">
          {model !== "" ? (
            <p>
              {model || "文案模型"} · AI
              联网搜索和改写分别计费，已有成稿排成图片免费。
            </p>
          ) : (
            <Link className="text-emerald-700" href="/settings">
              <Settings2 className="inline" size={14} />{" "}
              配置文案模型后即可生成选题
            </Link>
          )}
          {!!model && text.trim() && platform !== "youtube" && (
            <Button
              type="button"
              variant="outline"
              className="text-emerald-700 h-9 text-sm"
              disabled={!!busy && !!result?.pictures}
              onClick={() => search(text.trim(), true, platform, false, true)}
            >
              专搜图文 · 近一年
            </Button>
          )}
          {model && text.trim() && (
            <button
              className="text-emerald-700"
              onClick={() => search(text.trim())}
            >
              只筛免费榜单
            </button>
          )}
        </div>
      </section>
      {busy && (
        <p role="status" className="text-sm text-emerald-700">
          {busy}
        </p>
      )}
      {error && (
        <p role="alert" className="panel p-5 text-red-700">
          {error}
        </p>
      )}
      {result && (
        <>
          {cached && (
            <div className="row text-xs text-slate-500">
              <span>5 分钟内的搜索结果 · 未重复计费</span>
              <button
                className="text-emerald-700"
                onClick={() =>
                  search(result.terms[0], true, platform, true, result.pictures)
                }
                disabled={!text.trim()}
              >
                重新搜索（计费）
              </button>
            </div>
          )}
          {!!result.warnings?.length && (
            <p className="text-amber-700 text-sm">
              {result.warnings.join(" · ")}
            </p>
          )}
          {result.terms.length > 0 && (
            <Creator
              key={result.terms.join("/") + platform + String(result.pictures)}
              pictures={result.pictures}
              posts={
                result.pictures
                  ? posts.filter((p) => p.media === "图文")
                  : posts
              }
              ready={!busy}
              accounts={accounts}
              query={result.terms.join(" ")}
              onSaved={onSaved}
            />
          )}
          {result.terms.length > 0 && (
            <div className="flex gap-2 flex-wrap">
              {Object.entries(result.links).map(([k, url]) => (
                <Button key={k} asChild variant="outline" className="text-xs">
                  <a href={url} target="_blank" rel="noreferrer">
                    去{names[k]}搜
                    {k === "x"
                      ? "帖子"
                      : ["douyin", "youtube"].includes(k)
                        ? "视频"
                        : "笔记"}
                    <ArrowUpRight size={14} />
                  </a>
                </Button>
              ))}
            </div>
          )}
          {!posts.length && result.errors.length > 0 && (
            <p className="text-xs text-amber-700">
              {result.errors.join(" · ")}
            </p>
          )}
          <div
            className={cn("grid gap-5", boards.length > 1 && "xl:grid-cols-2")}
          >
            {boards.map((b) => (
              <Chart key={b.label} board={b} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
