"use client";
import { useState } from "react";
import {
  Activity,
  ArrowRight,
  ChartNoAxesCombined,
  CircleCheck,
  FileText,
  ImageIcon,
  Info,
  LoaderCircle,
  Save,
  ShieldCheck,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Confirm, LoadState, Notice, PageTitle } from "@/components/common";
import {
  api,
  message,
  scenarios,
  useResource,
  type Config,
  type Scenario,
  type TestResult,
} from "@/lib/api";
import { cn, formatTime } from "@/lib/utils";

const cases: {
  scenario: Scenario;
  Icon: LucideIcon;
  description: string;
  hint: string;
}[] = [
  {
    scenario: "copy",
    Icon: FileText,
    description: "生成与改写平台文案",
    hint: "选择适合中文写作、长文与口播稿的模型。",
  },
  {
    scenario: "vision",
    Icon: ImageIcon,
    description: "理解图片和视频画面",
    hint: "请选择兼容图像输入的模型。连通性测试仅检查基础文本请求。",
  },
  {
    scenario: "review",
    Icon: ChartNoAxesCombined,
    description: "分析指标并生成复盘",
    hint: "选择适合分析结构化数据和归纳趋势的模型。",
  },
];
type Fields = { base_url: string; model: string; api_key: string };
const fields = (cfg?: Config): Fields => ({
  base_url: cfg?.base_url ?? "https://api.openai.com/v1",
  model: cfg?.model ?? "",
  api_key: "",
});
const normalized = (url: string) => url.trim().replace(/\/+$/, "");
type Feedback = { error: boolean; content: string };

