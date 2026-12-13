"""Public RSS/Atom, normalized JSON and official YouTube Data API input adapters."""
from __future__ import annotations

import asyncio
import ipaddress
import json
import re
import socket
from datetime import UTC, datetime, timedelta
from email.utils import parsedate_to_datetime
from html import unescape
from typing import Annotated, Literal
from urllib.parse import parse_qsl, quote_plus, urlencode, urljoin, urlsplit, urlunsplit

import httpx
from defusedxml import ElementTree as SafeTree
from defusedxml.common import DefusedXmlException
from pydantic import AwareDatetime, Field, SecretStr, ValidationError, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from app.schemas import Input, nonempty

MAX_BYTES = 2 * 1024 * 1024
MAX_ITEMS = 100
YOUTUBE_ROOT = "https://youtube.googleapis.com/youtube/v3"
YOUTUBE_SEARCH = YOUTUBE_ROOT + "/search"
DEFAULT_HOSTS = "www.reddit.com,feeds.bbci.co.uk,news.google.com,hnrss.org,techcrunch.com,youtube.googleapis.com"
TRACKING_KEYS = {"fbclid", "gclid", "msclkid"}
SECRET_PARAMS = {
    "key", "api_key", "apikey", "api-key", "token", "access_token", "authorization",
    "signature", "secret", "password", "auth", "x-amz-signature", "x-goog-signature",
}
Count = Annotated[int, Field(strict=True, ge=0, le=9_007_199_254_740_991)]
Platform = Annotated[str, nonempty(64)]
Link = Annotated[str, nonempty(2048)]


class RadarSettings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore", hide_input_in_errors=True)
    radar_allowed_hosts: str = DEFAULT_HOSTS
    youtube_radar_api_key: SecretStr = SecretStr("")

    @property
    def hosts(self) -> set[str]:
        return {h.strip().lower() for h in self.radar_allowed_hosts.split(",") if h.strip()}


class FeedError(Exception):
    """Client-safe message only. Never include the response body, URL or credentials."""


def public_url(value: str, *, for_feed: bool = False) -> str:
    """Validate public links. Only server-fetched feed URLs undergo outbound DNS checks."""
    try:
        parts = urlsplit(value)
        host = (parts.hostname or "").encode("idna").decode().lower()
        if (
            parts.scheme not in ({"https"} if for_feed else {"http", "https"})
            or not host or "." not in host or host.endswith((".local", ".internal", ".localhost"))
            or not re.fullmatch(r"[a-z0-9.-]+", host)
            or parts.username is not None or parts.password is not None
            or parts.port not in (None, 443 if parts.scheme == "https" else 80)
            or any(x.isspace() or ord(x) < 32 or x == "\\" for x in value)
            or len(value) > 2048
            or (for_feed and parts.fragment)
        ):
            raise ValueError
        try:
            address = ipaddress.ip_address(host)
        except ValueError:
            address = None
        if address and not address.is_global:
            raise ValueError
        query = parse_qsl(parts.query, keep_blank_values=True, max_num_fields=100)
        if any(name.lower() in SECRET_PARAMS for name, _ in query):
            raise ValueError
        if for_feed:
            if "{keywords}" in parts.path:
                raise ValueError
            clean_query = parts.query
        else:
            clean_query = "&".join(
                pair for pair in parts.query.split("&")
                if pair.split("=",1)[0].lower() not in TRACKING_KEYS
                and not pair.split("=",1)[0].lower().startswith("utm_")
            )
        result = urlunsplit((parts.scheme, host, parts.path or "/", clean_query, ""))
        if len(result) > 2048:
            raise ValueError
        return result
    except (ValueError, UnicodeError):
        raise ValueError("必须是有效公开链接，不能包含凭据。") from None


class TopicWrite(Input):
    title: Annotated[str, nonempty(600)]
    source_url: Link
    source_platform: Platform = "web"
    cover_url: Link | None = None
    source_author: Annotated[str, nonempty(200)] | None = None
    published_at: AwareDatetime | None = None
    views: Count | None = None
    likes: Count | None = None
    comments: Count | None = None
    shares: Count | None = None

    @field_validator("cover_url", "source_url")
    @classmethod
    def valid_link(cls, value: str | None) -> str | None:
        return public_url(value) if value else None

    @field_validator("source_platform")
    @classmethod
    def normalize_platform(cls, value: str) -> str:
        return value.lower()


class SourceWrite(Input):
    name: Annotated[str, nonempty(100)]
    kind: Literal["rss", "json", "youtube"]
    url: Link
    source_platform: Platform = "web"
    enabled: bool = True
    interval_minutes: int = Field(default=60, ge=15, le=10080, strict=True)

    @model_validator(mode="after")
    def normalize(self) -> "SourceWrite":
        self.url = public_url(self.url, for_feed=True)
        if self.kind == "youtube":
            if self.url != YOUTUBE_SEARCH:
                raise ValueError("YouTube 仅支持官方搜索端点。")
            self.source_platform = "youtube"
        self.source_platform = self.source_platform.lower()
        return self


