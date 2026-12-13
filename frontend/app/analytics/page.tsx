"use client";
import { useState } from "react";
import {
  ClipboardList,
  FileChartColumn,
  Import,
  PenLine,
  Save,
} from "lucide-react";
import { LoadState, PageTitle, PlatformMark } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import {
  Drawer,
  Empty,
  Field,
  NextLink,
  OpenLink,
  Refresh,
  Spin,
  TabBar,
  useOperation,
} from "@/components/workflow";
import {
  api,
  platforms,
  type Account,
  type Platform,
  useResource,
} from "@/lib/api";
import { dateTime, str, toggle } from "@/lib/workflow";
import { splitItems } from "@/lib/utils";

const labels = {
  impressions: "曝光",
  views: "播放",
  likes: "点赞",
  saves: "收藏",
  comments: "评论",
  shares: "分享",
  followers_gained: "涨粉",
  completion_rate: "完播率",
} as const;
type Metric = keyof typeof labels;
const keys = Object.keys(labels) as Metric[];
type Metrics = Record<Metric, number | null>;
type Snapshot = Metrics & {
  window_hours: number;
  captured_at: string;
  capture_status: string;
  source: string | null;
};
type Aggregate = {
  published_total: number;
  measured_total: number;
  totals: Metrics;
  coverage: Record<Metric, number>;
};
type Author = { account_id: string; display_name: string; platform: Platform };
type Post = Author & {
  publish_task_id: string;
  title: string;
  external_post_url: string;
  published_at: string;
  metrics: Snapshot[];
  due_windows: number[];
  engagement_rate: number | null;
};
type Trend = { date: string; totals: Metrics }[];
type Stats = Aggregate & {
  accounts: (Author & Aggregate)[];
  trend: Trend;
  posts: Post[];
  timezone: string;
};
type Review = {
  id: string;
  account_id: string | null;
  created_at: string;
  model: string;
  range_start: string;
  range_end: string;
  applied_at: string | null;
  suggested_keywords: string[];
  insights: {
    mode: "ai" | "descriptive";
    highlights: string[];
    diagnoses: string[];
    suggestions: string[];
  };
};
type Panel =
  | { page: "metric"; post: Post; hours: number }
  | { page: "review" | "import" }
  | { page: "apply"; report: Review; account: Account };
const percentage = (v: number | null | undefined) =>
  v == null ? "—" : (v * 100).toFixed(2) + "%";
const display = (key: Metric, v: number | null | undefined) =>
  v == null
    ? "—"
    : key === "completion_rate"
      ? percentage(v)
      : v.toLocaleString("zh-CN");
const latest = (p: Post) =>
  [...p.metrics].sort((a, b) => b.window_hours - a.window_hours)[0];
const columns = {
  highlights: "高表现共性",
  diagnoses: "问题诊断",
  suggestions: "下一步建议",
} as const;

