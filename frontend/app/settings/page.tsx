"use client";
import { useEffect, useState } from "react";
import { PlugZap, Save, Box, AudioLines, Eye, EyeOff } from "lucide-react";
import { api, cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
const presets = [
  {
    name: "OpenAI",
    base: "https://api.openai.com/v1",
    models: ["gpt-4o-mini", "gpt-4o"],
    vision: "gpt-4o-mini",
  },
  {
    name: "Kimi",
    base: "https://api.moonshot.cn/v1",
    models: ["kimi-k3.1-pro", "kimi-k3.1-pro-highspeed"],
    vision: "kimi-k3.1-pro",
  },
  {
    name: "DeepSeek",
    base: "https://api.deepseek.com",
    models: ["deepseek-flash", "deepseek-v4-pro"],
    vision: "deepseek-flash",
  },
  { name: "自定义", base: "", models: [], vision: "" },
];
export default function Settings() {
  const [provider, setProvider] = useState(0),
    [savedBase, remember] = useState("");
  const preset = presets[provider];
  const [cfg, set] = useState<Record<string, string>>({}),
    [configured, mark] = useState<boolean>(),
    [busy, lock] = useState(""),
    [show, reveal] = useState(false),
    [scene, choose] = useState("copy"),
    [msg, notify] = useState(""),
    [ok, success] = useState(false);
  useEffect(() => {
    api("settings")
      .then(({ configured, ...c }) => {
        mark(configured);
        remember(configured ? c.base_url : "");
        const idx = presets.findIndex((p) => p.base === c.base_url);
        setProvider(idx < 0 ? 3 : idx);
        set(c);
      })
      .catch((e) => notify(e.message));
  }, []);
  async function run(test: boolean) {
    lock(test ? "test" : "save");
    notify("");
    try {
      await api(
        test ? "settings/test?scene=" + scene : "settings",
        test ? "POST" : "PUT",
        {
          ...cfg,
          api_key: cfg.api_key || null,
          image_url: cfg.image_url || null,
          image_model: cfg.image_model || null,
        },
      );
      if (!test) {
        mark(true);
        remember(cfg.base_url.replace(/\/+$/, ""));
        set({ ...cfg, api_key: "" });
      }
      success(true);
      notify(test ? "连接成功，模型已响应文本请求" : "配置已保存");
    } catch (e) {
      success(false);
      notify((e as Error).message);
    } finally {
      lock("");
    }
  }
  const same = !!savedBase && cfg.base_url?.replace(/\/+$/, "") === savedBase;
  function changeProvider(i: number) {
    if (i === provider) return;
    const p = presets[i];
    setProvider(i);
    reveal(false);
    notify("");
    choose("copy");
    set({
      ...cfg,
      api_key: "",
      base_url: p.base,
      copy_model: p.models[0] || "",
      vision_model: p.vision,
      review_model: p.models[0] || "",
    });
  }
  function modelSelect(k: string, label: string) {
    if (!preset.base) return field(k, label);
    const choices =
      k === "vision_model" && preset.name === "DeepSeek"
        ? [preset.vision]
        : preset.models;
    return (
      <label>
        {label}
        <select
          disabled={!!busy}
          value={cfg[k] || ""}
          onChange={(e) => {
            set({ ...cfg, [k]: e.target.value });
            notify("");
          }}
        >
          {Array.from(new Set([...choices, cfg[k]].filter(Boolean))).map(
            (v) => (
              <option key={v}>{v}</option>
            ),
          )}
        </select>
      </label>
    );
  }
  function field(k: string, label: string, hint = "") {
    return (
      <label key={k}>
        {label}
        <div className="relative">
          <input
            type={k === "api_key" && !show ? "password" : "text"}
            autoComplete="off"
            placeholder={hint}
            disabled={!!busy}
            value={cfg[k] || ""}
            onChange={(e) => {
              set({
                ...cfg,
                [k]: e.target.value,
                ...(k === "base_url" ? { api_key: "" } : {}),
              });
              notify("");
            }}
          />
          {k === "api_key" && (
            <button
              type="button"
              aria-label="切换密钥可见性"
              className="absolute right-3 top-3 text-slate-500"
              onClick={() => reveal(!show)}
            >
              {show ? <EyeOff size={17} /> : <Eye size={17} />}
            </button>
          )}
        </div>
      </label>
    );
  }
  return (
    <>
      <div>
        <h1>全局配置</h1>
        <p className="mt-2">选择模型服务商，填写对应的 API Key</p>
      </div>
      <section className="panel p-6 space-y-6 max-w-4xl">
        <div className="row">
          <h2 className="flex gap-2 items-center">
            <Box className="text-emerald-600" size={20} />
            大模型服务
          </h2>
          <span className={cn("chip", same && "good")}>
            {configured === undefined
              ? "状态未知"
              : same
                ? "已保存密钥"
                : "未配置"}
          </span>
        </div>
        <div className="space-y-2">
          <div className="font-medium">服务商</div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {presets.map((p, i) => (
              <Button
                key={p.name}
                aria-pressed={provider === i}
                variant="outline"
                disabled={!!busy || configured === undefined}
                className={cn(
                  provider === i &&
                    "border-emerald-500 text-emerald-700 bg-emerald-50 hover:bg-emerald-50",
                )}
                onClick={() => changeProvider(i)}
              >
                {p.name}
              </Button>
            ))}
          </div>
          {preset.base ? (
            <p className="text-xs">{preset.base}</p>
          ) : (
            field("base_url", "Base URL", "https://…/v1")
          )}
          {configured && !same && (
            <p className="text-amber-700 text-xs">
              切换服务商需重新填写密钥。保存后将替换当前配置。
            </p>
          )}
        </div>
        {field(
          "api_key",
          "API Key",
          same ? "••••••••   留空沿用已保存密钥" : "sk-…",
        )}
        <div className="grid md:grid-cols-3 gap-4">
          {modelSelect("copy_model", "文案生成模型")}
          {modelSelect("vision_model", "多模态视觉模型")}
          {modelSelect("review_model", "复盘分析模型")}
        </div>
        <div className="flex items-center flex-wrap gap-3 border-t pt-5">
          <select
            aria-label="测试场景"
            className="w-auto"
            value={scene}
            onChange={(e) => choose(e.target.value)}
          >
            <option value="copy">文案模型</option>
            <option value="vision">视觉模型</option>
            <option value="review">复盘模型</option>
          </select>
          <Button
            variant="outline"
            disabled={!!busy || configured === undefined}
            onClick={() => run(true)}
          >
            <PlugZap size={17} />
            {busy === "test" ? "连接中…" : "测试连接"}
          </Button>
          <small>发送一次简短文本请求，可能产生费用</small>
          <Button
            className="ml-auto"
            disabled={!!busy || configured === undefined}
            onClick={() => run(false)}
          >
            <Save size={16} />
            保存配置
          </Button>
        </div>
        {msg && (
          <p role="status" className={ok ? "text-emerald-700" : "text-red-600"}>
            {msg}
          </p>
        )}
      </section>
      <section className="panel p-6 space-y-5 max-w-4xl">
        <h2 className="flex gap-2 items-center">
          <AudioLines size={20} className="text-emerald-600" />
          多模态扩展<span className="chip">预留配置</span>
        </h2>
        <div className="grid md:grid-cols-3 gap-4">
          {field("tts_provider", "语音合成服务")}
          {field("image_url", "生图 API 地址（选填）")}
          {field("image_model", "生图模型（选填）")}
        </div>
      </section>
      <RadarSettings />
    </>
  );
}

function RadarSettings() {
  const [fallback, setFallback] = useState(false),
    [managed, manage] = useState(false),
    [key, edit] = useState(""),
    [enabled, mark] = useState<boolean>(),
    [msg, notify] = useState(""),
    [busy, lock] = useState(false);
  useEffect(() => {
    api("studio/provider")
      .then((v) => {
        mark(v.configured);
        manage(v.managed);
        setFallback(v.fallback);
      })
      .catch((e) => notify(e.message));
  }, []);
  async function save(value: string) {
    lock(true);
    try {
      const r = await api("studio/provider", "PUT", { key: value });
      mark(r.configured);
      manage(r.managed);
      setFallback(r.fallback);
      edit("");
      notify(
        r.managed
          ? "已恢复服务器密钥"
          : r.configured
            ? "验证通过，密钥已加密保存"
            : "密钥已移除",
      );
    } catch (e) {
      notify((e as Error).message);
    } finally {
      lock(false);
    }
  }
  return (
    <section id="radar" className="panel p-6 space-y-4 max-w-4xl">
      <div className="row">
        <h2>热门作品搜索</h2>
        <span className={cn("chip", enabled && "good")}>
          {enabled === undefined ? "读取中" : enabled ? "已配置" : "可选"}
        </span>
      </div>
      <p className="leading-6">
        抖音、X 和小红书的公开榜单可直接查看。按关键词查询具体作品需提供{" "}
        <a
          className="text-emerald-700 underline"
          href="https://okdata.online/"
          rel="noreferrer"
          target="_blank"
        >
          okdata
        </a>{" "}
        密钥。仅在确认付费搜索后发送搜索词，每个平台请求一页，按服务商价格计费。
      </p>
      {managed && (
        <p className="text-emerald-700">
          当前使用服务器密钥。验证新密钥后，所有作品查询会切换到新密钥。
        </p>
      )}{" "}
      {
        <>
          <label>
            okdata API Key
            <input
              type="password"
              autoComplete="off"
              value={key}
              onChange={(e) => edit(e.target.value)}
              placeholder={enabled ? "已保存，填写可替换" : "粘贴密钥"}
            />
          </label>
          <div className="flex gap-2 flex-wrap">
            <Button
              disabled={busy || !key.trim()}
              onClick={() => save(key.trim())}
            >
              免费验证并保存
            </Button>
            {enabled && !managed && (
              <Button
                variant="outline"
                disabled={busy}
                onClick={() =>
                  confirm(
                    fallback
                      ? "移除已保存密钥并恢复服务器密钥？"
                      : "移除作品搜索密钥？",
                  ) && save("")
                }
              >
                {fallback ? "恢复服务器密钥" : "移除"}
              </Button>
            )}
          </div>
        </>
      }
      {enabled && (
        <Button
          variant="outline"
          disabled={busy}
          onClick={async () => {
            lock(true);
            notify("");
            try {
              const r = await api("studio/balance");
              notify(
                r.balance == null
                  ? "连接正常，未返回可显示的余额"
                  : "连接正常 · 余额 $" + r.balance + " USD",
              );
            } catch (e) {
              notify((e as Error).message);
            } finally {
              lock(false);
            }
          }}
        >
          免费验证连接与余额
        </Button>
      )}
      {msg && <p role="status">{msg}</p>}
    </section>
  );
}
