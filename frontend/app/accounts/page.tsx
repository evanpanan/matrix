"use client";
import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Archive,
  ChevronRight,
  Info,
  LoaderCircle,
  Pencil,
  Plus,
  Search,
  UsersRound,
} from "lucide-react";
import {
  Confirm,
  LoadState,
  Notice,
  PageTitle,
  PlatformMark,
} from "@/components/common";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  api,
  message,
  platformKeys,
  platforms,
  useResource,
  type Account,
  type AccountWrite,
  type Platform,
} from "@/lib/api";
import { ConnectionPanel } from "@/components/connection";
import { cn, splitItems } from "@/lib/utils";

const statusLabels = {
  unconnected: "未授权",
  connected: "已授权",
  expired: "已过期",
};
const statusStyle = {
  unconnected: "bg-slate-100 text-slate-600",
  connected: "bg-emerald-50 text-emerald-800",
  expired: "bg-amber-50 text-amber-800",
};
type Editor = { account?: Account; platform: Platform };
export default function AccountsPage() {
  return (
    <Suspense fallback={<div role="status">正在加载…</div>}>
      <AccountMatrix />
    </Suspense>
  );
}
function AccountMatrix() {
  const { data, error, refresh } = useResource<Account[]>("accounts");
  const router = useRouter();
  const params = useSearchParams();
  const [editor, setEditor] = useState<Editor | null>(null);
  const [connection, setConnection] = useState<Account | null>(null),
    [oauth, setOauth] = useState("");
  const [archive, setArchive] = useState<Account | null>(null);
  const [archiving, setArchiving] = useState(false);
  const [archiveError, setArchiveError] = useState("");
  const [success, setSuccess] = useState("");
  const [platform, setPlatform] = useState<Platform | "">("");
  const [query, setQuery] = useState("");
  useEffect(() => {
    const result = params.get("oauth");
    if (result) {
      setOauth(result);
      refresh();
      router.replace("/accounts", { scroll: false });
    } else if (params.get("new") === "1") {
      setEditor({ platform: "wechat_mp" });
      router.replace("/accounts", { scroll: false });
    }
  }, [params, router, refresh]);
  const filtered = (data ?? []).filter(
    (a) =>
      (!platform || a.platform === platform) &&
      [a.display_name, a.handle, ...a.keywords]
        .join(" ")
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  const create = (p: Platform) => {
    setEditor({ platform: p });
    setSuccess("");
  };
  const remove = async () => {
    if (!archive) return;
    setArchiving(true);
    setArchiveError("");
    try {
      await api<void>("accounts/" + archive.id, "DELETE");
      setSuccess("账号已归档。");
      setArchive(null);
      refresh();
    } catch (e) {
      setArchiveError(message(e));
    } finally {
      setArchiving(false);
    }
  };
  return (
    <>
      <PageTitle
        title="账号矩阵"
        subtitle="集中维护七个平台的账号定位、受众与创作风格。"
      >
        <Button onClick={() => create(platform || "wechat_mp")}>
          <Plus />
          添加账号
        </Button>
      </PageTitle>
      {oauth && (
        <Notice error={oauth !== "connected"}>
          {oauth === "connected"
            ? "已返回工作台，请以列表中的授权状态为准。"
            : oauth === "denied"
              ? "已取消授权。"
              : "授权失败，请核对服务配置与平台账号后重试。"}
        </Notice>
      )}
      {connection && (
        <ConnectionPanel
          account={connection}
          onClose={() => setConnection(null)}
          saved={(v) => {
            setOauth("");
            setSuccess(v);
            setConnection(null);
            refresh();
          }}
        />
      )}
      {success && <Notice>{success}</Notice>}
      {!data ? (
        <LoadState retry={refresh} error={error} />
      ) : (
        <>
          <section className="panel min-w-0 overflow-hidden">
            <div className="flex flex-wrap items-center gap-3 border-b p-4 sm:px-6 sm:py-5">
              <h2 className="section-title mr-auto">
                账号档案{" "}
                <span className="ml-1 text-sm font-normal tabular-nums text-slate-500">
                  {filtered.length} / {data.length}
                </span>
              </h2>
              <div className="relative w-full sm:w-[260px]">
                <Search className="pointer-events-none absolute left-3 top-3 size-4 text-slate-400" />
                <Input
                  aria-label="搜索账号"
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  className="pl-9"
                  placeholder="搜索名称、账号 ID 或关键词"
                />
              </div>
              <select
                value={platform}
                aria-label="筛选平台"
                onChange={(e) => setPlatform(e.target.value as Platform | "")}
                className="field w-full sm:w-[145px]"
              >
                <option value="">全部平台</option>
                {platformKeys.map((p) => (
                  <option value={p} key={p}>
                    {platforms[p]}
                  </option>
                ))}
              </select>
            </div>
            {data.length === 0 ? (
              <div className="p-5 sm:p-7">
                <div className="mb-6 flex items-center gap-3">
                  <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-emerald-50 text-emerald-800">
                    <UsersRound size={21} />
                  </span>
                  <div>
                    <h3 className="font-semibold">
                      选择平台，建立第一份账号档案
                    </h3>
                    <p className="hint mt-1">
                      同一平台可以添加多个账号，每个账号独立设置人设。
                    </p>
                  </div>
                </div>
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                  {platformKeys.map((p) => (
                    <button
                      key={p}
                      className="group flex min-h-[80px] items-center gap-3 rounded-xl border p-4 text-left transition-colors hover:border-emerald-300 hover:bg-emerald-50/40"
                      onClick={() => create(p)}
                    >
                      <PlatformMark
                        platform={p}
                        className="size-10 rounded-xl"
                      />
                      <span className="font-medium">{platforms[p]}</span>
                      <ChevronRight className="ml-auto size-4 text-slate-400 group-hover:text-emerald-800" />
                    </button>
                  ))}
                </div>
              </div>
            ) : !filtered.length ? (
              <div className="flex flex-col items-center gap-3 py-16 text-slate-500">
                <Search size={22} />
                没有匹配的账号
                <Button
                  variant="link"
                  onClick={() => {
                    setQuery("");
                    setPlatform("");
                  }}
                >
                  清除筛选
                </Button>
              </div>
            ) : (
              <div>
                <div className="hidden grid-cols-[minmax(0,1.1fr)_minmax(0,1.5fr)_100px_104px] gap-5 border-b bg-slate-50 px-6 py-3 text-xs font-medium text-slate-600 md:grid">
                  <span>账号 / 平台</span>
                  <span>定位关键词</span>
                  <span>平台授权</span>
                  <span className="text-right">操作</span>
                </div>
                <ul className="divide-y">
                  {filtered.map((a) => (
                    <li
                      key={a.id}
                      className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 py-5 md:grid-cols-[minmax(0,1.1fr)_minmax(0,1.5fr)_100px_104px] md:gap-5 md:px-6"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <PlatformMark
                          platform={a.platform}
                          className="size-10"
                        />
                        <div className="min-w-0">
                          <h3
                            title={a.display_name}
                            className="truncate font-semibold"
                          >
                            {a.display_name}
                          </h3>
                          <p className="hint mt-0.5 truncate" title={a.handle}>
                            {platforms[a.platform]} · {a.handle}
                          </p>
                        </div>
                      </div>
                      <div className="col-span-2 row-start-2 flex flex-wrap gap-1.5 md:col-span-1 md:row-start-auto">
                        {a.keywords.map((k) => (
                          <span
                            className="max-w-full break-words rounded-md border bg-slate-50 px-2 py-1 text-xs text-slate-700"
                            key={k}
                          >
                            {k}
                          </span>
                        ))}
                      </div>
                      <button
                        type="button"
                        aria-label={"管理授权 " + a.display_name}
                        onClick={() => {
                          setOauth("");
                          setConnection(a);
                          setSuccess("");
                        }}
                        className={cn(
                          "inline-flex w-fit items-center hover:ring-1 hover:ring-slate-300 gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium",
                          statusStyle[a.auth_status],
                        )}
                      >
                        <span className="size-1.5 rounded-full bg-current" />
                        {statusLabels[a.auth_status]}
                        <ChevronRight size={13} />
                      </button>
                      <div className="col-start-2 row-start-1 flex items-center justify-end gap-1 md:col-start-auto md:row-start-auto">
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label={"编辑 " + a.display_name}
                          title="编辑"
                          onClick={() => {
                            setSuccess("");
                            setEditor({ account: a, platform: a.platform });
                          }}
                        >
                          <Pencil />
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          aria-label={"归档 " + a.display_name}
                          title="归档"
                          onClick={() => {
                            setSuccess("");
                            setArchiveError("");
                            setArchive(a);
                          }}
                        >
                          <Archive />
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
          <p className="flex items-start gap-2 text-[13px] leading-5 text-slate-600">
            <Info className="mt-0.5 size-4 shrink-0" />
            点击授权状态管理 X、YouTube、Reddit 和抖音的官方授权。尚未授权或不支持官方接口的内容，仍可前往平台创作中心人工发布。
          </p>
        </>
      )}
      {editor && (
        <AccountEditor
          initial={editor}
          onClose={() => setEditor(null)}
          onSave={() => {
            setSuccess(
              editor.account ? "账号资料已更新。" : "账号档案已创建。",
            );
            setQuery("");
            setPlatform("");
            setEditor(null);
            refresh();
          }}
        />
      )}
      <Dialog
        open={!!archive}
        onOpenChange={(v) => {
          if (!v && !archiving) setArchive(null);
        }}
      >
        <DialogContent locked={archiving}>
          <Confirm
            title="归档账号？"
            description={
              "「" +
              archive?.display_name +
              "」将从当前矩阵隐藏。归档不删除平台上的账号或已发布内容。"
            }
            confirm="确认归档"
            loading={archiving}
            error={archiveError}
            onConfirm={() => void remove()}
            onCancel={() => setArchive(null)}
          />
        </DialogContent>
      </Dialog>
    </>
  );
}

function AccountEditor({
  initial,
  onClose,
  onSave,
}: {
  initial: Editor;
  onClose: () => void;
  onSave: () => void;
}) {
  const item = initial.account;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [dirty, setDirty] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [keywords, setKeywords] = useState(item?.keywords.join("，") ?? "");
  const [editorPlatform, setEditorPlatform] = useState(initial.platform);
  const close = () => {
    if (!saving) {
      if (dirty) setDiscard(true);
      else onClose();
    }
  };
  const save = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (saving) return;
    const form = new FormData(e.currentTarget);
    const str = (n: string) => String(form.get(n) ?? "").trim();
    const payload: AccountWrite = {
      platform: item?.platform ?? (str("platform") as Platform),
      display_name: str("display_name"),
      handle: str("handle"),
      audience: str("audience"),
      persona_prompt: str("persona_prompt"),
      keywords: splitItems(keywords),
      benchmark_accounts: splitItems(str("benchmark_accounts")),
    };
    if (
      !payload.display_name ||
      !payload.handle ||
      !payload.audience ||
      !payload.persona_prompt
    )
      return setError("请填写账号名称、平台账号 ID、目标受众和人设语气。");
    const unique = (arr: string[]) =>
      new Set(arr.map((s) => s.toLowerCase())).size === arr.length;
    if (
      payload.keywords.length < 3 ||
      payload.keywords.length > 5 ||
      !unique(payload.keywords) ||
      payload.keywords.some((k) => Array.from(k).length > 40)
    )
      return setError("请输入 3–5 个不重复的核心关键词，每个不超过 40 字。");
    const refs = payload.benchmark_accounts;
    if (
      refs.length > 20 ||
      !unique(refs) ||
      refs.some((x) => Array.from(x).length > 120)
    )
      return setError("对标账号最多 20 个，不可重复，每个不超过 120 字。");
    setSaving(true);
    setError("");
    try {
      await api<Account>(
        item ? "accounts/" + item.id : "accounts",
        item ? "PATCH" : "POST",
        payload,
      );
      onSave();
    } catch (e) {
      setError(message(e));
      setSaving(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <DialogContent side="right" locked={saving}>
        <div className="border-b px-5 py-5 sm:px-7">
          <DialogTitle className="pr-8 text-xl font-semibold">
            {item ? "编辑账号" : "添加账号"}
          </DialogTitle>
          <DialogDescription className="hint mt-2">
            设置账号定位，不需要平台密码。除对标账号外均为必填。
          </DialogDescription>
        </div>
        <form
          autoComplete="off"
          onSubmit={save}
          className="flex min-h-0 flex-1 flex-col"
          onChange={() => {
            setDirty(true);
            setError("");
          }}
        >
          <fieldset
            disabled={saving}
            className="min-h-0 min-w-0 flex-1 space-y-5 overflow-y-auto p-5 sm:px-7"
          >
            <label className="field-label">
              发布平台
              <select
                name="platform"
                className="field mt-2"
                value={editorPlatform}
                onChange={(event) => setEditorPlatform(event.target.value as Platform)}
                disabled={!!item}
                required
              >
                {platformKeys.map((p) => (
                  <option key={p} value={p}>
                    {platforms[p]}
                  </option>
                ))}
              </select>
            </label>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="field-label">
                账号名称
                <Input
                  name="display_name"
                  className="mt-2"
                  required
                  maxLength={80}
                  defaultValue={item?.display_name}
                  placeholder="例如：科技观察室"
                />
              </label>
              <label className="field-label">
                平台账号 ID
                <Input
                  name="handle"
                  className="mt-2"
                  required
                  maxLength={100}
                  defaultValue={item?.handle}
                  placeholder={editorPlatform === "douyin" ? "官方授权请填 OpenID" : "账号 ID 或用户名"}
                />
                {editorPlatform === "douyin" && <span className="hint mt-1 block">只做人工发布可填抖音号；绑定官方令牌请用同一应用的 OpenID。</span>}
              </label>
            </div>
            <div>
              <label className="field-label" htmlFor="keywords">
                核心关键词{" "}
                <span className="font-normal text-slate-500">（3–5 个）</span>
              </label>
              <Input
                id="keywords"
                className="mt-2"
                required
                value={keywords}
                onChange={(e) => setKeywords(e.target.value)}
                placeholder="AI 工具，效率，产品设计"
                aria-describedby="kw-hint"
              />
              <p id="kw-hint" className="hint mt-1 flex justify-between">
                <span>用逗号或顿号分隔。</span>
                <span>{splitItems(keywords).length} / 5</span>
              </p>
            </div>
            <label className="field-label">
              目标受众
              <Textarea
                name="audience"
                className="mt-2 min-h-16"
                rows={2}
                maxLength={300}
                defaultValue={item?.audience}
                required
                placeholder="例如：关注 AI 提效的独立开发者"
              />
            </label>
            <label className="field-label">
              人设语气 / Prompt 模板
              <Textarea
                name="persona_prompt"
                className="mt-2"
                rows={4}
                required
                maxLength={4000}
                defaultValue={item?.persona_prompt}
                placeholder="例如：像产品经理和朋友交流，先讲结论，再用一个真实场景解释。"
              />
            </label>
            <label className="field-label">
              对标账号（选填）
              <Textarea
                name="benchmark_accounts"
                className="mt-2 min-h-16"
                rows={2}
                defaultValue={item?.benchmark_accounts.join("\n")}
                placeholder="每行一个，或用逗号分隔，最多 20 个"
              />
            </label>
          </fieldset>
          <footer className="shrink-0 space-y-3 border-t px-5 py-4 sm:px-7">
            {error && <Notice error>{error}</Notice>}
            <div className="flex justify-end gap-3">
              <Button variant="outline" onClick={close} disabled={saving}>
                取消
              </Button>
              <Button type="submit" disabled={saving}>
                {saving && <LoaderCircle className="animate-spin" />}
                {item ? "保存修改" : "创建档案"}
              </Button>
            </div>
          </footer>
        </form>
        <Dialog open={discard} onOpenChange={setDiscard}>
          <DialogContent>
            <Confirm
              title="放弃未保存的修改？"
              description="关闭后需要重新填写本次修改。"
              confirm="放弃修改"
              loading={false}
              error=""
              onCancel={() => setDiscard(false)}
              onConfirm={onClose}
            />
          </DialogContent>
        </Dialog>
      </DialogContent>
    </Dialog>
  );
}
