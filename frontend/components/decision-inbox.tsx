import Link from "next/link";
import { ArrowRight, Check, CircleAlert, ClipboardCheck, Send } from "lucide-react";
import type { DecisionKind, Overview } from "@/lib/api";
import { formatTime } from "@/lib/utils";
import { PlatformMark } from "@/components/common";

const categories = [
  {
    kind: "reconcile",
    label: "发布待核对",
    hint: "先查平台有没有发出，再登记结果。",
    href: "/schedule",
    tone: "bg-amber-50 text-amber-900",
    icon: CircleAlert,
  },
  {
    kind: "review",
    label: "草稿待审核",
    hint: "看完当前版本，再批准排期。",
    href: "/studio",
    tone: "bg-emerald-50 text-emerald-900",
    icon: ClipboardCheck,
  },
  {
    kind: "handoff",
    label: "人工发布已到点",
    hint: "在官方后台发布，再回填作品。",
    href: "/schedule",
    tone: "bg-slate-100 text-slate-700",
    icon: Send,
  },
] as const satisfies readonly {
  kind: DecisionKind;
  label: string;
  hint: string;
  href: string;
  tone: string;
  icon: typeof CircleAlert;
}[];

export function DecisionInbox({ decisions }: { decisions: Overview["decisions"] }) {
  const active = categories.filter(({ kind }) => decisions[kind] > 0);
  const total = active.reduce((n, { kind }) => n + decisions[kind], 0);
  return (
    <section aria-labelledby="decision-heading" className="panel min-w-0 p-4 sm:p-6">
      <div className="mb-4 flex items-start justify-between gap-3">
        <div>
          <h2 id="decision-heading" className="section-title">待我处理</h2>
          <p className="hint mt-1">只显示需要你确认或操作的事项。</p>
        </div>
        <span className="shrink-0 rounded-md bg-slate-100 px-2.5 py-1 text-xs font-semibold tabular-nums text-slate-700">
          {total} 项
        </span>
      </div>
      {active.length ? (
        <div className="grid gap-3 xl:grid-cols-3">
          {active.map(({ kind, label, hint, href, tone, icon: Icon }) => (
            <div key={kind} className="min-w-0 rounded-xl border border-slate-200 px-3 py-3 sm:px-4">
              <div className="flex items-center gap-2.5">
                <span className={`grid size-8 shrink-0 place-items-center rounded-lg ${tone}`}><Icon size={16} aria-hidden /></span>
                <h3 className="min-w-0 flex-1 text-sm font-semibold">{label}</h3>
                <span className="text-sm font-semibold tabular-nums text-slate-600">{decisions[kind]}</span>
              </div>
              <p className="hint mb-2 mt-2">{hint}</p>
              <ul className="divide-y divide-slate-100">
                {decisions.items.filter((item) => item.kind === kind).map((item) => (
                  <li key={item.id} className="min-w-0">
                    <Link
                      href={href + (kind === "review" ? "?draft=" : "?task=") + item.id}
                      className="group flex min-h-11 min-w-0 items-center gap-2 rounded-md px-1 py-2 text-sm hover:bg-slate-50 hover:text-emerald-800"
                    >
                      <PlatformMark platform={item.platform} className="size-6 shrink-0 text-xs" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{item.title}</span>
                        <span className="hint">{formatTime(item.timestamp)}</span>
                      </span>
                      <ArrowRight className="size-3.5 shrink-0 text-slate-500 group-hover:text-emerald-800" aria-hidden />
                    </Link>
                  </li>
                ))}
              </ul>
              {decisions[kind] > 4 && <Link href={href} className="inline-flex min-h-11 items-center text-xs font-semibold text-emerald-800 hover:underline">查看全部{label}</Link>}
            </div>
          ))}
        </div>
      ) : (
        <div className="flex min-h-14 items-center gap-2.5 rounded-xl bg-slate-50 px-3 text-sm text-slate-600">
          <Check size={17} className="text-emerald-700" aria-hidden />
          暂无待处理事项。
        </div>
      )}
    </section>
  );
}
