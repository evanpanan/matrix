"use client";
import AuthPanel from "@/components/auth-panel";
import { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Plus, X, Search, Pencil, Archive, UsersRound } from "lucide-react";
import { api, Account, platforms, cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
const statuses: Record<string, string> = {
  unbound: "未授权",
  active: "已授权",
  expired: "已过期",
  expiring: "即将过期",
  revoked: "已撤销",
};
const split = (v: string) =>
  v
    .split(/[,，、\n]/)
    .map((k) => k.trim())
    .filter(Boolean);
export default function Accounts() {
  const [rows, set] = useState<Account[]>([]),
    [loaded, ready] = useState(false),
    [q, search] = useState(""),
    [filter, choose] = useState(""),
    [editing, edit] = useState<Account | null>(),
    [err, error] = useState(""),
    [msg, notify] = useState(""),
    [busy, lock] = useState(false);
  const refresh = () =>
    api("accounts")
      .then((a) => {
        set(a);
        ready(true);
        error("");
      })
      .catch((e) => error(e.message));
  useEffect(() => {
    refresh();
    if (new URLSearchParams(location.search).has("new")) {
      edit(null);
      history.replaceState(null, "", "/accounts");
    }
  }, []);
  function open(a: Account | null) {
    notify("");
    edit(a);
  }
  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<
      string,
      string
    >;
    const keywords = split(f.keywords);
    if (
      keywords.length < 3 ||
      keywords.length > 5 ||
      new Set(keywords.map((k) => k.toLowerCase())).size !== keywords.length
    )
      return notify("请填写 3–5 个不同的关键词");
    lock(true);
    try {
      await api(
        editing ? "accounts/" + editing.id : "accounts",
        editing ? "PUT" : "POST",
        { ...f, keywords, benchmarks: split(f.benchmarks) },
      );
      edit(undefined);
      search("");
      choose("");
      error("");
      await refresh();
    } catch (e) {
      notify((e as Error).message);
    } finally {
      lock(false);
    }
  }
  async function archive(a: Account) {
    if (!confirm("确定归档「" + a.name + "」？历史数据将保留。")) return;
    try {
      await api("accounts/" + a.id, "DELETE");
      await refresh();
    } catch (e) {
      error((e as Error).message);
    }
  }
  const visible = rows.filter(
    (a) =>
      (!filter || filter === a.platform) &&
      [a.handle, a.name, ...a.keywords]
        .join(" ")
        .toLowerCase()
        .includes(q.toLowerCase()),
  );
  return (
    <>
      <div className="row">
        <div>
          <h1>账号矩阵</h1>
          <p className="mt-2">
            {loaded
              ? "管理 " + rows.length + " 个账号及其定位与人设"
              : err
                ? "账号数据不可用"
                : "正在加载账号…"}
          </p>
        </div>
        <Button onClick={() => open(null)}>
          <Plus size={17} />
          添加账号
        </Button>
      </div>
      <div className="flex gap-3">
        <div className="relative max-w-md flex-1">
          <Search className="absolute left-3 top-3 text-slate-400" size={17} />
          <input
            className="pl-10"
            placeholder="搜索账号、ID 或关键词"
            value={q}
            onChange={(e) => search(e.target.value)}
          />
        </div>
        <select
          aria-label="筛选平台"
          className="w-auto"
          value={filter}
          onChange={(e) => choose(e.target.value)}
        >
          <option value="">全部平台</option>
          {Object.entries(platforms).map(([k, n]) => (
            <option key={k} value={k}>
              {n}
            </option>
          ))}
        </select>
      </div>
      {err && (
        <p role="alert" className="text-red-600">
          {err}
        </p>
      )}
      {loaded && !visible.length && !err && (
        <div className="panel text-center py-24">
          <UsersRound className="mx-auto text-emerald-500 mb-4" size={38} />
          <h2>{rows.length ? "没有匹配的账号" : "添加第一个矩阵账号"}</h2>
          <p className="my-3">
            {rows.length
              ? "试试其他搜索条件"
              : "从 3–5 个关键词开始，定义受众和表达风格。"}
          </p>
          {!rows.length && <Button onClick={() => open(null)}>添加账号</Button>}
        </div>
      )}
      <div className="grid md:grid-cols-2 2xl:grid-cols-3 gap-5">
        {visible.map((a) => (
          <article key={a.id} className="panel p-6 space-y-5 break-words">
            <div className="row">
              <div className="min-w-0">
                <h2>{a.name}</h2>
                <p className="mt-1">
                  {platforms[a.platform]} · {a.handle}
                </p>
              </div>
              <span
                className={cn(
                  "chip shrink-0",
                  a.state === "active"
                    ? "good"
                    : a.state.startsWith("exp")
                      ? "text-amber-700 bg-amber-50"
                      : "",
                )}
              >
                {statuses[a.state]}
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              {a.keywords.map((k) => (
                <span key={k} className="chip good">
                  #{k}
                </span>
              ))}
            </div>
            <div>
              <small>目标受众</small>
              <div>{a.audience}</div>
            </div>
            <div>
              <small>人设语气</small>
              <div className="line-clamp-3">{a.persona}</div>
            </div>
            <AuthPanel a={a} refresh={refresh} />
            <div className="row border-t pt-4">
              <Button variant="outline" onClick={() => open(a)}>
                <Pencil size={15} />
                编辑定位
              </Button>
              <Button variant="ghost" onClick={() => archive(a)}>
                <Archive size={15} />
                归档
              </Button>
            </div>
          </article>
        ))}
      </div>
      <Dialog.Root
        open={editing !== undefined}
        onOpenChange={(v) => !v && edit(undefined)}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 bg-slate-900/40 z-40" />
          <Dialog.Content className="fixed z-50 top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[94%] max-w-lg p-6 bg-white rounded-2xl max-h-[92vh] overflow-auto">
            <div className="row">
              <Dialog.Title className="font-bold text-xl">
                {editing ? "编辑定位" : "添加账号"}
              </Dialog.Title>
              <Dialog.Close aria-label="关闭">
                <X size={20} />
              </Dialog.Close>
            </div>
            <Dialog.Description className="mt-2 mb-5 text-xs">
              保存账号档案后，平台授权仍需单独完成。当前版本暂未接入授权。
            </Dialog.Description>
            <form onSubmit={save} className="space-y-4">
              <label>
                平台
                <select
                  name="platform"
                  disabled={!!editing}
                  defaultValue={editing?.platform}
                >
                  {Object.entries(platforms).map(([k, n]) => (
                    <option key={k} value={k}>
                      {n}
                    </option>
                  ))}
                </select>
                {editing && (
                  <input
                    type="hidden"
                    name="platform"
                    value={editing.platform}
                  />
                )}
              </label>
              <div className="grid grid-cols-2 gap-4">
                <label>
                  账号名称
                  <input name="name" required defaultValue={editing?.name} />
                </label>
                <label>
                  平台账号 ID
                  <input
                    name="handle"
                    readOnly={!!editing}
                    required
                    defaultValue={editing?.handle}
                  />
                </label>
              </div>
              <label>
                核心关键词（3–5 个）
                <input
                  name="keywords"
                  required
                  placeholder="AI，生产力，数字生活"
                  defaultValue={editing?.keywords.join("，")}
                />
              </label>
              <label>
                目标受众
                <input
                  name="audience"
                  required
                  defaultValue={editing?.audience}
                />
              </label>
              <label>
                人设语气 / Prompt 模板
                <textarea
                  rows={3}
                  name="persona"
                  required
                  defaultValue={editing?.persona}
                />
              </label>
              <label>
                对标账号（选填）
                <input
                  name="benchmarks"
                  placeholder="多个账号用逗号分隔"
                  defaultValue={editing?.benchmarks.join("，")}
                />
              </label>
              {msg && (
                <p role="alert" className="text-red-600">
                  {msg}
                </p>
              )}
              <div className="flex justify-end gap-3">
                <Dialog.Close asChild>
                  <Button type="button" variant="outline">
                    取消
                  </Button>
                </Dialog.Close>
                <Button disabled={busy}>保存账号</Button>
              </div>
            </form>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
