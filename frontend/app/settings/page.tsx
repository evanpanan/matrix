"use client";
import { useEffect, useState } from "react";
import { PlugZap, Save, Box, AudioLines, Eye, EyeOff } from "lucide-react";
import { api, cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
export default function Settings() {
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
              set({ ...cfg, [k]: e.target.value });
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
        <p className="mt-2">配置 OpenAI 兼容服务与各场景模型</p>
      </div>
      <section className="panel p-6 space-y-6 max-w-4xl">
        <div className="row">
          <h2 className="flex gap-2 items-center">
            <Box className="text-emerald-600" size={20} />
            大模型服务
          </h2>
          <span className={cn("chip", configured && "good")}>
            {configured === undefined
              ? "状态未知"
              : configured
                ? "已保存密钥"
                : "未配置"}
          </span>
        </div>
        {field("base_url", "Base URL", "https://api.openai.com/v1")}
        {field(
          "api_key",
          "API Key",
          configured ? "••••••••   留空沿用已保存密钥" : "sk-…",
        )}
        <div className="grid md:grid-cols-3 gap-4">
          {field("copy_model", "文案生成模型")}
          {field("vision_model", "多模态视觉模型")}
          {field("review_model", "复盘分析模型")}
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
          <Button variant="outline" disabled={!!busy} onClick={() => run(true)}>
            <PlugZap size={17} />
            {busy === "test" ? "连接中…" : "测试连接"}
          </Button>
          <small>发送一次简短文本请求，可能产生费用</small>
        </div>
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
      <div className="row max-w-4xl">
        <p role="status" className={ok ? "text-emerald-700" : "text-red-600"}>
          {msg}
        </p>
        <Button disabled={!!busy} onClick={() => run(false)}>
          <Save size={16} />
          保存配置
        </Button>
      </div>
    </>
  );
}
