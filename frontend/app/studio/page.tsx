"use client";
import { useRenderJob } from "@/lib/use-render-job";
import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { CheckCheck, ImageIcon, Save, Sparkles } from "lucide-react";
import {
  LoadState,
  PageTitle,
  PlatformMark,
  Notice,
} from "@/components/common";
import { Assets } from "@/components/assets";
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
  State,
  useOperation,
} from "@/components/workflow";
import { api, platforms, useResource } from "@/lib/api";
import { type Draft, dateTime, formats } from "@/lib/workflow";
import { cn } from "@/lib/utils";

const tracks: Record<string, string> = {
  silent_estimated: "无配音 · 预估字幕时间轴",
  edge_estimated: "Edge TTS · 预估字幕时间轴",
  edge_whisper: "Edge TTS · Whisper 字幕时间轴",
  local_cards: "本地图文模板",
  html_cards: "HTML 图文模板",
  ai_background: "AI 背景图",
};
export default function Studio() {
  return (
    <Suspense fallback={<p role="status">正在加载…</p>}>
      <Workbench />
    </Suspense>
  );
}
function Workbench() {
  const params = useSearchParams(),
    drafts = useResource<Draft[]>("drafts");
  const [pick, setPick] = useState(params.get("draft") ?? "");
  const [dirty, setDirty] = useState(false),
    [working, setWorking] = useState(false),
    [query, setQuery] = useState("");
  const items = drafts.data ?? [],
    selected = items.find((d) => d.id === pick) ?? items[0];
  const visible = items.filter((d) =>
    [d.title, d.display_name, platforms[d.platform]]
      .join(" ")
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  const disabled = working || dirty;
  return (
    <>
      <PageTitle
        title="内容工厂"
        subtitle="编辑文案、预览成品，再确认可发布的版本。"
      >
        <Refresh
          onClick={drafts.refresh}
          loading={drafts.loading || disabled}
        />
        <NextLink href="/radar">选择新选题</NextLink>
      </PageTitle>
      {!drafts.data ? (
        <LoadState error={drafts.error} retry={drafts.refresh} />
      ) : !items.length ? (
        <Empty title="创作队列为空">
          从 <NextLink href="/radar">选题雷达</NextLink> 选择选题与目标账号。
        </Empty>
      ) : (
        <div className="grid min-w-0 items-start gap-5 xl:grid-cols-[292px_minmax(0,1fr)]">
          <section className="panel min-w-0 p-3">
            <h2 className="section-title p-2">
              创作队列{" "}
              <span className="hint">
                {visible.length} / {items.length}
              </span>
            </h2>
            <Input
              aria-label="搜索创作队列"
              type="search"
              className="mb-3"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="标题、平台或账号"
            />
            {dirty && (
              <p className="hint mb-2 px-2">先保存或撤销修改，再切换草稿。</p>
            )}
            <div className="max-h-60 space-y-2 overflow-y-auto xl:max-h-[68vh]">
              {visible.map((d) => (
                <button
                  key={d.id}
                  disabled={disabled}
                  type="button"
                  aria-pressed={selected.id === d.id}
                  className={cn(
                    "flex w-full min-w-0 items-start gap-2 rounded-xl border p-3 text-left transition-colors hover:bg-slate-50",
                    selected.id === d.id
                      ? "border-emerald-200 bg-emerald-50/80"
                      : "border-transparent",
                  )}
                  onClick={() => setPick(d.id)}
                >
                  <PlatformMark platform={d.platform} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">
                      {d.title || "未命名草稿"}
                    </span>
                    <span className="hint block truncate">
                      {d.display_name} · {formats[d.media_type]}
                    </span>
                    <span className="mt-2 flex flex-wrap items-center gap-2">
                      <State status={d.status} />
                      <span className="hint">v{d.current_revision ?? 0}</span>
                    </span>
                  </span>
                </button>
              ))}
              {!visible.length && <p className="hint p-3">没有匹配的草稿。</p>}
            </div>
          </section>
          <Editor
            key={
              selected.id +
              ":" +
              (selected.current_revision ?? 0) +
              ":" +
              selected.status
            }
            draft={selected}
            setDirty={setDirty}
            updated={() => {
              setDirty(false);
              setPick(selected.id);
              drafts.refresh();
            }}
            setWorking={setWorking}
          />
        </div>
      )}
    </>
  );
}
function Editor({
  draft,
  setDirty,
  updated,
  setWorking,
}: {
  draft: Draft;
  setDirty: (b: boolean) => void;
  updated: () => void;
  setWorking: (b: boolean) => void;
}) {
  const op = useOperation(),
    [panel, setPanel] = useState<
      "generate" | "render" | "approve" | "save" | null
    >(null);
  const [queued, setQueued] = useState(draft.media_type === "video"),
    job = useRenderJob(draft.id, updated);
  const initial = {
    media_type: draft.media_type,
    title: draft.title ?? "",
    body: draft.body ?? "",
    video_script: draft.video_script ?? "",
  };
  const [text, setText] = useState(initial),
    [target, setTarget] = useState("all"),
    [mode, setMode] = useState("template"),
    [instruction, setInstruction] = useState("");
  const [kind, setKind] = useState(
      draft.media_type === "video" ? "video" : "image_set",
    ),
    [ratio, setRatio] = useState("9:16"),
    [narration, setNarration] = useState("none"),
    [imageMode, setImageMode] = useState("template");
  const changed = (v: typeof text) =>
    Object.keys(v).some(
      (k) => v[k as keyof typeof text] !== initial[k as keyof typeof text],
    );
  const edit = (v: Partial<typeof text>) => {
    const n = { ...text, ...v };
    setText(n);
    setDirty(changed(n));
    op.clear();
  };
  const rev = draft.current_revision ?? 0,
    payload = draft.platform_payload;
  const assets = draft.assets ?? [],
    approved = draft.status === "approved" && !!draft.approval_id;
  const ready = rev > 0 && !!text.body.trim() && !!text.title.trim();
  const validAssets =
    draft.media_type === "text" ||
    assets.some(
      (a) => a.kind === (draft.media_type === "video" ? "video" : "image"),
    );
  const launch = (key: typeof panel) => {
    op.clear();
    setPanel(key);
  };
  const run = (
    action: "generate" | "render" | "approve" | "save",
    body: object,
  ) => {
    setWorking(true);
    void op
      .perform(action, async () => {
        job.clear();
        if (action === "render" && queued) {
          await job.queue({ expected_revision: rev, ...body });
          setPanel(null);
          return;
        }
        const result = await api<Draft>(
          "drafts/" + draft.id + (action === "save" ? "" : "/" + action),
          action === "save" ? "PATCH" : "POST",
          { expected_revision: rev, ...body },
        );
        setPanel(null);
        updated();
        return "已更新到 v" + result.current_revision + "。";
      })
      .finally(() => setWorking(false));
  };
  const dirty = changed(text),
    busy = op.busy;
  const risky = mode === "ai";
  const readOnly =
    job.active ||
    ["generating", "published", "publishing", "archived"].includes(
      draft.status,
    );
  const blocks = busy || dirty || readOnly;
  const warn = approved
    ? "修改会撤销本版审核并取消仍在排队的旧任务，已发布的内容不变。"
    : "变更会建立新版本，旧版素材需要重新制作。";
  const save = () =>
    approved || assets.length ? launch("save") : run("save", text);
  const count =
    kind === "video"
      ? Array.from(text.video_script || text.body).length
      : Array.from(text.body).length;
  return (
    <section className="panel min-w-0">
      <div className="flex flex-wrap items-center gap-3 border-b p-5">
        <PlatformMark platform={draft.platform} />
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-semibold">{draft.display_name}</h2>
          <p className="hint">
            {platforms[draft.platform]} · {formats[draft.media_type]} · v{rev} ·{" "}
            {dateTime(draft.updated_at)}
          </p>
        </div>
        <OpenLink url={draft.source_url}>原文</OpenLink>
        <State status={draft.status} />
      </div>
      <div className="space-y-5 p-5">
        {!panel && op.feedback}
        {job.active && (
          <Notice>{job.status} 可以切换草稿，返回后会继续查询进度。</Notice>
        )}
        {job.error && <Notice error>{job.error}</Notice>}
        {draft.generation_error && (
          <Notice error>{draft.generation_error}</Notice>
        )}
        {approved && (
          <Notice>
            已审核 v{rev}。{warn}
          </Notice>
        )}
        {readOnly && <p className="hint">此状态下只能预览当前版本。</p>}
        {payload && (payload.hook || payload.emotion || payload.outline) && (
          <div className="space-y-2 rounded-xl bg-slate-50 p-4 text-[13px] leading-6 text-slate-700 [overflow-wrap:anywhere]">
            <h3 className="font-semibold">创作拆解</h3>
            {payload.hook && <p>开场 · {payload.hook}</p>}
            {payload.emotion && <p>情绪 · {payload.emotion}</p>}
            {payload.outline && (
              <p>
                结构 ·{" "}
                {Array.isArray(payload.outline)
                  ? payload.outline.join(" → ")
                  : payload.outline}
              </p>
            )}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            disabled={blocks || approved}
            onClick={() => launch("generate")}
          >
            <Sparkles />
            生成或改写
          </Button>
          <Button
            variant="outline"
            disabled={blocks || approved || !ready}
            onClick={() => launch("render")}
          >
            <ImageIcon />
            制作素材
          </Button>
          {dirty && (
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => edit(initial)}
            >
              撤销修改
            </Button>
          )}
          <Button
            className="ml-auto"
            disabled={
              busy ||
              !dirty ||
              !text.title.trim() ||
              !text.body.trim() ||
              readOnly
            }
            onClick={save}
          >
            <Save />
            保存修改
          </Button>
        </div>
        <Field
          title="发布形式"
          hint="切换形式后请保存修改；改回纯文字后无需制作素材。"
        >
          <select
            className="field"
            disabled={busy || readOnly}
            value={text.media_type}
            onChange={(e) =>
              edit({ media_type: e.target.value as Draft["media_type"] })
            }
          >
            {Object.entries(formats).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </Field>
        <Field title="标题">
          <Input
            value={text.title}
            maxLength={180}
            disabled={busy || readOnly}
            onChange={(e) => edit({ title: e.target.value })}
          />
        </Field>
        <Field title="正文" hint={text.body.length + " / 12000"}>
          <Textarea
            rows={8}
            value={text.body}
            maxLength={12000}
            disabled={busy || readOnly}
            onChange={(e) => edit({ body: e.target.value })}
            placeholder="手动创作，或点击上方按钮生成初稿。"
          />
        </Field>
        <Field
          title="口播脚本（选填）"
          hint="视频优先使用脚本，留空时使用正文。"
        >
          <Textarea
            value={text.video_script}
            maxLength={2400}
            disabled={busy || readOnly}
            rows={3}
            onChange={(e) => edit({ video_script: e.target.value })}
          />
        </Field>
        {!!assets.length && (
          <>
            <h3 className="font-semibold">素材预览 · v{rev}</h3>
            {draft.render_track && (
              <p className="hint">{tracks[draft.render_track]}</p>
            )}
            <Assets draft={draft} />
          </>
        )}
        {ready && !validAssets && (
          <p className="hint">
            当前为{formats[draft.media_type]}任务，请先制作并预览对应素材。
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-5">
          <span className="hint">
            {dirty
              ? "尚未保存，先保存修改再审核。"
              : "审核仅锁定当前版本，不会自动发布。"}
          </span>
          {approved && !dirty ? (
            <NextLink href={"/schedule?draft=" + draft.id}>安排发布</NextLink>
          ) : (
            <Button
              disabled={blocks || !ready || !validAssets}
              onClick={() => launch("approve")}
            >
              <CheckCheck />
              审核此版本
            </Button>
          )}
        </div>
      </div>
      {panel && (
        <Drawer
          title={
            {
              generate: "生成或改写",
              render: "制作素材",
              approve: "确认审核",
              save: "保存为新版本",
            }[panel]
          }
          description={
            panel === "approve"
              ? "逐项核对账号、正文和素材。本次审核不对外发布。"
              : panel === "render"
                ? "制作完成后会生成新版本。请在审核前确认预览。"
                : warn
          }
          busy={busy}
          onClose={() => launch(null)}
        >
          <div className="space-y-1 rounded-xl bg-slate-50 p-4 [overflow-wrap:anywhere]">
            <p className="hint">
              {platforms[draft.platform]} · {draft.display_name} · v{rev}
            </p>
            <h3 className="font-semibold">{text.title}</h3>
          </div>
          {panel === "generate" && (
            <>
              <Field title="生成方式">
                <select
                  className="field"
                  value={mode}
                  onChange={(e) => {
                    setMode(e.target.value);
                    if (e.target.value === "template") setTarget("all");
                  }}
                >
                  <option value="template">本地模板（不调用大模型）</option>
                  <option value="ai">AI · 文案生成模型</option>
                </select>
              </Field>
              {risky && (
                <>
                  <Field title="改写范围">
                    <select
                      className="field"
                      value={target}
                      onChange={(e) => setTarget(e.target.value)}
                    >
                      <option value="all">完整初稿</option>
                      {ready && (
                        <>
                          <option value="title">仅标题</option>
                          <option value="body">仅正文</option>
                          <option value="video_script">仅口播脚本</option>
                        </>
                      )}
                    </select>
                  </Field>
                  <Field title="改写要求（选填）">
                    <Textarea
                      rows={4}
                      maxLength={800}
                      value={instruction}
                      onChange={(e) => setInstruction(e.target.value)}
                    />
                  </Field>
                  <p className="hint">
                    将向已配置的模型发送选题、人设和相关文案，可能产生费用。请核对事实并尊重原作。
                  </p>
                </>
              )}
              {op.feedback}
              <Button
                disabled={busy}
                onClick={() =>
                  run("generate", {
                    mode,
                    target,
                    instruction:
                      risky && instruction.trim()
                        ? instruction.trim()
                        : undefined,
                  })
                }
              >
                <Spin show={busy} />
                {risky ? "调用 AI 生成" : "生成本地初稿"}
              </Button>
            </>
          )}
          {panel === "render" && (
            <>
              <Field title="素材形式">
                <select
                  className="field"
                  value={kind}
                  onChange={(e) => {
                    setKind(e.target.value);
                    setQueued(e.target.value === "video");
                  }}
                >
                  <option value="image_set">图文组卡</option>
                  <option value="video">字幕视频</option>
                </select>
              </Field>
              {kind === "video" ? (
                <Field title="画幅">
                  <select
                    className="field"
                    value={ratio}
                    onChange={(e) => setRatio(e.target.value)}
                  >
                    <option value="9:16">9:16 竖屏</option>
                    <option value="16:9">16:9 横屏</option>
                  </select>
                </Field>
              ) : (
                <p className="hint">4:5 竖版组图 · 1080 × 1350</p>
              )}
              {kind === "video" && (
                <Field title="配音">
                  <select
                    className="field"
                    value={narration}
                    onChange={(e) => setNarration(e.target.value)}
                  >
                    <option value="none">无配音 · 字幕</option>
                    <option value="edge">Edge TTS · 外部配音</option>
                  </select>
                </Field>
              )}
              <Field title={kind === "video" ? "视频背景" : "制图方式"}>
                <select
                  className="field"
                  value={imageMode}
                  onChange={(e) => setImageMode(e.target.value)}
                >
                  <option value="template">本地模板</option>
                  <option value="ai">外部 AI 生图</option>
                </select>
              </Field>
              <label className="flex items-center gap-2 text-[13px]">
                <input
                  type="checkbox"
                  checked={queued}
                  disabled={busy}
                  onChange={(e) => setQueued(e.target.checked)}
                  className="size-4 accent-emerald-700"
                />
                后台制作（需要启动调度器和任务进程）
              </label>
              <p className="hint">
                {kind === "video"
                  ? "口播文本 " + count + " / 600 字"
                  : "正文 " + count + " / 1200 字"}
                。制作耗时较长，请勿重复提交。
              </p>
              {((kind === "video" && narration === "edge") ||
                imageMode === "ai") && (
                <p className="text-[13px] leading-6 text-amber-900">
                  需要服务端启用对应能力，会把相关文案发送给外部服务商，并可能产生费用。
                </p>
              )}
              {op.feedback}
              <Button
                disabled={busy || count > (kind === "video" ? 600 : 1200)}
                onClick={() =>
                  run("render", {
                    kind,
                    ratio,
                    narration: kind === "video" ? narration : "none",
                    image_mode: imageMode,
                  })
                }
              >
                <Spin show={busy} />
                开始制作
              </Button>
            </>
          )}
          {(panel === "approve" || panel === "save") && (
            <>
              <p className="whitespace-pre-wrap leading-7 [overflow-wrap:anywhere]">
                {text.body}
              </p>
              {text.video_script && (
                <div className="whitespace-pre-wrap rounded-xl border p-4 leading-6 [overflow-wrap:anywhere]">
                  口播脚本：{text.video_script}
                </div>
              )}
              {panel === "approve" && <Assets draft={draft} />}
              {op.feedback}
              <Button
                disabled={busy}
                onClick={() =>
                  panel === "approve" ? run("approve", {}) : run("save", text)
                }
              >
                <Spin show={busy} />
                {panel === "approve" ? "确认审核 v" + rev : "确认保存新版本"}
              </Button>
            </>
          )}
        </Drawer>
      )}
    </section>
  );
}
