"use client";
import { useState } from "react";
import {
  Plus,
  Radio,
  Layers3,
  Search,
  Pause,
  Play,
  Trash2,
  RefreshCw,
} from "lucide-react";
import { LoadState, PageTitle, PlatformMark } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import {
  Drawer,
  Empty,
  Field,
  NextLink,
  OpenLink,
  Refresh,
  Spin,
  TabBar,
  useOperation,
} from "@/components/workflow";
import {
  api,
  platforms,
  platformKeys,
  useResource,
  type Account,
  type Platform,
} from "@/lib/api";
import { dateTime, formats, iso, safeLink, str, toggle } from "@/lib/workflow";
import { cn } from "@/lib/utils";

type Topic = {
  id: string;
  title: string;
  source_platform: string;
  source_url: string;
  cover_url?: string;
  source_author?: string;
  published_at?: string;
  captured_at: string;
  views?: number;
  likes?: number;
  comments?: number;
  shares?: number;
  viral_score?: number;
  matched_keywords: string[];
  matched_benchmarks?: string[];
  queued_account_ids: string[];
};
type Source = {
  id: string;
  name: string;
  kind: "rss" | "json" | "youtube";
  url: string;
  source_platform: string;
  enabled: boolean;
  interval_minutes: number;
  last_fetched_at?: string;
  last_error?: string;
  next_fetch_at: string;
};
type ImportResult = { created: number; updated: number };
const scoreFields = {
  views: "播放 / 浏览",
  likes: "点赞",
  comments: "评论",
  shares: "分享",
};
const platformName = (key: string) =>
  key === "web" ? "网页" : (platforms[key as Platform] ?? key);

