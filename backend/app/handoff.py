"""Private manual handoff. No network call or publication state change is made here."""
from __future__ import annotations

import asyncio
import hashlib
import json
import re
import tempfile
import zipfile
from datetime import UTC, datetime
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request
from starlette.concurrency import run_in_threadpool
from starlette.responses import StreamingResponse

from app.dependencies import DB, Owner
from app.distribution import _approved, _lock, _snapshot
from app.studio_media import MAX_ASSET, asset_path

router = APIRouter(prefix="/schedule", tags=["人工交接"])
MAX_PACKAGE = 96 * 1024 * 1024
MAX_FILES = 40
CHUNK = 256 * 1024
TYPES = {
    "image": ("image/png", ".png"),
    "cover": ("image/png", ".png"),
    "video": ("video/mp4", ".mp4"),
    "subtitle": ("application/x-subrip", ".srt"),
}
# Reuse literal, approved tags only. Don't manufacture tags from the persona or
# include fragment identifiers in URLs or bare Markdown headings.
TAG = re.compile(r"(?<![\w/#?=&%:])#[\w][\w-]*(?:\[话题\]#|#)?", re.UNICODE)


def _tags(body):
    return list(dict.fromkeys(match.group() for match in TAG.finditer(body)))


async def _check(conn, owner, task_id):
    task = await _lock(conn, owner, task_id)
    if (task["method"] != "manual_handoff" or task["status"] not in ("queued", "scheduled")
            or task["scheduled_at"] > datetime.now(UTC)):
        raise HTTPException(409, "仅可提取已到期且尚未完成的人工交接任务。")
    row = await _approved(conn, owner, task["draft_id"], task["revision"], task["approval_id"])
    if (not row or task["social_account_id"] != row["social_account_id"]
            or _snapshot(row, task["method"]) != task["target_snapshot"]):
        raise HTTPException(409, "审核已失效或发布账号已变更，请重新检查排期。")
    assets = await (await conn.execute(
        """SELECT id,kind,position,mime_type,object_key,sha256 FROM media_assets
           WHERE user_id=%s AND draft_id=%s AND revision=%s ORDER BY kind,position LIMIT %s FOR SHARE""",
        (owner, task["draft_id"], task["revision"], MAX_FILES + 1)
    )).fetchall()
    required = {"video": "video", "image_set": "image"}.get(row["media_type"])
    if len(assets) > MAX_FILES or (required and not any(a["kind"] == required for a in assets)):
        raise HTTPException(409, "素材数量异常，请检查已审核版本。")
    files = []
    for asset in assets:
        kind = asset["kind"]
        if kind not in TYPES or asset["mime_type"] != TYPES[kind][0] or not asset["sha256"]:
            raise HTTPException(409, "存在不支持或未经校验的素材，请重新制作。")
        # Never use user-provided filenames or storage keys as archive entries.
        name = f"{kind}-{asset['position']+1:02d}{TYPES[kind][1]}"
        files.append({"id": str(asset["id"]), "name": name, "sha256": asset["sha256"]})
    manifest = {
        "task_id": str(task_id), "revision": task["revision"], "platform": row["platform"],
        "handle": row["handle"], "media_type": row["media_type"], "files": files,
        "title": row["title"], "body": row["body"], "tags": _tags(row["body"]),
    }
    return manifest, task["draft_id"], assets


@router.get("/{task_id}/handoff")
async def handoff(task_id: UUID, db: DB, owner: Owner):
    async with db.connection() as conn:
        manifest, _, _ = await _check(conn, owner, task_id)
        return manifest


def _write(output, manifest, owner, draft_id, assets):
    """Build to a private, unlinked tempfile; verify exactly the bytes we put in ZIP."""
    metadata = json.dumps(manifest, indent=2, ensure_ascii=False).encode()
    if len(metadata) > 1024 * 1024:
        raise HTTPException(413, "稿件过长，无法打包。")
    try:
        with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_STORED) as archive:
            archive.writestr("title.txt", manifest["title"].encode())
            archive.writestr("body.txt", manifest["body"].encode())
            if manifest["tags"]:
                archive.writestr("tags.txt", " ".join(manifest["tags"]).encode())
            if manifest["platform"] == "wechat_mp":
                from app.wechat_article import article_html
                archive.writestr("article.html", article_html(manifest["title"], manifest["body"]))
            archive.writestr("manifest.json", metadata)
            for file, asset in zip(manifest["files"], assets, strict=True):
                path = asset_path(owner, draft_id, asset["object_key"])
                if path.suffix != TYPES[asset["kind"]][1]:
                    raise ValueError
                digest, size = hashlib.sha256(), 0
                with path.open("rb") as src, archive.open(file["name"], "w") as dest:
                    while block := src.read(CHUNK):
                        size += len(block)
                        if size > MAX_ASSET or output.tell() + len(block) > MAX_PACKAGE:
                            raise HTTPException(413, "交接包超过 96 MB，请分别下载素材。")
                        digest.update(block)
                        dest.write(block)
                if not size or digest.hexdigest() != file["sha256"]:
                    raise ValueError
        length = output.tell()
        if length > MAX_PACKAGE:
            raise HTTPException(413, "交接包超过 96 MB，请分别下载素材。")
        output.seek(0)
        return length
    except (ValueError, OSError, RuntimeError, zipfile.BadZipFile):
        raise HTTPException(409, "素材缺失、校验失败或暂时无法打包，请检查稿件后重试。") from None


class _Download(StreamingResponse):
    """Release both temp storage and capacity even on interrupted downloads."""
    def __init__(self, output, capacity, filename, length):
        self.output, self.capacity = output, capacity
        super().__init__(
            iter(lambda: output.read(CHUNK), b""),
            media_type="application/zip",
            headers={
                "Content-Disposition": f'attachment; filename="{filename}"',
                "Content-Length": str(length), "Cache-Control": "private, no-store",
                "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox",
            },
        )

    async def __call__(self, scope, receive, send):
        try:
            await super().__call__(scope, receive, send)
        finally:
            self.capacity.release()
            self.output.close()


@router.get("/{task_id}/handoff/package", response_class=StreamingResponse)
async def package(task_id: UUID, db: DB, owner: Owner, request: Request):
    # Bound the number of simultaneous packages (including slow consumers) per worker.
    state = request.app.state
    if not hasattr(state, "handoff_slots"):
        state.handoff_slots = asyncio.Semaphore(2)
    slots = state.handoff_slots
    if slots.locked():
        raise HTTPException(429, "其他交接包正在下载，请稍后重试。")
    await slots.acquire()
    output = None
    try:
        output = tempfile.TemporaryFile()
        # Draft, account, task, approval and media rows stay locked for the local
        # snapshot only; never hold database locks during the HTTP download.
        async with db.connection() as conn:
            manifest, draft_id, assets = await _check(conn, owner, task_id)
            length = await run_in_threadpool(_write, output, manifest, owner, draft_id, assets)
        filename = f"matrix-{str(task_id)[:8]}-v{manifest['revision']}.zip"
        return _Download(output, slots, filename, length)
    except BaseException:
        slots.release()
        if output is not None:
            output.close()
        raise
