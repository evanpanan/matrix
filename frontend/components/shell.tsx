"use client";
import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, useEffect } from "react";
import { Logout } from "@/components/operator-logout";
import {
  BrainCircuit,
  CalendarDays,
  ChartNoAxesCombined,
  ChevronRight,
  FolderPen,
  LayoutDashboard,
  Menu,
  Radar,
  Settings2,
  UsersRound,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

const nav = [
  { href: "/", text: "工作台概览", Icon: LayoutDashboard },
  { href: "/accounts", text: "账号矩阵", Icon: UsersRound },
  { href: "/settings", text: "模型配置", Icon: Settings2 },
];
const workflow = [
  { href: "/radar", text: "选题雷达", Icon: Radar },
  { href: "/studio", text: "内容工厂", Icon: FolderPen },
  { href: "/schedule", text: "发布日历", Icon: CalendarDays },
  { href: "/analytics", text: "数据复盘", Icon: ChartNoAxesCombined },
];
function Navigation({ onClose, privateMode, publicMode }: { onClose?: () => void; privateMode: boolean; publicMode: boolean }) {
  const pathname = usePathname();
  return (
    <>
      <Link
        href="/"
        onClick={onClose}
        className="mb-9 flex w-fit items-center gap-3 rounded-lg px-1"
      >
        <Image
          src="/mark.svg"
          width={39}
          height={39}
          alt=""
          priority
          unoptimized
        />
        <span className="flex flex-col">
          <span className="text-xl font-bold leading-6 tracking-[-.04em]">
            OmniMedia
          </span>
          <span className="text-[10px] font-semibold tracking-[.16em] text-slate-500">
            MATRIX STUDIO
          </span>
        </span>
      </Link>
      <nav aria-label="主导航" className="min-h-0 flex-1 overflow-y-auto">
        <div className="eyebrow mb-3 px-3">{publicMode ? "公开工作台" : "工作空间"}</div>
        <div className="space-y-1">
          {(publicMode ? nav.slice(0, 1) : nav).map(({ href, text, Icon }) => (
            <Link
              key={href}
              href={href}
              onClick={onClose}
              aria-current={pathname === href ? "page" : undefined}
              className={cn(
                "flex h-11 items-center gap-3 rounded-lg px-3 font-medium transition-colors",
                pathname === href
                  ? "bg-emerald-50 text-emerald-800"
                  : "text-slate-600 hover:bg-slate-50 hover:text-slate-900",
              )}
            >
              <Icon size={18} strokeWidth={1.8} />
              {text}
            </Link>
          ))}
        </div>
        <div className="eyebrow mb-3 mt-8 flex items-center justify-between border-t px-3 pt-6">
          内容流程
        </div>
        <div className="space-y-1">
          {(publicMode ? workflow.slice(0, 1) : workflow).map(({ href, Icon, text }) => (
            <Link
              key={href}
              href={href}
              onClick={onClose}
              aria-current={href === pathname ? "page" : undefined}
              className={cn(
                "flex h-11 items-center gap-3 rounded-lg px-3 font-medium transition-colors",
                href === pathname
                  ? "bg-emerald-50 text-emerald-800"
                  : "text-slate-600 hover:bg-slate-50 hover:text-slate-900",
              )}
            >
              <Icon size={18} strokeWidth={1.8} />
              {text}
            </Link>
          ))}
        </div>
      </nav>
      <div className="mt-4 flex shrink-0 items-center gap-3 border-t px-1 pt-5">
        <span className="grid size-9 place-items-center rounded-lg bg-slate-100 text-slate-700">
          <BrainCircuit size={20} />
        </span>
        <div>
          <div className="text-[13px] font-medium">{publicMode ? "公开浏览" : privateMode ? "私人工作区" : "本地工作区"}</div>
          <p className="hint">{publicMode ? "仅开放选题雷达" : "单用户模式"}</p>
        </div>
        {privateMode && <Logout />}
      </div>
    </>
  );
}
export function Shell({ children, privateMode, publicMode }: { children: React.ReactNode; privateMode: boolean; publicMode: boolean }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!privateMode) return;
    const recheck = (event: PageTransitionEvent) => {
      if (event.persisted) window.location.reload();
    };
    window.addEventListener("pageshow", recheck);
    return () => window.removeEventListener("pageshow", recheck);
  }, [privateMode]);
  if (pathname === "/login") return <>{children}</>;
  return (
    <>
      <a
        className="sr-only focus:not-sr-only focus:fixed focus:left-5 focus:top-4 focus:z-50 focus:bg-white"
        href="#content"
      >
        跳到主要内容
      </a>
      <aside className="fixed inset-y-0 left-0 hidden w-[224px] flex-col border-r bg-white px-4 py-6 lg:flex xl:w-[238px] xl:px-5">
        <Navigation privateMode={privateMode} publicMode={publicMode} />
      </aside>
      <div className="lg:pl-[224px] xl:pl-[238px]">
        <header className="flex h-16 items-center gap-2 border-b bg-white px-4 sm:px-8 xl:px-10">
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
              <Button
                aria-label="打开导航"
                variant="ghost"
                size="icon"
                className="-ml-2 lg:hidden"
              >
                <Menu />
              </Button>
            </DialogTrigger>
            <DialogContent side="left" className="px-5 py-6">
              <DialogTitle className="sr-only">主导航</DialogTitle>
              <DialogDescription className="sr-only">
                {publicMode ? "打开概览与公开选题雷达。" : "打开工作台、账号矩阵与模型配置页面。"}
              </DialogDescription>
              <Navigation privateMode={privateMode} publicMode={publicMode} onClose={() => setOpen(false)} />
            </DialogContent>
          </Dialog>
          <Link
            href="/"
            className="hidden text-[13px] text-slate-500 hover:text-slate-800 sm:inline"
          >
            工作空间
          </Link>
          <ChevronRight size={14} className="hidden text-slate-400 sm:inline" />
          <span className="font-medium">
            {[...nav, ...workflow].find((n) => n.href === pathname)?.text ??
              "OmniMedia"}
          </span>
          <span className="ml-auto rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-600">
            {publicMode ? "公开浏览" : "审核后发布"}
          </span>
        </header>
        <main
          id="content"
          className="mx-auto w-full max-w-[1480px] space-y-6 px-4 py-6 sm:px-8 sm:py-8 xl:px-10"
        >
          {publicMode && ["/accounts", "/analytics", "/schedule", "/settings", "/studio"].includes(pathname) ? (
            <section className="panel p-6 sm:p-8">
              <h1 className="text-2xl font-semibold">此功能需要私有工作台</h1>
              <p className="my-4 text-sm leading-6 text-slate-600">当前站点只开放公开选题。账号、稿件和排期不会在这里显示。</p>
              <Button asChild><Link href="/radar">查看公开选题</Link></Button>
            </section>
          ) : children}
        </main>
      </div>
    </>
  );
}
