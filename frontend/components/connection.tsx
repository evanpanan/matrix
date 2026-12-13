"use client";
import { useState } from "react";
import { KeyRound, ShieldCheck } from "lucide-react";
import { LoadState } from "@/components/common";
import {
  Drawer,
  Field,
  OpenLink,
  Spin,
  useOperation,
} from "@/components/workflow";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, platforms, useResource, type Account } from "@/lib/api";
import { type Connection, iso, str } from "@/lib/workflow";
import { authorizationLink } from "@/lib/authorization.mjs";

export function ConnectionPanel({
  account,
  onClose,
  saved,
}: {
  account: Account;
  onClose: () => void;
  saved: (result: string) => void;
}) {
  const op = useOperation(),
    [disconnect, setDisconnect] = useState(false),
    [community, setCommunity] = useState<string | null>(null);
  const root = "accounts/" + account.id,
    url = root + "/connection",
    { data, error, refresh } = useResource<Connection>(url);
  const reddit = account.platform === "reddit",
    subreddit = reddit
      ? (community ?? data?.subreddit ?? "").trim()
      : undefined;
  return (
    <Drawer
      title="平台授权"
      description={
        platforms[account.platform] +
        " · " +
        account.display_name +
        " · " +
        account.handle
      }
      busy={op.busy}
      onClose={onClose}
    >
      {!data ? (
        <LoadState error={error} retry={refresh} />
      ) : (
        <>
          <div className="space-y-1 rounded-xl bg-slate-50 p-4 leading-6 [overflow-wrap:anywhere]">
            <p className="font-semibold">
              {
                {
                  connected: "已授权",
                  unconnected: "未授权",
                  expired: "授权已过期",
                }[data.auth_status]
              }
              {data.identity && " · " + data.identity}
            </p>
            {data.expires_at && (
              <p className="hint">
                有效期至 {new Date(data.expires_at).toLocaleString("zh-CN")}
              </p>
            )}
            {data.expires_at &&
              data.auth_status === "connected" &&
              Date.parse(data.expires_at) - Date.now() < 86400000 && (
                <p className="text-[13px] text-amber-900">
                  授权已到期或将在 24 小时内到期，请及时重新授权。
                </p>
              )}
            <OpenLink url={data.dashboard_url}>打开平台创作中心</OpenLink>
          </div>
          {!data.official_supported ? (
            <p className="leading-7 text-slate-600">
              此平台采用人工交接。排期到期后，在官方创作中心登录并发布，再回到发布日历补录作品链接。工作台不会代为登录或保存此平台的
              Cookie。
            </p>
          ) : (
            <>
              <p className="hint">
                授权时会向官方接口核对账号 ID。绑定本身不会发帖。
                {data.official_enabled
                  ? "安排自动发布时仍需逐次确认。"
                  : "管理员尚未启用自动发布，仍可人工交接。"}
              </p>
              {reddit && (
                <Field title="目标社区" hint="填写社区名称，如 programming。">
                  <Input
                    disabled={op.busy}
                    value={community ?? data.subreddit ?? ""}
                    onChange={(e) => setCommunity(e.target.value)}
                    maxLength={24}
                  />
                </Field>
              )}
              <Button
                disabled={op.busy || (reddit && !subreddit)}
                onClick={() =>
                  void op.perform("oauth", async () => {
                    const { authorization_url } = await api<{
                      authorization_url: string;
                    }>(root + "/oauth/start", "POST", { subreddit });
                    window.location.assign(
                      authorizationLink(account.platform, authorization_url),
                    );
                  })
                }
              >
                <Spin show={op.pending === "oauth"} />
                <ShieldCheck />
                前往 {platforms[account.platform]} 授权
              </Button>
              <details className="rounded-xl border p-4">
                <summary className="cursor-pointer font-medium">
                  使用已有的 OAuth 访问令牌
                </summary>
                <form
                  autoComplete="off"
                  className="mt-4 space-y-4"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const form = e.currentTarget,
                      fields = new FormData(form);
                    void op.perform("connect", async () => {
                      const access_token = str(fields, "token");
                      form.reset();
                      if (!access_token) throw Error("请填写有效的访问令牌。");
                      await api(url, "PUT", {
                        access_token,
                        subreddit,
                        expires_at: iso(str(fields, "expiry")),
                      });
                      saved("已校验账号并保存授权。");
                    });
                  }}
                >
                  <Field
                    title="访问令牌"
                    hint="使用平台签发的 Access Token，不要输入登录密码。"
                  >
                    <Input
                      name="token"
                      type="password"
                      autoComplete="new-password"
                      required
                      maxLength={8192}
                      disabled={op.busy}
                    />
                  </Field>
                  <Field title="到期时间（选填，本地时间）">
                    <Input
                      name="expiry"
                      type="datetime-local"
                      disabled={op.busy}
                    />
                  </Field>
                  <Button
                    variant="outline"
                    type="submit"
                    disabled={op.busy || (reddit && !subreddit)}
                  >
                    <Spin show={op.pending === "connect"} />
                    <KeyRound />
                    验证并保存授权
                  </Button>
                </form>
              </details>
              {data.auth_status !== "unconnected" && (
                <div className="space-y-3 border-t pt-4">
                  {disconnect && (
                    <p className="text-[13px] leading-6 text-rose-800">
                      解除绑定会删除本地令牌，取消该账号待执行的官方发布任务。如需撤销平台授权，请同时到平台管理应用权限。
                    </p>
                  )}
                  <Button
                    disabled={op.busy}
                    variant={disconnect ? "destructive" : "outline"}
                    onClick={() => {
                      if (!disconnect) {
                        setDisconnect(true);
                        return;
                      }
                      void op.perform("disconnect", async () => {
                        await api(url, "DELETE");
                        saved("已解除本地授权。");
                      });
                    }}
                  >
                    {disconnect ? "确认解除并取消待发布任务" : "解除绑定"}
                  </Button>
                  {disconnect && (
                    <Button
                      variant="ghost"
                      disabled={op.busy}
                      onClick={() => setDisconnect(false)}
                    >
                      保留授权
                    </Button>
                  )}
                </div>
              )}
            </>
          )}
          {op.feedback}
        </>
      )}
    </Drawer>
  );
}
