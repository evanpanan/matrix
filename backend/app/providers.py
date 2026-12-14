import json
import os
from urllib.parse import quote

import httpx
from fastapi import HTTPException

from .config import cipher

X = "https://api.x.com/2/"
Y = "https://www.googleapis.com/youtube/v3/"
R = "https://oauth.reddit.com/"


def request(url, token=None, method="GET", **kw):
    headers = {"User-Agent": "OmniMediaStudio/1.0"}
    if token:
        headers["Authorization"] = "Bearer " + token
    try:
        r = httpx.request(
            method, url, headers={**headers, **kw.pop("headers", {})}, timeout=60, **kw
        )
        r.raise_for_status()
        return r.json()
    except httpx.HTTPStatusError as e:
        raise HTTPException(
            502, "平台返回 " + str(e.response.status_code) + "，请检查授权与额度"
        )
    except (ValueError, httpx.HTTPError):
        raise HTTPException(502, "平台响应异常，请核对平台记录")


def credential(db, a):
    r = db.execute(
        "select secret_cipher from account_credentials where account_id=%s", (a["id"],)
    ).fetchone()
    if not r or not r["secret_cipher"]:
        raise HTTPException(422, "请先绑定平台用户令牌")
    return cipher.decrypt(bytes(r["secret_cipher"])).decode()


def identity(p, t):
    if p == "x":
        return request(X + "users/me", t)["data"]["username"]
    if p == "reddit":
        return request(R + "api/v1/me", t)["name"]
    if p == "youtube":
        rows = request(Y + "channels", t, params={"mine": "true", "part": "id"})[
            "items"
        ]
        if rows:
            return rows[0]["id"]
    raise HTTPException(422, "未找到对应账号")


def discover(db, a):
    q = " OR ".join(a["keywords"])
    p = a["platform"]
    items = []
    if p == "youtube":
        t = credential(db, a)
        hits = request(
            Y + "search",
            t,
            params=dict(
                part="snippet",
                type="video",
                q="|".join(a["keywords"]),
                order="date",
                maxResults=20,
            ),
        )["items"]
        if not hits:
            return []
        for v in request(
            Y + "videos",
            t,
            params=dict(
                part="statistics,snippet", id=",".join(h["id"]["videoId"] for h in hits)
            ),
        )["items"]:
            s = v["snippet"]
            m = v["statistics"]
            items.append(
                dict(
                    platform=p,
                    url="https://www.youtube.com/watch?v=" + v["id"],
                    title=s["title"],
                    body=s["description"],
                    cover_url=s["thumbnails"]["medium"]["url"],
                    published_at=s["publishedAt"],
                    views=m.get("viewCount"),
                    likes=m.get("likeCount"),
                    comments=m.get("commentCount"),
                )
            )
    elif p == "x":
        for v in request(
            X + "tweets/search/recent",
            credential(db, a),
            params={
                "query": q,
                "tweet.fields": "created_at,public_metrics",
                "max_results": 30,
            },
        ).get("data", []):
            m = v["public_metrics"]
            items.append(
                dict(
                    platform=p,
                    url="https://x.com/i/status/" + v["id"],
                    title=v["text"][:200],
                    body=v["text"],
                    published_at=v["created_at"],
                    views=m.get("impression_count"),
                    likes=m.get("like_count"),
                    comments=m.get("reply_count"),
                    saves=m.get("bookmark_count"),
                )
            )
    elif p == "reddit":
        for v in request(
            R + "search", credential(db, a), params=dict(q=q, sort="hot", limit=30)
        )["data"]["children"]:
            s = v["data"]
            items.append(
                dict(
                    platform=p,
                    url="https://www.reddit.com" + s["permalink"],
                    title=s["title"],
                    body=s["selftext"],
                    published_at=s["created_utc"],
                    comments=s["num_comments"],
                )
            )
    else:
        url = os.getenv("TREND_FEED_URL", "")
        if not url.startswith("https://"):
            raise HTTPException(
                422, "请配置已授权的 TREND_FEED_URL 热榜源，或手动导入原文"
            )
        for v in request(url, params={"platform": p, "q": q})["data"][:100]:
            if any(
                k.casefold() in (v["title"] + v.get("body", "")).casefold()
                for k in a["keywords"]
            ):
                items.append(
                    {
                        k: v[k]
                        for k in (
                            "platform",
                            "url",
                            "title",
                            "body",
                            "published_at",
                            "views",
                            "comments",
                            "likes",
                            "saves",
                            "cover_url",
                        )
                        if k in v
                    }
                )
    return items


