"use client";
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
  douyin: "抖音",
  x: "X",
  xiaohongshu: "小红书",
};
type Story = {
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

  items: Story[];
};
type Idea = {
  title: string;
  angle: string;
  hook: string;
  source: null | {
    platform: string;
    title: string;
    url: string;
    date: string;
    kind: string;
  };
};
type Result = {
  ai?: { ideas: Idea[]; model: string; mode: string; errors: string[] };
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
function IdeaCard({
  idea: i,
  account,
  onSaved,
}: {
  idea: Idea;
  account: string;
  onSaved?: () => void;
}) {
  const [status, set] = useState(""),
    [copied, copy] = useState(false);
  const ref = i.source;
  async function save() {
    if (!ref || !account) return;
    set("保存中");
    try {
      await api("studio/topics", "POST", {
        account_id: account,
        ai_idea: true,
        platform: ref.platform,
        url: ref.url,
        title: i.title,
        body: [i.angle, i.hook, "参考来源 · " + ref.title].join("\n"),
      });
      set("已加入");
      onSaved?.();
    } catch (e) {
      set((e as Error).message);
    }
  }
  return (
    <article className="panel flex flex-col gap-3 p-5 min-w-0 break-words">
      <div className="row">
        <span className={cn("chip", ref && "good")}>
          {ref ? names[ref.platform] + " · " + ref.kind : "选题灵感 · 无原帖"}
        </span>
        <button
          className="text-xs text-slate-500 hover:text-emerald-700"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(
                [i.title, i.angle, i.hook, ref?.url].filter(Boolean).join("\n"),
              );
              copy(true);
            } catch {
              set("请手动复制");
            }
          }}
        >
          {copied ? "已复制" : "复制选题"}
        </button>
      </div>
      <h2 className="leading-7">{i.title}</h2>
      <p className="leading-6">{i.angle}</p>
      <div className="rounded-lg bg-slate-50 px-4 py-3 text-sm leading-6">
        <span className="text-emerald-700 mr-2 font-medium">开场</span>
        {i.hook}
      </div>
      {ref && (
        <div className="mt-auto border-t pt-3 space-y-3">
          <a
            className="block text-sm text-emerald-700 hover:underline"
            href={ref.url}
            target="_blank"
            rel="noreferrer"
          >
            {ref.kind === "话题" ? "查看话题" : "查看原帖"} · {ref.title}{" "}
            <ArrowUpRight className="inline" size={14} />
          </a>
          <div className="row flex-wrap text-xs text-slate-500">
            <span>{ref.date || "发布时间未知"}</span>
            {account && (
              <Button
                variant="outline"
                disabled={["保存中", "已加入"].includes(status)}
                onClick={save}
              >
                {status === "已加入" || status === "保存中"
                  ? status
                  : "加入创作队列"}
              </Button>
            )}
          </div>
        </div>
      )}
      {status && !["保存中", "已加入"].includes(status) && (
        <p role="alert">{status}</p>
      )}
    </article>
  );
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
    [account, setAccount] = useState(""),
    [model, mark] = useState<string>();
  const seq = useRef(0);
  async function search(query: string, ai = false, p = platform) {
    const id = ++seq.current;
    lock(ai ? "AI 正在检索资料并整理选题…" : "正在读取公开榜单…");
    notify("");
    update(null);
    try {
      const data = await api("studio/discover", "POST", {
        query,
        ai,
        platform: p || null,
      });
      if (seq.current === id) update(data);
    } catch (e) {
      if (seq.current === id) notify((e as Error).message);
    } finally {
      if (seq.current === id) lock("");
    }
  }
  useEffect(() => {
    api("settings")
      .then((c) => mark(c.configured ? c.copy_model : ""))
      .catch(() => mark(""));
    if (auto) search("");
    return () => {
      seq.current++;
    };
  }, [auto]);
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!busy) search(text.trim(), !!text.trim() && !!model);
  }
  const ai = result?.ai,
    aid = account || accounts[0]?.id || "";
  const boards = result?.boards.filter((b) => b.items.length) || [];
  return (
    <div className="space-y-5">
      <section className="panel p-5 sm:p-6 space-y-4">
        <div className="flex gap-x-5 gap-y-2 flex-wrap">
          {Object.entries({ "": "全部平台", ...names }).map(([id, n]) => (
            <button
              key={id}
              disabled={!!busy}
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
              placeholder="输入关键词或账号定位"
              value={text}
              maxLength={120}
              onChange={(e) => edit(e.target.value)}
              className="h-12 sm:pl-11"
            />
          </div>
          <Button disabled={!!busy || model === undefined} className="h-12">
            {busy ? (
              <LoaderCircle className="animate-spin" size={16} />
            ) : (
              <Sparkles size={16} />
            )}
            {text.trim() ? (model ? "AI 搜热点" : "筛热榜") : "看热榜"}
          </Button>
        </form>
        <div className="row text-xs flex-wrap gap-3">
          {model ? (
            <p>
              {model} · AI
              搜热点按模型和联网工具用量计费。仅有来源的选题显示链接。
            </p>
          ) : (
            <Link className="text-emerald-700" href="/settings">
              <Settings2 className="inline" size={14} />{" "}
              配置文案模型后即可生成选题
            </Link>
          )}
          {model && text.trim() && (
            <button
              className="text-emerald-700"
              disabled={!!busy}
              onClick={() => search(text.trim())}
            >
              只筛免费榜单
            </button>
          )}
        </div>
      </section>
      {busy && (
        <p role="status" className="text-center py-8">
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
          {ai && (
            <>
              <div className="row flex-wrap gap-3">
                <h2>
                  {result.terms.join(" / ")} · {ai.ideas.length} 个选题
                </h2>
                {accounts.length > 0 && (
                  <select
                    aria-label="保存到账号"
                    className="max-w-52"
                    value={aid}
                    onChange={(e) => setAccount(e.target.value)}
                  >
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                )}
              </div>
              <p className="text-xs leading-5">
                {ai.model} ·{" "}
                {ai.mode === "web"
                  ? "近 7 天联网检索，收录结果不代表平台热度排名。"
                  : ai.mode === "charts"
                    ? "基于公开榜单生成，未获取联网搜索原帖。"
                    : "没有可引用的原帖，以下为创作灵感，未核实热度。"}{" "}
                {ai.errors.join(" · ")}
              </p>
              <div className="grid gap-4 lg:grid-cols-2">
                {ai.ideas.map((i) => (
                  <IdeaCard
                    key={aid + i.title}
                    idea={i}
                    account={aid}
                    onSaved={onSaved}
                  />
                ))}
              </div>
            </>
          )}
          {result.terms.length > 0 && (
            <div className="flex gap-2 flex-wrap">
              {Object.entries(result.links).map(([k, url]) => (
                <Button key={k} asChild variant="outline" className="text-xs">
                  <a href={url} target="_blank" rel="noreferrer">
                    去{names[k]}搜
                    {k === "x" ? "帖子" : k === "douyin" ? "视频" : "笔记"}
                    <ArrowUpRight size={14} />
                  </a>
                </Button>
              ))}
            </div>
          )}
          {!boards.length && !ai && (
            <p className="panel p-5">
              {platform === "xiaohongshu"
                ? "输入关键词，用 AI 搜索小红书公开笔记。"
                : "公开榜单暂无匹配内容，可更换关键词或使用 AI 搜热点。"}
            </p>
          )}
          {!ai && result.errors.length > 0 && (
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
