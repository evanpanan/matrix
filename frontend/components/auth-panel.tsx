"use client";
import { Account, api } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { useState, useEffect } from "react";
export default function AuthPanel({
  a,
  refresh,
}: {
  a: Account;
  refresh: () => void;
}) {
  const [err, error] = useState(""),
    [image, show] = useState(""),
    [pending, wait] = useState(false);
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(async () => {
      try {
        const r = await api("studio/login/" + a.id);
        show(r.image || "");
        if (r.status === "active") {
          wait(false);
          refresh();
        }
      } catch (e) {
        error((e as Error).message);
        wait(false);
      }
    }, 3000);
    const limit = setTimeout(() => {
      wait(false);
      error("等待超时，请核对配置或重新扫码");
    }, 130000);
    return () => {
      clearInterval(timer);
      clearTimeout(limit);
    };
  }, [pending, a.id]);
  return (
    <details className="space-y-3">
      <summary className="cursor-pointer text-emerald-700">平台授权</summary>
      {["x", "youtube", "reddit"].includes(a.platform) ? (
        <form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            const f = e.currentTarget,
              v = new FormData(f);
            try {
              await api("studio/token/" + a.id, "POST", {
                token: v.get("token"),
                expires_at: v.get("expires")
                  ? new Date(String(v.get("expires"))).toISOString()
                  : null,
              });
              f.reset();
              error("");
              refresh();
            } catch (e) {
              error((e as Error).message);
            }
          }}
        >
          <input
            required
            name="token"
            type="password"
            placeholder="官方 OAuth 用户访问令牌"
            autoComplete="off"
          />
          <label>
            过期时间（如有）
            <input type="datetime-local" name="expires" />
          </label>
          <Button>验证身份并绑定</Button>
        </form>
      ) : (
        <>
          <Button
            disabled={pending}
            onClick={async () => {
              try {
                await api("studio/login/" + a.id, "POST", {});
                error("");
                show("");
                wait(true);
              } catch (e) {
                error((e as Error).message);
              }
            }}
          >
            {pending ? "等待扫码…" : "获取登录二维码"}
          </Button>
          {pending && image && (
            <img alt="登录二维码" src={"data:image/png;base64," + image} />
          )}
        </>
      )}
      {err && <p role="alert">{err}</p>}
    </details>
  );
}
