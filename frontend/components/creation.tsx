"use client";
import { useState, useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import { api, Account, cn } from "@/lib/utils";
import {
  ArrowUpRight,
  Clapperboard,
  Images,
  FileText,
  LoaderCircle,
} from "lucide-react";

const icons = { 视频: Clapperboard, 图文: Images, 文字: FileText };
type Kind = keyof typeof icons;
export type Post = {
  platform: string;
  title: string;
  url: string;
  excerpt?: string;
  date: string;
  media: Kind;
  metrics?: Record<string, number | string>;
};
type Draft = {
  title: string;
  body: string;
  media: Kind;
  ref: Post;
  account: string;
};
function slides(d: Draft) {
  const video = d.media === "视频",
    w = 1080,
    h = video ? 1920 : 1440;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const c = canvas.getContext("2d")!;
  const pages: string[][] = [];
  for (const paragraph of d.body.split(/\n+/).filter(Boolean)) {
    const lines: string[] = [];
    c.font = "bold 72px sans-serif";
    let line = "";
    for (const char of paragraph) {
      if (c.measureText(line + char).width > w - 208) {
        lines.push(line);
        line = "";
      }
      line += char;
    }
    if (line) lines.push(line);
    while (lines.length) pages.push(lines.splice(0, 8));
  }
  function paint(i: number, progress = 1) {
    const background = c.createLinearGradient(0, 0, w, h);
    background.addColorStop(0, "#052f2c");
    background.addColorStop(1, "#0f172a");
    c.fillStyle = background;
    c.fillRect(0, 0, w, h);
    c.fillStyle = "#064e46";
    c.beginPath();
    c.arc(1040, 10, 360 + progress * 120, 0, 2 * Math.PI);
    c.fill();
    c.fillStyle = "#6ee7b7";
    c.font = "bold 44px sans-serif";
    c.fillText(
      String(i + 1).padStart(2, "0") +
        "  /  " +
        String(pages.length).padStart(2, "0"),
      100,
      164,
    );
    c.fillRect(100, 240, 880 * progress, 9);
    c.font = "bold 72px sans-serif";
    c.fillStyle = "#f8fafc";
    const lines = pages[i];
    lines.forEach((line, n) =>
      c.fillText(
        line,
        100,
        h / 2 + 40 + (n - (lines.length - 1) / 2) * 103,
        880,
      ),
    );
    c.fillStyle = "#a7f3d0";
    c.font = "bold 42px sans-serif";
    c.fillText(d.title, 100, h - 115, 880);
  }
  return { pages, paint, canvas };
}
function Assets({ draft }: { draft: Draft }) {
  const [files, show] = useState<string[]>([]),
    [issue, warn] = useState("");
  useEffect(() => {
    if (draft.media === "文字") return;
    let timer = 0,
      stopped = false,
      rec: MediaRecorder | undefined,
      stream: MediaStream | undefined,
      url = "";
    const fail = () =>
      warn("当前浏览器无法合成视频，可先复制脚本或换用新版 Chrome。");
    try {
      const { canvas, paint, pages } = slides(draft);
      if (draft.media === "图文") {
        show(
          pages.map((_, i) => {
            paint(i);
            return canvas.toDataURL("image/png");
          }),
        );
        return;
      }
      stream = canvas.captureStream(24);
      const mime = ["video/webm;codecs=vp8", "video/webm", "video/mp4"].find(
        (m) => MediaRecorder.isTypeSupported(m),
      );
      if (!mime) throw Error();
      rec = new MediaRecorder(stream, {
        mimeType: mime,
        videoBitsPerSecond: 3500000,
      });
      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => {
        if (e.data.size) chunks.push(e.data);
      };
      rec.onerror = fail;
      rec.onstop = () => {
        stream?.getTracks().forEach((t) => t.stop());
        if (stopped) return;
        if (!chunks.length) return fail();
        url = URL.createObjectURL(new Blob(chunks, { type: mime }));
        show([url + "#" + (mime.includes("mp4") ? "mp4" : "webm")]);
      };
      paint(0, 0);
      rec.start();
      const durations = pages.map((lines) =>
        Math.min(9000, Math.max(2400, lines.join("").length * 180)),
      );
      const start = performance.now();
      timer = window.setInterval(() => {
        let ms = performance.now() - start,
          i = 0;
        while (i < pages.length && ms >= durations[i]) ms -= durations[i++];
        if (i >= pages.length) {
          clearInterval(timer);
          if (rec?.state === "recording") rec.stop();
          return;
        }
        paint(i, ms / durations[i]);
      }, 65);
    } catch {
      fail();
    }
    return () => {
      stopped = true;
      clearInterval(timer);
      if (rec?.state === "recording") rec.stop();
      stream?.getTracks().forEach((t) => t.stop());
      if (url) URL.revokeObjectURL(url);
    };
  }, [draft]);
  if (draft.media === "文字") return null;
  if (issue) return <p role="alert">{issue}</p>;
  if (!files.length)
    return <p role="status">正在合成竖屏字幕视频，请保持页面打开…</p>;
  if (draft.media === "视频")
    return (
      <div className="space-y-2">
        <video
          controls
          playsInline
          src={files[0].split("#")[0]}
          className="w-56 rounded-lg"
        />
        <a
          className="text-emerald-700"
          download={draft.title + "." + files[0].split("#")[1]}
          href={files[0].split("#")[0]}
        >
          下载竖屏视频 · 无声字幕版
        </a>
      </div>
    );
  return (
    <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
      {files.map((f, i) => (
        <a
          href={f}
          download={draft.title + "-" + (i + 1) + ".png"}
          key={i}
          className="text-xs text-emerald-700"
        >
          <img
            className="rounded-lg mb-1"
            src={f}
            alt={"知识卡片 " + (i + 1)}
          />
          下载图片 {i + 1}
        </a>
      ))}
    </div>
  );
}

export function Creator({
  posts,
  query,
  accounts,
  onSaved,
  pictures = false,
  ready,
}: {
  posts: Post[];
  query: string;
  accounts: Account[];
  onSaved?: () => void;
  pictures?: boolean;
  ready: boolean;
}) {
  const [output, format] = useState<Kind | "">("");
  const [kind, filter] = useState<Kind | null>(null),
    [aid, choose] = useState(""),
    [busy, lock] = useState(""),
    [error, notify] = useState(""),
    [draft, set] = useState<Draft>(),
    [note, message] = useState("");
  const [recent, restore] = useState<Draft>();
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem("matrix-last-draft");
      if (raw) restore(JSON.parse(raw));
    } catch {}
  }, []);
  const panel = useRef<HTMLDivElement>(null);
  const adapt =
    ready &&
    kind === "图文" &&
    !posts.some((p) => p.media === "图文") &&
    posts.length > 0;
  const list = posts.filter((p) => adapt || !kind || kind === p.media);
  async function make(ref: Post, media: Kind = output || ref.media) {
    if (busy) return;
    lock(ref.title);
    notify("");
    message("");
    set(undefined);
    requestAnimationFrame(() =>
      panel.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }),
    );
    try {
      const r = await api("studio/create", "POST", {
        query: query.slice(0, 120),
        platform: ref.platform || null,
        title: ref.title,
        excerpt: ref.excerpt || "",
        url: ref.url,
        media,
        account_id: aid || null,
      });
      const d = { ...r, ref, account: aid };
      set(d);
      restore(d);
      try {
        sessionStorage.setItem("matrix-last-draft", JSON.stringify(d));
      } catch {}
    } catch (e) {
      notify((e as Error).message);
    } finally {
      lock("");
    }
  }
  function toCards(d: Draft) {
    set({ ...d, media: "图文" });
    message("已用原稿免费排版，点击图片下载");
  }
  async function save(d: Draft) {
    message("保存中");
    try {
      await api("studio/topics", "POST", {
        account_id: d.account,
        ai_idea: true,
        platform: d.ref.platform,
        url: d.ref.url,
        title: d.title,
        body: d.body,
      });
      message("已加入创作队列");
      onSaved?.();
    } catch (e) {
      message((e as Error).message);
    }
  }
  return (
    <div className="space-y-4">
      <div className="row flex-wrap gap-2">
        <div className="flex gap-2 flex-wrap">
          {pictures ? (
            <span className="chip good">图文原帖 · {posts.length}</span>
          ) : (
            ([null, "视频", "图文", "文字"] as const).map((k) => (
              <button
                key={k || "all"}
                className={cn(
                  "px-3 py-2 rounded-lg text-sm",
                  k === kind
                    ? "bg-slate-900 text-white"
                    : "bg-white border text-slate-600",
                )}
                aria-pressed={k === kind}
                onClick={() => filter(k)}
              >
                {k || "全部"}{" "}
                {k ? posts.filter((p) => p.media === k).length : posts.length}
              </button>
            ))
          )}
        </div>
        {!!accounts.length && (
          <select
            className="max-w-52"
            aria-label="创作人设"
            value={aid}
            onChange={(e) => choose(e.target.value)}
          >
            <option value="">使用关键词定位</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        )}
      </div>
      <div ref={panel} className="space-y-3">
        {!busy && !draft && recent && (
          <div className="flex gap-3 flex-wrap">
            <button
              className="text-sm text-emerald-700"
              onClick={() => set(recent)}
            >
              打开本标签页上次成稿 · {recent.title}
            </button>
            {recent.media !== "图文" && (
              <Button variant="outline" onClick={() => toCards(recent)}>
                上次成稿转图文 · 免费
              </Button>
            )}
          </div>
        )}
        {busy && (
          <p role="status" className="panel p-5 flex gap-2">
            <LoaderCircle size={18} className="animate-spin shrink-0" />
            正在改写并制作新内容 · {busy}
          </p>
        )}
        {error && (
          <p role="alert" className="text-red-700">
            {error}
          </p>
        )}
        {draft && (
          <section className="panel p-5 space-y-4">
            <span className="chip good">新内容 · 待审核</span>
            <h2>{draft.title}</h2>
            <p className="whitespace-pre-wrap leading-7">{draft.body}</p>
            <Assets key={draft.media} draft={draft} />
            {draft.media !== "图文" && (
              <Button variant="outline" onClick={() => toCards(draft)}>
                转为图文卡片 · 免费
              </Button>
            )}
            <div className="flex gap-2 flex-wrap">
              <Button
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(
                      draft.title + "\n\n" + draft.body,
                    );
                    message("已复制");
                  } catch {
                    message("请手动复制");
                  }
                }}
              >
                复制全文
              </Button>
              {draft.account && draft.ref.url && (
                <Button variant="outline" onClick={() => save(draft)}>
                  加入创作队列
                </Button>
              )}
              <span role="status">{note}</span>
            </div>
          </section>
        )}
      </div>
      {posts.length > 0 && (
        <label className="flex gap-3 items-center text-sm">
          成稿形式
          <select
            className="max-w-52"
            value={output}
            onChange={(e) => format(e.target.value as Kind | "")}
          >
            <option value="">跟随原作</option>
            <option value="视频">竖屏字幕视频</option>
            <option value="图文">图文卡片</option>
            <option value="文字">文字文章</option>
          </select>
        </label>
      )}
      {posts.length > 0 && (
        <p className="text-xs">
          {pictures ? "近一年图文检索" : "近 30 天公开检索"} ·
          类型按链接和摘要判断。YouTube
          按返回作品播放量排序，其他平台显示摘要中的互动数据。点击制作会调用文案模型。
        </p>
      )}
      {adapt && (
        <p className="panel p-4 text-sm">
          当前没有图文原帖。可用上方「专搜图文」查找近一年的图文，或将下方其他类型的作品改写成图文。
        </p>
      )}
      <div className="grid lg:grid-cols-2 gap-4">
        {list.map((r) => {
          const Icon = icons[r.media];
          return (
            <article
              key={r.url}
              className="panel p-5 flex flex-col gap-3 min-w-0"
            >
              <div className="row text-xs text-slate-500">
                <span className="flex items-center gap-2 text-emerald-700">
                  <Icon size={16} />
                  {r.media} ·{" "}
                  {r.platform === "youtube"
                    ? "YouTube"
                    : r.platform === "x"
                      ? "X"
                      : r.platform === "douyin"
                        ? "抖音"
                        : "小红书"}
                </span>
                {r.date || "时间未知"}
              </div>
              <a
                target="_blank"
                rel="noreferrer"
                className="font-semibold break-words leading-6 hover:text-emerald-700 line-clamp-3"
                href={r.url}
              >
                {r.title} <ArrowUpRight className="inline" size={14} />
              </a>
              {r.excerpt && (
                <p className="line-clamp-3 text-sm break-words">{r.excerpt}</p>
              )}
              <div className="row flex-wrap gap-2 mt-auto">
                <span className="text-xs text-slate-500">
                  {Object.entries(r.metrics || {})
                    .map(([k, v]) => k + " " + v.toLocaleString())
                    .join(" · ") || "热度未核实"}
                </span>
                {!adapt && r.media !== "图文" && output !== "图文" && (
                  <Button
                    variant="outline"
                    disabled={!!busy}
                    onClick={() => make(r, "图文")}
                  >
                    <Images size={15} />
                    做成图文
                  </Button>
                )}
                <Button
                  disabled={!!busy}
                  onClick={() => make(r, adapt ? "图文" : output || r.media)}
                >
                  {adapt ? "做成图文" : "做这个选题"}
                </Button>
              </div>
            </article>
          );
        })}
      </div>
      {ready && !list.length && (
        <div className="panel p-5 space-y-3">
          <p>
            没有找到可核验的{pictures ? "图文" : kind || "平台"}作品。
            {kind === "图文" && !pictures
              ? "可点上方「专搜图文」扩大检索范围。"
              : ""}
            可根据「{query}
            」直接原创。
          </p>
          <div className="flex flex-wrap gap-2">
            {(["视频", "图文", "文字"] as const).map((media) => (
              <Button
                variant="outline"
                key={media}
                disabled={!!busy}
                onClick={() =>
                  make(
                    { media, platform: "", url: "", title: query, date: "" },
                    media,
                  )
                }
              >
                生成{media}
              </Button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
