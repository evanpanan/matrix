import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
export function formatTime(value?: string | null) {
  if (!value || Number.isNaN(Date.parse(value))) return "未设置";
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(value));
}
export function splitItems(raw: string) {
  return raw
    .split(/[,，;；、\n]+/)
    .map((x) => x.trim())
    .filter(Boolean);
}
