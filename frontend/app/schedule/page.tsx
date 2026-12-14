"use client";
import { useState, Suspense, useEffect } from "react";
import { useSearchParams } from "next/navigation";
import {
  CalendarPlus,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Send,
} from "lucide-react";
import { ManualHandoff } from "@/components/manual-handoff";
import { Assets } from "@/components/assets";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  LoadState,
  Notice,
  PageTitle,
  PlatformMark,
} from "@/components/common";
import {
  Drawer,
  Empty,
  Field,
  NextLink,
  OpenLink,
  Refresh,
  Spin,
  State,
  useOperation,
} from "@/components/workflow";
import { api, useResource, platforms } from "@/lib/api";
import {
  dateTime,
  formats,
  iso,
  str,
  type Connection,
  type Draft,
  type Task,
} from "@/lib/workflow";
import { cn } from "@/lib/utils";

function localDay(raw: Date) {
  return [
    raw.getFullYear(),
    String(raw.getMonth() + 1).padStart(2, "0"),
    String(raw.getDate()).padStart(2, "0"),
  ].join("-");
}
const channel = (t: Task) =>
  t.method === "manual_handoff" ? "人工发布" : "官方 API";
export default function SchedulePage() {
  return (
    <Suspense fallback={<p role="status">正在加载…</p>}>
      <Route />
    </Suspense>
  );
}
function Route() {
  const params = useSearchParams();
  return (
    <Schedule
      key={params.toString()}
      taskId={params.get("task") ?? ""}
      draftId={params.get("draft") ?? ""}
    />
  );
}
function Schedule({ taskId, draftId }: { taskId: string; draftId: string }) {
  const tasks = useResource<Task[]>("schedule"),
    drafts = useResource<Draft[]>("drafts");
  const op = useOperation();
  const [panel, setPanel] = useState<"new" | "run" | "task" | null>(
    taskId ? "task" : draftId ? "new" : null,
  );
  const [selected, setSelected] = useState(taskId.toLowerCase()),
    [day, setDay] = useState(""),
    [filter, setFilter] = useState("");
  const refresh = () => {
    tasks.refresh();
    drafts.refresh();
  };
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const t = setInterval(() => setNow(new Date()), 30000);
    return () => clearInterval(t);
  }, []);
  const approved = (drafts.data ?? []).filter(
    (d) => d.status === "approved" && d.approval_id && d.current_revision,
  );
  const matches = (tasks.data ?? []).filter(
    (t) =>
      (!day || localDay(new Date(t.scheduled_at)) === day) &&
      (!filter || t.status === filter),
  );
  const current = tasks.data?.find((t) => t.id === selected);
  const close = () => {
    setPanel(null);
    op.clear();
  };
  const done = (summary: string) => {
    setPanel(null);
    refresh();
    return summary;
  };
  const active = (tasks.data ?? []).filter((t) =>
    ["queued", "scheduled"].includes(t.status),
  );
  const handoffDue = (t: Task) =>
    t.method === "manual_handoff" &&
    ["scheduled", "queued"].includes(t.status) &&
    !!now &&
    Date.parse(t.scheduled_at) <= now.getTime();
  const due = active.filter(
    (t) => now && Date.parse(t.scheduled_at) <= now.getTime(),
  );
  return (
    <>
      <PageTitle
        title="发布日历"
        subtitle="仅可安排已审核版本。以下时间均为当前设备时区。"
      >
        <Refresh onClick={refresh} loading={tasks.loading || op.busy} />
        <Button
          variant="outline"
          onClick={() => {
            op.clear();
            setPanel("run");
          }}
        >
          <Clock3 />
          处理到期任务
        </Button>
        <Button
          onClick={() => {
            op.clear();
            setPanel("new");
          }}
        >
          <CalendarPlus />
          新建排期
        </Button>
      </PageTitle>
      {!panel && op.feedback}
      {panel === "task" && tasks.data && !current && (
        <Notice error>没有找到该发布任务，请从日历中重新选择。</Notice>
      )}
      {!tasks.data ? (
        <LoadState error={tasks.error} retry={tasks.refresh} />
      ) : (
        <div className="grid items-start gap-5 xl:grid-cols-[320px_minmax(0,1fr)]">
          {now && (
            <Month tasks={tasks.data} day={day} setDay={setDay} now={now} />
          )}
          <section className="panel min-w-0 overflow-hidden">
            <div className="flex flex-wrap items-center gap-3 border-b p-5">
              <h2 className="section-title mr-auto">
                {day || "全部任务"}{" "}
                <span className="hint">{matches.length} 项</span>
              </h2>
              <select
                aria-label="筛选状态"
                value={filter}
                className="field w-fit"
                onChange={(e) => setFilter(e.target.value)}
              >
                <option value="">全部状态</option>
                {[...new Set(tasks.data.map((t) => t.status))].map((s) => (
                  <option key={s} value={s}>
                    {statusNames[s] ?? s}
                  </option>
                ))}
              </select>
            </div>
            {!matches.length ? (
              <Empty
                title={day || filter ? "当前筛选下没有任务" : "还没有发布任务"}
              >
                请先在 <NextLink href="/studio">内容工厂</NextLink> 审核版本。
              </Empty>
            ) : (
              <ul className="divide-y">
                {matches.map((t) => (
                  <li key={t.id}>
                    <button
                      className="flex w-full min-w-0 flex-wrap items-start gap-3 p-5 text-left hover:bg-slate-50"
                      onClick={() => {
                        setSelected(t.id);
                        op.clear();
                        setPanel("task");
                      }}
                    >
                      <PlatformMark platform={t.platform} />
                      <span className="min-w-0 flex-1 basis-32">
                        <span className="block truncate font-semibold">
                          {t.title}
                        </span>
                        <span className="hint mt-1 block truncate">
                          {t.account_name} · {channel(t)} · v{t.revision}
                        </span>
                        <span className="hint mt-1 block tabular-nums">
                          {dateTime(t.scheduled_at)}
                        </span>
                      </span>
                      <TaskState task={t} waiting={handoffDue(t)} />
                      <ChevronRight
                        size={16}
                        className="mt-1 shrink-0 text-slate-400"
                      />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
      {panel === "new" && (
        <Drawer
          title="新建排期"
          description="先核对发布账号、审核版本及时间。人工模式不会替你对外发布。"
          busy={op.busy}
          onClose={close}
        >
          {!drafts.data ? (
            <LoadState error={drafts.error} retry={drafts.refresh} />
          ) : !approved.length ? (
            <Empty title="暂无已审核版本">
              <NextLink href="/studio">打开内容工厂</NextLink>
            </Empty>
          ) : (
            <Plan items={approved} requested={draftId} op={op} done={done} />
          )}
        </Drawer>
      )}
      {panel === "run" && (
        <Drawer
          title="处理到期任务"
          description="后台会检查所有到期任务，不仅是筛选结果。人工任务只移到待交接，已确认的官方任务可能立即公开发布。"
          busy={op.busy}
          onClose={close}
        >
          <p className="font-medium">
            当前列表有 {due.length} 项到期，含{" "}
            {due.filter((t) => t.method === "official_api").length} 项官方发布。
          </p>
          {due.map((t) => (
            <div key={t.id} className="space-y-1 rounded-xl border p-4">
              <p className="hint">
                {channel(t)} · {t.account_name} · {platforms[t.platform]} · v
                {t.revision}
              </p>
              <p className="break-words font-semibold">{t.title}</p>
              <p className="whitespace-pre-wrap break-words">{t.body}</p>
            </div>
          ))}
          {op.feedback}
          <Button
            disabled={op.busy || tasks.loading || !!tasks.error}
            onClick={() =>
              void op.perform("run", async () => {
                const r = await api<{ processed: number }>(
                  "schedule/run",
                  "POST",
                  {},
                );
                return done(
                  "处理了 " +
                    r.processed +
                    " 项任务。请以各项状态和平台回执为准。",
                );
              })
            }
          >
            <Spin show={op.busy} />
            确认处理全部到期任务
          </Button>
        </Drawer>
      )}
      {panel === "task" && current && (
        <Drawer
          title="任务详情"
          description={
            platforms[current.platform] +
            " · " +
            current.account_name +
            " · " +
            channel(current) +
            " · v" +
            current.revision
          }
          busy={op.busy}
          onClose={close}
        >
          <TaskDetail
            key={current.id}
            task={current}
            op={op}
            done={done}
            now={now}
          />
        </Drawer>
      )}
    </>
  );
}
import { statusNames } from "@/lib/workflow";
function Month({
  tasks,
  day,
  setDay,
  now,
}: {
  tasks: Task[];
  day: string;
  setDay: (v: string) => void;
  now: Date;
}) {
  const [month, setMonth] = useState(
    new Date(now.getFullYear(), now.getMonth(), 1),
  );
  const y = month.getFullYear(),
    m = month.getMonth(),
    offset = (month.getDay() + 6) % 7;
  const days = new Date(y, m + 1, 0).getDate();
  const counts = new Map<string, number>();
  tasks.forEach((t) => {
    const key = localDay(new Date(t.scheduled_at));
    counts.set(key, (counts.get(key) ?? 0) + 1);
  });
  const move = (n: number) => {
    setMonth(new Date(y, m + n, 1));
    setDay("");
  };
  return (
    <section className="panel min-w-0 p-4">
      <div className="mb-4 flex items-center justify-between">
        <Button
          variant="ghost"
          size="icon"
          aria-label="上月"
          onClick={() => move(-1)}
        >
          <ChevronLeft />
        </Button>
        <h2 className="font-semibold">
          {y} 年 {m + 1} 月
        </h2>
        <Button
          variant="ghost"
          size="icon"
          aria-label="下月"
          onClick={() => move(1)}
        >
          <ChevronRight />
        </Button>
      </div>
      <div className="grid grid-cols-7 gap-0.5 text-center">
        {["一", "二", "三", "四", "五", "六", "日"].map((v) => (
          <span className="hint mb-2" key={v}>
            {v}
          </span>
        ))}
        {Array.from({ length: offset }, (_, i) => (
          <span key={"gap-" + i} />
        ))}
        {Array.from({ length: days }, (_, i) => {
          const key = localDay(new Date(y, m, i + 1)),
            count = counts.get(key) ?? 0;
          return (
            <button
              type="button"
              key={key}
              aria-label={key + "，" + count + " 项任务"}
              aria-pressed={day === key}
              onClick={() => setDay(day === key ? "" : key)}
              className={cn(
                "relative flex h-10 items-center justify-center rounded-lg text-[13px] tabular-nums transition-colors hover:bg-slate-100",
                key === localDay(now) &&
                  "font-bold text-emerald-800 ring-1 ring-inset ring-emerald-300",
                key === day && "bg-slate-900 text-white hover:bg-slate-800",
              )}
            >
              {i + 1}
              {count > 0 && (
                <span className="absolute bottom-1 size-1.5 rounded-full bg-primary" />
              )}
            </button>
          );
        })}
      </div>
      <div className="mt-4 flex items-center justify-between border-t pt-3">
        <span className="hint flex items-center gap-2">
          <span className="size-1.5 rounded-full bg-primary" />
          当天有任务
        </span>
        <Button variant="link" size="sm" onClick={() => setDay("")}>
          显示全部
        </Button>
      </div>
    </section>
  );
}
type ActionProps = {
  op: ReturnType<typeof useOperation>;
  done: (s: string) => string;
};
function Plan({
  items,
  requested,
  op,
  done,
}: { items: Draft[]; requested: string } & ActionProps) {
  const [id, setId] = useState(
    requested ? (items.find((x) => x.id === requested)?.id ?? "") : items[0].id,
  );
  const selected = items.find((d) => d.id === id);
  return (
    <>
      <Field title="已审核稿件">
        <select
          className="field"
          disabled={op.busy}
          value={id}
          onChange={(e) => {
            op.clear();
            setId(e.target.value);
          }}
        >
          <option value="" disabled>
            原稿不可用，请重新选择
          </option>
          {items.map((d) => (
            <option key={d.id} value={d.id}>
              {d.display_name} · {d.title} · v{d.current_revision}
            </option>
          ))}
        </select>
      </Field>
      {selected && (
        <Dispatch key={selected.id} draft={selected} op={op} done={done} />
      )}
    </>
  );
}
function Dispatch({ draft, op, done }: { draft: Draft } & ActionProps) {
  const conn = useResource<
    Connection & {
      refresh_enabled?: boolean;
      refresh_pending?: boolean;
      refresh_expires_at?: string | null;
    }
  >("accounts/" + draft.social_account_id + "/connection");
  const [official, setOfficial] = useState(false),
    [now, setNow] = useState(true),
    [date, setDate] = useState(""),
    [confirmed, setConfirmed] = useState(false);
  const [key, setKey] = useState("");
  const dueAt = now || !date ? Date.now() : Date.parse(date);
  const authorized =
    conn.data?.auth_status === "connected" &&
    (!conn.data.expires_at || Date.parse(conn.data.expires_at) > dueAt);
  const renewable =
    conn.data?.refresh_enabled &&
    (!conn.data.refresh_expires_at ||
      Date.parse(conn.data.refresh_expires_at) > dueAt);
  const adapter =
    conn.data?.official_supported &&
    conn.data.official_enabled &&
    (authorized || renewable);
  const compatible =
    draft.platform === "douyin"
      ? ["video", "image_set"].includes(draft.media_type)
      : draft.platform === "youtube"
        ? draft.media_type === "video"
        : ["x", "reddit"].includes(draft.platform) &&
          draft.media_type === "text";
  const douyinLength = Array.from(draft.title + "\n" + draft.body).length;
  const tooLong = draft.platform === "douyin" && douyinLength > 1000;
  const reset = () => {
    setConfirmed(false);
    setKey("");
    op.clear();
  };
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        void op.perform("create", async () => {
          if (official && (!adapter || !compatible || !confirmed || tooLong))
            throw Error("请先连接账号并确认对外发布。");
          if (!now && (!date || new Date(date).getTime() <= Date.now()))
            throw Error("请选择未来时间。");
          const unique = key || crypto.randomUUID();
          setKey(unique);
          const result = await api<Task>("schedule", "POST", {
            draft_id: draft.id,
            revision: draft.current_revision,
            method: official ? "official_api" : "manual_handoff",
            scheduled_at: now ? null : iso(date),
            idempotency_key: unique,
            confirm_publish: official && confirmed,
          });
          return done(
            "发布任务已建立，当前状态：" +
              (statusNames[result.status] ?? result.status) +
              "。",
          );
        });
      }}
    >
      <fieldset disabled={op.busy} className="min-w-0 space-y-4">
        <div className="space-y-2 rounded-xl border p-4 [overflow-wrap:anywhere]">
          <p className="hint">
            {platforms[draft.platform]} · {draft.display_name} ·{" "}
            {formats[draft.media_type]} · v{draft.current_revision}
          </p>
          <h3 className="font-semibold">{draft.title}</h3>
          <p className="whitespace-pre-wrap leading-6">{draft.body}</p>
          <Assets draft={draft} />
        </div>
        <Field title="发布方式">
          <select
            className="field"
            value={official ? "official_api" : "manual_handoff"}
            onChange={(e) => {
              reset();
              setOfficial(e.target.value === "official_api");
            }}
          >
            <option value="manual_handoff">人工交接 · 到期由我发布</option>
            <option
              value="official_api"
              disabled={!adapter || !compatible || tooLong}
            >
              官方 API · 自动公开发布
            </option>
          </select>
        </Field>
        {!adapter || !compatible ? (
          <p className="hint">
            官方发布需有效授权，支持 X / Reddit 文字、YouTube
            视频和抖音图文或视频。
            <NextLink href="/accounts">检查授权</NextLink>
          </p>
        ) : null}
        {tooLong && (
          <Notice error>
            抖音标题、换行和正文共 {douyinLength} 字，官方投稿最多 1000
            字。请缩短后重新审核或选择人工交接。
          </Notice>
        )}
        {official && conn.data?.refresh_pending && (
          <p className="hint">正在续期授权，提交前将再次检查。</p>
        )}
        {official &&
          !authorized &&
          renewable &&
          !conn.data?.refresh_pending && (
            <p className="hint">
              此排期需要自动续期；平台拒绝续期时须重新授权。
            </p>
          )}
        {conn.error && <Notice error>{conn.error} 当前仅可人工交接。</Notice>}
        <Field title="执行时间">
          <select
            className="field"
            value={now ? "now" : "later"}
            onChange={(e) => {
              reset();
              setNow(e.target.value === "now");
            }}
          >
            <option value="now">立即入队</option>
            <option value="later">定时入队</option>
          </select>
        </Field>
        {!now && (
          <Field title="本地时间">
            <Input
              type="datetime-local"
              required
              value={date}
              onChange={(e) => {
                reset();
                setDate(e.target.value);
              }}
            />
          </Field>
        )}
        {official && draft.platform === "x" && (
          <p className="hint">X 只发布审核后的完整正文，不含工作标题。</p>
        )}
        {official && draft.platform === "douyin" && (
          <p className="hint">
            将按“标题、换行、正文”提交，共 {douyinLength} / 1000 字。视频最大 50
            MB；图文最多 30 张 PNG，单张最大 20 MB，总计不超过 50
            MB。提交后请等待平台审核。
          </p>
        )}
        {official && draft.platform === "youtube" && (
          <p className="hint">
            YouTube 将以公开视频提交。实际可见性受平台规则限制。
          </p>
        )}
        {official && (
          <label className="flex items-start gap-2 rounded-lg bg-amber-50 p-4 leading-6 text-amber-950">
            <input
              type="checkbox"
              required
              className="mt-1 size-4 shrink-0 accent-emerald-700"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            {draft.platform === "douyin"
              ? "我拥有所需的发布权利，确认通过"
              : "我确认通过"}{" "}
            {platforms[draft.platform]} 的 {draft.display_name}
            {conn.data?.subreddit ? " · r/" + conn.data.subreddit : ""} 账号
            {now ? "立即" : "于 " + date.replace("T", " ")}公开发布审核版本 v
            {draft.current_revision}。
          </label>
        )}
      </fieldset>
      {op.feedback}
      <Button
        type="submit"
        disabled={
          op.busy ||
          (official && (!confirmed || !adapter || !compatible || tooLong))
        }
      >
        <Spin show={op.busy} />
        <Send />
        {official ? "确认安排公开发布" : "创建人工交接任务"}
      </Button>
    </form>
  );
}
function TaskState({ task, waiting }: { task: Task; waiting: boolean }) {
  const pendingDouyin =
    task.status === "needs_reconciliation" &&
    task.last_error_code === "douyin_awaiting_review";
  if (waiting || pendingDouyin)
    return (
      <span className="inline-flex w-fit shrink-0 rounded-md bg-amber-50 px-2 py-1 text-xs font-medium text-amber-900">
        {waiting ? "待人工交接" : "待平台审核"}
      </span>
    );
  if (task.status === "succeeded" && task.method === "manual_handoff")
    return (
      <span className="inline-flex w-fit shrink-0 rounded-md bg-emerald-50 px-2 py-1 text-xs font-medium text-emerald-800">
        人工已确认
      </span>
    );
  return <State status={task.status} />;
}

const reasons: Record<string, string> = {
  confirmed_not_published: "已核对未发布",
  douyin_awaiting_review: "提交成功，等待抖音审核",
  douyin_create_uncertain: "抖音投稿结果不确定",
  douyin_upload_failed: "素材上传失败，未投稿",
  douyin_rejected: "抖音拒绝投稿，请检查权限或内容",
  approval_or_target_changed: "审核版本或发布账号已变更",
  video_missing_or_changed: "视频缺失或校验失败",
  provider_401: "授权已失效，请重新授权",
  official_publish_disabled: "官方发布未开启",
  authorization_or_payload_invalid: "请检查授权和稿件格式",
  claim_expired: "执行超时，请在平台核对",
  youtube_check_visibility: "请核对 YouTube 视频是否已公开",
  duplicate_receipt: "此回执已被使用，请在平台核对",
};
const attemptLabels: Record<string, string> = {
  manual_action: "人工核对",
  succeeded: "官方接口已确认",
  started: "已开始提交",
  unknown_outcome: "待人工核对",
  failed_safe: "未能发布",
};
type Attempt = {
  attempt_no: number;
  state: string;
  sanitized_error_code?: string;
  started_at: string;
  finished_at?: string;
};
function TaskDetail({
  task,
  op,
  done,
  now,
}: { task: Task; now: Date | null } & ActionProps) {
  const attempts = useResource<Attempt[]>("schedule/" + task.id + "/attempts");
  const draft = useResource<Draft>("drafts/" + task.draft_id);
  const [cancel, setCancel] = useState(false),
    [confirm, setConfirm] = useState(false),
    [verify, setVerify] = useState(false);
  const reconciliation = task.status === "needs_reconciliation",
    canCancel = ["scheduled", "queued"].includes(task.status) || reconciliation;
  const due = !!now && Date.parse(task.scheduled_at) <= now.getTime();
  const manual = task.method === "manual_handoff";
  const waiting =
    manual && due && ["scheduled", "queued"].includes(task.status);
  const awaitingDouyin =
    reconciliation && task.last_error_code === "douyin_awaiting_review";
  const lastAttempt = attempts.data?.at(-1);
  const completeForm = (
    <form
      className="space-y-3 border-t pt-4"
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        void op.perform("complete", async () => {
          if (!verify) throw Error("请先核实已发布。");
          await api<Task>("schedule/" + task.id + "/complete", "POST", {
            external_post_url: str(f, "url"),
            published_at: iso(str(f, "published_at")),
          });
          return done("已登记平台永久链接。");
        });
      }}
    >
      <h3 className="font-semibold">
        {manual ? "3. 登记发布结果" : "核实发布结果"}
      </h3>
      <p className="hint">
        仅登记已公开的作品。实际发布时间将用于计算数据回收窗口。
      </p>
      <Field title="已发布内容的永久链接">
        <Input
          name="url"
          type="url"
          required
          maxLength={2048}
          defaultValue={reconciliation ? (task.external_post_url ?? "") : ""}
          placeholder="https://…"
          onChange={() => setVerify(false)}
        />
      </Field>
      <Field
        title="实际发布时间（本机时区）"
        hint="选填。留空使用本次登记时间；24 / 72 小时数据以此为准。"
      >
        <Input
          name="published_at"
          type="datetime-local"
          onChange={() => setVerify(false)}
        />
      </Field>
      <label className="flex min-h-11 items-center gap-2 text-[13px]">
        <input
          type="checkbox"
          className="size-4 shrink-0 accent-emerald-700"
          checked={verify}
          onChange={(e) => setVerify(e.target.checked)}
          required
        />
        我已在对应平台核对该账号和公开内容。
      </label>
      <Button disabled={op.busy || !verify} type="submit">
        <Spin show={op.pending === "complete"} />
        确认已发布
      </Button>
    </form>
  );
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <TaskState task={task} waiting={waiting} />
        <span className="hint">计划时间 {dateTime(task.scheduled_at)}</span>
      </div>
      {waiting ? (
        <ManualHandoff task={task} draft={draft.data}>
          {completeForm}
        </ManualHandoff>
      ) : (
        <>
          <div className="space-y-3 [overflow-wrap:anywhere]">
            <h3 className="font-semibold">{task.title}</h3>
            <p className="whitespace-pre-wrap leading-6">{task.body}</p>
          </div>
          {!manual && draft.data?.current_revision === task.revision && (
            <Assets draft={draft.data} />
          )}
          {manual && !due && canCancel && (
            <p className="hint">
              到达计划时间后，可在这里下载已审核的交接包、前往平台发布并登记作品链接。
            </p>
          )}
        </>
      )}
      {task.last_error_code && !awaitingDouyin && (
        <Notice error>
          {reasons[task.last_error_code] ?? task.last_error_code}
        </Notice>
      )}
      {task.status === "succeeded" && (
        <div className="space-y-1 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-emerald-900">
          <p className="text-[13px] font-medium">
            {manual || lastAttempt?.state === "manual_action"
              ? "人工核对并登记了作品链接"
              : lastAttempt?.state === "succeeded"
                ? "官方接口已返回发布回执"
                : "已登记发布结果"}
          </p>
          <p className="text-xs">{dateTime(task.published_at)}</p>
        </div>
      )}
      {task.external_post_url && (
        <OpenLink url={task.external_post_url}>
          {reconciliation ? "前往核实作品状态" : "查看已发布内容"}
        </OpenLink>
      )}
      {reconciliation && (
        <>
          {awaitingDouyin ? (
            <div
              role="status"
              className="rounded-xl bg-amber-50 p-4 text-[13px] leading-6 text-amber-950"
            >
              已提交抖音，审核通过后请核对公开作品的永久链接和实际发布时间。审核中不要重复投稿，也不要取消排期。
            </div>
          ) : (
            <Notice error>
              上次发布结果不确定。请先在平台核对，避免重复发布。
            </Notice>
          )}
          <OpenLink url={task.dashboard_url}>去平台核对</OpenLink>
          {completeForm}
        </>
      )}
      {op.feedback}
      {canCancel && (
        <div className="space-y-3 border-t pt-4">
          {cancel && reconciliation && (
            <label className="flex items-center gap-2 text-[13px]">
              <input
                type="checkbox"
                className="size-4 accent-emerald-700"
                checked={confirm}
                onChange={(e) => setConfirm(e.target.checked)}
              />
              {awaitingDouyin
                ? "已确认抖音审核未通过，且该投稿不会再发布。"
                : "我已在平台核实此次内容未发布。"}
            </label>
          )}
          <Button
            variant={cancel ? "destructive" : "outline"}
            disabled={op.busy || (cancel && reconciliation && !confirm)}
            onClick={() => {
              if (!cancel) {
                setCancel(true);
                return;
              }
              void op.perform("cancel", async () => {
                await api<Task>(
                  "schedule/" + task.id + "/cancel",
                  "POST",
                  reconciliation ? { confirmed_not_published: true } : {},
                );
                return done("已取消该任务。");
              });
            }}
          >
            {cancel ? "确认取消任务" : "取消任务"}
          </Button>
          {cancel && (
            <Button variant="ghost" onClick={() => setCancel(false)}>
              保留任务
            </Button>
          )}
        </div>
      )}
      <section className="space-y-2 border-t pt-4">
        <h3 className="font-semibold">发布记录</h3>
        {attempts.error ? (
          <Notice error>{attempts.error}</Notice>
        ) : attempts.data?.length ? (
          attempts.data.map((a) => (
            <p className="hint" key={a.attempt_no}>
              第 {a.attempt_no} 次 · {dateTime(a.started_at)} ·{" "}
              {attemptLabels[a.state] ?? statusNames[a.state] ?? a.state}{" "}
              {a.sanitized_error_code &&
                (reasons[a.sanitized_error_code] ?? a.sanitized_error_code)}
            </p>
          ))
        ) : (
          <p className="hint">尚无执行记录</p>
        )}
      </section>
    </>
  );
}
