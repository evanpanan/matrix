"use client";
import { useEffect, useState, useEffectEvent } from "react";
import { api } from "@/lib/api";

type Job = {
  id: string;
  draft_id: string;
  status: "queued" | "running" | "completed" | "failed";
  error: string | null;
};

// A lost response never causes an automatic re-submission. Resume polling the
// durable job for this exact draft when the operator returns in the same tab.
export function useRenderJob(draftId: string, updated: () => void) {
  const key = "matrix-render:" + draftId;
  const [id, setId] = useState(""),
    [status, setStatus] = useState(""),
    [error, setError] = useState("");
  const finish = useEffectEvent(updated);
  function persist(value: string) {
    try {
      if (value) sessionStorage.setItem(key, value);
      else sessionStorage.removeItem(key);
    } catch {
      /* unavailable in some private windows */
    }
    setId(value);
  }
  useEffect(() => {
    try {
      const stored = sessionStorage.getItem(key);
      if (stored && /^[a-f0-9-]{36}$/i.test(stored)) setId(stored);
    } catch {
      /* in-memory tracking only */
    }
  }, [key]);
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    let next: number;
    async function poll() {
      try {
        const r = await api<Job>(
          "studio-jobs/" + id,
          "GET",
          undefined,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        if (r.draft_id !== draftId || r.id !== id) throw Error("invalid job");
        if (["completed", "failed"].includes(r.status)) {
          try {
            sessionStorage.removeItem(key);
          } catch {}
          setId("");
          setStatus("");
          if (r.status === "completed") {
            finish();
          } else setError(r.error || "素材制作失败，请检查后台服务。");
          return;
        }
        setStatus(
          r.status === "queued"
            ? "任务已入队，等待后台制作。"
            : "后台正在制作素材。",
        );
        next = window.setTimeout(poll, 2500);
      } catch {
        if (controller.signal.aborted) return;
        setStatus("暂时无法查询进度，将自动重试。请勿重复提交。");
        next = window.setTimeout(poll, 10000);
      }
    }
    void poll();
    return () => {
      controller.abort();
      window.clearTimeout(next);
    };
  }, [id, draftId, key]);
  async function queue(payload: object) {
    setError("");
    const r = await api<Job>(
      "drafts/" + draftId + "/render/queue",
      "POST",
      payload,
    );
    setStatus("任务已入队。");
    persist(r.id);
  }
  return { queue, active: !!id, error, status, clear: () => setError("") };
}