def publish(a, task, token):
    p = a["platform"]
    b = task["payload"]
    files = b["files"]
    if p not in ("reddit", "youtube", "x"):
        from .browser import submit

        return submit(a, task)
    if identity(p, token).lower() != a["handle"].lstrip("@").lower():
        raise HTTPException(409, "授权身份与账号不一致")
    if p == "x":
        if len(files) > 4 or any(f["kind"] != "image" for f in files):
            raise HTTPException(422, "X 发布仅支持文字或至多 4 张图片")
        ids = []
        for f in files:
            with open(f["uri"], "rb") as fp:
                ids.append(
                    request(
                        X + "media/upload",
                        token,
                        "POST",
                        files={"media": ("card.png", fp, "image/png")},
                        data={"media_category": "tweet_image"},
                    )["data"]["id"]
                )
        prev = None
        first = None
        for part in b["body"].split("\n\n") if b["format"] == "thread" else [b["body"]]:
            if not part.strip():
                continue
            payload = dict(text=part)
            if prev:
                payload["reply"] = {"in_reply_to_tweet_id": prev}
            elif ids:
                payload["media"] = {"media_ids": ids}
            prev = request(X + "tweets", token, "POST", json=payload)["data"]["id"]
            first = first or prev
        return first, "https://x.com/i/status/" + first
    if p == "reddit":
        if files:
            raise HTTPException(422, "Reddit 当前使用文字帖")
        r = request(
            R + "api/submit",
            token,
            "POST",
            data=dict(
                api_type="json",
                sr=b["subreddit"],
                kind="self",
                title=b["title"],
                text=b["body"],
                resubmit="false",
            ),
        )["json"]
        if r["errors"]:
            raise HTTPException(422, "社区拒绝发布")
        return r["data"]["id"], r["data"]["url"]
    f = next(f for f in files if f["kind"] == "video")
    meta = dict(
        snippet=dict(title=b["title"], description=b["body"]),
        status=dict(privacyStatus="public"),
    )
    with open(f["uri"], "rb") as fp:
        import secrets

        boundary = secrets.token_hex(12)

        def stream():
            yield (
                "--"
                + boundary
                + "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n"
                + json.dumps(meta)
                + "\r\n--"
                + boundary
                + "\r\nContent-Type: video/mp4\r\n\r\n"
            ).encode()
            while block := fp.read(262144):
                yield block
            yield ("\r\n--" + boundary + "--\r\n").encode()

        r = request(
            "https://www.googleapis.com/upload/youtube/v3/videos",
            token,
            "POST",
            params={"part": "snippet,status", "uploadType": "multipart"},
            headers={"Content-Type": "multipart/related; boundary=" + boundary},
            content=stream(),
        )
    if r["status"]["privacyStatus"] != "public":
        raise HTTPException(409, "视频已上传但未公开，请检查 YouTube 后台")
    return r["id"], "https://www.youtube.com/watch?v=" + r["id"]


def metrics(db, a, tid):
    p = a["platform"]
    t = credential(db, a)
    if p == "youtube":
        v = request(Y + "videos", t, params=dict(part="statistics", id=tid))["items"][
            0
        ]["statistics"]
        return dict(
            views=v.get("viewCount"),
            likes=v.get("likeCount"),
            comments=v.get("commentCount"),
        )
    if p == "x":
        v = request(
            X + "tweets/" + quote(tid, safe=""),
            t,
            params={"tweet.fields": "public_metrics"},
        )["data"]["public_metrics"]
        return dict(
            impressions=v.get("impression_count"),
            likes=v.get("like_count"),
            comments=v.get("reply_count"),
            saves=v.get("bookmark_count"),
            shares=v.get("retweet_count"),
        )
    if p == "reddit":
        v = request(R + "api/info", t, params={"id": "t3_" + tid})["data"]["children"][
            0
        ]["data"]
        return dict(comments=v.get("num_comments"))
    raise HTTPException(422, "请导入创作者后台数据")
