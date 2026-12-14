"use client";
import { useState, type FormEvent } from "react";
import Image from "next/image";
import { ArrowRight, KeyRound, LoaderCircle, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";

export function SignIn() {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const secret = new FormData(form).get("secret");
    setError("");
    setBusy(true);
    try {
      const res = await fetch("/api/operator/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ secret }),
      });
      form.reset();
      if (res.status !== 204) {
        const data = await res.json().catch(() => null);
        setError(data?.detail || "登录未成功，请稍后再试。");
        setBusy(false);
        return;
      }
      const next = new URLSearchParams(window.location.search).get("next") ?? "";
      const paths = ["/radar", "/schedule", "/studio", "/analytics", "/accounts", "/settings"];
      window.location.replace(paths.includes(next) ? next : "/");
    } catch {
      setBusy(false);
      setError("无法连接工作台，请检查网络后再试。");
    }
  }
  return (
    <main className="grid min-h-dvh place-items-center px-4 py-8">
      <div className="w-full max-w-[410px]">
        <div className="mb-7 flex items-center justify-center gap-3">
          <Image src="/mark.svg" alt="" width={38} height={38} priority unoptimized />
          <div>
            <div className="text-xl font-bold leading-6 tracking-[-.04em]">OmniMedia</div>
            <div className="text-[10px] font-semibold tracking-[.16em] text-slate-500">MATRIX STUDIO</div>
          </div>
        </div>
        <section className="panel px-6 py-7 sm:px-8 sm:py-9">
          <h1 className="text-[22px] font-semibold tracking-tight">登录工作台</h1>
          <p className="mt-2 leading-6 text-slate-600">输入管理员生成的访问密钥，继续处理内容。</p>
          <form method="post" action="/api/operator/login" className="mt-7 space-y-4" onSubmit={login}>
            <label htmlFor="operator-key" className="field-label">访问密钥</label>
            <div className="relative !mt-2">
              <KeyRound size={17} className="absolute left-3 top-3.5 text-slate-500" aria-hidden />
              <input className="field h-11 pl-10 text-base" type="password" id="operator-key"
                name="secret" autoComplete="current-password" autoCapitalize="none"
                spellCheck={false} required disabled={busy} maxLength={128}
                aria-invalid={!!error} aria-describedby={error ? "key-error" : undefined} />
            </div>
            {error && <p role="alert" id="key-error" className="text-sm text-rose-700">{error}</p>}
            <Button className="w-full" type="submit" size="lg" disabled={busy}>
              {busy ? "正在验证" : "进入工作台"}
              {busy ? <LoaderCircle className="motion-safe:animate-spin" /> : <ArrowRight />}
            </Button>
          </form>
        </section>
        <p className="mt-5 flex items-center justify-center gap-2 text-xs text-slate-600">
          <ShieldCheck className="size-4 text-emerald-700" />
          私人工作区 · 登录后 8 小时自动过期
        </p>
      </div>
    </main>
  );
}
