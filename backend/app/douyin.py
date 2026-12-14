"""Reviewed Douyin submissions, using only the mobile/website OpenAPI.

The platform reviews a new post asynchronously. A creation receipt is NOT
evidence that it is publicly visible: the operator must confirm the permalink.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import re

import httpx
from fastapi import HTTPException

from app.publisher_adapters import Outcome
from app.studio_media import asset_path

BASE = "https://open.douyin.com"
VIDEO = BASE + "/api/douyin/v1/video/"
OPEN_ID = re.compile(r"[A-Za-z0-9_-]{1,100}")
MEDIA_ID = re.compile(r"@[A-Za-z0-9+/=_-]{1,2047}")
POST_ID = re.compile(r"[0-9]{1,24}")
MAX_TOTAL = 50_000_000
MAX_CARD = 20_000_000
# Only documented and unambiguous rejection codes. A busy server or ambiguous
# receipt is NOT evidence that the write didn't take place.
REJECTED = {
    210005, 2100005, 2114001, 2114006, 2114007, 2190005, 2190007,
    28001007, 28001014, 28001016, 28001018, 28001019, 28003017,
}
EXPIRED = {28001003, 28001008}


class Rejected(Exception):
    def __init__(self, code: str):
        self.code = code


async def _post(client: httpx.AsyncClient, url: str, **kwargs) -> dict:
    async with client.stream("POST", url, **kwargs) as response:
        if response.status_code == 401:
            raise Rejected("provider_401")
        if response.status_code in (400, 403, 404, 413, 422, 429):
            raise Rejected("douyin_rejected")
        response.raise_for_status()
        raw = bytearray()
        async for chunk in response.aiter_bytes():
            if len(raw) + len(chunk) > 512 * 1024:
                raise ValueError("oversized response")
            raw.extend(chunk)
    payload = json.loads(raw)
    data = payload.get("data") or {}
    # The account API returns err_no and data.error_code (a string);
    # publication returns data.error_code and extra.error_code (integers).
    codes = [data.get("error_code"), payload.get("err_no"), (payload.get("extra") or {}).get("error_code")]
    codes = [str(code) for code in codes if code is not None]
    if not codes or any(not re.fullmatch(r"[0-9]{1,10}", c) for c in codes):
        raise ValueError("no valid status")
    errors = {int(code) for code in codes} - {0}
    if errors and errors <= EXPIRED:
        raise Rejected("provider_401")
    if errors and errors <= REJECTED:
        raise Rejected("douyin_rejected")
    if errors or payload.get("success") is False or not isinstance(data, dict):
        raise ValueError("unrecognized receipt")
    return data


async def verify(handle: str, access_token: str, transport=None) -> tuple[str, str]:
    if not OPEN_ID.fullmatch(handle):
        raise HTTPException(422, "抖音账号标识请使用授权应用返回的 OpenID，不要填写昵称或 @用户名。")
    try:
        async with asyncio.timeout(12), httpx.AsyncClient(
            timeout=10, follow_redirects=False, trust_env=False, transport=transport
        ) as client:
            data = await _post(client, BASE + "/oauth/userinfo/",
                               json={"access_token": access_token, "open_id": handle})
        uid, name = data["open_id"], data["nickname"]
        if (not isinstance(uid, str) or not OPEN_ID.fullmatch(uid) or not isinstance(name, str)
                or not 0 < len(name.strip()) <= 200 or re.search(r"[\x00-\x1f\x7f]", name)):
            raise ValueError
    except (httpx.HTTPError, TimeoutError, Rejected, ValueError, TypeError, LookupError, AttributeError, RecursionError):
        raise HTTPException(422, "抖音身份校验失败，请检查 OpenID、授权令牌与 user_info 权限。") from None
    if uid != handle:
        raise HTTPException(409, "抖音授权身份与当前账号的 OpenID 不匹配。")
    return uid, name.strip()


def caption(row: dict) -> str:
    return "\n".join((row["title"], row["body"])).strip()


def validate(row: dict) -> None:
    if not 0 < len(caption(row)) <= 1000:
        raise ValueError("请精简抖音标题和正文，含换行合计最多 1000 字。")
    if row["media_type"] == "video":
        if not row.get("object_key") or not row.get("sha256"):
            raise ValueError("抖音视频需要已审核的 MP4 文件。")
        if (row.get("duration_ms") or 0) > 900_000:
            raise ValueError("抖音视频最长 15 分钟。")
    elif row["media_type"] == "image_set":
        images = row.get("images") or []
        if not 1 <= len(images) <= 30 or not all(
            image["position"] == i and image["object_key"] and image["sha256"]
            and image["mime_type"] == "image/png" for i, image in enumerate(images)
        ):
            raise ValueError("抖音图文需要 1–30 张已审核且连续排序的 PNG。")
    else:
        raise ValueError("抖音仅支持短视频或图文，纯文字请人工交接。")


def _media(row: dict) -> list[bytes]:
    """Read once and verify the entire immutable set before uploading any bytes."""
    is_video = row["media_type"] == "video"
    parts = [row] if is_video else row["images"]
    output = []
    remaining = MAX_TOTAL
    for part in parts:
        path = asset_path(row["user_id"], row["draft_id"], part["object_key"])
        allowed = remaining if is_video else min(MAX_CARD, remaining)
        if path.suffix != (".mp4" if is_video else ".png") or path.stat().st_size > allowed:
            raise ValueError("unexpected media")
        with path.open("rb") as source:
            data = source.read(allowed + 1)
        if not 0 < len(data) <= allowed or hashlib.sha256(data).hexdigest() != part["sha256"]:
            raise ValueError("media changed")
        remaining -= len(data)
        output.append(data)
    return output


def _receipt(data: dict, video: bool) -> Outcome:
    item_id, post_id = data.get("item_id"), data.get("video_id")
    if not isinstance(item_id, str) or not MEDIA_ID.fullmatch(item_id):
        raise ValueError("missing item reference")
    if type(post_id) is int:
        post_id = str(post_id)
    if not isinstance(post_id, str) or not POST_ID.fullmatch(post_id):
        post_id = None
    path = "video" if video else "note"
    link = f"https://www.douyin.com/{path}/{post_id}" if post_id else None
    return Outcome("needs_reconciliation", "douyin_awaiting_review", post_id, link, item_id)


async def submit(row: dict, token: str, *, transport=None) -> Outcome:
    """Upload reviewed bytes then issue exactly one create. Never retry a write."""
    try:
        validate(row)
        uid = row["platform_account_id"]
        if not isinstance(uid, str) or not OPEN_ID.fullmatch(uid) or uid != row["handle"]:
            return Outcome("failed", "authorization_or_payload_invalid")
        media = await asyncio.to_thread(_media, row)
    except (OSError, ValueError, LookupError, TypeError):
        return Outcome("failed", "video_missing_or_changed" if row.get("media_type") == "video"
                       else "douyin_upload_failed")
    video = row["media_type"] == "video"
    kind, file_ext, mime = ("video", "mp4", "video/mp4") if video else ("image", "png", "image/png")
    creating = False
    try:
        async with asyncio.timeout(60), httpx.AsyncClient(
            transport=transport, timeout=httpx.Timeout(40, connect=5), follow_redirects=False,
            trust_env=False, headers={"access-token": token},
        ) as client:
            ids = []
            for i, data in enumerate(media):
                obj = await _post(client, VIDEO + f"upload_{kind}/", params={"open_id": uid},
                                  files={kind: (f"media-{i}.{file_ext}", data, mime)})
                ref = obj[kind][f"{kind}_id"]
                if not isinstance(ref, str) or not MEDIA_ID.fullmatch(ref):
                    raise ValueError("invalid media reference")
                ids.append(ref)
            form = {"video_id": ids[0]} if video else {"image_list": ids}
            url = VIDEO + ("create_video/" if video else "create_image_text/")
            creating = True
            result = await _post(client, url, params={"open_id": uid},
                                 json={**form, "text": caption(row), "private_status": 0})
            return _receipt(result, video)
    except Rejected as exc:
        return Outcome("failed", exc.code if creating or exc.code == "provider_401" else "douyin_upload_failed")
    except (httpx.HTTPError, TimeoutError, ValueError, TypeError, LookupError, AttributeError, RecursionError):
        if creating:
            return Outcome("needs_reconciliation", "douyin_create_uncertain")
        return Outcome("failed", "douyin_upload_failed")
