"""Platform charts and optional authenticated social search."""

import re
from uuid import uuid4
import os
import asyncio
import time
from datetime import datetime, timezone, timedelta
from html import unescape
from urllib.parse import quote, urlsplit
from typing import Literal
import httpx
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict, Field, SecretStr

router = APIRouter(prefix="/studio")
Platform = Literal["douyin", "x", "xiaohongshu"]


class Search(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    query: str = Field("", max_length=120)
    platform: Platform | None = None
    works: bool = False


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
BASE = "https://okdata.online/zh/tools/hot-search/"
CHARTS = {
    "video": ("douyin", "抖音低粉爆款榜", BASE + "douyin/videos-low-fan/"),
    "dy": ("douyin", "抖音热搜", "https://aweme.snssdk.com/aweme/v1/hot/search/list/"),
    "x": ("x", "X 全球趋势", "https://trends24.in/"),
    "red": ("xiaohongshu", "小红书话题榜", BASE + "xiaohongshu/"),
}
SEARCH = {
    "douyin": ("videos", "most_liked", "抖音 · 最多点赞"),
    "x": ("posts", "top", "X · 热门帖子"),
    "xiaohongshu": ("notes", "popular", "小红书 · 最热笔记"),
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


def public_table(text, p):
    timestamp = re.search(r"(20\d\d-\d\d-\d\d \d\d:\d\d)（北京时间", text)
    if not timestamp:
        raise ValueError("missing chart date")
    dt = datetime.strptime(timestamp[1], "%Y-%m-%d %H:%M").replace(tzinfo=CN)
    rows = []
    for tr in re.findall(r"<tr\b[^>]*>(.*?)</tr>", text, re.S):
        m = re.search(r'<a href="(https://[^"]+)"[^>]*>(.*?)</a>', tr, re.S)
        rank = re.search(r'class="bl__rank num"[^>]*>(\d+)<', tr)
        if not (rank and m and valid_link(p, m[1])):
            continue
        metric = re.search(r'class="bl__heat num"[^>]*>\s*<span[^>]*>([^<]+)', tr)
        number = (
            metric[1]
            if metric and re.fullmatch(r"[0-9.,]+[万亿%]?", metric[1])
            else None
        )
        video = "/video/" in m[1]
        rows.append(
            row(
                p,
                html_text(m[2]),
                unescape(m[1]),
                int(rank[1]),
                "视频" if video else "话题",
                {"播放" if video else "热度": number},
            )
        )
    return dt, rows


def x_chart(text):
    match = re.search(
        r'data-timestamp=["\x27]?([\d.]+)[^>]*>[^<]*</h3>\s*<ol class=["\x27]?trend-card__list[^>]*>(.*?)</ol>',
        text,
        re.S,
    )
    if not match:
        raise ValueError("missing trends")
    dt = datetime.fromtimestamp(float(match[1]), timezone.utc)
    rows = []
    for rank, li in enumerate(re.findall(r"<li[^>]*>(.*?)</li>", match[2], re.S), 1):
        m = re.search(r'<a [^>]*class=["\x27]?trend-link[^>]*>(.*?)</a>', li, re.S)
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
    return datetime.now(timezone.utc), rows


_cache = {}


async def chart(client, key):
    p, label, url = CHARTS[key]
    if key in _cache and time.monotonic() - _cache[key][0] < 600:
        return _cache[key][1]
    try:
        r = await client.get(url)
        r.raise_for_status()
        if key == "dy":
            dt, rows = dy_chart(r.json())
        elif key == "x":
            dt, rows = x_chart(r.text)
        else:
            dt, rows = public_table(r.text, p)
        if not rows:
            raise ValueError()
    except (httpx.HTTPError, KeyError, ValueError, TypeError):
        if key not in ("dy", "x"):
            raise
        url = BASE + ("douyin/" if key == "dy" else "x/")
        r = await client.get(url)
        r.raise_for_status()
        dt, rows = public_table(r.text, p)
    if not rows or abs((datetime.now(timezone.utc) - dt).total_seconds()) > 604800:
        raise ValueError("chart unavailable or stale")
    source = "okdata" if url.startswith(BASE) else ("Trends24" if p == "x" else "抖音")
    result = dict(
        platform=p,
        label=label,
        source=source,
        at=dt,
        items=rows[:50],
        link=url if source != "抖音" else "https://www.douyin.com/hot",
        retrieved=source == "抖音",
    )
    _cache[key] = (time.monotonic(), result)
    return result


def potential(post, now):
    followers = (post.get("author") or {}).get("followers")
    metrics = post.get("metrics") or {}
    counts = [
        metrics.get(k) for k in ("likes", "comments", "favorites", "shares", "reposts")
    ]
    observed = [v for v in counts if type(v) is int and v >= 0]
    if type(followers) is not int or followers < 0 or not observed:
        return {}
    try:
        published = datetime.fromisoformat(post["published_at"].replace("Z", "+00:00"))
        age = (now - published).total_seconds() / 86400
    except (ValueError, TypeError, KeyError, AttributeError):
        return {}
    if age < 0:
        return {}
    interactions = sum(observed)
    score = 1000 * interactions / max(100, followers) / max(1, age)
    return {
        "potential": round(score, 2),
        "low_fan": followers <= 10000 and interactions >= 100 and score >= 100,
    }


def posts(p, data):
    now = datetime.now(timezone.utc)
    out = []
    for rank, post in enumerate(data["data"]["items"], 1):
        url = post.get("url")
        if not url or not valid_link(p, url):
            continue
        title = post.get("title") or post.get("text")
        if not title:
            continue
        metrics = post.get("metrics") or {}
        item = row(
            p,
            title,
            url,
            rank,
            {"x": "帖子", "douyin": "视频", "xiaohongshu": "笔记"}[p],
            {
                label: metrics.get(k)
                for k, label in (
                    ("views", "浏览"),
                    ("likes", "点赞"),
                    ("comments", "评论"),
                    ("favorites", "收藏"),
                    ("shares", "分享"),
                    ("reposts", "转发"),
                )
            },
        )
        followers = (post.get("author") or {}).get("followers")
        if type(followers) is int and followers >= 0:
            item["metrics"]["粉丝"] = followers
        item.update(potential(post, now))
        item.update(
            author=(post.get("author") or {}).get("name"),
            published_at=post.get("published_at"),
        )
        out.append(item)
    return out


async def okdata(client, endpoint, key, params=None):
    r = await client.get(
        "https://api.okdata.online/v1/" + endpoint,
        headers={"Authorization": "Bearer " + key, "Idempotency-Key": str(uuid4())},
        params=params,
        follow_redirects=False,
        timeout=17,
    )
    r.raise_for_status()
    return r.json()


@router.get("/balance")
async def balance():
    key = await asyncio.to_thread(secret)
    if not key:
        raise HTTPException(422, "请先配置 okdata")
    return await check_account(key)


async def check_account(key):
    try:
        async with httpx.AsyncClient() as client:
            body = await okdata(client, "account", key)
        if body.get("code", "ok") != "ok":
            raise HTTPException(502, "okdata 验证失败")
        data = body.get("data", body)
        value = data.get("balance", data.get("balance_usd"))
        if isinstance(value, dict):
            value = value.get("amount", value.get("available", value.get("usd")))
        if re.fullmatch(r"-?[0-9]+(?:\.[0-9]+)?", str(value)):
            return {"balance": str(value)}
        return {"balance": None}
    except httpx.HTTPStatusError as exc:
        raise HTTPException(
            502, f"okdata 验证失败（HTTP {exc.response.status_code}）"
        ) from None
    except (httpx.HTTPError, ValueError, AttributeError):
        pass
    raise HTTPException(502, "无法读取 okdata 余额")


async def lookup(client, p, query, key):
    path, sort, label = SEARCH[p]
    data = await okdata(
        client, p + "/search/" + path, key, {"query": query, "sort": sort}
    )
    meta = data.get("meta") or {}
    return dict(
        platform=p,
        label=label,
        source="okdata",
        at=meta.get("fetched_at") or datetime.now(timezone.utc),
        cost=(meta.get("billing") or {}).get("amount"),
        retrieved=True,
        items=posts(p, data),
    )


class ProviderKey(BaseModel):
    key: SecretStr


def managed_key():
    return os.getenv("OKDATA_API_KEY", "").strip()


def secret():
    return saved_key() or managed_key()


def saved_key():
    from .config import pool, cipher
    from .pipeline import owner

    with pool.connection() as db:
        if not db.execute("select to_regclass('radar_keys') t").fetchone()["t"]:
            return None
        v = db.execute(
            "select token from radar_keys where user_id=%s", (owner(db),)
        ).fetchone()
        return cipher.decrypt(bytes(v["token"])).decode() if v else None


@router.get("/provider")
def provider():
    saved = saved_key()
    return {
        "configured": bool(saved or managed_key()),
        "managed": bool(not saved and managed_key()),
        "fallback": bool(managed_key()),
    }


@router.put("/provider")
async def configure(v: ProviderKey):
    token = v.key.get_secret_value().strip()
    if token and (not token.isascii() or len(token) > 512 or not token.isprintable()):
        raise HTTPException(422, "密钥格式无效")
    if token:
        await check_account(token)
    elif managed_key() and not await asyncio.to_thread(saved_key):
        raise HTTPException(409, "无法移除服务器环境变量")
    return await asyncio.to_thread(save_key, token)


def save_key(token):
    from .config import pool, cipher
    from .pipeline import owner

    with pool.connection() as db:
        db.execute(
            "CREATE TABLE IF NOT EXISTS radar_keys(user_id uuid primary key references users,token bytea not null)"
        )
        if token:
            db.execute(
                "insert into radar_keys values(%s,%s) on conflict(user_id) do update set token=excluded.token",
                (owner(db), cipher.encrypt(token.encode())),
            )
        else:
            db.execute("delete from radar_keys where user_id=%s", (owner(db),))
    return provider()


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
    return dict(
        platform="xiaohongshu",
        label="小红书 · 高赞笔记",
        source="xiaohongshu-mcp",
        at=datetime.now(timezone.utc),
        retrieved=True,
        items=items,
    )


@router.post("/discover")
async def discover(request: Search):
    terms = keywords(request.query) or ([request.query] if request.query else [])
    platforms = [request.platform] if request.platform else list(SEARCH)
    query = " ".join(terms)
    if request.works and not query:
        raise HTTPException(422, "请输入关键词")
    async with httpx.AsyncClient(timeout=7, follow_redirects=False) as client:
        if request.works:
            token = await asyncio.to_thread(secret)
            if not token:
                raise HTTPException(422, "请先在全局配置中启用作品搜索")
            jobs = {SEARCH[p][2]: lookup(client, p, query, token) for p in platforms}
        else:
            jobs = {
                cfg[1]: chart(client, k)
                for k, cfg in CHARTS.items()
                if cfg[0] in platforms
            }
        if (
            not request.works
            and terms
            and "xiaohongshu" in platforms
            and os.getenv("XHS_MCP_URL")
        ):
            jobs["小红书 · 高赞笔记"] = xhs_mcp(client, query)
        results = await asyncio.gather(*jobs.values(), return_exceptions=True)
    boards = []
    errors = []
    for label, b in zip(jobs, results):
        if isinstance(b, Exception):
            status = (
                b.response.status_code if isinstance(b, httpx.HTTPStatusError) else None
            )
            if request.works and status == 401:
                errors.append(label + " · okdata 密钥无效，请在全局配置更换")
                continue
            errors.append(
                label + " 暂不可用" + (f"（HTTP {status}）" if status else "")
            )
            continue
        if terms and not request.works and b["source"] != "xiaohongshu-mcp":
            b = {
                **b,
                "items": [
                    v
                    for v in b["items"]
                    if any(t.casefold() in v["title"].casefold() for t in terms)
                ],
            }
        boards.append(b)
    return dict(
        terms=terms,
        boards=boards,
        errors=errors,
        links={p: search_link(p, query) for p in platforms} if terms else {},
    )