export default function Analytics() {
  const [account, setAccount] = useState(""),
    [days, setDays] = useState(30),
    [selected, setSelected] = useState<string[]>([]),
    [tab, setTab] = useState<"posts" | "reports">("posts");
  const [panel, setPanel] = useState<Panel | null>(null),
    [ai, setAI] = useState(false);
  const authors = useResource<Account[]>("accounts"),
    stats = useResource<Stats>(
      "analytics?days=" + days + (account ? "&account_id=" + account : ""),
    ),
    reviews = useResource<Review[]>(
      "analytics/reviews" + (account ? "?account_id=" + account : ""),
    );
  const op = useOperation(),
    s = stats.data;
  const active = selected.filter((id) =>
    s?.posts.some((p) => p.publish_task_id === id),
  );
  const scope =
    authors.data?.find((a) => a.id === account)?.display_name ??
    (account ? "所选账号" : "全部账号");
  const refresh = () => {
    authors.refresh();
    stats.refresh();
    reviews.refresh();
  };
  const show = (p: Panel | null) => {
    op.clear();
    setPanel(p);
    setAI(false);
  };
  const select = (id: string) => {
    setAccount(id);
    setSelected([]);
    op.clear();
  };
  const done = (message: string) => {
    setPanel(null);
    refresh();
    return message;
  };
  return (
    <>
      <PageTitle
        title="数据与复盘"
        subtitle="按发布时间查看表现。每篇只计入最近一个时间窗的数据。"
      >
        <Refresh onClick={refresh} loading={stats.loading || op.busy} />
        <Button variant="outline" onClick={() => show({ page: "import" })}>
          <Import />
          导入指标
        </Button>
        <Button
          disabled={!s || stats.loading}
          onClick={() => show({ page: "review" })}
        >
          <FileChartColumn />
          生成复盘
        </Button>
      </PageTitle>
      {!panel && op.feedback}
      <div className="flex flex-wrap items-center gap-3">
        <select
          className="field w-full sm:w-64"
          aria-label="复盘账号"
          value={account}
          onChange={(e) => select(e.target.value)}
        >
          <option value="">全部账号</option>
          {authors.data?.map((a) => (
            <option key={a.id} value={a.id}>
              {platforms[a.platform]} · {a.display_name}
            </option>
          ))}
        </select>
        <select
          className="field w-full sm:w-40"
          aria-label="统计周期"
          value={days}
          onChange={(e) => {
            setSelected([]);
            setDays(Number(e.target.value));
            op.clear();
          }}
        >
          {[7, 30, 90, 180, 365].map((n) => (
            <option value={n} key={n}>
              近 {n} 天
            </option>
          ))}
        </select>
        {s && (
          <span className="hint sm:ml-auto">
            已发布 {s.published_total} 篇 · 已采集 {s.measured_total} 篇
          </span>
        )}
      </div>
      {authors.error && (
        <LoadState error={authors.error} retry={authors.refresh} />
      )}
      {!s ? (
        <LoadState retry={stats.refresh} error={stats.error} />
      ) : (
        <>
          <section className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {keys.map((k) => (
              <div key={k} className="panel min-w-0 p-4">
                <p className="hint">
                  {k === "completion_rate" ? "平均完播率" : labels[k]}
                </p>
                <p className="my-2 break-all text-xl font-semibold tabular-nums sm:text-2xl">
                  {display(k, s.totals[k])}
                </p>
                <p className="hint">覆盖 {s.coverage[k]} 篇</p>
              </div>
            ))}
          </section>
          <div className="grid min-w-0 items-start gap-5 xl:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
            <Growth points={s.trend} timezone={s.timezone} />
            <section className="panel min-w-0 p-5">
              <h2 className="section-title">账号表现</h2>
              <p className="hint mt-1">选择一个账号查看单独的增长趋势。</p>
              <div className="mt-4 max-h-60 divide-y overflow-y-auto">
                {s.accounts.map((a) => (
                  <button
                    className="flex w-full min-w-0 items-center gap-3 rounded-lg py-3 text-left hover:bg-slate-50"
                    key={a.account_id}
                    onClick={() => select(a.account_id)}
                  >
                    <PlatformMark platform={a.platform} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">
                        {a.display_name}
                      </span>
                      <span className="hint">
                        已回收 {a.measured_total} / {a.published_total} 篇
                      </span>
                    </span>
                    <span className="text-right text-[13px] tabular-nums">
                      涨粉{" "}
                      {display("followers_gained", a.totals.followers_gained)}
                      <span className="hint block">
                        曝光 {display("impressions", a.totals.impressions)}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
              {!s.accounts.length && (
                <NextLink href="/accounts">添加账号</NextLink>
              )}
            </section>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <TabBar
              options={{ posts: "单篇排行", reports: "复盘记录" }}
              value={tab}
              onSelect={(v) => {
                setTab(v);
                setSelected([]);
              }}
            />
            {active.length > 0 && (
              <>
                <p className="hint">已选 {active.length} 篇进行本次复盘</p>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setSelected([])}
                >
                  取消选择
                </Button>
                <Button size="sm" onClick={() => show({ page: "review" })}>
                  批量复盘
                </Button>
              </>
            )}
          </div>
          {tab === "posts" ? (
            !s.posts.length ? (
              <Empty title="当前范围内还没有已发布作品">
                完成发布并确认链接后，可在 24 / 72 小时回收数据。
                <br />
                <NextLink href="/schedule">查看发布日历</NextLink>
              </Empty>
            ) : (
              <section className="panel min-w-0 overflow-hidden">
                <p className="hint border-b bg-slate-50 p-4">
                  按互动率降序。互动率 =（点赞 + 评论）÷
                  曝光，缺少曝光时采用播放。未知指标用「—」表示。勾选可按批次复盘。
                </p>
                <ul className="divide-y">
                  {s.posts.map((p, i) => {
                    const id = p.publish_task_id,
                      fresh = latest(p);
                    return (
                      <li
                        key={id}
                        className="flex flex-wrap items-center gap-4 p-4 sm:p-5"
                      >
                        <input
                          type="checkbox"
                          aria-label={"复盘 " + p.title}
                          className="size-4 accent-emerald-700"
                          disabled={
                            stats.loading ||
                            (active.length >= 100 && !active.includes(id))
                          }
                          checked={active.includes(id)}
                          onChange={() => setSelected((old) => toggle(old, id))}
                        />
                        <div className="min-w-0 flex-1 basis-48">
                          <p className="hint">
                            {p.engagement_rate != null
                              ? "#" + (i + 1) + " · "
                              : ""}
                            {platforms[p.platform]} · {p.display_name} ·{" "}
                            {dateTime(p.published_at)}
                          </p>
                          <h3 className="my-1 font-semibold [overflow-wrap:anywhere]">
                            {p.title}
                          </h3>
                          <OpenLink url={p.external_post_url}>
                            查看作品
                          </OpenLink>
                        </div>
                        <div className="min-w-28">
                          <p className="text-base font-semibold tabular-nums">
                            {percentage(p.engagement_rate)}
                          </p>
                          <p className="hint">
                            {fresh
                              ? fresh.window_hours + "h 互动率"
                              : "尚未采集"}
                          </p>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {[24, 72].map((h) => {
                            const existing = p.metrics.some(
                                (m) => m.window_hours === h,
                              ),
                              due = p.due_windows.includes(h);
                            return (
                              <Button
                                variant={due ? "default" : "outline"}
                                size="sm"
                                key={h}
                                disabled={stats.loading || (!existing && !due)}
                                onClick={() =>
                                  show({ page: "metric", post: p, hours: h })
                                }
                              >
                                {h}h ·{" "}
                                {existing ? "查看" : due ? "补录" : "未到期"}
                              </Button>
                            );
                          })}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>
            )
          ) : !reviews.data ? (
            <LoadState error={reviews.error} retry={reviews.refresh} />
          ) : !reviews.data.length ? (
            <Empty title="还没有复盘记录">
              无需外部服务即可生成本地数据总结。
            </Empty>
          ) : (
            <div className="space-y-4">
              {reviews.data.map((r) => {
                const author = authors.data?.find((a) => a.id === r.account_id);
                return (
                  <article
                    key={r.id}
                    className="panel space-y-5 p-5 [overflow-wrap:anywhere]"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h2 className="section-title">
                          {r.insights.mode === "ai"
                            ? "AI 复盘"
                            : "本地数据总结"}
                        </h2>
                        <p className="hint mt-1">
                          {author?.display_name ??
                            (r.account_id ? "历史账号" : "矩阵")}{" "}
                          · {dateTime(r.range_start)} 至 {dateTime(r.range_end)}
                        </p>
                      </div>
                      <p className="hint">
                        {r.insights.mode === "ai" ? r.model + " · " : ""}
                        {dateTime(r.created_at)} 生成
                      </p>
                    </div>
                    <div className="grid gap-4 lg:grid-cols-3">
                      {(Object.keys(columns) as (keyof typeof columns)[]).map(
                        (k) => (
                          <section
                            className="rounded-xl bg-slate-50 p-4"
                            key={k}
                          >
                            <h3 className="mb-2 font-semibold">{columns[k]}</h3>
                            <ul className="list-disc space-y-2 pl-4 text-[13px] leading-6 text-slate-700">
                              {r.insights[k].map((line, i) => (
                                <li key={i}>{line}</li>
                              ))}
                            </ul>
                          </section>
                        ),
                      )}
                    </div>
                    {author && (
                      <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
                        <p className="hint">
                          {r.insights.mode === "ai"
                            ? "建议关键词"
                            : "复盘时的关键词"}
                          ：{r.suggested_keywords.join("、") || "未提供"}
                        </p>
                        {r.applied_at ? (
                          <span className="text-[13px] text-emerald-800">
                            已于 {dateTime(r.applied_at)} 应用
                          </span>
                        ) : (
                          <Button
                            disabled={reviews.loading}
                            variant="outline"
                            onClick={() =>
                              show({
                                page: "apply",
                                report: r,
                                account: author,
                              })
                            }
                          >
                            <PenLine />
                            调整账号定位
                          </Button>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </>
      )}
      {panel?.page === "metric" && (
        <MetricEditor
          post={panel.post}
          hours={panel.hours}
          onClose={() => show(null)}
          done={() => {
            setPanel(null);
            refresh();
          }}
        />
      )}
      {panel?.page === "import" && (
        <Drawer
          title="批量导入指标"
          description="仅支持已到期的 24 / 72 小时数据。相同任务和时间窗会更新，提交前请核对。每次最多 100 项，64 KiB。"
          busy={op.busy}
          onClose={() => show(null)}
        >
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              void op.perform("import", async () => {
                let items;
                try {
                  items = JSON.parse(str(f, "items"));
                } catch {
                  throw Error("请提供有效的 JSON 数组。");
                }
                if (
                  !Array.isArray(items) ||
                  !items.length ||
                  items.length > 100
                )
                  throw Error("一次可导入 1–100 项。");
                const r = await api<{ imported: number }>(
                  "analytics/metrics/import",
                  "POST",
                  { items },
                );
                return done("已导入 " + r.imported + " 项指标。");
              });
            }}
          >
            <Field
              title="JSON 数组"
              hint="省略字段保持原值，null 清空。completion_rate 填 0–1 之间的小数。"
            >
              <Textarea
                required
                rows={8}
                name="items"
                placeholder={
                  '[{"publish_task_id":"任务 ID","window_hours":24,"views":1200}]'
                }
              />
            </Field>
            <details>
              <summary className="cursor-pointer text-[13px]">
                查看当前作品任务 ID 与可用字段
              </summary>
              <p className="hint my-2">
                {keys.map((k) => k + " " + labels[k]).join(" · ")}
              </p>
              {s?.posts.map((p) => (
                <div
                  key={p.publish_task_id}
                  className="break-all border-b py-2 text-[13px]"
                >
                  {p.title}
                  <code className="hint block">{p.publish_task_id}</code>
                </div>
              ))}
            </details>
            {op.feedback}
            <Button type="submit" disabled={op.busy}>
              <Spin show={op.busy} />
              确认导入
            </Button>
          </form>
        </Drawer>
      )}
      {panel?.page === "review" && (
        <Drawer
          title="生成复盘"
          description={
            scope +
            " · 近 " +
            days +
            " 天 · " +
            (active.length
              ? "已勾选 " + active.length + " 篇"
              : "全部已发布作品")
          }
          busy={op.busy}
          onClose={() => show(null)}
        >
          <Field title="复盘方式">
            <select
              className="field"
              disabled={op.busy}
              value={ai ? "ai" : "local"}
              onChange={(e) => setAI(e.target.value === "ai")}
            >
              <option value="local">本地数据总结</option>
              <option value="ai">AI 复盘模型</option>
            </select>
          </Field>
          <p className="hint">
            {ai
              ? "将向配置的复盘模型发送标题、汇总指标和相关关键词，可能产生费用。"
              : "本地仅分析现有指标，不调用外部模型。"}
            报告不会自动修改账号定位。
          </p>
          {op.feedback}
          <Button
            disabled={op.busy}
            onClick={() =>
              void op.perform("report", async () => {
                await api<Review>("analytics/reviews", "POST", {
                  account_id: account || undefined,
                  days,
                  use_ai: ai,
                  publish_task_ids: active.length ? active : undefined,
                });
                setTab("reports");
                setSelected([]);
                return done("复盘报告已生成。");
              })
            }
          >
            <Spin show={op.busy} />
            <ClipboardList />
            {ai ? "调用模型生成复盘" : "生成本地总结"}
          </Button>
        </Drawer>
      )}
      {panel?.page === "apply" && (
        <Drawer
          title="调整账号定位"
          description={
            platforms[panel.account.platform] +
            " · " +
            panel.account.display_name +
            "。确认后会替换当前账号关键词，后续匹配将使用新定位。"
          }
          busy={op.busy}
          onClose={() => show(null)}
        >
          <p className="hint">现有定位：{panel.account.keywords.join("、")}</p>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              const keywords = splitItems(
                str(new FormData(e.currentTarget), "keywords"),
              );
              void op.perform("apply", async () => {
                if (
                  keywords.length < 3 ||
                  keywords.length > 5 ||
                  keywords.some((k) => k.length > 40) ||
                  new Set(keywords.map((k) => k.toLowerCase())).size !==
                    keywords.length
                )
                  throw Error("请填写 3–5 个不同的关键词，每个最多 40 字。");
                if (keywords.join("、") === panel.account.keywords.join("、"))
                  throw Error("定位尚未变化。");
                await api(
                  "analytics/reviews/" + panel.report.id + "/apply",
                  "POST",
                  { confirm: true, keywords },
                );
                return done("已更新该账号定位。");
              });
            }}
          >
            <Field title="新关键词" hint="3–5 个，逗号分隔。">
              <Input
                name="keywords"
                required
                defaultValue={panel.report.suggested_keywords.join("、")}
              />
            </Field>
            {op.feedback}
            <Button disabled={op.busy} type="submit">
              <Spin show={op.busy} />
              确认替换关键词
            </Button>
          </form>
        </Drawer>
      )}
    </>
  );
}

function MetricEditor({
  post,
  hours,
  done,
  onClose,
}: {
  post: Post;
  hours: number;
  done: () => void;
  onClose: () => void;
}) {
  const op = useOperation(),
    before = post.metrics.find((m) => m.window_hours === hours);
  return (
    <Drawer
      title={hours + " 小时指标"}
      description={
        platforms[post.platform] +
        " · " +
        post.display_name +
        " · " +
        post.title
      }
      busy={op.busy}
      onClose={onClose}
    >
      <p className="hint">
        {before
          ? "上次采集：" +
            dateTime(before.captured_at) +
            "。清空原值会删除该项记录。"
          : "请按对应时间窗填写累计数据，未知项留空，不要填零。"}
      </p>
      <OpenLink url={post.external_post_url}>查看已发布作品</OpenLink>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          void op.perform("save", async () => {
            const body: Partial<Metrics> = {};
            for (const k of keys) {
              const raw = str(data, k),
                num = raw
                  ? Number(raw) / (k === "completion_rate" ? 100 : 1)
                  : null;
              if (num !== (before?.[k] ?? null)) body[k] = num;
            }
            if (!Object.keys(body).length) throw Error("尚未修改任何数据。");
            await api("analytics/metrics", "POST", {
              ...body,
              publish_task_id: post.publish_task_id,
              window_hours: hours,
            });
            done();
          });
        }}
      >
        <fieldset disabled={op.busy} className="grid grid-cols-2 gap-4">
          {keys.map((k) => (
            <Field
              key={k}
              title={labels[k] + (k === "completion_rate" ? " (%)" : "")}
            >
              <Input
                name={k}
                type="number"
                min={0}
                max={k === "completion_rate" ? 100 : Number.MAX_SAFE_INTEGER}
                step={k === "completion_rate" ? "any" : 1}
                defaultValue={
                  before?.[k] == null
                    ? ""
                    : k === "completion_rate"
                      ? Number((before[k] * 100).toFixed(8))
                      : before[k]
                }
                placeholder="未知"
              />
            </Field>
          ))}
        </fieldset>
        {op.feedback}
        <Button disabled={op.busy} type="submit">
          <Spin show={op.busy} />
          <Save />
          保存指标
        </Button>
      </form>
    </Drawer>
  );
}
function Growth({ points, timezone }: { points: Trend; timezone: string }) {
  const [metric, setMetric] = useState<Metric>("followers_gained");
  const values = points.filter((d) => d.totals[metric] != null),
    max = Math.max(1, ...values.map((d) => d.totals[metric] ?? 0));
  const first = Date.parse(points[0]?.date),
    last = Date.parse(points.at(-1)?.date ?? "");
  const x = (d: string) =>
    first === last
      ? 300
      : 10 + (580 * (Date.parse(d) - first)) / (last - first);
  const y = (num: number) => 142 - (130 * num) / max;
  return (
    <section className="panel min-w-0 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="section-title">增长趋势</h2>
        <select
          aria-label="趋势指标"
          className="field w-36"
          value={metric}
          onChange={(e) => setMetric(e.target.value as Metric)}
        >
          {keys.map((k) => (
            <option key={k} value={k}>
              {labels[k]}
            </option>
          ))}
        </select>
      </div>
      <p className="hint mt-2">按作品发布日期汇总 · {timezone}</p>
      {!values.length ? (
        <div className="grid min-h-44 place-items-center text-[13px] text-slate-500">
          暂无{labels[metric]}数据
        </div>
      ) : (
        <>
          <p className="hint mt-4">{display(metric, max)}</p>
          <svg
            role="img"
            aria-label={labels[metric] + "趋势，按发布日期汇总"}
            viewBox="0 0 600 154"
            className="w-full"
          >
            {[12, 77, 142].map((v) => (
              <line
                x1="10"
                x2="590"
                y1={v}
                y2={v}
                key={v}
                stroke="#E2E8F0"
                strokeDasharray="4 4"
              />
            ))}
            <path
              fill="none"
              stroke="#10B981"
              strokeWidth="3"
              strokeLinejoin="round"
              d={points
                .map((p, i) =>
                  p.totals[metric] == null
                    ? ""
                    : (i && points[i - 1].totals[metric] != null ? "L" : "M") +
                      x(p.date) +
                      " " +
                      y(p.totals[metric]),
                )
                .join(" ")}
            />
            {values.map((d) => (
              <circle
                cx={x(d.date)}
                cy={y(d.totals[metric]!)}
                r={values.length > 60 ? 2 : 5}
                key={d.date}
                fill="#047857"
                stroke="white"
              >
                <title>
                  {d.date + " · " + display(metric, d.totals[metric])}
                </title>
              </circle>
            ))}
          </svg>
          <div className="hint flex justify-between">
            <span>{points[0].date}</span>
            <span>{points.at(-1)?.date}</span>
          </div>
          <details className="mt-3 text-[13px]">
            <summary className="cursor-pointer text-emerald-800">
              查看每日数字
            </summary>
            <dl className="mt-2 max-h-44 overflow-y-auto">
              {points.map((d) => (
                <div
                  className="flex justify-between border-t py-2"
                  key={d.date}
                >
                  <dt>{d.date}</dt>
                  <dd>{display(metric, d.totals[metric])}</dd>
                </div>
              ))}
            </dl>
          </details>
        </>
      )}
    </section>
  );
}
