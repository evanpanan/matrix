"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Copy, Download, ExternalLink, FileArchive } from "lucide-react";
import { Assets } from "@/components/assets";
import { LoadState, Notice } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Spin } from "@/components/workflow";
import { api, message, platforms, useResource, type Platform } from "@/lib/api";
import { copyArticle } from "@/lib/wechat-article.mjs";
import { safeLink, type Draft, type Task } from "@/lib/workflow";

type Handoff = {
  task_id: string;
  revision: number;
  platform: Platform;
  handle: string;
  media_type: Draft["media_type"];
  title: string;
  body: string;
  tags: string[];
  files: { id: string; name: string; sha256: string }[];
};

const instructions: Record<Platform, string> = {
  wechat_mp: "在公众号后台排版，核对封面、摘要和预览，再确认群发。",
  wechat_channels: "在视频号助手核对视频、封面和描述，再确认发布。",
  douyin: "在创作者中心核对作品、话题和可见范围，审核通过后再登记。",
  xiaohongshu: "按编号上传组图，核对首图、标题和正文中的话题。",
  x: "标题仅供工作台识别。使用正文发布，分帖时逐条核对顺序和字数。",
  youtube: "上传视频，核对封面、字幕、受众和可见范围。",
  reddit: "选好目标社区，核对发帖规则、标题和正文，再提交。",
};

function sameRevision(task: Task, data: Handoff) {
  return (
    data.task_id === task.id &&
    data.revision === task.revision &&
    data.platform === task.platform &&
    data.media_type === task.media_type &&
    data.title === task.title &&
    data.body === task.body
  );
}

function textOptions(data: Handoff) {
  return {
    标题: data.title,
    正文: data.body,
    标签: data.tags.join(" "),
    全文: data.title + "\n\n" + data.body,
  };
}

type Part = keyof ReturnType<typeof textOptions>;

