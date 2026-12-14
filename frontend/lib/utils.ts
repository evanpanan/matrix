import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
export async function api(path: string, method = "GET", body?: unknown) {
  const r = await fetch("/api/" + path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
  });
  const data = await r.json().catch(() => null);
  if (!r.ok) throw Error(data?.detail || "请求失败，请稍后重试");
  return data;
}
export const platforms: Record<string, string> = {
  wechat: "微信公众号",
  channels: "微信视频号",
  douyin: "抖音",
  xiaohongshu: "小红书",
  x: "X (Twitter)",
  youtube: "YouTube",
  reddit: "Reddit",
};
export type Account = {
  id: string;
  name: string;
  platform: string;
  handle: string;
  keywords: string[];
  audience: string;
  persona: string;
  benchmarks: string[];
  state: string;
  followers: number | null;
};
