"use client";
import Discover from "@/components/discover";
import { useParams } from "next/navigation";
import { useEffect, useState, FormEvent, useRef } from "react";
import { api, Account, platforms, cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import Link from "next/link";
import { ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";

type Row = Record<string, any>;
const titles: Record<string, string> = {
  radar: "选题雷达",
  studio: "内容工厂",
  calendar: "发布日历",
  analytics: "数据复盘",
};
const paths: Record<string, string> = {
  radar: "topics",
  studio: "drafts",
  calendar: "tasks",
  analytics: "analytics/",
};
const statuses: Record<string, string> = {
  queued: "排队中",
  generating: "制作中",
  review: "待审核",
  approved: "已审核",
  failed: "失败",
  scheduled: "已排期",
  cancelled: "已取消",
  running: "发布中",
  published: "已发布",
  unknown: "待核实",
};
const metrics: Record<string, string> = {
  views: "播放",
  likes: "点赞",
  comments: "评论",
  saves: "收藏",
  impressions: "曝光",
  shares: "转发",
  followers_delta: "涨粉",
  completion_rate: "完播率（0–1）",
  followers: "粉丝总数",
  engagements: "互动",
};
const date = (v: string) => new Date(v).toLocaleString("zh-CN");
const form = (e: FormEvent<HTMLFormElement>) => {
  e.preventDefault();
  return Object.fromEntries(
    [...new FormData(e.currentTarget)].filter(([, v]) => v !== ""),
  ) as Record<string, string>;
};
const update = (a: string[], k: string) =>
  a.includes(k) ? a.filter((x) => x !== k) : [...a, k];
const options = Object.entries(platforms).map(([k, n]) => (
  <option key={k} value={k}>
    {n}
  </option>
));
function fields(names: string[]) {
  return names.map((k) => (
    <label key={k}>
      {metrics[k]}
      <input
        type="number"
        name={k}
        min={k === "followers_delta" ? undefined : 0}
        step={k === "completion_rate" ? 0.01 : 1}
        placeholder="未知留空"
      />
    </label>
  ));
}
type Action = (path: string, body?: Row, method?: string) => Promise<boolean>;
export default function Workspace() {
  const { module: m } = useParams<{ module: string }>();
  const [accounts, set] = useState<Account[]>([]),
    [aid, choose] = useState(""),
    [data, load] = useState<any>(null),
    [err, error] = useState(""),
    [busy, lock] = useState(false),
    [note, notify] = useState("");
  const [selected, pick] = useState<string[]>([]),
    [targets, target] = useState<string[]>([]),
    [query, search] = useState(""),
    [platform, filter] = useState(""),
    [format, kind] = useState("text");
  const [advanced, showAdvanced] = useState(false);
  const [month, move] = useState(() => new Date()),
    [day, selectDay] = useState("");
  async function refresh() {
    try {
      const a: Account[] = await api("accounts");
      set(a);
      const id = aid || a[0]?.id || "";
      if (!aid) choose(id);
      load(
        m === "analytics" && !id
          ? {}
          : await api("studio/" + paths[m] + (m === "analytics" ? id : "")),
      );
      error("");
    } catch (e) {
      error((e as Error).message);
      load(null);
    }
  }
  useEffect(() => {
    load(null);
    if (m !== "radar" || advanced) refresh();
    else api("accounts").then(set).catch(() => set([]));
  }, [aid, m, advanced]);
  const act: Action = async (path, body = {}, method = "POST") => {
    lock(true);
    error("");
    notify("");
    try {
      const result = await api("studio/" + path, method, body);
      await refresh();
      notify(
        result?.count != null
          ? "采集到 " + result.count + " 条内容"
          : "操作已保存",
      );
      return true;
    } catch (e) {
      error((e as Error).message);
      return false;
    } finally {
      lock(false);
    }
  };
  const list: Row[] = Array.isArray(data) ? data : [];
  const year = month.getFullYear(),
    mo = month.getMonth();
  const accountPicker = (
    <select
      className="max-w-64"
      value={aid}
      onChange={(e) => {
        choose(e.target.value);
        notify("");
      }}
    >
      {accounts.map((a) => (
        <option key={a.id} value={a.id}>
          {a.name} · {platforms[a.platform]}
        </option>
      ))}
    </select>
  );
  const dayKey = (v: Date) => v.toLocaleDateString("sv-SE");
  const matches = list.filter(
    (t) =>
      (!platform || platform === t.platform) &&
      (!query || t.title?.toLowerCase().includes(query.toLowerCase())),
  );
  if (m === "radar" && !advanced)
    return (
      <>
        <h1>选题雷达</h1>
        <Discover auto accounts={accounts} onSaved={refresh} />
        <button
          onClick={() => showAdvanced(true)}
          className="text-slate-500 hover:text-emerald-700 text-sm"
        >
          已有账号？进入平台采集与创作队列 →
        </button>
      </>
    );
  if (!titles[m]) return <Link href="/">返回工作台</Link>;
  return (
    <>
      <div className="row">
        <h1>{m === "radar" ? "平台采集与创作队列" : titles[m]}</h1>
        {m === "radar" && (
          <Button variant="outline" onClick={() => showAdvanced(false)}>
            返回关键词搜索
          </Button>
        )}
        <div className="flex gap-2 flex-wrap">
          {(m === "studio" || m === "calendar") && (
            <Button disabled={busy} onClick={() => act("tick")}>
              执行到期文字任务
            </Button>
          )}
          <Button variant="outline" disabled={busy} onClick={refresh}>
            <RefreshCw size={16} />
            刷新
          </Button>
        </div>
      </div>
      {(err || note || busy) && (
        <div
          role="status"
          className={cn(
            "panel p-4 sticky top-2 z-10",
            err ? "text-red-600" : "text-emerald-700",
          )}
        >
          {err || (busy ? "正在处理…" : note)}
        </div>
      )}
      {data === null && !err && <p>加载中…</p>}
      {data && accounts.length === 0 && (
        <div className="panel text-center py-20">
          <p className="mb-4">请先添加账号并设置定位关键词</p>
          <Button asChild>
            <Link href="/accounts?new=1">添加账号</Link>
          </Button>
        </div>
      )}
      {data && accounts.length > 0 && (
        <fieldset disabled={busy} className="space-y-5 min-w-0">
          {m === "radar" && (
            <>
              <section className="panel p-5 space-y-4">
                <div className="flex gap-3 flex-wrap">
                  {accountPicker}
                  <Button onClick={() => act("scan/" + aid)}>按定位采集</Button>
                </div>
                <details>
                  <summary className="cursor-pointer">
                    导入原文与平台指标
                  </summary>
                  <form
                    className="grid sm:grid-cols-2 gap-3 mt-4"
                    onSubmit={(e) => {
                      const v = form(e);
                      act("topics", {
                        ...v,
                        account_id: aid,
                        published_at: v.published_at
                          ? new Date(v.published_at).toISOString()
                          : null,
                      });
                    }}
                  >
                    <label>
                      原平台<select name="platform">{options}</select>
                    </label>
                    <label>
                      原文地址
                      <input required type="url" name="url" />
                    </label>
                    <label>
                      标题
                      <input required name="title" />
                    </label>
                    <label>
                      发布时间
                      <input type="datetime-local" name="published_at" />
                    </label>
                    <textarea
                      name="body"
                      className="sm:col-span-2"
                      placeholder="原文内容（仅导入有使用权限的内容）"
                    />
                    {fields(["views", "likes", "comments", "saves"])}
                    <Button>导入选题</Button>
                  </form>
                </details>
              </section>
              <div className="flex gap-2">
                <input
                  placeholder="搜索原标题"
                  value={query}
                  onChange={(e) => search(e.target.value)}
                />
                <select
                  className="w-auto"
                  onChange={(e) => filter(e.target.value)}
                >
                  <option value="">全部平台</option>
                  {options}
                </select>
              </div>
              <div className="panel divide-y">
                {!matches.length && (
                  <p className="p-10 text-center">暂无匹配选题</p>
                )}
                {matches.map((t) => (
                  <div className="p-5 flex items-center gap-4" key={t.id}>
                    <input
                      type="checkbox"
                      className="w-5"
                      checked={selected.includes(t.id)}
                      onChange={() => pick(update(selected, t.id))}
                    />
                    {t.cover_url && (
                      <img
                        src={t.cover_url}
                        referrerPolicy="no-referrer"
                        alt=""
                        className="w-16 h-16 rounded-lg object-cover"
                      />
                    )}
                    <div className="flex-1 min-w-0">
                      <a
                        href={t.url}
                        rel="noreferrer"
                        target="_blank"
                        className="font-semibold hover:text-emerald-600 break-words"
                      >
                        {t.title}
                      </a>
                      <p className="mt-2 text-xs">
                        {platforms[t.platform]} ·{" "}
                        {t.published_at ? date(t.published_at) : "时间未知"}
                        　播放 {t.views ?? "—"}　点赞 {t.likes ?? "—"}　评论{" "}
                        {t.comments ?? "—"}
                      </p>
                    </div>
                    <span className="chip good">
                      互动率{" "}
                      {t.viral_score == null ||
                      [t.likes, t.comments, t.saves].every((v) => v == null)
                        ? "—"
                        : Number(t.viral_score).toFixed(2) + "%"}
                    </span>
                  </div>
                ))}
              </div>
              <form
                className="panel p-5 space-y-4"
                onSubmit={async (e) => {
                  const v = form(e);
                  if (
                    await act("drafts", {
                      topics: selected,
                      accounts: targets,
                      format,
                      mode: v.mode || "template",
                      landscape: !!v.landscape,
                    })
                  ) {
                    pick([]);
                    notify("已加入创作队列，请到内容工厂查看");
                  }
                }}
              >
                <h2>分发至账号</h2>
                <div className="flex gap-2 flex-wrap">
                  {accounts.map((a) => (
                    <Button
                      type="button"
                      variant={targets.includes(a.id) ? "default" : "outline"}
                      key={a.id}
                      onClick={() => target(update(targets, a.id))}
                    >
                      {a.name} · {platforms[a.platform]}
                    </Button>
                  ))}
                </div>
                <div className="flex gap-3 flex-wrap items-center">
                  <select
                    className="w-auto"
                    value={format}
                    onChange={(e) => kind(e.target.value)}
                  >
                    <option value="text">图文文案</option>
                    <option value="thread">X 串文</option>
                    <option value="cards">知识卡片</option>
                    <option value="video">口播视频</option>
                  </select>
                  {["cards", "video"].includes(format) && (
                    <select className="w-auto" name="mode">
                      <option value="template">模板排版</option>
                      <option value="image">AI 生图</option>
                    </select>
                  )}
                  {format === "video" && (
                    <label>
                      <input
                        className="w-auto"
                        type="checkbox"
                        name="landscape"
                      />{" "}
                      横屏 16:9
                    </label>
                  )}
                  <Button disabled={!selected.length || !targets.length}>
                    加入创作队列 · {selected.length * targets.length}
                  </Button>
                </div>
              </form>
            </>
          )}
          {m === "studio" && (
            <>
              {!list.length && (
                <p className="panel p-10 text-center">
                  暂无草稿，请在选题雷达选择内容
                </p>
              )}
              {list.map((d) => (
                <Draft key={d.id + d.revision + d.status} d={d} act={act} />
              ))}
            </>
          )}
          {m === "calendar" && (
            <>
              <section className="panel p-5 space-y-4">
                <div className="row">
                  <Button
                    variant="outline"
                    onClick={() => {
                      selectDay("");
                      move(new Date(year, mo - 1, 1));
                    }}
                  >
                    <ChevronLeft size={16} />
                  </Button>
                  <h2>
                    {year} 年 {mo + 1} 月
                  </h2>
                  <Button
                    variant="outline"
                    onClick={() => {
                      selectDay("");
                      move(new Date(year, mo + 1, 1));
                    }}
                  >
                    <ChevronRight size={16} />
                  </Button>
                </div>
                <div className="grid grid-cols-7 text-center gap-1">
                  {Array.from("日一二三四五六").map((d) => (
                    <small key={d}>{d}</small>
                  ))}
                  {Array.from(
                    { length: new Date(year, mo, 1).getDay() },
                    (_, i) => (
                      <span key={"blank" + i} />
                    ),
                  )}
                  {Array.from(
                    { length: new Date(year, mo + 1, 0).getDate() },
                    (_, i) => {
                      const k = dayKey(new Date(year, mo, i + 1)),
                        n = list.filter(
                          (t) => dayKey(new Date(t.scheduled_at)) === k,
                        ).length;
                      return (
                        <button
                          key={k}
                          onClick={() => selectDay(day === k ? "" : k)}
                          className={cn(
                            "border rounded-lg h-16",
                            day === k
                              ? "bg-emerald-600 text-white"
                              : n
                                ? "good"
                                : "",
                          )}
                        >
                          {i + 1}
                          {n > 0 && <div className="text-xs">{n} 项</div>}
                        </button>
                      );
                    },
                  )}
                </div>
              </section>
              <h2>{day || "本月任务"} · 本地时间</h2>
              {!list.length && <p>暂无发布任务</p>}
              {list
                .filter((t) =>
                  dayKey(new Date(t.scheduled_at)).startsWith(
                    day || dayKey(new Date(year, mo, 1)).slice(0, 7),
                  ),
                )
                .map((t) => (
                  <section className="panel p-5 space-y-2" key={t.id}>
                    <div className="row">
                      <h2>{t.title}</h2>
                      <span className="chip">{statuses[t.status]}</span>
                    </div>
                    <p>
                      {date(t.scheduled_at)} · {t.name} ·{" "}
                      {platforms[t.platform]}
                    </p>
                    {t.post_url && (
                      <a href={t.post_url} target="_blank" rel="noreferrer">
                        查看作品
                      </a>
                    )}
                    {t.last_error && <p>{t.last_error}</p>}
                    {t.logs?.map((l: Row, i: number) => (
                      <p key={i}>
                        {date(l.time)} · {l.step} {l.message}
                      </p>
                    ))}
                    {t.status === "scheduled" && (
                      <Button
                        variant="outline"
                        onClick={() => act("cancel/" + t.id)}
                      >
                        取消排期并退回审核
                      </Button>
                    )}
                  </section>
                ))}
            </>
          )}
          {m === "analytics" && data.daily && (
            <Analytics data={data} aid={aid} picker={accountPicker} act={act} />
          )}
        </fieldset>
      )}
    </>
  );
}
function Draft({ d, act }: { d: Row; act: Action }) {
  const [title, setTitle] = useState(d.title || ""),
    [body, setBody] = useState(d.body || ""),
    [when, time] = useState(""),
    [subreddit, sub] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);
  const payload = { title, body, revision: d.revision };
  const changed = title !== d.title || body !== d.body;
  const plan = (now: boolean) => {
    if (
      confirm(
        "确认审核通过并" +
          (now ? "立即发布" : "安排发布") +
          "到 " +
          d.name +
          "？",
      )
    )
      act("approve/" + d.id, {
        revision: d.revision,
        scheduled_at: now ? null : new Date(when).toISOString(),
        subreddit,
      });
  };
  return (
    <section className="panel p-5 space-y-4">
      <div className="row">
        <h2>
          {d.name} · {platforms[d.platform]}
        </h2>
        <span className="chip">{statuses[d.status]}</span>
      </div>
      <p>原题　{d.source}</p>
      {d.breakdown && (
        <div className="bg-slate-50 p-4 rounded-lg whitespace-pre-wrap break-words">
          {Object.entries(d.breakdown).map(([k, v]) => (
            <p key={k}>
              {k}　{typeof v === "string" ? v : JSON.stringify(v)}
            </p>
          ))}
        </div>
      )}
      {d.status === "failed" && (
        <Button onClick={() => act("retry/" + d.id)}>重新生成</Button>
      )}
      {["review", "approved"].includes(d.status) && (
        <>
          <input
            value={title}
            readOnly={d.status !== "review"}
            onChange={(e) => setTitle(e.target.value)}
          />
          <textarea
            ref={ref}
            rows={9}
            value={body}
            readOnly={d.status !== "review"}
            onChange={(e) => setBody(e.target.value)}
          />
          <div className="flex gap-2 overflow-x-auto">
            {d.assets.map((f: Row) =>
              f.kind === "video" ? (
                <video
                  className="max-h-96"
                  key={f.id}
                  controls
                  src={"/api/studio/media/" + f.id}
                />
              ) : (
                <a
                  target="_blank"
                  key={f.id}
                  href={"/api/studio/media/" + f.id}
                >
                  <img
                    className="max-h-64 max-w-none"
                    alt="素材预览"
                    src={"/api/studio/media/" + f.id}
                  />
                </a>
              ),
            )}
          </div>
          {d.status === "review" && (
            <>
              <div className="flex gap-2 flex-wrap">
                <Button
                  variant="outline"
                  disabled={!changed}
                  onClick={() => act("drafts/" + d.id, payload, "PUT")}
                >
                  保存修改
                </Button>
                <Button
                  variant="outline"
                  onClick={() => {
                    const el = ref.current!,
                      selection = body.slice(
                        el.selectionStart,
                        el.selectionEnd,
                      );
                    if (!selection) return alert("请在正文选中需要改写的段落");
                    const instruction = prompt("请输入改写要求");
                    if (instruction)
                      act(
                        "drafts/" + d.id,
                        { ...payload, selection, instruction },
                        "PUT",
                      );
                  }}
                >
                  AI 重写选中段落
                </Button>
              </div>
              {changed && <p>修改后请先保存，媒体将重新渲染。</p>}
              {d.platform === "reddit" && (
                <input
                  placeholder="目标社区名（不含 r/）"
                  value={subreddit}
                  onChange={(e) => sub(e.target.value)}
                />
              )}
              <div className="border-t pt-4 flex gap-2 flex-wrap">
                <input
                  className="w-auto"
                  type="datetime-local"
                  value={when}
                  onChange={(e) => time(e.target.value)}
                />
                <Button
                  disabled={changed || !when || Date.parse(when) <= Date.now()}
                  variant="outline"
                  onClick={() => plan(false)}
                >
                  审核并排期
                </Button>
                <Button disabled={changed} onClick={() => plan(true)}>
                  审核并立即发布
                </Button>
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}
function Analytics({
  data,
  aid,
  picker,
  act,
}: {
  data: Row;
  aid: string;
  picker: React.ReactNode;
  act: Action;
}) {
  const history: Row[] = data.daily
    .filter((d: Row) => d.followers != null)
    .reverse();
  const max = Math.max(...history.map((d) => d.followers), 1);
  return (
    <>
      <div className="row">
        {picker}
        <Button onClick={() => act("reviews/" + aid)}>生成近七天复盘</Button>
      </div>
      <section className="panel p-5 space-y-4">
        <h2>粉丝增长</h2>
        {history.length ? (
          <div className="flex items-end gap-2 overflow-x-auto">
            {history.map((d) => (
              <div key={d.day} className="text-center muted">
                {d.followers}
                <div
                  className="w-9 mx-auto my-2 rounded-t bg-emerald-500"
                  style={{ height: (130 * d.followers) / max }}
                />
                {d.day.slice(5)}
              </div>
            ))}
          </div>
        ) : (
          <p>暂无粉丝记录</p>
        )}
        <details>
          <summary>录入账号日报</summary>
          <form
            className="grid gap-3 sm:grid-cols-2 mt-4"
            onSubmit={(e) => act("daily/" + aid, form(e))}
          >
            <label>
              日期
              <input name="day" type="date" required />
            </label>
            {fields(["followers", "views", "engagements"])}
            <Button>保存日报</Button>
          </form>
        </details>
      </section>
      <section className="panel p-5 space-y-4">
        <h2>作品互动率排行</h2>
        {!data.posts.length && <p>暂无已发布作品</p>}
        {data.posts.map((p: Row) => (
          <details key={p.task + p.window_hours} className="border-t pt-3">
            <summary>
              {p.title} · {p.window_hours ? p.window_hours + "h" : "待回收"} ·{" "}
              {p.rate == null ? "—" : p.rate + "%"}
            </summary>
            <p className="my-3">
              {Object.keys(metrics)
                .filter((k) => p[k] != null)
                .map((k) => metrics[k] + " " + p[k])
                .join("　")}
            </p>
            <form
              className="grid sm:grid-cols-3 gap-3"
              onSubmit={(e) => {
                const f = form(e);
                act("metrics/" + p.task, {
                  ...f,
                  window_hours: Number(f.window_hours),
                });
              }}
            >
              <label>
                回收窗口
                <select name="window_hours" defaultValue={p.window_hours || 24}>
                  <option value="24">24 小时</option>
                  <option value="72">72 小时</option>
                </select>
              </label>
              {fields(Object.keys(metrics).slice(0, 8))}
              <Button>补录真实数据</Button>
            </form>
          </details>
        ))}
      </section>
      {data.reviews.map((r: Row) => (
        <section className="panel p-5 space-y-4" key={r.id}>
          <h2>
            {r.period_start} 至 {r.period_end}
          </h2>
          <p>高表现共性　{r.strengths}</p>
          <p>低表现诊断　{r.diagnoses}</p>
          <p>调整建议　{r.suggestions}</p>
          <p>{r.suggested_keywords.join(" · ")}</p>
          <Button
            disabled={!!r.applied_at}
            onClick={() =>
              confirm("替换当前账号的定位关键词？") && act("apply/" + r.id)
            }
          >
            {r.applied_at ? "已采纳" : "采纳关键词"}
          </Button>
        </section>
      ))}
    </>
  );
}
