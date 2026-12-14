"""Platform charts and optional authenticated social search."""

import asyncio
import json
import os
import re
import time
from datetime import UTC, datetime, timedelta, timezone
from html import unescape
from typing import Literal
from urllib.parse import quote, urlsplit
from uuid import UUID

import httpx
from fastapi import APIRouter, HTTPException
from fastapi.encoders import jsonable_encoder
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field

router = APIRouter(prefix="/studio")
Platform = Literal["douyin", "x", "xiaohongshu", "youtube"]


class Search(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    query: str = Field("", max_length=120)
    platform: Platform | None = None
    ai: bool = False
    pictures: bool = False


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
    "x": r"/(?:[A-Za-z0-9_]+|i/web)/status/[0-9]+(?:/(?:photo|video)/[0-9]+)?/?",
    "xiaohongshu": r"/(?:explore|discovery/item|search_result)/[a-zA-Z0-9_-]+/?",
}


def search_link(p, q):
    v = quote(q, safe="")
    return {
        "youtube": "https://www.youtube.com/results?search_query=" + v,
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
                "youtube": {"www.youtube.com"},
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
        item["media"] = (
            "视频" if note.get("type") == "video" or note.get("video") else "图文"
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


def media_kind(platform, url, text):
    path = urlsplit(url).path
    if platform == "douyin":
        return "视频" if path.startswith("/video/") else "图文"
    if "/video/" in path or re.search(
        r"视频笔记|视频时长|播放量|视频播放|发布了视频", text
    ):
        return "视频"
    if platform == "xiaohongshu" or "/photo/" in path or "组图" in text:
        return "图文"
    return "文字"


def social_counts(text):
    # Only accept explicit, named metrics in the provider excerpt.
    result = {}
    for name in ("点赞", "评论", "收藏", "转发", "播放量"):
        match = re.search(rf"{name}(?:数)?[：: ]+([0-9][0-9,.]*[万亿kKmM]?)", text)
        if match:
            result[name] = match[1]
    return result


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
        ident = (
            p,
            urlsplit(url).path.rstrip("/").split("/status/")[-1].split("/")[0]
            if p == "x"
            else urlsplit(url).path.rstrip("/").split("/")[-1],
        )
        if ident in seen:
            continue
        title = str(r.get("title") or "")[:220]
        chunks = " ".join(
            str(c.get("text") or "")
            for c in (r.get("chunks") or [])[:3]
            if isinstance(c, dict)
        )
        snippet = (str(r.get("snippet") or "") + " " + chunks).strip()[:1400]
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
                "media": media_kind(p, url, title + " " + snippet),
                "metrics": social_counts(snippet),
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


def lookup(query, platforms, pictures=False):
    from .config import pool
    from .pipeline import model

    with pool.connection() as db:
        client = model(db)
    today = datetime.now(CN).date()
    start, end = (
        (today - timedelta(days=364 if pictures else 29)).isoformat(),
        today.isoformat(),
    )
    errors = []
    terms = " ".join(keywords(query)) or query
    if pictures:
        terms += " 图文笔记 图集 配图"
    try:
        records = client.search(
            terms,
            [SITES[p] for p in platforms],
            start,
            end,
        )
    except HTTPException as e:
        errors.append(e.detail)
        records = None
    refs = sources(records or [], platforms, start, end)
    if pictures:
        refs = [ref for ref in refs if ref["media"] == "图文"]
    refs.sort(key=lambda ref: (bool(ref["metrics"]), ref["date"]), reverse=True)
    return client, refs, errors, end


def brainstorm(query, platforms, boards):
    from .pipeline import ask

    client, refs, errors, end = lookup(query, platforms)
    refs = refs.copy()
    mode = "web"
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
        '为自媒体账号策划 3 个简短、具体、不重复的中文选题，优先从相关原帖找用户痛点、讨论点和可实拍角度，适合所选平台。排除新闻搬运、虚构经历、热度、排名与互动数字。不得声称已核实流行程度。只引用与选题直接相关的资料编号，没有相关依据则 source 为 null，仅提供不依赖时事事实的创作灵感。严格输出 {"ideas":[{"title":"短标题","angle":"针对谁，具体拍什么或写什么","hook":"开头第一句话","source":1}]}，不要输出链接',
        {"query": query, "platforms": platforms, "today": end, "sources": evidence},
        fast=True,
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
    if request.ai and request.platform == "youtube":
        raise HTTPException(422, "请使用实时搜索")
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


def line(**data):
    return json.dumps(jsonable_encoder(data), ensure_ascii=False) + "\n"


def youtube_rows(html):
    decoder = json.JSONDecoder()
    videos = {}
    for match in re.finditer('"videoRenderer":', html):
        try:
            video = decoder.raw_decode(html, match.end())[0]
            vid = video["videoId"]
            if not re.fullmatch(r"[A-Za-z0-9_-]{11}", vid) or vid in videos:
                continue
            title = "".join(r["text"] for r in video["title"]["runs"]).strip()
            views = video["viewCountText"]["simpleText"]
            age = video["publishedTimeText"]["simpleText"]
            count = re.fullmatch(r"([0-9,]+) views?", views)
            time_match = re.search(
                r"(\d+)\s*(second|sec|s|minute|min|m|hour|hr|h|day|d|week|wk|w)s? ago",
                age,
            )
            if not title or not count or not time_match:
                continue
            unit = time_match[2][0]
            amount = int(time_match[1])
            if (
                amount * {"s": 1, "m": 60, "h": 3600, "d": 86400, "w": 604800}[unit]
                > 30 * 86400
            ):
                continue
            desc = "".join(
                r["text"]
                for part in video.get("detailedMetadataSnippets", [])
                for r in part.get("snippetText", {}).get("runs", [])
            )
            videos[vid] = {
                "platform": "youtube",
                "url": "https://www.youtube.com/watch?v=" + vid,
                "title": title[:220],
                "excerpt": desc[:1000],
                "media": "视频",
                "date": str(amount)
                + {"s": " 秒", "m": " 分钟", "h": " 小时", "d": " 天", "w": " 周"}[unit]
                + "前",
                "metrics": {"播放": int(count[1].replace(",", ""))},
            }
        except (KeyError, ValueError, TypeError, AttributeError):
            continue
    return sorted(videos.values(), key=lambda x: x["metrics"]["播放"], reverse=True)[
        :12
    ]


async def youtube(query):
    async with httpx.AsyncClient(timeout=7) as client:
        response = await client.get(
            "https://www.youtube.com/results",
            params={"search_query": query, "hl": "en"},
        )
        response.raise_for_status()
        return youtube_rows(response.text)


async def events(request):
    platforms = [request.platform] if request.platform else list(SITES)
    charts = asyncio.create_task(discover(request.model_copy(update={"ai": False})))
    web = (
        asyncio.create_task(
            asyncio.to_thread(lookup, request.query, platforms, request.pictures)
        )
        if request.ai and request.platform != "youtube"
        else None
    )
    videos = (
        asyncio.create_task(youtube(" ".join(keywords(request.query)) or request.query))
        if not request.pictures and request.platform in (None, "youtube")
        else None
    )
    pending = {charts}
    if videos:
        pending.add(videos)
    if web:
        pending.add(web)
    try:
        yield line(stage="search")
        while pending:
            done, pending = await asyncio.wait(
                pending, return_when=asyncio.FIRST_COMPLETED
            )
            if charts in done:
                yield line(result=charts.result())
            if videos in done:
                if videos.exception():
                    yield line(sources=[], errors=["YouTube 暂不可用"])
                else:
                    yield line(sources=videos.result(), errors=[])
            if web in done:
                if web.exception():
                    yield line(sources=[], errors=["联网搜索不可用，请检查模型配置"])
                    continue
                service, refs, errors, _ = web.result()
                if service.config.base_url.rstrip("/") not in (
                    "https://api.moonshot.cn/v1",
                    "https://api.openai.com/v1",
                ):
                    errors.append("当前模型未接入联网搜索，可切换到 Kimi 或 OpenAI")
                yield line(sources=refs, errors=errors)
        yield line(stage="done")
    except HTTPException as exc:
        yield line(error=exc.detail)
    except Exception:  # noqa: BLE001 - keep upstream details out of live responses
        yield line(error="检索中断，请检查模型配置或重试")
    finally:
        for task in pending:
            task.cancel()


@router.post("/live")
async def live(request: Search):
    if request.pictures and request.platform == "youtube":
        raise HTTPException(422, "请选择支持图文的平台")
    if not request.query:
        raise HTTPException(422, "请输入关键词或账号定位")
    return StreamingResponse(
        events(request),
        media_type="application/x-ndjson",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )


class Creation(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    query: str = Field(min_length=1, max_length=120)
    platform: Platform | None = None
    title: str = Field(min_length=1, max_length=500)
    excerpt: str = Field("", max_length=1600)
    url: str = Field("", max_length=2048)
    media: Literal["视频", "图文", "文字"]
    account_id: UUID | None = None


@router.post("/create")
def create(v: Creation):
    from .config import pool
    from .pipeline import account, ask, model

    if v.url and (not v.platform or not valid_link(v.platform, v.url)):
        raise HTTPException(422, "来源链接无效")
    with pool.connection() as db:
        client = model(db)
        profile = account(db, v.account_id) if v.account_id else {}
    instructions = {
        "视频": "写适合约30秒的短视频口播，首句直接切入，分为4至6个短镜头，每段最多28个字，只给口播，不写镜头编号。",
        "图文": "写4到6张可独立阅读的图文知识卡，每段一张，每张不超过60字，开篇引入，结尾给行动建议。",
        "文字": "写一篇结构完整、观点具体、可直接发布的短文，分3到6段，约300字。",
    }
    draft = ask(
        client,
        "copy",
        "你是中文内容编辑。基于来源信息提炼主题，重新选择角度，用原创表达写完整成稿。只有标题或关键词时不要假装看过原作，不虚构数据、引语、亲身经历或最新事件。"
        + instructions[v.media]
        + '严格输出 JSON {"title":"20字以内的新标题","paragraphs":["正文第一段","正文第二段"]}，不用 Markdown。',
        {
            "关键词": v.query,
            "平台": profile.get("platform") or v.platform,
            "原题": v.title,
            "资料": v.excerpt,
            "定位": {k: profile.get(k) for k in ("persona", "audience", "keywords")},
        },
        fast=True,
    )
    title = draft.get("title")
    parts = draft.get("paragraphs")
    if (
        not isinstance(title, str)
        or not title.strip()
        or not isinstance(parts, list)
        or not parts
        or not all(isinstance(x, str) and x.strip() for x in parts)
    ):
        raise HTTPException(502, "未收到完整成稿，请检查模型输出")
    return {
        "title": title.strip(),
        "body": "\n\n".join(x.strip() for x in parts),
        "media": v.media,
    }
