"""Read only approved API origins. Never backfill a missed window from today's totals."""
from __future__ import annotations

import asyncio
import os
import re

import httpx
from psycopg.types.json import Jsonb

COUNTERS = ("impressions", "views", "likes", "saves", "comments", "shares", "followers_gained")
FIELDS = (*COUNTERS, "completion_rate")
PATTERNS = {"youtube": r"[a-zA-Z0-9_-]{11}", "x": r"[0-9]{1,20}", "reddit": r"(?:t3_)?[a-zA-Z0-9]{1,32}"}


def _counts(raw, names):
    values = {}
    for source, target in names.items():
        value = raw.get(source)
        if isinstance(value, str) and re.fullmatch(r"[0-9]{1,16}", value):
            value = int(value)
        if type(value) is int and 0 <= value <= 9_007_199_254_740_991:
            values[target] = value
    if not values:
        raise ValueError("missing statistics")
    return values


async def _fetch(http, platform: str, post_id: str, token: str):
    """No arbitrary URLs. Check the response ID as well as the requested ID."""
    if not re.fullmatch(PATTERNS[platform], post_id) or not token:
        raise ValueError("invalid identifier or authorization")
    headers = {"Authorization": f"Bearer {token}"}
    if platform == "youtube":
        url = "https://www.googleapis.com/youtube/v3/videos"
        params = {"part": "statistics", "id": post_id}
    elif platform == "x":
        url = "https://api.x.com/2/tweets/" + post_id
        params = {"tweet.fields": "public_metrics"}
    else:
        ua = os.environ.get("REDDIT_USER_AGENT", "").strip()
        if not ua:
            raise ValueError("Reddit user agent required")
        headers["User-Agent"] = ua
        url = "https://oauth.reddit.com/api/info"
        post_id = "t3_" + post_id.removeprefix("t3_")
        params = {"id": post_id}
    response = await http.get(url, params=params, headers=headers, follow_redirects=False)
    response.raise_for_status()
    data = response.json()
    if platform == "youtube":
        video = data["items"][0]
        if video["id"] == post_id:
            return _counts(video["statistics"], {
                "viewCount": "views", "likeCount": "likes", "commentCount": "comments",
            })
    elif platform == "x":
        tweet = data["data"]
        if tweet["id"] == post_id:
            return _counts(tweet["public_metrics"], {
                "impression_count": "impressions", "like_count": "likes",
                "reply_count": "comments", "retweet_count": "shares", "bookmark_count": "saves",
            })
    else:
        submission = data["data"]["children"][0]["data"]
        if submission["name"] == post_id:
            # Neither score (net votes), ups (fuzzed), nor saved (boolean) is a like/save count.
            return _counts(submission, {"num_comments": "comments"})
    raise ValueError("mismatched identifier")


async def _claim(db, owner):
    async with db.connection() as c:
        # The two-hour grace period tolerates brief outages, not a retrospective
        # snapshot. A missed window stays empty until manually supplied.
        row = await (await c.execute(
            """SELECT p.id,p.social_account_id,p.external_post_id,a.platform,w.h
                 FROM publish_tasks p
                 JOIN social_accounts a ON (a.user_id,a.id)=(p.user_id,p.social_account_id)
                 JOIN social_authorizations auth
                   ON (auth.user_id,auth.social_account_id)=(a.user_id,a.id)
                 JOIN users u ON u.id=p.user_id
                 CROSS JOIN (VALUES(24),(72)) AS w(h)
                 LEFT JOIN metric_polls mp
                   ON (mp.user_id,mp.publish_task_id,mp.window_hours)=(p.user_id,p.id,w.h)
                WHERE p.user_id=%s AND p.status='succeeded' AND u.status='active'
                  AND a.archived_at IS NULL AND a.platform IN ('youtube','x','reddit')
                  AND a.auth_status='connected' AND auth.method='oauth' AND auth.revoked_at IS NULL
                  AND (a.auth_expires_at IS NULL OR a.auth_expires_at>now())
                  AND (auth.expires_at IS NULL OR auth.expires_at>now())
                  AND p.published_at <= now()-make_interval(hours=>w.h)
                  AND p.published_at > now()-make_interval(hours=>w.h+2)
                  AND (mp.user_id IS NULL OR (mp.next_at<=now() AND mp.attempts<4))
                  AND NOT EXISTS (SELECT 1 FROM post_metrics m
                         WHERE (m.user_id,m.publish_task_id,m.window_hours)=(p.user_id,p.id,w.h))
                ORDER BY p.published_at+make_interval(hours=>w.h), p.id
                LIMIT 1 FOR UPDATE OF p SKIP LOCKED""", (owner,),
        )).fetchone()
        if not row:
            return None
        lease = await (await c.execute(
            """INSERT INTO metric_polls (user_id,publish_task_id,window_hours)
               VALUES (%s,%s,%s)
               ON CONFLICT (user_id,publish_task_id,window_hours) DO UPDATE
               SET attempts=metric_polls.attempts+1,next_at=excluded.next_at,
                   lease_id=excluded.lease_id,outcome='running'
               WHERE metric_polls.next_at<=now() AND metric_polls.attempts<4
               RETURNING lease_id""", (owner, row["id"], row["h"]),
        )).fetchone()
        return {**row, **lease} if lease else None


