"use client";
import { type Account, type Platform } from "./api";
export const formats = {
  text: "文字",
  image_set: "图文组卡",
  video: "视频",
} as const;
export type Format = keyof typeof formats;
export type Draft = {
  id: string;
  title: string;
  body: string;
  video_script: string | null;
  platform: Platform;
  display_name: string;
  social_account_id: string;
  viral_topic_id: string;
  media_type: Format;
  status: string;
  current_revision: number | null;
  updated_at: string;
  source_url: string;
  approval_id: string | null;
  generation_error?: string | null;
  render_track?: string | null;
  assets: {
    id: string;
    kind: "image" | "video" | "cover" | "subtitle";
    mime_type: string;
    position: number;
    width: number;
    height: number;
    duration_ms: number;
    url: string;
  }[];
  platform_payload: {
    hook?: string;
    outline?: string | string[];
    emotion?: string;
  } | null;
};
export type Task = {
  id: string;
  draft_id: string;
  revision: number;
  social_account_id: string;
  platform: Platform;
  account_name: string;
  title: string;
  body: string;
  media_type: Format;
  status: string;
  method: "manual_handoff" | "official_api";
  scheduled_at: string;
  published_at: string | null;
  external_post_url: string | null;
  last_error_code: string | null;
  dashboard_url: string;
  attempts: unknown;
};
export type Connection = {
  platform: Platform;
  auth_status: Account["auth_status"];
  official_supported: boolean;
  official_enabled: boolean;
  dashboard_url: string;
  expires_at: string | null;
  identity: string | null;
  subreddit: string | null;
  refresh_enabled?: boolean;
  refresh_pending?: boolean;
  refresh_expires_at?: string | null;
};
export const statusNames: Record<string, string> = {
  succeeded: "已发布",
  completed: "已完成",
  pending: "待创作",
  draft: "草稿",
  ready: "待审核",
  pending_review: "待审核",
  reviewing: "审核中",
  approved: "已审核",
  scheduled: "已排期",
  queued: "已排队",
  published: "已发布",
  rejected: "已退回",
  failed: "失败",
  generating: "生成中",
  in_review: "待审核",
  revision_requested: "待修订",
  archived: "已归档",
  submitted: "待审核",
  publishing: "发布中",
  cancelled: "已取消",
  running: "执行中",
  retry_wait: "等待重试",
  needs_reconciliation: "待人工核对",
  canceled: "已取消",
  needs_review: "待审核",
};
export function safeLink(raw?: string | null) {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return (url.protocol === "https:" || url.protocol === "http:") &&
      !url.username &&
      !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}
export function dateTime(raw: string | null | undefined) {
  if (!raw || !Number.isFinite(Date.parse(raw))) return "未设置";
  return new Date(raw).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
}
export const toggle = (items: string[], id: string) =>
  items.includes(id) ? items.filter((v) => v !== id) : [...items, id];
export const str = (form: FormData, name: string) =>
  String(form.get(name) ?? "").trim();
export const iso = (local: string) =>
  local ? new Date(local).toISOString() : undefined;