export default function Radar() {
  const accounts = useResource<Account[]>("accounts"),
    sources = useResource<Source[]>("topics/sources");
  const [query, setQuery] = useState(""),
    [panel, setPanel] = useState<"add" | "queue" | "sources" | null>(null);
  const topics = useResource<Topic[]>("topics" + (query ? "?" + query : ""));
  const [selected, setSelected] = useState<string[]>([]),
    [target, setTarget] = useState<string[]>([]);
  const [mode, setMode] = useState<"single" | "batch">("single"),
    [sourceKind, setSourceKind] = useState("rss");
  const [cover, setCover] = useState<string | null>(null),
    [deleting, setDeleting] = useState("");
  const op = useOperation(),
    close = () => {
      op.clear();
      setPanel(null);
    };
  const show = (key: typeof panel) => {
    op.clear();
    setPanel(key);
    setDeleting("");
    setTarget([]);
  };
  const refresh = () => {
    topics.refresh();
    sources.refresh();
    accounts.refresh();
    setSelected([]);
  };
  const refreshTopics = (m: ImportResult) => {
    topics.refresh();
    setSelected([]);
    return "新增 " + m.created + " 条，更新 " + m.updated + " 条。";
  };
  const all = topics.data ?? [];
  const active = selected.filter((id) => all.some((t) => t.id === id));
  const queued = (id: string) =>
    all.filter(
      (x) => active.includes(x.id) && x.queued_account_ids.includes(id),
    ).length;

  return (
    <>
      <PageTitle
        title="选题雷达"
        subtitle="从订阅源或手动导入的链接中，筛选值得创作的选题。"
      >
        <Refresh onClick={refresh} loading={topics.loading || op.busy} />
        <Button variant="outline" onClick={() => show("sources")}>
          <Radio />
          订阅源
        </Button>
        <Button onClick={() => show("add")}>
          <Plus />
          录入选题
        </Button>
      </PageTitle>
      {!panel && op.feedback}
      <section className="panel overflow-hidden">
        <form
          className="grid grid-cols-2 gap-3 border-b p-4 sm:p-5 md:grid-cols-3 xl:grid-cols-[minmax(150px,1fr)_155px_148px_108px_110px_auto]"
          onSubmit={(e) => {
            e.preventDefault();
            const params = new URLSearchParams();
            new FormData(e.currentTarget).forEach((v, k) => {
              const s = String(v).trim();
              if (s) params.set(k, s);
            });
            setQuery(params.toString());
            setSelected([]);
            topics.refresh();
          }}
        >
          <Input
            type="search"
            name="q"
            maxLength={100}
            aria-label="搜索选题"
            placeholder="搜索标题或关键词"
            className="col-span-2 md:col-auto"
          />
          <select
            className="field"
            name="account_id"
            aria-label="按账号定位匹配"
          >
            <option value="">全部定位</option>
            {accounts.data?.map((a) => (
              <option value={a.id} key={a.id}>
                {a.display_name}
              </option>
            ))}
          </select>
          <select name="platform" aria-label="来源平台" className="field">
            <option value="">所有平台</option>
            <PlatformOptions />
          </select>
          <Input
            name="min_score"
            type="number"
            step="0.01"
            min={0}
            max={100}
            placeholder="最低指数"
            aria-label="最低爆款指数"
          />
          <select name="sort" aria-label="选题排序" className="field">
            <option value="score">按热度</option>
            <option value="newest">按时间</option>
          </select>
          <Button type="submit" variant="outline" disabled={topics.loading}>
            <Search />
            筛选
          </Button>
        </form>
        <div className="flex flex-wrap items-center gap-3 bg-slate-50 px-4 py-3 sm:px-5">
          <label className="flex items-center gap-2 text-[13px]">
            <input
              type="checkbox"
              className="size-4 accent-emerald-700"
              checked={!!all.length && active.length === all.length}
              disabled={!all.length || topics.loading}
              onChange={(e) =>
                setSelected(e.target.checked ? all.map((t) => t.id) : [])
              }
            />
            全选
          </label>
          <span className="hint">
            已选 {active.length} / {all.length}
          </span>
          <Button
            className="ml-auto"
            size="sm"
            disabled={!active.length || op.busy || topics.loading}
            onClick={() => show("queue")}
          >
            <Layers3 />
            加入创作队列
          </Button>
        </div>
        {!topics.data ? (
          <LoadState error={topics.error} retry={topics.refresh} />
        ) : !all.length ? (
          <Empty title={query ? "未找到匹配选题" : "还没有选题"}>
            录入链接或配置订阅源。关键词匹配来自{" "}
            <NextLink href="/accounts">账号矩阵</NextLink>
          </Empty>
        ) : (
          <ul className="divide-y">
            {all.map((t) => (
              <li
                key={t.id}
                className={cn(
                  "flex items-start gap-3 p-4 sm:gap-4 sm:p-5",
                  active.includes(t.id) && "bg-emerald-50/40",
                )}
              >
                <input
                  type="checkbox"
                  aria-label={"选择 " + t.title}
                  className="mt-1 size-4 shrink-0 accent-emerald-700"
                  checked={active.includes(t.id)}
                  onChange={() => setSelected((old) => toggle(old, t.id))}
                />
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="break-words text-[15px] font-semibold [overflow-wrap:anywhere]">
                      {t.title}
                    </h2>
                    <OpenLink url={t.source_url}>原文</OpenLink>
                  </div>
                  <div className="hint flex flex-wrap gap-x-3">
                    <span>{platformName(t.source_platform)}</span>
                    <span>{t.source_author}</span>
                    <span>
                      {t.published_at
                        ? "发布 " + dateTime(t.published_at)
                        : "采集 " + dateTime(t.captured_at)}
                    </span>
                    {safeLink(t.cover_url) && (
                      <button
                        className="text-emerald-800 underline"
                        title="请求来源网站显示图片"
                        onClick={() => setCover(cover === t.id ? null : t.id)}
                      >
                        {cover === t.id ? "收起封面" : "加载原站封面"}
                      </button>
                    )}
                  </div>
                  {cover === t.id && safeLink(t.cover_url) && (
                    <img
                      alt={"来源封面：" + t.title}
                      referrerPolicy="no-referrer"
                      className="max-h-48 rounded-xl"
                      src={safeLink(t.cover_url)!}
                    />
                  )}
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
                    {(
                      Object.keys(scoreFields) as (keyof typeof scoreFields)[]
                    ).map((k) => (
                      <span key={k}>
                        {scoreFields[k]}{" "}
                        <b className="font-medium text-slate-900">
                          {t[k]?.toLocaleString("zh-CN") ?? "—"}
                        </b>
                      </span>
                    ))}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {t.matched_keywords.map((k) => (
                      <span
                        key={k}
                        className="rounded bg-slate-100 px-2 py-1 text-xs text-slate-600"
                      >
                        {k}
                      </span>
                    ))}
                    {!!t.matched_benchmarks?.length && (
                      <span className="rounded bg-emerald-50 px-2 py-1 text-xs text-emerald-900 [overflow-wrap:anywhere]">
                        对标作者 · {t.matched_benchmarks.join("、")}
                      </span>
                    )}
                    {t.queued_account_ids.length > 0 && (
                      <NextLink href="/studio">
                        已关联 {t.queued_account_ids.length} 个账号
                      </NextLink>
                    )}
                  </div>
                </div>
                <div className="shrink-0 text-right">
                  <span className="hint">爆款指数</span>
                  <p className="mt-1 text-xl font-semibold tabular-nums text-emerald-800">
                    {t.viral_score == null
                      ? "—"
                      : Number(t.viral_score).toFixed(1)}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
      <p className="hint">
        指数为已知互动量 ÷ 浏览量 × 100，最高
        100；数据不足时显示「—」。对标作者按同平台来源标注匹配，不代表身份已验证。仅显示当前查询前 100 项。
      </p>
      {panel === "add" && (
        <Drawer
          title="录入选题"
          description="同一平台的相同原文地址会合并更新，不会因为重复导入而多算一条。"
          busy={op.busy}
          onClose={close}
        >
          <TabBar
            value={mode}
            options={{ single: "单条录入", batch: "批量 JSON" }}
            onSelect={setMode}
          />
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              void op.perform("add", async () => {
                let input;
                if (mode === "single") {
                  const numbers = Object.fromEntries(
                    Object.keys(scoreFields)
                      .filter((k) => str(form, k))
                      .map((k) => [k, Number(str(form, k))]),
                  );
                  input = [
                    {
                      title: str(form, "title"),
                      source_url: str(form, "source_url"),
                      source_platform: str(form, "source_platform"),
                      source_author: str(form, "source_author") || undefined,
                      cover_url: str(form, "cover_url") || undefined,
                      published_at: iso(str(form, "published_at")),
                      ...numbers,
                    },
                  ];
                } else {
                  try {
                    input = JSON.parse(str(form, "items"));
                  } catch {
                    throw Error("请输入有效的 JSON 数组。");
                  }
                  if (
                    !Array.isArray(input) ||
                    !input.length ||
                    input.length > 100
                  )
                    throw Error("一次可导入 1–100 项。");
                }
                const result = await api<ImportResult>(
                  "topics/import",
                  "POST",
                  { items: input },
                );
                setPanel(null);
                setQuery("");
                return refreshTopics(result);
              });
            }}
          >
            {mode === "single" ? (
              <>
                <Field title="原标题">
                  <Input name="title" required maxLength={300} />
                </Field>
                <Field title="原文地址">
                  <Input
                    type="url"
                    name="source_url"
                    required
                    placeholder="https://…"
                  />
                </Field>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field title="来源">
                    <select name="source_platform" className="field">
                      <PlatformOptions />
                    </select>
                  </Field>
                  <Field title="作者（选填）">
                    <Input name="source_author" />
                  </Field>
                </div>
                <Field title="封面链接（选填）">
                  <Input name="cover_url" type="url" />
                </Field>
                <Field title="发布时间（本地时间，选填）">
                  <Input name="published_at" type="datetime-local" />
                </Field>
                <div className="grid grid-cols-2 gap-4">
                  {Object.entries(scoreFields).map(([key, label]) => (
                    <Field title={label} key={key}>
                      <Input
                        type="number"
                        name={key}
                        min={0}
                        step={1}
                        placeholder="未知"
                      />
                    </Field>
                  ))}
                </div>
              </>
            ) : (
              <Field
                title="JSON 数组"
                hint="每次最多 100 条，正文不超过 64 KiB。"
              >
                <Textarea
                  name="items"
                  rows={10}
                  required
                  placeholder={
                    '[{"title":"原文标题","source_url":"https://example.com/post"}]'
                  }
                />
              </Field>
            )}
            {op.feedback}
            <Button type="submit" disabled={op.busy}>
              <Spin show={op.busy} />
              导入选题
            </Button>
          </form>
        </Drawer>
      )}
      {panel === "queue" && (
        <Drawer
          title="分配创作任务"
          description={
            "选中 " +
            active.length +
            " 条选题。按选题、账号与形式去重。加入队列不会发布。"
          }
          busy={op.busy}
          onClose={close}
        >
          {!accounts.data ? (
            <LoadState error={accounts.error} retry={accounts.refresh} />
          ) : !accounts.data.length ? (
            <Empty title="需要先创建账号">
              <NextLink href="/accounts?new=1">添加账号</NextLink>
            </Empty>
          ) : (
            <form
              className="space-y-5"
              onSubmit={(e) => {
                e.preventDefault();
                const form = new FormData(e.currentTarget);
                void op.perform("queue", async () => {
                  const result = await api<{
                    created: number;
                    existing: number;
                  }>("topics/queue", "POST", {
                    topic_ids: active,
                    account_ids: target,
                    media_type: str(form, "media_type"),
                  });
                  setPanel(null);
                  setSelected([]);
                  topics.refresh();
                  return (
                    "已新增 " +
                    result.created +
                    " 个创作任务，跳过 " +
                    result.existing +
                    " 个重复任务。前往内容工厂生成或编辑。"
                  );
                });
              }}
            >
              <fieldset className="space-y-2">
                <legend className="field-label mb-2">目标账号</legend>
                {accounts.data.map((a) => (
                  <label
                    key={a.id}
                    className="flex items-center gap-3 rounded-xl border p-3"
                  >
                    <input
                      type="checkbox"
                      className="size-4 accent-emerald-700"
                      checked={target.includes(a.id)}
                      onChange={() => setTarget((old) => toggle(old, a.id))}
                    />
                    <PlatformMark platform={a.platform} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">
                        {a.display_name}
                      </span>
                      <span className="hint">
                        {platforms[a.platform]} · 已有 {queued(a.id)} 个选题
                      </span>
                    </span>
                  </label>
                ))}
              </fieldset>
              <Field title="内容形式">
                <select name="media_type" className="field">
                  {Object.entries(formats).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </Field>
              <p className="hint">
                本批 {target.length * active.length} / 200 个组合，最多 50
                个账号。如果管理员开启了自动创作，后台会把相关选题与人设发给文案模型，可能产生费用。
              </p>
              {op.feedback}
              <Button
                type="submit"
                disabled={
                  op.busy ||
                  !target.length ||
                  !active.length ||
                  target.length > 50 ||
                  active.length * target.length > 200
                }
              >
                <Spin show={op.busy} />
                确认加入队列
              </Button>
            </form>
          )}
          <NextLink href="/studio">打开内容工厂</NextLink>
        </Drawer>
      )}
      {panel === "sources" && (
        <Drawer
          title="管理订阅源"
          description="按账号关键词采集。启用后由后台调度器定时更新，也可单独手动采集。"
          busy={op.busy}
          onClose={close}
        >
          {op.feedback}
          {!sources.data ? (
            <LoadState error={sources.error} retry={sources.refresh} />
          ) : (
            sources.data.map((s) => (
              <div key={s.id} className="space-y-2 rounded-xl border p-4">
                <p className="break-words font-semibold">{s.name}</p>
                <p className="hint">
                  {s.kind.toUpperCase()} ·{" "}
                  {s.enabled ? "每 " + s.interval_minutes + " 分钟" : "已暂停"}{" "}
                  · 最近采集 {dateTime(s.last_fetched_at)}
                </p>
                {s.last_error && (
                  <p className="break-words text-xs text-rose-700">
                    {s.last_error}
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={op.busy}
                    onClick={() =>
                      void op.perform(s.id, async () => {
                        const r = await api<ImportResult>(
                          "topics/sources/" + s.id + "/refresh",
                          "POST",
                          {},
                        );
                        sources.refresh();
                        return refreshTopics(r);
                      })
                    }
                  >
                    <RefreshCw
                      className={cn(op.pending === s.id && "animate-spin")}
                    />
                    立即采集
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={op.busy}
                    onClick={() =>
                      void op.perform("enable", async () => {
                        await api("topics/sources/" + s.id, "PATCH", {
                          enabled: !s.enabled,
                        });
                        sources.refresh();
                        return s.enabled ? "订阅源已暂停。" : "订阅源已启用。";
                      })
                    }
                  >
                    {s.enabled ? <Pause /> : <Play />}
                    {s.enabled ? "暂停" : "启用"}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={op.busy}
                    onClick={() => {
                      if (deleting !== s.id) {
                        setDeleting(s.id);
                        return;
                      }
                      void op.perform("delete", async () => {
                        await api("topics/sources/" + s.id, "DELETE");
                        sources.refresh();
                        return "订阅源已移除。";
                      });
                    }}
                  >
                    <Trash2 />
                    {deleting === s.id ? "确认移除" : "移除"}
                  </Button>
                </div>
              </div>
            ))
          )}
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              const form = e.currentTarget,
                d = new FormData(form);
              void op.perform("save-source", async () => {
                const youtube = sourceKind === "youtube";
                await api("topics/sources", "POST", {
                  name: str(d, "name"),
                  url: youtube
                    ? "https://youtube.googleapis.com/youtube/v3/search"
                    : str(d, "url"),
                  kind: sourceKind,
                  source_platform: youtube ? "youtube" : str(d, "platform"),
                  interval_minutes: Number(str(d, "interval_minutes")),
                  enabled: d.has("enabled"),
                });
                form.reset();
                setSourceKind("rss");
                sources.refresh();
                return "已保存订阅源。";
              });
            }}
          >
            <h3 className="section-title">添加订阅源</h3>
            <Field title="订阅名称">
              <Input required name="name" maxLength={80} />
            </Field>
            <Field title="格式">
              <select
                value={sourceKind}
                onChange={(e) => setSourceKind(e.target.value)}
                className="field"
              >
                <option value="rss">RSS / Atom</option>
                <option value="json">JSON</option>
                <option value="youtube">YouTube 搜索</option>
              </select>
            </Field>
            {sourceKind === "youtube" ? (
              <p className="hint">
                需服务端配置 YouTube 数据 API 密钥。采集会向 YouTube
                提交定位关键词。
              </p>
            ) : (
              <>
                <Field
                  title="订阅 URL"
                  hint="仅允许服务端许可的 HTTPS 域名。查询中使用 {keywords} 会将账号关键词发送给所选服务商。"
                >
                  <Input
                    type="url"
                    required
                    name="url"
                    placeholder="https://…"
                  />
                </Field>
                <Field title="归属平台">
                  <select className="field" name="platform">
                    <PlatformOptions />
                  </select>
                </Field>
              </>
            )}
            <Field title="采集间隔（分钟）">
              <Input
                type="number"
                name="interval_minutes"
                min={15}
                max={10080}
                defaultValue="60"
                required
              />
            </Field>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                name="enabled"
                className="size-4 accent-emerald-700"
              />
              启用定时采集
            </label>
            <Button type="submit" disabled={op.busy}>
              <Spin show={op.pending === "save-source"} />
              保存订阅源
            </Button>
          </form>
        </Drawer>
      )}
    </>
  );
}
function PlatformOptions() {
  return (
    <>
      <option value="web">网页</option>
      {platformKeys.map((k) => (
        <option key={k} value={k}>
          {platforms[k]}
        </option>
      ))}
    </>
  );
}