def feed_allowed(url: str, settings: RadarSettings) -> bool:
    return urlsplit(url).hostname in settings.hosts


async def _resolve(host: str) -> str:
    entries = await asyncio.get_running_loop().getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    ips = [ipaddress.ip_address(entry[4][0]) for entry in entries]
    if not ips or any(not ip.is_global or ip.is_multicast for ip in ips):
        raise FeedError("来源必须解析到公网地址。")
    return str(min(ips, key=lambda ip: ip.version))


async def fetch_bytes(url: str, settings: RadarSettings, *, youtube: bool = False) -> bytes:
    """Pin the checked address while retaining the original TLS SNI and Host header."""
    try:
        checked = public_url(url, for_feed=True)
        hostname = urlsplit(checked).hostname
        if not hostname or not feed_allowed(checked, settings):
            raise FeedError("来源不在 RADAR_ALLOWED_HOSTS 允许列表中。")
        headers = {
            "Host": hostname, "Accept-Encoding": "identity",
            "User-Agent": "OmniMediaMatrix/1.0 (public feed reader)",
            "Accept": "application/rss+xml, application/atom+xml, application/json, application/xml, text/xml",
        }
        if youtube:
            if checked.split("?", 1)[0] not in (YOUTUBE_SEARCH, YOUTUBE_ROOT + "/videos"):
                raise FeedError("非官方 YouTube 端点。")
            key = settings.youtube_radar_api_key.get_secret_value().strip()
            if not key or not re.fullmatch(r"[!-~]{1,512}", key):
                raise FeedError("请在服务端配置 YOUTUBE_RADAR_API_KEY。")
            headers["X-Goog-Api-Key"] = key
        async with asyncio.timeout(12):
            target = httpx.URL(checked).copy_with(host=await _resolve(hostname))
            async with httpx.AsyncClient(follow_redirects=False, trust_env=False, timeout=8) as client:
                async with client.stream(
                    "GET", target, headers=headers, extensions={"sni_hostname": hostname}
                ) as response:
                    if response.status_code != 200:
                        raise FeedError(f"来源返回 HTTP {response.status_code}，请检查权限、额度和地址。")
                    if response.headers.get("content-encoding", "identity").lower() not in ("identity", ""):
                        raise FeedError("订阅源未按要求返回未压缩内容。")
                    data = bytearray()
                    async for chunk in response.aiter_raw():
                        if len(data) + len(chunk) > MAX_BYTES:
                            raise FeedError("来源响应超过 2 MiB 上限。")
                        data.extend(chunk)
                    return bytes(data)
    except (OSError, TimeoutError, ValueError, httpx.HTTPError, httpx.InvalidURL):
        raise FeedError("无法读取订阅源，请检查允许列表、网络或地址。") from None


def _date(value: str | None) -> datetime | None:
    if value:
        for parse in (datetime.fromisoformat, parsedate_to_datetime):
            try:
                dt = parse(value)
                if dt.tzinfo:
                    return dt
            except (TypeError, ValueError, OverflowError):
                pass
    return None


def _name(element) -> str:
    return element.tag.rsplit("}", 1)[-1].lower()


def _text(element, *tags: str) -> str | None:
    for child in element:
        if _name(child) in tags:
            value = "".join(child.itertext()).strip()
            if value:
                return value
    return None


def _validated(rows: list[dict], *, strict: bool = False) -> list[TopicWrite]:
    topics = []
    for row in rows[:MAX_ITEMS]:
        try:
            topics.append(TopicWrite.model_validate(row))
        except ValidationError:
            if strict:
                raise FeedError("JSON 选题字段不合规，请核对 title、source_url 与非负整数指标。") from None
    if rows and not topics:
        raise FeedError("未找到带有效标题和公开链接的选题。")
    return topics


def parse_rss(raw: bytes, url: str, platform: str) -> list[TopicWrite]:
    if len(raw) > MAX_BYTES:
        raise FeedError("订阅源过大。")
    try:
        root = SafeTree.fromstring(raw, forbid_dtd=True, forbid_entities=True, forbid_external=True)
    except (SafeTree.ParseError, DefusedXmlException, ValueError, LookupError):
        raise FeedError("RSS/Atom 格式错误，或包含被禁止的 XML 声明。") from None
    if _name(root) not in ("rss", "rdf", "feed"):
        raise FeedError("该地址不是 RSS 或 Atom 订阅源。")
    rows = []
    for entry in root.iter():
        if _name(entry) not in ("item", "entry"):
            continue
        link = _text(entry, "link")
        image = None
        for child in entry:
            tag = _name(child)
            if tag == "link" and child.get("rel", "alternate") == "alternate" and child.get("href"):
                link = child.get("href")
            elif tag in ("thumbnail", "enclosure", "content") and child.get("url"):
                if child.get("type", "image/").startswith("image/") and child.get("medium", "image") == "image":
                    image = child.get("url")
        try:
            link = urljoin(url, link.strip()) if link else None
            image = public_url(urljoin(url, image)) if image else None
        except ValueError:
            image = None
        rows.append({
            "source_url": link, "title": _text(entry, "title"), "source_platform": platform,
            "source_author": _text(entry, "author", "creator"), "cover_url": image,
            "published_at": _date(_text(entry, "pubdate", "published", "updated", "date")),
        })
        if len(rows) >= MAX_ITEMS:
            break
    return _validated(rows)