export default function SettingsPage() {
  const { data, error, refresh } = useResource<Config[]>("llm-configs");
  return (
    <>
      <PageTitle
        title="模型配置"
        subtitle="为每个场景指定独立的 OpenAI 兼容模型。"
      />
      {data ? (
        <Settings configs={data} />
      ) : (
        <LoadState error={error} retry={refresh} />
      )}
    </>
  );
}
function Settings({ configs }: { configs: Config[] }) {
  const [saved, setSaved] = useState(configs);
  const [scenario, setScenario] = useState<Scenario>("copy");
  const [drafts, setDrafts] = useState<Partial<Record<Scenario, Fields>>>({});
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [pending, setPending] = useState<"save" | "test" | "remove" | null>(
    null,
  );
  const [deleting, setDeleting] = useState(false);
  const [removeError, setRemoveError] = useState("");
  const busy = pending !== null;
  const current = saved.find((x) => x.scenario === scenario);
  const state = drafts[scenario] ?? fields(current);
  const { hint } = cases.find((c) => c.scenario === scenario)!;
  const retainKey =
    !!current?.has_api_key &&
    normalized(current.base_url) === normalized(state.base_url);
  const unsaved = !!drafts[scenario];
  const change = (p: Partial<Fields>) => {
    setDrafts((prev) => ({ ...prev, [scenario]: { ...state, ...p } }));
    setFeedback(null);
  };
  const clearDraft = () =>
    setDrafts((old) => ({ ...old, [scenario]: undefined }));
  const submit = async (mode: "save" | "test") => {
    if (busy) return;
    const payload = {
      base_url: normalized(state.base_url),
      model: state.model.trim(),
      ...(state.api_key.trim() ? { api_key: state.api_key.trim() } : {}),
    };
    const fail = (content: string) => setFeedback({ error: true, content });
    if (!payload.base_url || !payload.model || (!payload.api_key && !retainKey))
      return fail("请补全接口地址、模型 ID 和 API Key。");
    try {
      const url = new URL(payload.base_url);
      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        url.search ||
        url.hash
      )
        throw Error();
    } catch {
      return fail("请使用有效的 HTTPS 接口地址，不要包含凭据、参数或锚点。");
    }
    setPending(mode);
    setFeedback(null);
    try {
      if (mode === "test") {
        const result = await api<TestResult>(
          "llm-configs/" + scenario + "/test",
          "POST",
          payload,
        );
        setFeedback({
          error: !result.ok,
          content:
            (result.ok ? "连接成功" : "连接失败") +
            " · " +
            result.latency_ms +
            " ms。" +
            result.message,
        });
      } else {
        const result = await api<Config>(
          "llm-configs/" + scenario,
          "PUT",
          payload,
        );
        setSaved((prev) => [
          ...prev.filter((x) => x.scenario !== scenario),
          result,
        ]);
        clearDraft();
        setFeedback({
          error: false,
          content: scenarios[scenario] + "配置已保存。",
        });
      }
    } catch (e) {
      fail(message(e));
    } finally {
      setPending(null);
    }
  };
  const remove = async () => {
    setPending("remove");
    setRemoveError("");
    try {
      await api<void>("llm-configs/" + scenario, "DELETE");
      setSaved((prev) => prev.filter((x) => x.scenario !== scenario));
      clearDraft();
      setDeleting(false);
      setFeedback({ error: false, content: "已移除该场景的模型配置。" });
    } catch (e) {
      setRemoveError(message(e));
    } finally {
      setPending(null);
    }
  };
  return (
    <>
      <div className="grid items-start gap-5 xl:grid-cols-[300px_minmax(0,1fr)]">
        <section className="panel min-w-0 p-3">
          <div className="flex items-center justify-between px-3 pb-4 pt-3">
            <h2 className="section-title">模型场景</h2>
            <span className="hint">{saved.length} / 3 已配置</span>
          </div>
          <div className="grid gap-2 md:grid-cols-3 xl:grid-cols-1">
            {cases.map(({ scenario: key, Icon, description }) => {
              const cfg = saved.find((x) => x.scenario === key);
              return (
                <button
                  key={key}
                  type="button"
                  disabled={busy}
                  aria-pressed={scenario === key}
                  onClick={() => {
                    setScenario(key);
                    setFeedback(null);
                  }}
                  className={cn(
                    "flex min-w-0 items-start gap-3 rounded-xl border p-3 text-left transition-colors",
                    scenario === key
                      ? "border-emerald-200 bg-emerald-50/70"
                      : "border-transparent hover:bg-slate-50",
                  )}
                >
                  <span
                    className={cn(
                      "grid size-9 shrink-0 place-items-center rounded-lg",
                      scenario === key
                        ? "bg-emerald-100 text-emerald-800"
                        : "bg-slate-100 text-slate-600",
                    )}
                  >
                    <Icon size={18} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-1.5 font-semibold">
                      {scenarios[key]}
                      {cfg && (
                        <CircleCheck
                          className="size-4 text-emerald-700"
                          aria-label="已配置"
                        />
                      )}
                    </span>
                    <span className="hint mt-1 block truncate">
                      {drafts[key]
                        ? "有未保存修改"
                        : (cfg?.model ?? description)}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
        <section className="panel min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-5 sm:px-7">
            <h2 className="section-title">{scenarios[scenario]}模型</h2>
            <span className="hint">
              {unsaved
                ? "有未保存修改"
                : current
                  ? "最近更新 " + formatTime(current.updated_at)
                  : "尚未配置"}
            </span>
          </div>
          <form
            className="space-y-5 p-5 sm:p-7"
            onSubmit={(event) => {
              event.preventDefault();
              void submit("save");
            }}
            autoComplete="off"
          >
            <div className="space-y-2">
              <label className="field-label" htmlFor="base-url">
                接口地址（Base URL）
              </label>
              <Input
                id="base-url"
                type="url"
                value={state.base_url}
                autoCapitalize="none"
                spellCheck={false}
                onChange={(e) => change({ base_url: e.target.value })}
                required
                maxLength={512}
                disabled={busy}
              />
              <p className="hint">
                填写版本根路径，不含 /chat/completions。自定义域名需由管理员加入
                LLM_ALLOWED_HOSTS。
              </p>
            </div>
            <div className="space-y-2">
              <label className="field-label" htmlFor="model-id">
                模型 ID
              </label>
              <Input
                id="model-id"
                value={state.model}
                onChange={(e) => change({ model: e.target.value })}
                placeholder="输入服务商提供的模型名称"
                spellCheck={false}
                autoCapitalize="none"
                required
                maxLength={120}
                disabled={busy}
              />
              <p className="hint">{hint}</p>
            </div>
            <div className="space-y-2">
              <label className="field-label" htmlFor="api-key">
                API Key
              </label>
              <Input
                id="api-key"
                type="password"
                autoComplete="new-password"
                value={state.api_key}
                onChange={(e) => change({ api_key: e.target.value })}
                placeholder={
                  retainKey
                    ? "已设置，留空沿用现有密钥"
                    : "输入本场景的 API Key"
                }
                required={!retainKey}
                maxLength={4096}
                disabled={busy}
              />
              <p className="hint flex items-start gap-1.5">
                <ShieldCheck className="mt-0.5 size-4 shrink-0 text-emerald-700" />
                {current?.has_api_key && !retainKey
                  ? "地址已变更，请重新输入密钥。"
                  : "密钥加密存储，保存后不会回显。"}
              </p>
            </div>
            <div className="flex gap-2 rounded-lg bg-slate-50 p-3 text-xs leading-5 text-slate-600">
              <Info className="mt-0.5 size-4 shrink-0" />
              测试会向当前地址发起一次真实请求，可能产生少量费用，不会保存修改。
            </div>
            {feedback && (
              <Notice error={feedback.error}>{feedback.content}</Notice>
            )}
            <div className="flex flex-wrap items-center justify-end gap-2 border-t pt-5">
              {current && (
                <Button
                  className="mr-auto text-rose-700 hover:bg-rose-50 hover:text-rose-800"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setRemoveError("");
                    setDeleting(true);
                  }}
                  disabled={busy}
                >
                  <Trash2 />
                  移除
                </Button>
              )}
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => void submit("test")}
              >
                {pending === "test" ? (
                  <LoaderCircle className="animate-spin" />
                ) : (
                  <Activity />
                )}
                测试连接
              </Button>
              <Button type="submit" disabled={busy}>
                {pending === "save" ? (
                  <LoaderCircle className="animate-spin" />
                ) : (
                  <Save />
                )}
                保存配置
              </Button>
            </div>
          </form>
        </section>
      </div>
      <section className="panel flex flex-wrap items-center gap-3 p-5">
        <ArrowRight className="size-4 text-slate-400" />
        <div>
          <h2 className="font-semibold">多模态扩展</h2>
          <p className="hint">
            内容工厂支持生成图文卡片和字幕视频。使用 Edge TTS
            需先在服务端启用外部配音。
          </p>
        </div>
        <span className="ml-auto rounded-md bg-slate-100 px-2 py-1 text-xs text-slate-600">
          服务端配置
        </span>
      </section>
      <Dialog
        open={deleting}
        onOpenChange={(v) => {
          if (!busy) setDeleting(v);
        }}
      >
        <DialogContent locked={busy}>
          <Confirm
            title="移除模型配置？"
            description={
              "将删除「" +
              scenarios[scenario] +
              "」保存的配置和密钥，其他场景不受影响。"
            }
            confirm="确认移除"
            loading={busy}
            error={removeError}
            onCancel={() => setDeleting(false)}
            onConfirm={() => void remove()}
          />
        </DialogContent>
      </Dialog>
    </>
  );
}
