"use client";
import Link from "next/link";
import { useRef, useState, type ReactNode } from "react";
import {
  ArrowRight,
  ExternalLink,
  LoaderCircle,
  RefreshCw,
} from "lucide-react";
import { Notice } from "@/components/common";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { message } from "@/lib/api";
import { safeLink, statusNames } from "@/lib/workflow";
import { cn } from "@/lib/utils";

export function useOperation() {
  const lock = useRef(false),
    [pending, setPending] = useState(""),
    [error, setError] = useState(""),
    [success, setSuccess] = useState("");
  const clear = () => {
    setError("");
    setSuccess("");
  };
  async function perform(key: string, fn: () => Promise<string | void>) {
    if (lock.current) return;
    lock.current = true;
    setPending(key);
    clear();
    try {
      setSuccess((await fn()) ?? "");
    } catch (e) {
      setError(message(e));
    } finally {
      setPending("");
      lock.current = false;
    }
  }
  return {
    pending,
    busy: !!pending,
    error,
    success,
    perform,
    clear,
    feedback: error ? (
      <Notice error>{error}</Notice>
    ) : success ? (
      <Notice>{success}</Notice>
    ) : null,
  };
}
export function Spin({ show }: { show: boolean }) {
  return show ? <LoaderCircle size={16} className="animate-spin" /> : null;
}
export function Refresh({
  onClick,
  loading,
}: {
  onClick: () => void;
  loading: boolean;
}) {
  return (
    <Button
      variant="outline"
      aria-label="刷新数据"
      onClick={onClick}
      disabled={loading}
    >
      <RefreshCw className={cn(loading && "animate-spin")} />
      刷新
    </Button>
  );
}
export function State({ status }: { status: string }) {
  return (
    <span
      className={cn(
        "inline-flex w-fit shrink-0 items-center rounded-md px-2 py-1 text-xs font-medium",
        ["published", "succeeded", "approved", "connected"].includes(status)
          ? "bg-emerald-50 text-emerald-800"
          : ["failed", "needs_reconciliation", "rejected", "expired"].includes(
                status,
              )
            ? "bg-rose-50 text-rose-800"
            : ["queued", "scheduled"].includes(status)
              ? "bg-blue-50 text-blue-800"
              : "bg-slate-100 text-slate-600",
      )}
    >
      {statusNames[status] ?? status}
    </span>
  );
}
export function NextLink({
  href,
  children,
}: {
  href: string;
  children: ReactNode;
}) {
  return (
    <Link
      className="inline-flex items-center gap-1 text-[13px] font-medium text-emerald-800 hover:underline"
      href={href}
    >
      {children}
      <ArrowRight size={14} />
    </Link>
  );
}
export function OpenLink({
  url,
  children,
}: {
  url?: string | null;
  children: ReactNode;
}) {
  const href = safeLink(url);
  return href ? (
    <a
      className="inline-flex items-center gap-1 text-[13px] font-medium text-emerald-800 hover:underline"
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      referrerPolicy="no-referrer"
    >
      {children}
      <ExternalLink size={13} />
    </a>
  ) : null;
}
export function Empty({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <section className="panel grid min-h-48 place-content-center gap-3 p-6 text-center">
      <h2 className="font-semibold">{title}</h2>
      <div className="text-[13px] leading-6 text-slate-600">{children}</div>
    </section>
  );
}
export function Drawer({
  title,
  description,
  busy,
  onClose,
  children,
}: {
  title: string;
  description: string;
  busy: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !busy) onClose();
      }}
    >
      <DialogContent
        side="right"
        locked={busy}
        onPointerDownOutside={(e) => e.preventDefault()}
      >
        <div className="border-b py-5 pl-5 pr-14 sm:pl-7">
          <DialogTitle className="text-lg font-semibold">{title}</DialogTitle>
          <DialogDescription className="hint mt-1">
            {description}
          </DialogDescription>
        </div>
        <div className="min-h-0 min-w-0 flex-1 space-y-5 overflow-y-auto p-5 sm:p-7">
          {children}
        </div>
      </DialogContent>
    </Dialog>
  );
}
export function Field({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <label className="field-label flex min-w-0 flex-col gap-2">
      {title}
      {children}
      {hint && <span className="hint font-normal">{hint}</span>}
    </label>
  );
}
export function TabBar<T extends string>({
  value,
  options,
  onSelect,
}: {
  value: T;
  options: Record<T, string>;
  onSelect: (tab: T) => void;
}) {
  return (
    <div
      role="group"
      aria-label="切换内容"
      className="inline-flex max-w-full flex-wrap gap-1 rounded-xl border bg-slate-100 p-1"
    >
      {(Object.keys(options) as T[]).map((k) => (
        <button
          key={k}
          type="button"
          aria-pressed={value === k}
          onClick={() => onSelect(k)}
          className={cn(
            "rounded-lg px-3 py-2 text-[13px] font-medium",
            value === k
              ? "bg-white text-foreground shadow-sm"
              : "text-slate-600 hover:bg-white/60",
          )}
        >
          {options[k]}
        </button>
      ))}
    </div>
  );
}