def _parse_json(raw: bytes):
    if len(raw) > MAX_BYTES:
        raise FeedError("JSON 超过 2 MiB 上限。")
    try:
        return json.loads(raw)
    except (ValueError, RecursionError, UnicodeError):
        raise FeedError("来源未返回有效 JSON。") from None


def parse_json(raw: bytes, platform: str) -> list[TopicWrite]:
    feed = _parse_json(raw)
    rows = feed.get("items", feed.get("data")) if isinstance(feed, dict) else feed
    if not isinstance(rows, list) or any(not isinstance(x,dict) for x in rows[:MAX_ITEMS]):
        raise FeedError("JSON 应为选题数组或包含 items / data 数组的对象。")
    output = []
    for item in rows[:MAX_ITEMS]:
        # Also accept JSON Feed entries, never ingest raw HTML or external prompts.
        row = {k: v for k,v in item.items() if k in TopicWrite.model_fields}
        row.update(
            source_url=item.get("source_url") or item.get("url") or item.get("external_url") or item.get("mobileUrl"),
            source_platform=platform,
            cover_url=item.get("cover_url") or item.get("image") or item.get("banner_image") or item.get("cover"),
            published_at=item.get("published_at") or item.get("date_published"),
        )
        output.append(row)
    return _validated(output, strict=True)


async def _youtube(keywords: list[str], settings: RadarSettings) -> list[TopicWrite]:
    if not keywords:
        raise FeedError("请先添加账号定位关键词。")
    search = urlencode({
        "part": "snippet", "type": "video", "q": "|".join(keywords),
        "order": "viewCount", "maxResults": 25,
        "publishedAfter": (datetime.now(UTC) - timedelta(days=7)).strftime("%Y-%m-%dT%H:%M:%SZ"),
    })
    try:
        search_results = _parse_json(await fetch_bytes(YOUTUBE_SEARCH + "?" + search, settings, youtube=True))
        ids = [item["id"]["videoId"] for item in search_results["items"][:25]]
        if not ids:
            return []
        params = urlencode({"part": "snippet,statistics", "id": ",".join(ids)})
        videos = _parse_json(await fetch_bytes(YOUTUBE_ROOT + "/videos?" + params, settings, youtube=True))
        rows = []
        for item in videos["items"][:25]:
            detail = item["snippet"]
            counts = item.get("statistics", {})
            images = detail.get("thumbnails", {})
            rows.append({
                "title": unescape(detail["title"]),
                "source_url": "https://www.youtube.com/watch?v=" + item["id"], "source_platform": "youtube",
                "source_author": detail.get("channelTitle"), "published_at": detail.get("publishedAt"),
                "cover_url": (images.get("high") or images.get("default") or {}).get("url"),
                "views": int(counts["viewCount"]) if "viewCount" in counts else None,
                "likes": int(counts["likeCount"]) if "likeCount" in counts else None,
                "comments": int(counts["commentCount"]) if "commentCount" in counts else None,
            })
        return _validated(rows)
    except (KeyError, TypeError, ValueError, AttributeError, OverflowError):
        raise FeedError("YouTube 响应缺少有效的视频信息。") from None


def query_batch(source: dict, keywords: list[str]) -> list[str]:
    """Rotate compact batches by scheduled interval so later accounts are not starved.

    Truncate neither UTF‑8 sequences nor individual keywords. Short batches keep
    URLs within the provider and network limits without multiplying request quota.
    """
    if not keywords:
        return []
    batches: list[list[str]] = [[]]
    for word in keywords:
        current = batches[-1]
        proposed = " OR ".join([*current, word])
        if current and (len(current) >= 8 or len(proposed) > 165 or len(quote_plus(proposed)) > 1500):
            batches.append([])
        batches[-1].append(word)
    due = source.get("next_fetch_at")
    if not due:
        return batches[0]
    slot = int(due.timestamp() // (source.get("interval_minutes", 60) * 60))
    return batches[slot % len(batches)]


async def collect(source: dict, keywords: list[str]) -> list[TopicWrite]:
    settings = RadarSettings()
    keywords = query_batch(source, keywords)
    if source["kind"] == "youtube":
        return await _youtube(keywords, settings)
    url = source["url"]
    if "{keywords}" in url:
        if not keywords:
            raise FeedError("此订阅源需要先配置账号关键词。")
        url = url.replace("{keywords}", quote_plus(" OR ".join(keywords)))
    raw = await fetch_bytes(url, settings)
    if source["kind"] == "json":
        return parse_json(raw, source["source_platform"])
    return parse_rss(raw, url, source["source_platform"])
