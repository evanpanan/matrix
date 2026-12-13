"use client";
import {
  AlertCircle,
  CircleCheck,
  LoaderCircle,
  RefreshCw,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { platforms, type Platform } from "@/lib/api";
import { cn } from "@/lib/utils";

export function PageTitle({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle: string;
  children?: React.ReactNode;
}) {
  return (
    <section className="flex flex-wrap items-center justify-between gap-4">
      <div>
        <h1 className="text-[26px] font-bold tracking-tight sm:text-[28px]">
          {title}
        </h1>
        <p className="mt-1.5 leading-6 text-muted-foreground">{subtitle}</p>
      </div>
      {children && (
        <div className="flex flex-wrap items-center gap-2">{children}</div>
      )}
    </section>
  );
}
export function Notice({
  children,
  error = false,
}: {
  children: React.ReactNode;
  error?: boolean;
}) {
  const Icon = error ? AlertCircle : CircleCheck;
  return (
    <div
      role={error ? "alert" : "status"}
      className={cn(
        "flex items-start gap-2 rounded-xl border p-3 text-[13px] leading-5",
        error
          ? "border-rose-200 bg-rose-50 text-rose-800"
          : "border-emerald-200 bg-emerald-50 text-emerald-900",
      )}
    >
      <Icon className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0 break-words">{children}</span>
    </div>
  );
}
export function LoadState({
  error,
  retry,
}: {
  error: string;
  retry: () => void;
}) {
  if (error)
    return (
      <div className="panel space-y-4 p-6">
        <Notice error>{error}</Notice>
        <Button variant="outline" onClick={retry}>
          <RefreshCw />
          重新加载
        </Button>
      </div>
    );
  return (
    <div
      role="status"
      className="panel flex min-h-56 items-center justify-center gap-3 p-6 text-slate-500"
    >
      <LoaderCircle className="size-4 animate-spin" />
      正在加载…
    </div>
  );
}
const badges: Record<Platform, [string, string]> = {
  wechat_mp: ["公", "bg-green-100 text-green-800"],
  wechat_channels: ["视", "bg-orange-100 text-orange-800"],
  douyin: ["抖", "bg-slate-900 text-white"],
  xiaohongshu: ["红", "bg-rose-100 text-rose-800"],
  x: ["X", "bg-zinc-950 text-white"],
  youtube: ["YT", "bg-red-100 text-red-800"],
  reddit: ["R", "bg-orange-100 text-orange-900"],
};
export function PlatformMark({
  platform,
  className,
}: {
  platform: Platform;
  className?: string;
}) {
  const [initial, color] = badges[platform] ?? [
    "·",
    "bg-slate-100 text-slate-600",
  ];
  return (
    <span
      aria-hidden="true"
      title={platforms[platform]}
      className={cn(
        "grid size-8 shrink-0 place-items-center rounded-[9px] text-[13px] font-bold",
        color,
        className,
      )}
    >
      {initial}
    </span>
  );
}
export function Confirm({
  title,
  description,
  confirm,
  loading,
  error,
  onConfirm,
  onCancel,
}: {
  title: string;
  description: string;
  confirm: string;
  loading: boolean;
  error: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="space-y-4">
      <DialogTitle className="pr-8 text-lg font-semibold">{title}</DialogTitle>
      <DialogDescription className="break-words leading-6 text-slate-600">
        {description}
      </DialogDescription>
      {error && <Notice error>{error}</Notice>}
      <div className="flex justify-end gap-2 pt-2">
        <Button variant="outline" disabled={loading} onClick={onCancel}>
          取消
        </Button>
        <Button variant="destructive" disabled={loading} onClick={onConfirm}>
          {loading && <LoaderCircle className="animate-spin" />}
          {confirm}
        </Button>
      </div>
    </div>
  );
}
import { DialogTitle, DialogDescription } from "@/components/ui/dialog";