export function ManualHandoff({
  task,
  draft,
  children,
}: {
  task: Task;
  draft: Draft | null;
  children: ReactNode;
}) {
  const path = "schedule/" + task.id + "/handoff";
  const { data, error, refresh } = useResource<Handoff>(path);
  const [pending, setPending] = useState("");
  const [notice, setNotice] = useState("");
  const [problem, setProblem] = useState("");
  const [fallback, setFallback] = useState("");
  const [checked, setChecked] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const href = safeLink(task.dashboard_url);

  useEffect(() => {
    // Recheck on return from an external creator portal, but never submit or
    // discard a link the operator has already entered just because of focus.
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      controller.current?.abort();
    };
  }, [refresh]);

  if (error || !data) return <LoadState error={error} retry={refresh} />;
  if (!sameRevision(task, data))
    return <Notice error>当前任务与审核稿不一致，请关闭后刷新排期。</Notice>;

  const assets =
    draft &&
    draft.id === task.draft_id &&
    draft.current_revision === data.revision &&
    draft.status === "approved" &&
    draft.approval_id &&
    draft.social_account_id === task.social_account_id &&
    draft.assets.length === data.files.length &&
    draft.assets.every((asset) =>
      data.files.some((file) => file.id === asset.id),
    )
      ? draft
      : null;
  const values = textOptions(data);
  const busy = pending !== "";

  async function prepare(key: Part | "zip" | "排版正文") {
    if (controller.current) return;
    const abort = new AbortController();
    controller.current = abort;
    setPending(key);
    setNotice("");
    setProblem("");
    setFallback("");
    try {
      if (key === "zip") {
        const response = await fetch("/api/v1/" + path + "/package", {
          cache: "no-store",
          signal: abort.signal,
          redirect: "error",
        });
        if (
          !response.ok ||
          response.headers.get("content-type") !== "application/zip"
        ) {
          const detail = (await response.json().catch(() => null))?.detail;
          throw Error(
            typeof detail === "string"
              ? detail
              : "未能下载交接包，请稍后重试。",
          );
        }
        const file = await response.blob();
        if (
          file.size !==
            Number(
              response.headers.get("x-matrix-archive-length") ??
                response.headers.get("content-length"),
            ) ||
          file.size < 22
        )
          throw Error("交接包不完整，请重新下载。");
        if (abort.signal.aborted) return;
        const url = URL.createObjectURL(file);
        const link = document.createElement("a");
        link.href = url;
        link.download =
          "matrix-" + task.id.slice(0, 8) + "-v" + task.revision + ".zip";
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
        setNotice("已请求保存交接包，请在下载列表中查看。");
      } else {
        // Start the clipboard operation in the gesture. Never copy the
        // previously cached preview: await a fresh approval/target check.
        const validated = api<Handoff>(
          path,
          "GET",
          undefined,
          abort.signal,
        ).then((fresh) => {
          if (!sameRevision(task, fresh))
            throw Error("审核版本已变化，请刷新排期。");
          if (abort.signal.aborted) throw Error("已取消。");
          return key === "排版正文" ? fresh.body : textOptions(fresh)[key];
        });
        try {
          if (key === "排版正文") await copyArticle(validated);
          else if (
            typeof ClipboardItem !== "undefined" &&
            navigator.clipboard?.write
          ) {
            const plain = validated.then(
              (v) => new Blob([v], { type: "text/plain" }),
            );
            plain.catch(() => {}); // Clipboard access can fail before consuming the promise.
            await navigator.clipboard.write([
              new ClipboardItem({ "text/plain": plain }),
            ]);
            await plain;
          } else await navigator.clipboard.writeText(await validated);
          setNotice(key + "已复制。");
        } catch {
          // If the validation failed, propagate it rather than falling back
          // to any stale text. iOS may require manual selection.
          setFallback(await validated);
        }
      }
    } catch (e) {
      if (!abort.signal.aborted) setProblem(message(e));
    } finally {
      controller.current = null;
      setPending("");
    }
  }

  return (
    <>
      <section
        className="min-w-0 space-y-4 [overflow-wrap:anywhere]"
        aria-label="人工发布交接包"
      >
        <div className="space-y-1.5">
          <h3 className="flex items-center gap-2 font-semibold">
            <FileArchive className="size-4 text-emerald-700" />
            1. 准备交接包 · v{task.revision}
          </h3>
          <p className="hint">
            已核对审核版本。交接包包含标题、正文
            {data.tags.length ? "、原文标签" : ""}
            {data.files.length ? "和 " + data.files.length + " 份素材" : ""}
            ，仅供本次人工发布。
          </p>
        </div>
        <div className="space-y-3 rounded-xl border bg-slate-50 p-4">
          <h4 className="font-semibold">{data.title}</h4>
          <p
            className="max-h-52 overflow-y-auto whitespace-pre-wrap leading-6"
            tabIndex={0}
            aria-label="已审核正文"
          >
            {data.body}
          </p>
          {data.tags.length > 0 && (
            <p className="text-xs leading-5 text-emerald-800">
              正文已包含以下标签，无需重复粘贴：{values.标签}
            </p>
          )}
          <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
            {(Object.keys(values) as Part[])
              .filter((key) => values[key])
              .map((key) => (
                <Button
                  key={key}
                  variant="outline"
                  className="h-11 px-3"
                  disabled={busy}
                  onClick={() => void prepare(key)}
                >
                  {pending === key ? (
                    <Spin show />
                  ) : notice === key + "已复制。" ? (
                    <Check />
                  ) : (
                    <Copy />
                  )}
                  复制{key}
                </Button>
              ))}
          </div>
          {task.platform === "wechat_mp" && (
            <div className="space-y-2">
              <Button
                variant="outline"
                className="h-11 w-full"
                disabled={busy}
                onClick={() => void prepare("排版正文")}
              >
                {pending === "排版正文" ? <Spin show /> : <Copy />}{" "}
                复制公众号排版正文
              </Button>
              <p className="hint">
                标题需单独粘贴。若浏览器不支持排版复制，可打开交接包中的
                article.html。
              </p>
            </div>
          )}
          {fallback && (
            <label className="block space-y-2 text-[13px] font-medium">
              浏览器未允许自动复制，请点选下方文字后复制。
              <textarea
                readOnly
                className="field min-h-28 font-normal"
                value={fallback}
                onFocus={(e) => e.currentTarget.select()}
                onClick={(e) => e.currentTarget.select()}
              />
            </label>
          )}
          <Button
            className="h-11 w-full"
            disabled={busy}
            onClick={() => void prepare("zip")}
          >
            {pending === "zip" ? <Spin show /> : <Download />}
            {pending === "zip" ? "校验并打包中…" : "下载交接包 ZIP"}
          </Button>
          {notice && (
            <p role="status" className="text-[13px] text-emerald-800">
              {notice}
            </p>
          )}
          {problem && <Notice error>{problem}</Notice>}
        </div>
        {data.files.length > 0 && assets && (
          <details className="rounded-xl border px-4">
            <summary className="cursor-pointer py-3 text-[13px] font-medium">
              预览并单独下载素材 · {data.files.length} 份
            </summary>
            <div className="pb-4">
              <Assets draft={assets} />
            </div>
          </details>
        )}
      </section>
      <section className="space-y-3 border-t pt-4 [overflow-wrap:anywhere]">
        <h3 className="font-semibold">2. 在{platforms[task.platform]}发布</h3>
        <p className="text-[13px] leading-6 text-slate-600">
          {instructions[task.platform]}工作台不会代发。
        </p>
        <label className="flex min-h-11 items-center gap-2 text-[13px]">
          <input
            type="checkbox"
            className="size-4 shrink-0 accent-emerald-700"
            checked={checked}
            onChange={(e) => setChecked(e.target.checked)}
          />
          已核对目标账号 {task.account_name}（{data.handle}）及素材
        </label>
        {href && (
          <Button
            asChild
            variant={checked ? "default" : "outline"}
            className="h-11 w-full"
          >
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              referrerPolicy="no-referrer"
            >
              打开{platforms[task.platform]}发布页 <ExternalLink />
            </a>
          </Button>
        )}
      </section>
      {children}
    </>
  );
}
