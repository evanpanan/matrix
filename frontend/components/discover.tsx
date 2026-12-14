"use client";
import Link from "next/link";
import { useState, useEffect, FormEvent, useRef } from "react";
import {
  ArrowUpRight,
  Search,
  LoaderCircle,
  Copy,
  Check,
  Flame,
  Settings2,
  ChevronDown,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { api, cn } from "@/lib/utils";
const names: Record<string, string> = {
  douyin: "抖音",
  x: "X",
  xiaohongshu: "小红书",
};
const prices: Record<string, string> = {
  douyin: "0.022",
  x: "0.006",
  xiaohongshu: "0.045",
  "": "0.073",
};
type Story = {
  potential?: number;
  low_fan?: boolean;
  title: string;
  url: string;
  rank: number;
  kind: string;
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
  cost?: string;
  items: Story[];
};
type Result = {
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
function Chart({ board: b, low }: { board: Board; low: boolean }) {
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
            <span>
              {b.source}
              {b.cost != null && " · $" + b.cost}
            </span>
          )}
          <span className={old ? "text-amber-700" : ""}>
            {old ? "历史榜单 · " : b.retrieved ? "抓取于 " : "榜单时间 "}
            {stamp(b.at)}
          </span>
        </div>
      </div>
      {!b.items.length && (
        <p className="text-center py-6">
          {low ? "本页没有符合条件的作品" : "没有匹配结果"}
        </p>
      )}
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
            {String(low ? b.items.indexOf(s) + 1 : s.rank).padStart(2, "0")}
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
              {s.low_fan && (
                <strong className="rounded bg-emerald-50 text-emerald-700 px-2 py-1">
                  低粉爆款
                </strong>
              )}
              {s.potential != null && (
                <span>潜力分 {s.potential.toLocaleString("zh-CN")}</span>
              )}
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
export default function Discover({ auto = false }: { auto?: boolean }) {
  const [low, filterLow] = useState(false),
    [text, setText] = useState(""),
    [busy, setBusy] = useState(false),
    [result, setResult] = useState<Result | null>(null),
    [error, setError] = useState(""),
    [platform, choose] = useState(""),
    [configured, mark] = useState(false),
    [works, mode] = useState(false);
  const seq = useRef(0);
  async function search(query: string, paid = false) {
    const id = ++seq.current;
    setBusy(true);
    setResult(null);
    setError("");
    mode(paid);
    filterLow(false);
    try {
      const r = await api("studio/discover", "POST", {
        query,
        works: paid,
        platform: paid && platform ? platform : null,
      });
      if (id === seq.current) setResult(r);
    } catch (e) {
      if (id === seq.current) setError((e as Error).message);
    } finally {
      if (id === seq.current) setBusy(false);
    }
  }
  useEffect(() => {
    api("studio/provider")
      .then((v) => mark(v.configured))
      .catch(() => mark(false));
    if (auto) search("");
    return () => {
      seq.current++;
    };
  }, [auto]);
  function submit(e: FormEvent) {
    e.preventDefault();
    search(text.trim());
  }
  const original =
    result?.boards.filter((b) => !platform || b.platform === platform) || [];
  const boards = low
    ? original.map((b) => ({
        ...b,
        items: b.items
          .filter((i) => i.low_fan)
          .sort((a, b) => b.potential! - a.potential!),
      }))
    : original;
  const missing = original
    .flatMap((b) => b.items)
    .filter((i) => i.potential == null).length;
  const count = boards.reduce((n, b) => n + b.items.length, 0);
  return (
    <div className="space-y-5">
      <section className="panel p-5 sm:p-6 space-y-4">
        <div className="flex items-center gap-x-5 gap-y-2 flex-wrap">
          {Object.entries({ all: "全部平台", ...names }).map(([k, n]) => (
            <button
              key={k}
              type="button"
              aria-pressed={(platform || "all") === k}
              className={cn(
                "font-medium border-b-2 pb-2",
                (platform || "all") === k
                  ? "text-emerald-700 border-emerald-500"
                  : "text-slate-500 border-transparent",
              )}
              onClick={() => {
                choose(k === "all" ? "" : k);
                if (works) search(text.trim());
              }}
            >
              {n}
            </button>
          ))}
        </div>
        <form onSubmit={submit} className="flex gap-2">
          <div className="flex-1 relative">
            <Search
              className="absolute left-3.5 top-3.5 text-slate-400 hidden sm:block"
              size={19}
            />
            <input
              aria-label="关键词或账号定位"
              placeholder="输入关键词或账号定位，留空看热榜"
              value={text}
              maxLength={120}
              onChange={(e) => setText(e.target.value)}
              className="h-12 sm:pl-11"
            />
          </div>
          <Button className="h-12 px-4 sm:px-6" disabled={busy}>
            {busy ? (
              <LoaderCircle className="animate-spin" size={16} />
            ) : (
              <Flame size={17} />
            )}
            {text.trim() ? "筛热榜" : "看热榜"}
          </Button>
        </form>
        <div className="row flex-wrap text-xs">
          <p>免费筛选公开榜单，话题热度与作品互动分开显示。时间为北京时间。</p>
          {configured ? (
            <Button
              type="button"
              variant="outline"
              disabled={!text.trim() || busy}
              onClick={() => {
                if (
                  confirm(
                    "通过 okdata 查询" +
                      (platform ? names[platform] : "三个平台") +
                      "热门作品，每个平台一页，预计共 $" +
                      prices[platform] +
                      " USD。空结果或上游失败也可能计费，继续吗？",
                  )
                )
                  search(text.trim(), true);
              }}
            >
              搜热门作品 · ${prices[platform]}
            </Button>
          ) : (
            <Link
              className="text-emerald-700 hover:underline"
              href="/settings#radar"
            >
              <Settings2 className="inline mr-1" size={14} />
              接入关键词作品搜索
            </Link>
          )}
        </div>
      </section>
      {busy && (
        <p role="status" className="text-center py-8">
          正在获取{works ? "热门作品" : "平台榜单"}…
        </p>
      )}
      {error && (
        <p role="alert" className="panel p-5 text-red-700">
          {error}
        </p>
      )}
      {result && (
        <>
          {result.errors.length > 0 && (
            <p role="alert" className="text-amber-700 text-xs">
              {result.errors.join(" · ")}，
              {works ? "请求可能已计费，请先核对账单。" : "请稍后再试。"}
            </p>
          )}
          {result.terms.length > 0 && (
            <section className="panel p-5 space-y-3">
              <div className="row flex-wrap">
                <h2>
                  {result.terms.join(" / ")} · {count} 条
                  {works ? "作品" : "热榜匹配"}
                </h2>
                <button
                  className="text-emerald-700"
                  onClick={() => {
                    setText("");
                    search("");
                  }}
                >
                  清除关键词
                </button>
              </div>
              {works && (
                <div className="space-y-2">
                  <div className="flex gap-2 flex-wrap">
                    {["平台原序", "低粉爆款 · 按潜力排序"].map((label, i) => (
                      <Button
                        key={label}
                        aria-pressed={low === !!i}
                        variant={low === !!i ? "default" : "outline"}
                        onClick={() => filterLow(!!i)}
                      >
                        {label}
                      </Button>
                    ))}
                  </div>
                  <details className="text-xs leading-6 text-slate-500">
                    <summary className="cursor-pointer">
                      筛选规则 · {missing} 条缺少评分数据
                    </summary>
                    粉丝不超过 1 万、已知互动至少 100 次、潜力分至少
                    100。潜力分为点赞、评论、收藏、分享、转发的已知总数 × 1000 ÷
                    粉丝数（最低按 100）÷ 发布天数（最低按
                    1）。这是工作台估算值，缺粉丝、发布时间或全部互动数据时不评分。切换排序免费。
                  </details>
                </div>
              )}
              {!low && !count && boards.length > 0 && (
                <p>
                  已获取的{works ? "作品列表" : "榜单"}
                  中没有匹配内容。可直接到平台查看搜索结果。
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                {Object.entries(result.links)
                  .filter(([k]) => !platform || k === platform)
                  .map(([k, url]) => (
                    <Button
                      key={k}
                      asChild
                      variant="outline"
                      className="h-9 text-xs"
                    >
                      <a target="_blank" rel="noreferrer" href={url}>
                        去{names[k]}搜
                        {k === "x" ? "帖子" : k === "douyin" ? "视频" : "笔记"}
                        <ArrowUpRight size={14} />
                      </a>
                    </Button>
                  ))}
              </div>
            </section>
          )}
          <div
            className={cn("grid gap-5", boards.length > 1 && "xl:grid-cols-2")}
          >
            {boards
              .filter((b) => b.items.length > 0 || works)
              .map((b) => (
                <Chart key={b.label + String(low)} board={b} low={low} />
              ))}
          </div>
        </>
      )}
    </div>
  );
}
