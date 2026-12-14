"use client";
import Link from "next/link";
import {
  ArrowRight,
  CalendarClock,
  Check,
  ChevronRight,
  CircleDashed,
  Cpu,
  FileText,
  FilePenLine,
  Layers3,
  Plus,
  RefreshCw,
  UsersRound,
} from "lucide-react";
import { LoadState, PageTitle, PlatformMark } from "@/components/common";
import { Button } from "@/components/ui/button";
import { DecisionInbox } from "@/components/decision-inbox";
import { platformKeys, platforms, useResource, type Overview } from "@/lib/api";
import { cn, formatTime } from "@/lib/utils";

import { statusNames as stateNames } from "@/lib/workflow";
export default function OverviewPage() {
  const { data, error, refresh, loading } = useResource<Overview>("overview");
  const count = (p: string) =>
    data?.platform_counts.find((row) => row.platform === p)?.count ?? 0;
  const connected = platformKeys.filter((p) => count(p) > 0).length;
  const max = Math.max(1, ...platformKeys.map(count));
  const cards = [
    {
      label: "矩阵账号",
      value: data?.accounts_total ?? 0,
      Icon: UsersRound,
      caption: "覆盖 " + connected + " / 7 个平台",
    },
    {
      label: "模型场景",
      value: data?.llm_configs_total ?? 0,
      Icon: Cpu,
      caption: "可配置 3 个场景",
    },
    {
      label: "内容草稿",
      value: data?.drafts_total ?? 0,
      Icon: FilePenLine,
      caption: "工作区草稿",
    },
    {
      label: "待发布任务",
      value: data?.queued_tasks_total ?? 0,
      Icon: CalendarClock,
      caption: "已安排的任务",
    },
  ];
  const ready = (data?.llm_configs_total ?? 0) === 3;
  const steps = [
    {
      label: "建立账号档案",
      hint: "定义人设、目标受众和对标账号",
      done: !!data?.accounts_total,
      href: "/accounts",
      link: "管理账号",
    },
    {
      label: "配置模型场景",
      hint: "文案、视觉、复盘三个场景",
      done: ready,
      href: "/settings",
      link: "配置模型",
    },
  ];
  return (
    <>
      <PageTitle
        title="工作台概览"
        subtitle="查看矩阵覆盖、模型配置和内容队列。"
      >
        <Button
          variant="outline"
          aria-label="刷新数据"
          disabled={loading}
          onClick={refresh}
        >
          <RefreshCw className={cn(loading && "animate-spin")} />
          刷新
        </Button>
        <Button asChild>
          <Link href="/accounts?new=1">
            <Plus />
            添加账号
          </Link>
        </Button>
      </PageTitle>
      {!data ? (
        <LoadState error={error} retry={refresh} />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 xl:grid-cols-4 xl:gap-5">
            {cards.map(({ label, value, Icon, caption }, i) => (
              <section key={label} className="panel min-w-0 p-4 sm:p-5">
                <div className="flex items-center justify-between gap-1">
                  <h2 className="text-[13px] font-medium text-slate-600">
                    {label}
                  </h2>
                  <span
                    className={cn(
                      "grid size-8 shrink-0 place-items-center rounded-lg",
                      i < 2
                        ? "bg-emerald-50 text-emerald-700"
                        : "bg-slate-100 text-slate-600",
                    )}
                  >
                    <Icon size={17} strokeWidth={1.8} />
                  </span>
                </div>
                <p className="mb-1 mt-3 text-3xl font-semibold tabular-nums tracking-tight">
                  {value.toLocaleString("zh-CN")}
                </p>
                <p className="hint">{caption}</p>
              </section>
            ))}
          </div>
          {data.decisions && <DecisionInbox decisions={data.decisions} />}
          <div className="grid gap-5 xl:grid-cols-[1.3fr_1fr]">
            <section className="panel min-w-0 p-5 sm:p-6">
              <div className="mb-5 flex items-center justify-between">
                <h2 className="section-title">平台分布</h2>
                <Button asChild size="sm" variant="link" className="p-0">
                  <Link href="/accounts">
                    查看矩阵
                    <ArrowRight />
                  </Link>
                </Button>
              </div>
              <ul className="space-y-3">
                {platformKeys.map((p) => (
                  <li key={p} className="flex items-center gap-3">
                    <PlatformMark platform={p} className="size-7 text-xs" />
                    <span className="w-[5.6rem] shrink-0 text-[13px] text-slate-700">
                      {platforms[p]}
                    </span>
                    <div
                      className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100"
                      aria-hidden="true"
                    >
                      <div
                        className="h-full rounded-full bg-primary"
                        style={{ width: (count(p) / max) * 100 + "%" }}
                      />
                    </div>
                    <span className="w-9 text-right text-[13px] font-semibold tabular-nums">
                      {count(p)}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
            <section className="panel flex min-w-0 flex-col p-5 sm:p-6">
              <div className="mb-5 flex items-center justify-between gap-2">
                <h2 className="section-title">工作区设置</h2>
                <span className="rounded-md bg-emerald-50 px-2.5 py-1 text-xs font-semibold tabular-nums text-emerald-800">
                  {steps.filter((x) => x.done).length} / 2
                </span>
              </div>
              <div className="divide-y">
                {steps.map(({ label, hint, href, done, link }) => (
                  <Link
                    className="group flex items-center gap-3 rounded-sm py-5"
                    key={href}
                    href={href}
                    aria-label={link}
                  >
                    <span
                      className={cn(
                        "grid size-9 shrink-0 place-items-center rounded-full",
                        done
                          ? "bg-emerald-100 text-emerald-800"
                          : "bg-slate-100 text-slate-500",
                      )}
                    >
                      {done ? <Check size={18} /> : <CircleDashed size={18} />}
                    </span>
                    <div className="min-w-0 flex-1">
                      <span className="font-semibold group-hover:text-emerald-800">
                        {label}
                      </span>
                      <p className="hint mt-1">{hint}</p>
                    </div>
                    <ChevronRight
                      size={16}
                      className="shrink-0 text-slate-400 group-hover:text-emerald-800"
                    />
                  </Link>
                ))}
              </div>
              <div className="mt-auto flex gap-3 rounded-xl bg-slate-50 p-4 text-[13px] leading-6 text-slate-600">
                <Layers3 className="mt-1 size-4 shrink-0 text-slate-500" />
                <span>
                  从{" "}
                  <Link
                    href="/radar"
                    className="font-semibold text-emerald-800 underline underline-offset-4"
                  >
                    选题雷达
                  </Link>{" "}
                  加入创作队列。每条内容必须先审核，才能安排发布。
                </span>
              </div>
            </section>
          </div>
          <div className="grid gap-5 xl:grid-cols-2">
            <section className="panel p-5 sm:p-6">
              <Link
                className="section-title hover:text-emerald-800"
                href="/studio"
              >
                最近草稿 →
              </Link>
              {data.recent_drafts.length ? (
                <ul className="mt-3 divide-y">
                  {data.recent_drafts.map((d) => (
                    <li
                      key={d.id}
                      className="flex items-center justify-between gap-3 py-3"
                    >
                      <Link
                        className="min-w-0 truncate font-medium hover:text-emerald-800"
                        href={"/studio?draft=" + d.id}
                      >
                        {d.title}
                      </Link>
                      <span className="hint shrink-0">
                        {stateNames[d.status] ?? d.status} ·{" "}
                        {formatTime(d.updated_at)}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <Empty icon={FileText} text="暂时没有内容草稿" />
              )}
            </section>
            <section className="panel p-5 sm:p-6">
              <Link
                className="section-title hover:text-emerald-800"
                href="/schedule"
              >
                近期排期 →
              </Link>
              {data.upcoming_tasks.length ? (
                <ul className="mt-3 divide-y">
                  {data.upcoming_tasks.map((d) => (
                    <li
                      key={d.id}
                      className="flex items-center justify-between gap-3 py-3"
                    >
                      <Link className="flex min-h-11 items-center gap-2 rounded-sm hover:text-emerald-800" href={"/schedule?task=" + d.id}>
                        <PlatformMark platform={d.platform} />
                        {platforms[d.platform]}
                      </Link>
                      <span className="hint">
                        {stateNames[d.status] ?? d.status} ·{" "}
                        {formatTime(d.scheduled_at)}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <Empty icon={CalendarClock} text="暂时没有发布任务" />
              )}
            </section>
          </div>
        </>
      )}
    </>
  );
}
function Empty({ icon: Icon, text }: { icon: typeof FileText; text: string }) {
  return (
    <div className="flex h-28 flex-col items-center justify-center gap-3 text-slate-500">
      <Icon size={22} strokeWidth={1.6} />
      <span className="text-[13px]">{text}</span>
    </div>
  );
}
