"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import {
  UsersRound,
  Eye,
  Heart,
  UserRoundPlus,
  Plus,
  ArrowUpRight,
  CalendarDays,
  ChevronRight,
} from "lucide-react";
import { api, Account, platforms, cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";

type Point = { day: string; views: number; engagements: number };
type Post = {
  name: string;
  platform: string;
  title: string;
  status: string;
  scheduled_at: string;
};
const colors = [
  "#10b981",
  "#5384f6",
  "#8b70eb",
  "#f8b44c",
  "#ef7182",
  "#39c6d8",
  "#64748b",
];
const labels: Record<string, string> = {
  published: "已发布",
  scheduled: "待发布",
  running: "发布中",
  cancelled: "已取消",
  failed: "失败",
  unknown: "待核实",
};
const demoPosts = [
  [
    "AI 效率研究所",
    "xiaohongshu",
    "5 个让工作效率翻倍的 AI 工具",
    "published",
    "今天 12:30",
  ],
  [
    "数字生活家",
    "douyin",
    "用 60 秒看懂多模态大模型",
    "scheduled",
    "今天 18:00",
  ],
  [
    "产品观察室",
    "wechat",
    "从用户反馈到产品迭代的三个关键步骤",
    "scheduled",
    "明天 09:00",
  ],
].map(([name, platform, title, status, scheduled_at]) => ({
  name,
  platform,
  title,
  status,
  scheduled_at,
}));
const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0);
function curve(v: number[], height: number, width: number, max: number) {
  const step = width / Math.max(1, v.length - 1),
    y = (n: number) => height - (height * n) / max;
  return v
    .map((n, i) =>
      i
        ? "C" +
          [
            (i - 0.5) * step,
            y(v[i - 1]),
            (i - 0.5) * step,
            y(n),
            i * step,
            y(n),
          ].join(" ")
        : "M0 " + y(n),
    )
    .join(" ");
}
export default function Home() {
  const [days, setDays] = useState(7),
    [demo, toggle] = useState<boolean>(),
    [accounts, set] = useState<Account[]>([]),
    [data, load] = useState<{ series: Point[]; posts: Post[] }>({
      series: [],
      posts: [],
    }),
    [err, error] = useState(""),
    [metric, select] = useState<"views" | "engagements">("views"),
    [hover, focus] = useState<number>();
  useEffect(() => {
    let live = true;
    Promise.all([api("accounts"), api("overview?days=" + days)])
      .then(([a, d]) => {
        if (live) {
          set(a);
          load(d);
          toggle((v) => v ?? !a.length);
          error("");
        }
      })
      .catch((e) => {
        if (live) {
          error(e.message);
          toggle((v) => v ?? true);
        }
      });
    return () => {
      live = false;
    };
  }, [days]);
  const series: Point[] = demo
    ? Array.from({ length: days }, (_, i) => {
        const day = new Date(
          Date.now() - (days - i - 1) * 86400000,
        ).toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });
        const views =
          days === 7
            ? [92000, 149000, 123400, 205000, 173000, 231000, 263200][i]
            : Math.round(117000 + Math.sin(i * 2) * 42000 + i * 4100);
        return {
          day,
          views,
          engagements: Math.round(views * (0.06 + (i % 3) * 0.014)),
        };
      })
    : data.series;
  const values = series.map((p) => p[metric] || 0),
    max = Math.max(4, Math.ceil(Math.max(0, ...values) / 4 / 1000) * 4000);
  const counts = Object.keys(platforms)
    .map((k, i) => ({
      k,
      n: demo
        ? [3, 2, 2, 3, 1, 1, 0][i]
        : accounts.filter((a) => a.platform === k).length,
      color: colors[i],
    }))
    .filter((a) => a.n);
  const total = sum(counts.map((c) => c.n));
  let angle = 0;
  const gradient = counts
    .map(
      ({ n, color }) =>
        color + " " + angle + "% " + (angle += (n / total) * 100) + "%",
    )
    .join(",");
  const cards = [
    ["矩阵账号", total, UsersRound, "+2", [2, 2, 4, 4, 6, 6, 8, 10]],
    [
      "粉丝总数",
      demo ? 186520 : sum(accounts.map((a) => a.followers || 0)),
      UserRoundPlus,
      "12.8%",
      [1, 3, 2, 5, 4, 7, 6, 9],
    ],
    [
      "总播放量",
      sum(series.map((s) => s.views || 0)),
      Eye,
      "24.6%",
      series.map((s) => s.views),
    ],
    [
      "互动总量",
      sum(series.map((s) => s.engagements || 0)),
      Heart,
      "18.2%",
      series.map((s) => s.engagements),
    ],
  ] as const;
  const posts = demo ? demoPosts : data.posts;
  return (
    <>
      <div className="row flex-wrap">
        <div>
          <h1>工作台概览</h1>
          <p className="mt-2">追踪矩阵增长与内容发布进度</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => toggle(!demo)}>
            {demo ? "退出示例" : "查看示例"}
          </Button>
          <Button asChild>
            <Link href="/accounts?new=1">
              <Plus size={17} />
              添加账号
            </Link>
          </Button>
        </div>
      </div>
      {err && (
        <p role="alert" className="text-amber-700">
          {err}，真实数据暂不可用
        </p>
      )}
      <div className="row">
        <div className="flex items-center gap-2">
          <span
            className={cn("chip", demo ? "bg-amber-50 text-amber-700" : "good")}
          >
            {demo === undefined ? "加载中" : demo ? "示例数据" : "我的矩阵"}
          </span>
          <span className="muted hidden sm:block">
            {demo ? "仅供预览，不写入数据库" : "账号与粉丝为当前快照"}
          </span>
        </div>
        <div className="flex gap-1 items-center">
          <CalendarDays size={16} className="mr-2 text-slate-400" />
          {[7, 30].map((d) => (
            <button
              key={d}
              onClick={() => setDays(d)}
              className={cn(
                "px-3 py-1.5 text-xs rounded-md",
                days === d
                  ? "bg-white shadow-sm border font-semibold"
                  : "text-slate-500",
              )}
            >
              近 {d} 天
            </button>
          ))}
        </div>
      </div>
      <div className="grid grid-cols-2 xl:grid-cols-4 gap-4">
        {cards.map(([name, n, Icon, delta, line], i) => (
          <div key={name} className="panel p-4 sm:p-5">
            <div className="row text-slate-500">
              {name}
              <span
                className={cn(
                  "rounded-lg p-2",
                  [
                    "good",
                    "bg-blue-50 text-blue-600",
                    "bg-violet-50 text-violet-600",
                    "bg-orange-50 text-orange-500",
                  ][i],
                )}
              >
                <Icon size={17} />
              </span>
            </div>
            <div className="font-bold tracking-tight text-xl sm:text-[27px] mt-3">
              {!demo &&
              ((i === 1 && !accounts.some((a) => a.followers != null)) ||
                (i > 1 && !series.length))
                ? "—"
                : n.toLocaleString("en-US")}
            </div>
            <div className="row mt-3">
              {demo ? (
                <span className="text-emerald-600 flex items-center text-xs">
                  <ArrowUpRight size={14} />
                  {delta}
                </span>
              ) : (
                <small>{i < 2 ? "当前" : "区间累计"}</small>
              )}
              {(demo || i > 1) && line.length > 1 && (
                <svg
                  viewBox="0 0 86 28"
                  className="w-[43%] max-w-24 overflow-visible"
                >
                  <path
                    d={curve([...line], 28, 86, Math.max(1, ...line))}
                    stroke={colors[i]}
                    strokeWidth="2"
                    fill="none"
                  />
                </svg>
              )}
            </div>
          </div>
        ))}
      </div>
      <div className="grid xl:grid-cols-[1.9fr_1fr] gap-5">
        <section className="panel p-6">
          <div className="row">
            <h2>数据趋势</h2>
            <select
              aria-label="指标"
              className="w-auto py-1.5 text-xs"
              value={metric}
              onChange={(e) => select(e.target.value as typeof metric)}
            >
              <option value="views">播放量</option>
              <option value="engagements">互动量</option>
            </select>
          </div>
          {series.length ? (
            <div
              className="relative mt-9 ml-12 mb-7 h-48"
              onMouseLeave={() => focus(undefined)}
              onMouseMove={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                focus(
                  Math.round(
                    ((e.clientX - r.left) / r.width) * (series.length - 1),
                  ),
                );
              }}
            >
              {[0, 1, 2, 3, 4].map((i) => (
                <div
                  key={i}
                  className="absolute w-full border-t border-dashed"
                  style={{ bottom: i * 25 + "%" }}
                >
                  <span className="absolute right-full mr-3 -top-2 muted">
                    {((max * i) / 4).toLocaleString("en-US")}
                  </span>
                </div>
              ))}
              <svg
                className="absolute inset-0 w-full h-full overflow-visible"
                viewBox="0 0 600 192"
                preserveAspectRatio="none"
              >
                <defs>
                  <linearGradient id="fill" x2="0" y2="1">
                    <stop stopColor="#10B981" stopOpacity=".23" />
                    <stop offset="1" stopColor="#10B981" stopOpacity=".01" />
                  </linearGradient>
                </defs>
                <path
                  d={curve(values, 192, 600, max) + " L600 192 H0Z"}
                  fill="url(#fill)"
                />
                <path
                  d={curve(values, 192, 600, max)}
                  stroke="#10B981"
                  strokeWidth="3"
                  fill="none"
                />
              </svg>
              {series.map((p, i) => (
                <div
                  key={p.day}
                  className="absolute h-full"
                  style={{
                    left: (i / Math.max(1, series.length - 1)) * 100 + "%",
                  }}
                >
                  {(i % Math.ceil(series.length / 7) === 0 ||
                    i === series.length - 1) && (
                    <span className="absolute top-full mt-3 -translate-x-1/2 muted">
                      {p.day.slice(5).replace("-", "/")}
                    </span>
                  )}
                  {(series.length <= 7 || hover === i) && (
                    <span
                      style={{ bottom: (values[i] / max) * 100 + "%" }}
                      className="absolute w-2.5 h-2.5 -translate-x-1/2 translate-y-1/2 border-2 border-emerald-500 bg-white rounded-full"
                    />
                  )}
                </div>
              ))}
              {hover !== undefined && series[hover] && (
                <span className="absolute top-0 left-0 bg-slate-900 text-white text-xs px-3 py-2 rounded-lg">
                  {series[hover].day} · {values[hover].toLocaleString()}
                </span>
              )}
            </div>
          ) : (
            <p className="text-center py-24">暂无每日指标</p>
          )}
        </section>
        <section className="panel p-6">
          <div className="row">
            <h2>平台分布</h2>
            <Link href="/accounts" className="muted flex items-center">
              管理账号
              <ChevronRight size={14} />
            </Link>
          </div>
          <div className="flex items-center justify-evenly gap-4 mt-6 min-h-56">
            <div
              className="aspect-square w-[48%] max-w-44 rounded-full grid place-items-center"
              style={{
                background: total
                  ? "conic-gradient(" + gradient + ")"
                  : "#f1f5f9",
              }}
            >
              <div className="rounded-full bg-white w-[73%] aspect-square grid place-content-center text-center">
                <b className="text-3xl">{total}</b>
                <small>账号总数</small>
              </div>
            </div>
            <div className="space-y-3">
              {counts.map((c) => (
                <div key={c.k} className="row text-xs">
                  <span className="flex gap-2 items-center">
                    <i
                      className="w-2 h-2 rounded-full"
                      style={{ background: c.color }}
                    />
                    {platforms[c.k]}
                  </span>
                  <b>{c.n}</b>
                </div>
              ))}
            </div>
          </div>
        </section>
      </div>
      <section className="panel overflow-hidden">
        <h2 className="p-6">最近发布任务</h2>
        <div className="overflow-auto">
          <table className="w-full">
            <thead>
              <tr>
                {["内容标题", "平台", "发布账号", "计划时间", "状态"].map(
                  (v) => (
                    <th key={v}>{v}</th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {posts.map((p, i) => (
                <tr key={i}>
                  <td className="font-medium">{p.title}</td>
                  <td>{platforms[p.platform]}</td>
                  <td>{p.name}</td>
                  <td>
                    {demo
                      ? p.scheduled_at
                      : new Date(p.scheduled_at).toLocaleString("zh-CN")}
                  </td>
                  <td>
                    <span
                      className={cn("chip", p.status === "published" && "good")}
                    >
                      {labels[p.status]}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!posts.length && <p className="p-10 text-center">暂无发布记录</p>}
      </section>
    </>
  );
}
