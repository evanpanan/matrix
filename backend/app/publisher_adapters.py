"""Narrow, single-shot official mutations. A timeout is NOT a failed publication."""
from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
from dataclasses import dataclass
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

import httpx

from app.publisher_auth import USER_AGENT


@dataclass(frozen=True)
class Outcome:
    status: str
    code: str | None = None
    post_id: str | None = None
    url: str | None = None
    provider_request_id: str | None = None


def permalink(platform: str, url: str) -> str:
    """Extract the provider ID from a human-supplied post URL, without fetching it."""
    if re.search(r"[\s\\\x00-\x1f\x7f]", url) or len(url) > 2048:
        raise ValueError
    u = urlsplit(url)
    if u.scheme != "https" or not u.hostname or u.netloc.lower() != u.hostname:
        raise ValueError
    host, path = u.hostname.removeprefix("www."), u.path.rstrip("/")
    params = parse_qs(u.query)
    pattern = None
    if platform == "x" and host in ("x.com", "twitter.com", "mobile.twitter.com"):
        pattern = r"/(?:[A-Za-z0-9_]{1,15}|i/web)/status/(\d{1,24})"
    elif platform == "reddit":
        if host == "redd.it":
            pattern = r"/([a-z0-9]+)"
        elif host in ("reddit.com", "old.reddit.com"):
            pattern = r"/(?:r/[A-Za-z0-9_]+/)?comments/([a-z0-9]+)(?:/[^/]+)?"
    elif platform == "youtube":
        if host == "youtu.be":
            pattern = r"/([A-Za-z0-9_-]{11})"
        elif host in ("youtube.com", "m.youtube.com"):
            if path == "/watch" and len(params.get("v", [])) == 1:
                path = "/shorts/" + params["v"][0]
            pattern = r"/(?:shorts|live)/([A-Za-z0-9_-]{11})"
    elif platform == "wechat_mp" and host == "mp.weixin.qq.com":
        if path == "/s" and all(params.get(key) for key in ("__biz", "mid", "idx")):
            return hashlib.sha256(json.dumps([params[k][0] for k in ("__biz", "mid", "idx")]).encode()).hexdigest()
        pattern = r"/s/([A-Za-z0-9_-]+)"
    elif platform == "wechat_channels" and host in ("channels.weixin.qq.com", "weixin.qq.com"):
        if path == "/web/pages/feed" and re.fullmatch(r"[A-Za-z0-9_-]+", params.get("id", [""])[0]):
            return params["id"][0]
        pattern = r"/(?:s|finder|feed)/([A-Za-z0-9_-]+)"
    elif platform == "douyin":
        if host == "douyin.com":
            pattern = r"/(?:video|note)/(\d+)"
        elif host == "v.douyin.com":
            pattern = r"/([A-Za-z0-9_-]+)"
    elif platform == "xiaohongshu":
        if host == "xiaohongshu.com":
            pattern = r"/(?:explore|discovery/item)/([A-Za-z0-9_-]+)"
        elif host == "xhslink.com":
            pattern = r"/(?:[a-z]/)?([A-Za-z0-9_-]+)"
    if pattern and (match := re.fullmatch(pattern, path)):
        return match.group(1)
    raise ValueError


def validate_payload(row: dict):
    p, media, body, title = row["platform"], row["media_type"], row["body"], row["title"]
    if p == "douyin":
        from app.douyin import validate
        return validate(row)
    if p == "youtube":
        if media != "video" or not row["object_key"] or not row["sha256"]:
            raise ValueError("YouTube 需要已审核的 MP4 文件。")
        if len(title) > 100 or len(body.encode()) > 5000 or re.search("[<>]", title + body):
            raise ValueError("请调整 YouTube 标题（最多 100 字）或简介（最多 5000 字节），不含尖括号。")
        return
    if p not in ("x", "reddit") or media != "text" or not body.strip():
        raise ValueError("此平台或内容格式请使用人工交接。")
    if p == "x" and len(body) > 280:
        raise ValueError("此发布器仅支持单条 X 短帖，请精简正文或人工交接。")
    if p == "reddit" and (len(title) > 300 or len(body) > 40000 or not row["subreddit"]):
        raise ValueError("请确认 Reddit 社区并检查标题和正文长度。")


