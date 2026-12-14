"use client";
import { FormEvent, useState } from "react";
import {
  ArrowUpRight,
  Search,
  LoaderCircle,
  Copy,
  Check,
  Newspaper,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/utils";

type Story = {
  title: string;
  source: string;
  url: string;
  published_at: string | null;
};
type Result = { terms: string[]; items: Story[] };

export default function Discover() {
  const [text, setText] = useState(""),
    [busy, setBusy] = useState(false),
    [result, setResult] = useState<Result | null>(null),
    [error, setError] = useState(""),
    [copied, setCopied] = useState("");
  async function search(e: FormEvent) {
    e.preventDefault();
    if (busy || !text.trim()) return;
    setBusy(true);
    setResult(null);
    setError("");
    setCopied("");
    try {
      setResult(await api("studio/discover", "POST", { query: text.trim() }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-4">
      <section className="panel p-5 sm:p-7">
        <h2 className="mb-4">今天想写什么？</h2>
        <form onSubmit={search} className="flex gap-2 items-center">
          <div className="flex-1 relative">
            <Search
              className="absolute left-3.5 top-3.5 text-slate-400 hidden sm:block"
              size={19}
            />
            <input
              aria-label="关键词或账号定位"
              placeholder="输入关键词或一句账号定位"
              value={text}
              maxLength={120}
              onChange={(e) => setText(e.target.value)}
              className="h-12 sm:pl-11"
              required
              disabled={busy}
            />
          </div>
          <Button className="h-12 px-4 sm:px-6" disabled={busy || !text.trim()}>
            {busy && <LoaderCircle className="animate-spin" size={16} />}
            {busy ? "搜索中" : "找选题"}
          </Button>
        </form>
        <p className="mt-3 text-xs leading-relaxed">
          一个词就够了，比如「马斯克」，也可以写「专注新能源汽车资讯」。无需添加账号或配置
          AI。
        </p>
      </section>
      {busy && (
        <p role="status" className="text-center py-6">
          正在查找公开报道…
        </p>
      )}
      {error && (
        <p role="alert" className="panel p-5 text-red-700">
          {error}
        </p>
      )}
      {result && (
        <section className="panel divide-y">
          <div className="row flex-wrap p-5">
            <div className="flex gap-2 items-center flex-wrap">
              <Newspaper size={18} className="text-emerald-600" />
              <h2>相关报道 · {result.items.length}</h2>
              {result.terms.map((t) => (
                <span className="chip good break-all" key={t}>
                  {t}
                </span>
              ))}
            </div>
            <small>Google 新闻 · 按相关性展示</small>
          </div>
          {!result.items.length && (
            <p className="p-8 text-center">
              没找到相关报道，试试更短的关键词。
            </p>
          )}
          {result.items.map((s) => (
            <article key={s.url} className="row px-5 py-4 hover:bg-slate-50">
              <div className="min-w-0">
                <a
                  className="font-semibold leading-6 hover:text-emerald-700 break-words"
                  href={s.url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {s.title}{" "}
                  <ArrowUpRight size={15} className="inline text-slate-400" />
                </a>
                <p className="mt-1.5 text-xs">
                  {s.source}
                  {s.published_at &&
                    " · " +
                      new Date(s.published_at).toLocaleString("zh-CN", {
                        dateStyle: "medium",
                        timeStyle: "short",
                      })}
                </p>
              </div>
              <Button
                type="button"
                variant="ghost"
                aria-label="复制标题和链接"
                title="复制标题和链接"
                className="px-2 text-slate-500 shrink-0"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(s.title + "\n" + s.url);
                    setCopied(s.url);
                  } catch {
                    setError("复制失败，请手动复制标题和链接");
                  }
                }}
              >
                {copied === s.url ? (
                  <Check size={17} className="text-emerald-600" />
                ) : (
                  <Copy size={17} />
                )}
              </Button>
            </article>
          ))}
        </section>
      )}
    </div>
  );
}