async def _finish(db, owner, row, counters):
    key = (owner, row["id"], row["h"])
    async with db.connection() as c:
        # Use the same lock order as manual edits and recheck task eligibility
        # after the external request has completed.
        task = await c.execute(
            """SELECT 1 FROM publish_tasks p JOIN social_accounts a
                   ON (a.user_id,a.id)=(p.user_id,p.social_account_id)
                WHERE p.user_id=%s AND p.id=%s AND p.status='succeeded'
                  AND a.archived_at IS NULL AND a.auth_status='connected'
                  AND p.published_at > now()-make_interval(hours=>%s+2)
                FOR UPDATE OF p""", key,
        )
        if not await task.fetchone():
            return 0
        lease = await c.execute(
            """SELECT 1 FROM metric_polls
                WHERE user_id=%s AND publish_task_id=%s AND window_hours=%s
                  AND lease_id=%s AND outcome='running' FOR UPDATE""", (*key, row["lease_id"]),
        )
        if not await lease.fetchone():
            return 0
        outcome = "unavailable"
        if counters:
            # Never overwrite an operator's intervening edit.
            capture = await c.execute(
                f"""INSERT INTO post_metrics
                       (user_id,publish_task_id,window_hours,capture_status,provider_meta,{','.join(COUNTERS)})
                    VALUES (%s,%s,%s,'partial',%s,{','.join(['%s']*len(COUNTERS))})
                    ON CONFLICT (user_id,publish_task_id,window_hours) DO NOTHING""",
                (*key, Jsonb({"source": "official_api", "platform": row["platform"]}),
                 *(counters.get(k) for k in COUNTERS)),
            )
            outcome = "captured" if capture.rowcount else "manual"
        await c.execute(
            """UPDATE metric_polls SET outcome=%s
                WHERE user_id=%s AND publish_task_id=%s AND window_hours=%s""", (outcome, *key),
        )
        return int(outcome == "captured")


async def _token(db, settings, account_id):
    from app.publisher_auth import get_access_token
    async with db.connection() as c:
        return await get_access_token(c, settings.app_user_id, account_id, settings)


async def run_due_metrics(db, settings, *, limit=30, transport=None):
    if os.getenv("ANALYTICS_API_ENABLED", "").lower() != "true":
        return 0
    total = 0
    async with httpx.AsyncClient(timeout=8, trust_env=False, transport=transport) as http:
        for _ in range(limit):
            row = await _claim(db, settings.app_user_id)
            if not row:
                break
            try:
                async with asyncio.timeout(11):
                    token = await _token(db, settings, row["social_account_id"])
                    counters = await _fetch(http, row["platform"], row["external_post_id"], token)
            except (httpx.HTTPError, ValueError, TimeoutError, LookupError, TypeError, AttributeError):
                # Do not retain the provider body or a URL containing private parameters.
                counters = None
            total += await _finish(db, settings.app_user_id, row, counters)
    return total