def _youtube_body(row: dict) -> tuple[bytes, str]:
    # Bound to the reviewed asset by owner + revision + verified hash. Use exactly
    # the bytes hashed here, not another open of a mutable file after verification.
    from app.studio_media import asset_path
    path = asset_path(row["user_id"], row["draft_id"], row["object_key"])
    data = path.read_bytes()
    if path.suffix != ".mp4" or hashlib.sha256(data).hexdigest() != row["sha256"]:
        raise ValueError("media_changed")
    meta = json.dumps({"snippet": {"title": row["title"], "description": row["body"]},
                       "status": {"privacyStatus": "public"}}, ensure_ascii=False).encode()
    boundary = "omni" + uuid4().hex
    part = b"--" + boundary.encode()
    payload = b"\r\n".join((part, b"Content-Type: application/json; charset=UTF-8", b"", meta,
                              part, b"Content-Type: video/mp4", b"", data, part + b"--", b""))
    return payload, f"multipart/related; boundary={boundary}"


def _decode(platform, result):
    if platform == "x":
        post_id = result["data"]["id"]
        url = f"https://x.com/i/status/{post_id}"
    elif platform == "reddit":
        if result["json"].get("errors"):
            return Outcome("failed", "reddit_rejected")
        data = result["json"]["data"]
        post_id = data.get("id") or permalink("reddit", data["url"])
        url = f"https://www.reddit.com/comments/{post_id}/"
    else:
        post_id = result["id"]
        url = f"https://www.youtube.com/watch?v={post_id}"
        if result["status"]["privacyStatus"] != "public" or result["status"].get("uploadStatus") in (
            "failed", "rejected", "deleted"
        ):
            return Outcome("needs_reconciliation", "youtube_check_visibility", url=url if permalink(platform, url) == post_id else None)
    if permalink(platform, url) != post_id:
        raise ValueError
    return Outcome("succeeded", post_id=post_id, url=url)


async def publish(row, token: str, *, transport=None) -> Outcome:
    """Do not follow redirects, retry POST or send a credential to an operator URL."""
    platform = row["platform"]
    if platform == "douyin":
        from app.douyin import submit
        return await submit(row, token, transport=transport)
    headers = {"Authorization": f"Bearer {token}", "User-Agent": USER_AGENT}
    if platform == "x":
        url = "https://api.x.com/2/tweets"
        args = {"json": {"text": row["body"]}}
    elif platform == "reddit":
        url = "https://oauth.reddit.com/api/submit"
        headers["User-Agent"] = os.getenv("REDDIT_USER_AGENT", USER_AGENT)
        args = {"data": {"api_type": "json", "kind": "self", "title": row["title"], "text": row["body"],
                         "sr": row["subreddit"], "resubmit": "false"}}
    elif platform == "youtube":
        url = "https://www.googleapis.com/upload/youtube/v3/videos?part=snippet,status&uploadType=multipart"
        try:
            content, headers["Content-Type"] = await asyncio.to_thread(_youtube_body, row)
        except (OSError, ValueError):
            return Outcome("failed", "video_missing_or_changed")
        args = {"content": content}
    else:
        return Outcome("failed", "unsupported_platform")
    try:
        async with asyncio.timeout(60), httpx.AsyncClient(
            transport=transport, timeout=httpx.Timeout(40, connect=5), follow_redirects=False, trust_env=False
        ) as client:
            async with client.stream("POST", url, headers=headers, **args) as response:
                if response.status_code in (400, 401, 403, 404, 413, 422, 429):
                    return Outcome("failed", f"provider_{response.status_code}")
                if not response.is_success:
                    return Outcome("needs_reconciliation", "provider_uncertain")
                raw = bytearray()
                async for chunk in response.aiter_bytes():
                    if len(raw) + len(chunk) > 512 * 1024:
                        return Outcome("needs_reconciliation", "receipt_too_large")
                    raw.extend(chunk)
        return _decode(platform, json.loads(raw))
    except (httpx.HTTPError, TimeoutError, KeyError, ValueError, TypeError, AttributeError):
        return Outcome("needs_reconciliation", "response_uncertain")
