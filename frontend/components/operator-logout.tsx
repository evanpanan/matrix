"use client";
import { useState } from "react";
import { LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";

export function Logout() {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function logout() {
    setBusy(true);
    setFailed(false);
    try {
      const res = await fetch("/api/operator/logout", { method: "POST", cache: "no-store" });
      if (res.status !== 204) throw Error();
      window.location.replace("/login");
    } catch {
      setBusy(false);
      setFailed(true);
    }
  }
  return (
    <div className="ml-auto flex flex-col items-end">
      <Button variant="ghost" size="icon" className="size-11"
        onClick={logout} disabled={busy} aria-label="退出登录" title="退出登录">
        <LogOut />
      </Button>
      {failed && <span className="text-xs text-rose-700" role="alert">退出失败，请重试</span>}
    </div>
  );
}
