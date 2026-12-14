"use client";
import { useCallback, useEffect, useState } from "react";
export const platforms = {
  wechat_mp: "微信公众号",
  wechat_channels: "微信视频号",
  douyin: "抖音",
  xiaohongshu: "小红书",
  x: "X",
  youtube: "YouTube",
  reddit: "Reddit",
} as const;
export type Platform = keyof typeof platforms;
export const platformKeys = Object.keys(platforms) as Platform[];
export const scenarios = {
  copy: "文案生成",
  vision: "多模态视觉",
  review: "复盘分析",
} as const;
export type Scenario = keyof typeof scenarios;
export type Config = {
  scenario: Scenario;
  base_url: string;
  model: string;
  has_api_key: boolean;
  updated_at: string;
};
export type AccountWrite = {
  platform: Platform;
  display_name: string;
  handle: string;
  keywords: string[];
  audience: string;
  persona_prompt: string;
  benchmark_accounts: string[];
};
export type Account = AccountWrite & {
  id: string;
  auth_status: "unconnected" | "connected" | "expired";
  created_at: string;
  updated_at: string;
};
export type DecisionKind = "reconcile" | "review" | "handoff";
export type DecisionItem = {
  id: string;
  kind: DecisionKind;
  title: string;
  platform: Platform;
  timestamp: string;
};
export type Overview = {
  accounts_total: number;
  llm_configs_total: number;
  drafts_total: number;
  queued_tasks_total: number;
  platform_counts: { platform: Platform; count: number }[];
  decisions: Record<DecisionKind, number> & { items: DecisionItem[] };
  recent_drafts: {
    id: string;
    title: string;
    status: string;
    updated_at: string;
  }[];
  upcoming_tasks: {
    id: string;
    platform: Platform;
    status: string;
    scheduled_at: string | null;
  }[];
};
export type TestResult = { ok: boolean; latency_ms: number; message: string };
export async function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const res = await fetch("/api/v1/" + path, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    cache: "no-store",
    signal,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401 && typeof window !== "undefined") {
    window.location.replace("/login?next=" + encodeURIComponent(window.location.pathname));
    throw Error("会话已过期，请重新登录。");
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => null);
  if (!res.ok || data === null)
    throw Error(
      typeof data?.detail === "string"
        ? data.detail
        : "服务未响应，请稍后重试。",
    );
  return data as T;
}
export const message = (e: unknown) =>
  e instanceof Error ? e.message : "请求失败，请重试。";
export function useResource<T>(path: string) {
  const [state, setState] = useState<{
    data: T | null;
    loading: boolean;
    error: string;
  }>({ data: null, loading: true, error: "" });
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion((v) => v + 1), []);
  useEffect(() => {
    const controller = new AbortController();
    setState((s) => ({ ...s, error: "", loading: true }));
    api<T>(path, "GET", undefined, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted)
          setState({ data, loading: false, error: "" });
      })
      .catch((e) => {
        if (!controller.signal.aborted)
          setState({ data: null, loading: false, error: message(e) });
      });
    return () => controller.abort();
  }, [path, version]);
  return { ...state, refresh };
}
