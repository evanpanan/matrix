"use client";
import { usePathname } from "next/navigation";
import Link from "next/link";
import {
  Layers,
  LayoutDashboard,
  UsersRound,
  Radar,
  Clapperboard,
  CalendarDays,
  ChartNoAxesCombined,
  Settings2,
  ChevronRight,
  PanelLeft,
  Building2,
} from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/utils";
const links = [
  ["工作台概览", LayoutDashboard, "/"],
  ["账号矩阵", UsersRound, "/accounts"],
  ["选题雷达", Radar, ""],
  ["内容工厂", Clapperboard, ""],
  ["发布日历", CalendarDays, ""],
  ["数据复盘", ChartNoAxesCombined, ""],
  ["全局配置", Settings2, "/settings"],
] as const;
export default function Shell({ children }: { children: React.ReactNode }) {
  const path = usePathname(),
    [open, set] = useState(false);
  return (
    <div className="flex min-h-screen">
      {open && (
        <button
          aria-label="关闭"
          className="fixed inset-0 bg-black/25 z-20 lg:hidden"
          onClick={() => set(false)}
        />
      )}
      <aside
        className={cn(
          "bg-white border-r w-56 fixed inset-y-0 z-30 flex flex-col p-4 lg:sticky lg:top-0 h-screen shrink-0",
          open ? "flex lg:hidden" : "hidden lg:flex",
        )}
      >
        <div className="flex gap-2.5 items-center font-bold text-xl tracking-tight px-2 h-10">
          <span className="grid place-items-center bg-emerald-500 rounded-xl w-9 h-9 text-white">
            <Layers size={23} />
          </span>
          OmniMedia
        </div>
        <div className="flex gap-2 items-center p-3 border rounded-lg mt-7 mb-3 bg-slate-50">
          <Building2 size={17} /> 我的矩阵空间
        </div>
        <nav>
          {links.map(([name, Icon, url], i) => (
            <div key={name}>
              {[0, 2, 6].includes(i) && (
                <div className="muted px-3 mb-2 mt-6">
                  {i === 0 ? "工作空间" : i === 2 ? "内容运营" : "系统管理"}
                </div>
              )}
              {url ? (
                <Link
                  onClick={() => set(false)}
                  href={url}
                  className={cn(
                    "flex items-center gap-3 p-3 rounded-lg mb-1 hover:bg-slate-50",
                    path === url
                      ? "bg-emerald-50 text-emerald-700 font-semibold"
                      : "text-slate-600",
                  )}
                >
                  <Icon size={18} />
                  {name}
                </Link>
              ) : (
                <div className="p-3 flex items-center gap-3 text-slate-400">
                  <Icon size={18} />
                  {name}
                  <small className="ml-auto text-[10px]">待开放</small>
                </div>
              )}
            </div>
          ))}
        </nav>
        <div className="mt-auto border-t pt-5 flex gap-3 items-center">
          <b className="bg-slate-900 text-white grid place-items-center rounded-full w-9 h-9">
            M
          </b>
          <div>
            管理员<p className="text-xs mt-1">本地工作空间</p>
          </div>
        </div>
      </aside>
      <div className="flex-1 min-w-0">
        <header className="flex items-center gap-3 border-b bg-white px-5 lg:px-8 h-16 text-slate-500">
          <button aria-label="切换导航" onClick={() => set(!open)}>
            <PanelLeft size={18} />
          </button>
          <span className="border-l pl-4">工作空间</span>
          <ChevronRight size={14} />
          <strong className="text-slate-900">
            {links.find((l) => l[2] === path)?.[0]}
          </strong>
          <span className="ml-auto muted hidden sm:block">
            OmniMedia Matrix Studio
          </span>
        </header>
        <main className="p-4 sm:p-7 xl:p-8 max-w-[1600px] mx-auto space-y-6">
          {children}
        </main>
      </div>
    </div>
  );
}
