"use client";
import { Download } from "lucide-react";
import { useState } from "react";
import { type Draft } from "@/lib/workflow";

export function Assets({ draft }: { draft: Draft }) {
  return (
    <div className="grid min-w-0 gap-3 sm:grid-cols-2">
      {[...(draft.assets ?? [])]
        .sort((a, b) => a.position - b.position)
        .map((a, i) => (
          <Asset key={a.id} asset={a} draft={draft.id} index={i} />
        ))}
    </div>
  );
}
function Asset({
  asset,
  draft,
  index,
}: {
  asset: Draft["assets"][number];
  draft: string;
  index: number;
}) {
  const [failed, setFailed] = useState(false);
  const url = "/api/v1/drafts/" + draft + "/assets/" + asset.id,
    title = (
      { image: "组图", video: "视频", subtitle: "字幕", cover: "封面" } as const
    )[asset.kind];
  return (
    <div className="min-w-0 space-y-2 rounded-xl border bg-slate-50 p-3">
      {failed ? (
        <p className="text-xs text-rose-700">预览加载失败，请重新加载。</p>
      ) : asset.kind === "video" ? (
        <video
          controls
          preload="metadata"
          aria-label="视频预览"
          onError={() => setFailed(true)}
          className="max-h-96 w-full rounded-lg bg-slate-950"
          src={url}
        />
      ) : asset.kind !== "subtitle" ? (
        <a href={url} target="_blank" rel="noopener noreferrer">
          <img
            alt={title + "预览 " + (index + 1)}
            onError={() => setFailed(true)}
            className="mx-auto max-h-72 w-full rounded-lg object-contain"
            src={url}
          />
        </a>
      ) : null}
      <a
        href={url}
        className="inline-flex items-center gap-2 text-xs font-medium text-emerald-800 hover:underline"
        download
      >
        <Download size={14} />
        下载{title}{" "}
        {asset.width && asset.height ? asset.width + " × " + asset.height : ""}
      </a>
    </div>
  );
}
