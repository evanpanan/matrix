"""Platform charts and optional authenticated social search."""

import asyncio
import os
import re
import time
from datetime import UTC, datetime, timedelta, timezone
from html import unescape
from typing import Literal
from urllib.parse import quote, urlsplit

import httpx
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict, Field

router = APIRouter(prefix="/studio")
Platform = Literal["douyin", "x", "xiaohongshu"]


class Search(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    query: str = Field("", max_length=120)
    platform: Platform | None = None
    ai: bool = False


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


CN = timezone(timedelta(hours=8))
CHARTS = {
    "dy": ("douyin", "抖音热搜", "https://aweme.snssdk.com/aweme/v1/hot/search/list/"),
    "x": ("x", "X 全球趋势", "https://trends24.in/"),
}
SITES = {"douyin": "douyin.com", "x": "x.com", "xiaohongshu": "xiaohongshu.com"}
PATHS = {
    "douyin": r"/(?:video|note)/[0-9]+/?",
    "x": r"/(?:[A-Za-z0-9_]+|i/web)/status/[0-9]+/?",
    "xiaohongshu": r"/(?:explore|discovery/item|search_result)/[a-zA-Z0-9_-]+/?",
}


def search_link(p, q):
    v = quote(q, safe="")
    return {
        "douyin": "https://www.douyin.com/search/" + v + "?type=video",
        "x": "https://x.com/search?q=" + v + "&src=typed_query&f=top",
        "xiaohongshu": "https://www.xiaohongshu.com/search_result?keyword=" + v,
    }[p]


def valid_link(p, url):
    try:
        u = urlsplit(url)
        return (
            u.scheme == "https"
            and u.hostname
            in {
                "douyin": {
                    "douyin.com",
                    "www.douyin.com",
                    "v.douyin.com",
                    "www.iesdouyin.com",
                },
                "x": {"x.com", "www.x.com", "twitter.com", "www.twitter.com"},
                "xiaohongshu": {
                    "xiaohongshu.com",
                    "www.xiaohongshu.com",
                    "xhslink.com",
                },
            }[p]
            and not u.username
        )
    except (TypeError, ValueError):
        return False


def row(p, title, url, rank, kind, metrics):
    if not title or not title.strip() or not valid_link(p, url):
        raise ValueError("invalid item")
    return {
        "platform": p,
        "title": title.strip()[:450],
        "url": url,
        "rank": rank,
        "kind": kind,
        "metrics": {k: v for k, v in metrics.items() if v is not None and v != ""},
    }


def html_text(s):
    return unescape(re.sub("<[^>]+>", "", s)).strip()


def x_chart(text):
    match = re.search(
        r'data-timestamp=["\x27]?([\d.]+)[^>]*>[^<]*</h3>\s*<ol class=["\x27]?trend-card__list[^>]*>(.*?)</ol>',
        text,
        re.DOTALL,
    )
    if not match:
        raise ValueError("missing trends")
    dt = datetime.fromtimestamp(float(match[1]), UTC)
    rows = []
    for rank, li in enumerate(
        re.findall(r"<li[^>]*>(.*?)</li>", match[2], re.DOTALL), 1
    ):
        m = re.search(r'<a [^>]*class=["\x27]?trend-link[^>]*>(.*?)</a>', li, re.DOTALL)
        if not m:
            continue
        title = html_text(m[1])
        count = re.search(r'data-count=["\x27]?(\d+)', li)
        rows.append(
            row(
                "x",
                title,
                search_link("x", title),
                rank,
                "话题",
                {"帖子量": int(count[1]) if count else None},
            )
        )
    return dt, rows


def dy_chart(data):
    rows = []
    for i, v in enumerate(data["data"]["word_list"], 1):
        title = v["word"]
        rows.append(
            row(
                "douyin",
                title,
                search_link("douyin", title),
                v.get("position") or i,
                "话题",
                {"热度": v.get("hot_value"), "视频数": v.get("video_count")},
            )
        )
    return datetime.now(UTC), rows


_cache = {}


async def chart(client, key):
    p, label, url = CHARTS[key]
    if key in _cache and time.monotonic() - _cache[key][0] < 600:
        return _cache[key][1]
    r = await client.get(url)
    r.raise_for_status()
    dt, rows = dy_chart(r.json()) if key == "dy" else x_chart(r.text)
    if not rows or abs((datetime.now(UTC) - dt).total_seconds()) > 604800:
        raise ValueError("chart unavailable or stale")
    source = "Trends24" if p == "x" else "抖音"
    result = {
        "platform": p,
        "label": label,
        "source": source,
        "at": dt,
        "items": rows[:50],
        "link": url if source != "抖音" else "https://www.douyin.com/hot",
        "retrieved": source == "抖音",
    }
    _cache[key] = (time.monotonic(), result)
    return result


async def xhs_mcp(client, query):
    base = os.environ["XHS_MCP_URL"].rstrip("/")
    token = os.getenv("XHS_MCP_TOKEN", "")
    if not base.startswith("https://") and urlsplit(base).hostname not in (
        "localhost",
        "127.0.0.1",
        "xiaohongshu-mcp",
    ):
        raise ValueError("use HTTPS")
    if not token and base.startswith("https://"):
        raise ValueError("configure authentication")
    response = await client.post(
        base + "/api/v1/feeds/search",
        headers={"Authorization": "Bearer " + token} if token else {},
        json={"keyword": query, "filters": {"sort_by": "最多点赞"}},
        timeout=18,
    )
    response.raise_for_status()
    items = []
    for v in response.json()["data"]["feeds"]:
        note = v.get("noteCard") or {}
        title = note.get("displayTitle")
        if not title or not re.fullmatch(r"[a-zA-Z0-9_-]+", v.get("id", "")):
            continue
        url = "https://www.xiaohongshu.com/explore/" + v["id"]
        if v.get("xsecToken"):
            url += (
                "?xsec_token="
                + quote(v["xsecToken"], safe="")
                + "&xsec_source=pc_search"
            )
        info = note.get("interactInfo") or {}
        item = row(
            "xiaohongshu",
            title,
            url,
            len(items) + 1,
            "笔记",
            {
                "点赞": info.get("likedCount"),
                "收藏": info.get("collectedCount"),
                "评论": info.get("commentCount"),
            },
        )
        item["author"] = (note.get("user") or {}).get("nickname")
        items.append(item)
    return {
        "platform": "xiaohongshu",
        "label": "小红书 · 高赞笔记",
        "source": "xiaohongshu-mcp",
        "at": datetime.now(UTC),
        "retrieved": True,
        "items": items,
    }


def sources(records, platforms, start, end):
    out = []
    seen = set()
    for r in records:
        if not isinstance(r, dict):
            continue
        url = r.get("url")
        if not isinstance(url, str) or len(url) > 2048 or re.search(r"[\s\\]", url):
            continue
        p = next(
            (
                p
                for p in platforms
                if valid_link(p, url) and re.fullmatch(PATHS[p], urlsplit(url).path)
            ),
            None,
        )
        if not p:
            continue
        date = str(r.get("date") or "")[:10]
        if date:
            try:
                if (
                    not start
                    <= datetime.strptime(date, "%Y-%m-%d").date().isoformat()
                    <= end
                ):
                    continue
            except ValueError:
                continue
        ident = (p, urlsplit(url).path.rstrip("/").split("/")[-1])
        if ident in seen:
            continue
        title = str(r.get("title") or "")[:220]
        snippet = str(r.get("snippet") or "")[:400]
        if not title and not snippet:
            continue
        seen.add(ident)
        out.append(
            {
                "platform": p,
                "title": title or snippet[:100],
                "excerpt": snippet,
                "url": url,
                "date": date,
                "kind": "原帖",
            }
        )
        if len(out) == 15:
            break
    return out


def ideas(data, refs):
    result = []
    seen = set()
    for i in data.get("ideas", []) if isinstance(data.get("ideas"), list) else []:
        if not isinstance(i, dict):
            continue
        fields = {
            k: i[k].strip()[:240]
            for k in ("title", "angle", "hook")
            if isinstance(i.get(k), str)
            and i[k].strip()
            and not re.search(r"https?://", i[k])
        }
        if len(fields) != 3 or fields["title"] in seen:
            continue
        n = i.get("source")
        ref = refs[n - 1] if type(n) is int and 1 <= n <= len(refs) else None
        seen.add(fields["title"])
        result.append(dict(**fields, source=ref))
        if len(result) == 6:
            break
    if not result:
        raise HTTPException(502, "模型没有返回可用选题，请检查文案模型")
    return result


def brainstorm(query, platforms, boards):
    from .config import pool
    from .pipeline import ask, model

    with pool.connection() as db:
        client = model(db)
    today = datetime.now(CN).date()
    start, end = (today - timedelta(days=6)).isoformat(), today.isoformat()
    errors = []
    try:
        records = client.search(query, [SITES[p] for p in platforms], start, end)
    except HTTPException as e:
        errors.append(e.detail)
        records = None
    refs = sources(records or [], platforms, start, end)
    mode = "web" if records is not None else "charts"
    if not refs:
        for b in boards:
            if b["platform"] in platforms:
                for item in b["items"][:4]:
                    refs.append(
                        {
                            "platform": b["platform"],
                            "title": item["title"],
                            "url": item["url"],
                            "date": b["at"].astimezone(CN).date().isoformat(),
                            "kind": item["kind"],
                        }
                    )
    if not refs:
        mode = "inspiration"
    elif not any(r["kind"] == "原帖" for r in refs):
        mode = "charts"
    evidence = [
        dict(id=n, **{k: v for k, v in ref.items() if k != "url"})
        for n, ref in enumerate(refs, 1)
    ]
    payload = ask(
        client,
        "copy",
        '为自媒体账号策划 3 到 6 个具体、不重复的中文选题，优先从相关原帖找用户痛点、讨论点和可实拍角度，适合所选平台。排除新闻搬运、虚构经历、热度、排名与互动数字。不得声称已核实流行程度。只引用与选题直接相关的资料编号，没有相关依据则 source 为 null，仅提供不依赖时事事实的创作灵感。严格输出 {"ideas":[{"title":"短标题","angle":"针对谁，具体拍什么或写什么","hook":"开头第一句话","source":1}]}，不要输出链接',
        {"query": query, "platforms": platforms, "today": end, "sources": evidence},
    )
    return {
        "ideas": ideas(payload, refs),
        "model": client.config.copy_model,
        "mode": mode,
        "errors": errors,
    }


@router.post("/discover")
async def discover(request: Search):
    terms = keywords(request.query) or ([request.query] if request.query else [])
    if request.ai and not terms:
        raise HTTPException(422, "请输入关键词或账号定位")
    platforms = [request.platform] if request.platform else list(SITES)
    query = " ".join(terms)
    async with httpx.AsyncClient(timeout=7, follow_redirects=False) as client:
        jobs = {
            cfg[1]: chart(client, k) for k, cfg in CHARTS.items() if cfg[0] in platforms
        }
        if terms and "xiaohongshu" in platforms and os.getenv("XHS_MCP_URL"):
            jobs["小红书 · 高赞笔记"] = xhs_mcp(client, query)
        results = await asyncio.gather(*jobs.values(), return_exceptions=True)
    boards = []
    errors = []
    for label, b in zip(jobs, results):
        if isinstance(b, Exception):
            errors.append(label + " 暂不可用")
            continue
        if terms and b["source"] != "xiaohongshu-mcp":
            b = {
                **b,
                "items": [
                    v
                    for v in b["items"]
                    if any(t.casefold() in v["title"].casefold() for t in terms)
                ],
            }
        boards.append(b)
    ai = (
        await asyncio.to_thread(brainstorm, request.query, platforms, boards)
        if request.ai
        else None
    )
    return {
        "terms": terms,
        "boards": boards,
        "errors": errors,
        "ai": ai,
        "links": {p: search_link(p, query) for p in platforms} if terms else {},
    }
