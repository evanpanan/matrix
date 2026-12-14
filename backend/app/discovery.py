"""Public topic discovery. No account, model, or saved search required."""

from datetime import timezone
from email.utils import parsedate_to_datetime
from html import unescape
import re
from urllib.parse import urlsplit
from xml.etree import ElementTree as ET

import httpx
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict, Field

router = APIRouter(prefix="/studio")


class Search(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    query: str = Field(min_length=1, max_length=120)


def keywords(text: str) -> list[str]:
    text = re.sub(r"^(?:我的)?(?:账号定位|账号方向|定位|关键词)[是为：:\s]*", "", text)
    text = re.sub(
        r"^(?:我(?:是|想做|做)?|一个|专门|每天|专注于?|聚焦|分享|关注|解读|关于|做|面向|给|为)+",
        "",
        text,
    )
    text = re.sub(
        r"(?:的)?(?:自媒体账号|公众号|账号|博主|粉丝|爱好者|相关资讯|最新动态|资讯|动态|新闻|内容|选题|热点|干货|日常|解读|科普|分享|知识|教程|的)+[。！! ]*$",
        "",
        text,
    )
    terms = re.split(
        r"[，、,。；;｜|/\n]+|(?:分享|解读|聚焦|关注|以及|与|和)(?=.{2,})", text
    )
    return list(dict.fromkeys(x.strip() for x in terms if x.strip()))[:5]


def parse_feed(payload: bytes):
    if len(payload) > 2_000_000 or b"<!ENTITY" in payload:
        raise ValueError("Invalid feed")
    root = ET.fromstring(payload)
    if root.find("channel") is None:
        raise ValueError("Invalid feed")
    items = []
    seen = set()
    for item in root.findall("./channel/item"):
        source = unescape(item.findtext("source", "")).strip()
        title = unescape(item.findtext("title", "")).strip()
        if source:
            title = title.removesuffix(" - " + source)
        url = item.findtext("link", "").strip()
        try:
            parsed = urlsplit(url)
            if parsed.scheme != "https" or not parsed.hostname or parsed.username:
                continue
        except ValueError:
            continue
        key = re.sub(r"\W", "", title).casefold()
        if not key or key in seen:
            continue
        seen.add(key)
        try:
            dt = parsedate_to_datetime(item.findtext("pubDate", "")).astimezone(
                timezone.utc
            )
        except (ValueError, TypeError, OverflowError):
            dt = None
        items.append(
            dict(
                title=title, url=url, source=source or parsed.hostname, published_at=dt
            )
        )
    return items[:30]


@router.post("/discover")
def discover(request: Search):
    terms = keywords(request.query) or [request.query]
    query = " OR ".join(terms)
    try:
        with httpx.Client(timeout=9, follow_redirects=True) as client:
            result = client.get(
                "https://news.google.com/rss/search",
                params={"q": query, "hl": "zh-CN", "gl": "CN", "ceid": "CN:zh-Hans"},
            )
            result.raise_for_status()
            return dict(terms=terms, items=parse_feed(result.content))
    except (httpx.HTTPError, ET.ParseError, ValueError):
        raise HTTPException(503, "公开新闻源暂时无法访问，请稍后重试")
