"""Owner-scoped trend intake and idempotent human selection into the draft pipeline."""
from __future__ import annotations

import asyncio
import hashlib
from datetime import datetime
from decimal import Decimal, ROUND_HALF_UP
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query, Response
from psycopg.types.json import Jsonb
from psycopg_pool import AsyncConnectionPool
from pydantic import BaseModel, Field

from app.dependencies import DB, Owner
from app.config import Settings
from app.radar_feeds import (
    FeedError, RadarSettings, SourceWrite, TopicWrite, collect, feed_allowed,
)
from app.schemas import Input

router = APIRouter(prefix="/topics", tags=["选题雷达"])
SOURCE_FIELDS = """id, name, kind, url, source_platform, enabled, interval_minutes,
                   last_fetched_at, last_error, next_fetch_at"""
DRAFT_FIELDS = "id, title, status, viral_topic_id, social_account_id, media_type"


class TopicOut(TopicWrite):
    id: UUID
    captured_at: datetime
    viral_score: float | None
    score_version: str | None
    matched_keywords: list[str]
    matched_benchmarks: list[str]
    queued_account_ids: list[UUID]


class SourceOut(SourceWrite):
    id: UUID
    last_fetched_at: datetime | None
    last_error: str | None
    next_fetch_at: datetime


class SourceToggle(Input):
    enabled: bool


class TopicBatch(Input):
    items: list[TopicWrite] = Field(min_length=1, max_length=100)


class IntakeResult(BaseModel):
    topics: list[TopicOut]
    created: int
    updated: int


class QueueSelection(Input):
    account_ids: list[UUID] = Field(min_length=1, max_length=50)
    media_type: Literal["text", "image_set", "video"] = "text"


class QueueBatch(QueueSelection):
    topic_ids: list[UUID] = Field(min_length=1, max_length=100)


class QueuedDraft(BaseModel):
    id: UUID
    title: str
    status: str
    social_account_id: UUID
    viral_topic_id: UUID
    media_type: str


class QueueResult(BaseModel):
    drafts: list[QueuedDraft]
    created: int
    existing: int


def engagement(topic: TopicWrite) -> tuple[Decimal | None, str | None]:
    """Known interactions per 100 views; absence of a denominator is not a zero score."""
    known = [(name, getattr(topic, name)) for name in ("likes", "comments", "shares")
             if getattr(topic, name) is not None]
    if not topic.views or not known:
        return None, None
    ratio = Decimal(sum(value for _, value in known)) * 100 / Decimal(topic.views)
    return (
        min(ratio, Decimal(100)).quantize(Decimal("0.001"), rounding=ROUND_HALF_UP),
        "known_engagement_pct_v1:" + "+".join(name for name, _ in known),
    )


async def _all_keywords(conn, owner: UUID) -> list[str]:
    rows = await conn.execute(
        """SELECT DISTINCT unnest(keywords) AS word FROM social_accounts
           WHERE user_id=%s AND archived_at IS NULL ORDER BY word""", (owner,)
    )
    return [row["word"] for row in await rows.fetchall()]


async def _topics(
    conn, owner: UUID, *, ids: list[UUID] | None = None,
    q: str = "", account_id: UUID | None = None, platform: str | None = None,
    min_score: float | None = None, sort: str = "score", limit: int = 100,
):
    order = (
        "v.viral_score DESC NULLS LAST, " if sort == "score" else ""
    ) + "coalesce(v.published_at,v.captured_at) DESC, v.id"
    # Re-evaluate against the current persona, not just the ingestion-time keyword snapshot.
    rows = await conn.execute(
        f"""
        WITH personas AS (
            SELECT platform, keywords, benchmark_accounts FROM social_accounts
            WHERE user_id=%(user)s AND archived_at IS NULL
              AND (%(account)s::uuid IS NULL OR id=%(account)s)
        ), words AS (
            SELECT DISTINCT unnest(keywords) AS word FROM personas
        ), authors AS (
            SELECT DISTINCT platform, unnest(benchmark_accounts) AS author FROM personas
        )
        SELECT v.id, v.title, v.source_platform, v.source_url, v.source_author, v.cover_url,
               v.published_at, v.captured_at, v.views, v.likes, v.comments, v.shares,
               v.viral_score, v.score_version, m.matches AS matched_keywords, b.matches AS matched_benchmarks,
               ARRAY(SELECT DISTINCT d.social_account_id FROM content_drafts d
                     JOIN social_accounts a ON a.id=d.social_account_id AND a.user_id=d.user_id
                     WHERE d.viral_topic_id=v.id AND d.user_id=v.user_id
                       AND a.archived_at IS NULL AND d.status <> 'archived'
                     ORDER BY d.social_account_id) AS queued_account_ids
          FROM viral_topics v
          CROSS JOIN LATERAL (
             SELECT ARRAY(SELECT word FROM words
                          WHERE strpos(lower(v.title),lower(word)) > 0 ORDER BY word) AS matches
          ) m
          CROSS JOIN LATERAL (
             SELECT ARRAY(SELECT author FROM authors
                          WHERE platform=v.source_platform
                            AND v.source_author IS NOT NULL
                            AND lower(ltrim(btrim(v.source_author),'@')) <> ''
                            AND lower(ltrim(btrim(v.source_author),'@')) = lower(ltrim(btrim(author),'@'))
                          ORDER BY author LIMIT 5) AS matches
          ) b
         WHERE v.user_id=%(user)s
           AND (%(ids)s::uuid[] IS NULL OR v.id=ANY(%(ids)s::uuid[]))
           AND (%(acct)s::uuid IS NULL OR cardinality(m.matches)>0 OR cardinality(b.matches)>0)
           AND (%(platform)s::text IS NULL OR v.source_platform=%(platform)s)
           AND (%(score)s::numeric IS NULL OR v.viral_score >= %(score)s)
           AND (strpos(lower(v.title), lower(%(q)s)) > 0
                OR strpos(lower(v.source_author), lower(%(q)s)) > 0)
         ORDER BY {order} LIMIT %(limit)s
        """,
        {"user": owner, "ids": ids, "account": account_id, "acct": account_id, "platform": platform,
         "score": min_score, "q": q.strip(), "limit": limit},
    )
    return await rows.fetchall()


async def _ingest(conn, owner: UUID, items: list[TopicWrite], source_id: UUID | None = None):
    keywords = await _all_keywords(conn, owner)
    # Stable lock ordering avoids deadlocks when concurrent batches overlap.
    unique = {(item.source_platform, item.source_url): item for item in items}
    ids, created = [], 0
    for platform, url in sorted(unique):
        item = unique[(platform, url)]
        score, version = engagement(item)
        row = {
            **item.model_dump(), "user": owner, "key": hashlib.sha256(url.encode()).hexdigest(),
            "score": score, "version": version,
            "matches": [kw for kw in keywords if kw.casefold() in item.title.casefold()],
            "meta": Jsonb({"source_id": str(source_id)} if source_id else {"origin": "manual"}),
            "has_counters": any(value is not None for value in (item.likes, item.comments, item.shares, item.views)),
        }
        result = await conn.execute(
            """INSERT INTO viral_topics
              (user_id,source_key,source_url,source_platform,title,source_author,cover_url,published_at,
               views,likes,comments,shares,viral_score,score_version,matched_keywords,source_metadata)
              VALUES (%(user)s,%(key)s,%(source_url)s,%(source_platform)s,%(title)s,%(source_author)s,
                      %(cover_url)s,%(published_at)s,%(views)s,%(likes)s,%(comments)s,%(shares)s,
                      %(score)s,%(version)s,%(matches)s,%(meta)s)
              ON CONFLICT (user_id,source_platform,source_key) DO NOTHING RETURNING id""",
            row,
        )
        saved = await result.fetchone()
        if saved:
            created += 1
        else:
            # Do not mix denominators and counters from different snapshots. A feed with
            # no counters leaves the last reported metric set intact.
            result = await conn.execute(
                """UPDATE viral_topics SET title=%(title)s, captured_at=now(),
                     source_author=coalesce(%(source_author)s, source_author),
                     published_at=coalesce(%(published_at)s, published_at),
                     cover_url=coalesce(%(cover_url)s, cover_url),
                     views=CASE WHEN %(has_counters)s THEN %(views)s ELSE views END,
                     likes=CASE WHEN %(has_counters)s THEN %(likes)s ELSE likes END,
                     comments=CASE WHEN %(has_counters)s THEN %(comments)s ELSE comments END,
                     shares=CASE WHEN %(has_counters)s THEN %(shares)s ELSE shares END,
                     viral_score=CASE WHEN %(has_counters)s THEN %(score)s ELSE viral_score END,
                     score_version=CASE WHEN %(has_counters)s THEN %(version)s ELSE score_version END,
                     matched_keywords=%(matches)s, source_metadata=%(meta)s
                   WHERE user_id=%(user)s AND source_platform=%(source_platform)s AND source_key=%(key)s
                   RETURNING id""", row
            )
            saved = await result.fetchone()
        ids.append(saved["id"])
    topics = await _topics(conn, owner, ids=ids) if ids else []
    return {"topics": topics, "created": created, "updated": len(ids) - created}


@router.get("", response_model=list[TopicOut])
async def list_topics(
    owner: Owner, db: DB, q: str = Query("", max_length=200, pattern=r"^[^\x00]*$"),
    account_id: UUID | None = None,
    platform: str | None = Query(None, max_length=64, pattern=r"^[^\x00]+$"),
    min_score: float | None = Query(None, ge=0, le=100, allow_inf_nan=False),
    sort: Literal["score", "newest"] = "score", limit: int = Query(100, ge=1, le=250),
):
    async with db.connection() as conn:
        return await _topics(
            conn, owner, q=q, account_id=account_id,
            platform=platform.lower() if platform else None, min_score=min_score, sort=sort, limit=limit,
        )


@router.post("", response_model=TopicOut)
async def add_topic(body: TopicWrite, owner: Owner, db: DB):
    async with db.connection() as conn:
        return (await _ingest(conn, owner, [body]))["topics"][0]


@router.post("/import", response_model=IntakeResult)
async def import_topics(body: TopicBatch, owner: Owner, db: DB):
    async with db.connection() as conn:
        return await _ingest(conn, owner, body.items)


async def _queue(body: QueueBatch, owner: UUID, db: AsyncConnectionPool):
    topic_ids, account_ids = sorted(set(body.topic_ids)), sorted(set(body.account_ids))
    if len(topic_ids) * len(account_ids) > 200:
        raise HTTPException(422, "单批最多选择 200 个选题与账号组合。")
    async with db.connection() as conn:
        # Lock selection before inserting anything. Do not mistake an owned but
        # not-yet-authorized account for authorization to publish: this creates drafts only.
        accounts = await conn.execute(
            """SELECT id FROM social_accounts WHERE user_id=%s AND id=ANY(%s)
               AND archived_at IS NULL ORDER BY id FOR SHARE""", (owner, account_ids)
        )
        topics = await conn.execute(
            "SELECT id FROM viral_topics WHERE user_id=%s AND id=ANY(%s) ORDER BY id FOR SHARE",
            (owner, topic_ids),
        )
        if len(await accounts.fetchall()) != len(account_ids) or len(await topics.fetchall()) != len(topic_ids):
            raise HTTPException(404, "部分选题或账号不存在、已归档，未创建任何草稿。")
        params = {"user": owner, "topics": topic_ids, "accounts": account_ids, "media": body.media_type}
        results = await conn.execute(
            """
            INSERT INTO content_drafts
                (user_id, viral_topic_id, social_account_id, title, media_type, status, persona_snapshot, generation_meta)
              SELECT t.user_id,t.id,a.id,t.title,%(media)s,'pending',
                     jsonb_build_object(
                       'platform',a.platform,'display_name',a.display_name,'handle',a.handle,
                       'keywords',a.keywords,'audience',a.audience,'persona_prompt',a.persona_prompt,
                       'benchmark_accounts',a.benchmark_accounts
                     ),
                     jsonb_build_object('origin','radar','source_url',t.source_url,'source_platform',t.source_platform)
                FROM viral_topics t JOIN social_accounts a ON a.user_id=t.user_id
               WHERE t.user_id=%(user)s AND t.id=ANY(%(topics)s)
                 AND a.id=ANY(%(accounts)s) AND a.archived_at IS NULL ORDER BY t.id,a.id
            ON CONFLICT (user_id,viral_topic_id,social_account_id,media_type)
             WHERE viral_topic_id IS NOT NULL AND status <> 'archived' AND generation_meta->>'origin'='radar'
             DO NOTHING RETURNING id
            """, params
        )
        created = len(await results.fetchall())
        rows = await conn.execute(
            f"""SELECT {DRAFT_FIELDS} FROM content_drafts WHERE user_id=%(user)s
                    AND viral_topic_id=ANY(%(topics)s) AND social_account_id=ANY(%(accounts)s)
                    AND media_type=%(media)s AND status <> 'archived' AND generation_meta->>'origin'='radar'
                ORDER BY viral_topic_id,social_account_id""", params
        )
        drafts = await rows.fetchall()
        return {"drafts": drafts, "created": created, "existing": len(drafts) - created}


@router.post("/queue", response_model=QueueResult)
async def batch_queue(body: QueueBatch, owner: Owner, db: DB):
    return await _queue(body, owner, db)


@router.post("/{topic_id}/queue", response_model=QueueResult)
async def single_queue(topic_id: UUID, body: QueueSelection, owner: Owner, db: DB):
    return await _queue(QueueBatch(topic_ids=[topic_id], **body.model_dump()), owner, db)


@router.get("/sources", response_model=list[SourceOut])
async def list_sources(owner: Owner, db: DB):
    async with db.connection() as conn:
        rows = await conn.execute(
            f"SELECT {SOURCE_FIELDS} FROM radar_sources WHERE user_id=%s ORDER BY created_at DESC,id", (owner,)
        )
        return await rows.fetchall()


@router.post("/sources", response_model=SourceOut, status_code=201)
async def create_source(body: SourceWrite, owner: Owner, db: DB):
    if not feed_allowed(body.url, RadarSettings()):
        raise HTTPException(422, "来源域名未获允许，请先在服务端的 RADAR_ALLOWED_HOSTS 配置。")
    async with db.connection() as conn:
        rows = await conn.execute(
            f"""INSERT INTO radar_sources (user_id,name,kind,url,source_platform,enabled,interval_minutes)
                VALUES (%(user)s,%(name)s,%(kind)s,%(url)s,%(source_platform)s,%(enabled)s,%(interval_minutes)s)
                ON CONFLICT (user_id,url) DO NOTHING RETURNING {SOURCE_FIELDS}""",
            {"user": owner, **body.model_dump()},
        )
        row = await rows.fetchone()
        if not row:
            raise HTTPException(409, "此订阅地址已存在。")
        return row


@router.patch("/sources/{source_id}", response_model=SourceOut)
async def toggle_source(source_id: UUID, body: SourceToggle, owner: Owner, db: DB):
    async with db.connection() as conn:
        rows = await conn.execute(
            f"""UPDATE radar_sources SET enabled=%s, next_fetch_at=now(),
                   lease_token=NULL, lease_until=NULL WHERE user_id=%s AND id=%s RETURNING {SOURCE_FIELDS}""",
            (body.enabled, owner, source_id),
        )
        row = await rows.fetchone()
        if not row:
            raise HTTPException(404, "订阅源不存在。")
        return row


@router.delete("/sources/{source_id}", status_code=204)
async def delete_source(source_id: UUID, owner: Owner, db: DB):
    async with db.connection() as conn:
        result = await conn.execute("DELETE FROM radar_sources WHERE user_id=%s AND id=%s", (owner, source_id))
        if not result.rowcount:
            raise HTTPException(404, "订阅源不存在。")
    return Response(status_code=204)


async def _claim(db: AsyncConnectionPool, owner: UUID | None, source_id: UUID | None):
    async with db.connection() as conn:
        result = await conn.execute(
            """
            WITH due AS (
                SELECT s.id FROM radar_sources s JOIN users u ON s.user_id=u.id
                WHERE u.status='active' AND s.user_id=%(owner)s AND (s.lease_until IS NULL OR s.lease_until<now())
                  AND ((%(source)s::uuid IS NULL AND s.enabled AND s.next_fetch_at <= now())
                       OR (s.user_id=%(owner)s AND s.id=%(source)s))
                ORDER BY s.next_fetch_at,s.id LIMIT 1 FOR UPDATE OF s SKIP LOCKED
            ) UPDATE radar_sources s SET lease_token=gen_random_uuid(), lease_until=now()+interval '90 seconds'
               FROM due WHERE s.id=due.id RETURNING s.*
            """, {"source": source_id, "owner": owner}
        )
        row = await result.fetchone()
        if row is None and source_id is not None:
            found = await conn.execute(
                "SELECT 1 FROM radar_sources WHERE user_id=%s AND id=%s", (owner, source_id)
            )
            if await found.fetchone():
                raise HTTPException(409, "此来源正在刷新。")
            raise HTTPException(404, "订阅源不存在。")
        return row


async def _collect_claimed(db: AsyncConnectionPool, source: dict):
    owner, source_id, lease = source["user_id"], source["id"], source["lease_token"]
    async with db.connection() as conn:
        keywords = await _all_keywords(conn, owner)
    try:
        # Only remote I/O here. Release pool connections while waiting.
        topics = await collect(source, keywords)
    except FeedError as error:
        async with db.connection() as conn:
            await conn.execute(
                """UPDATE radar_sources SET last_error=%s, lease_token=NULL, lease_until=NULL,
                    next_fetch_at=now()+make_interval(mins=>interval_minutes)
                   WHERE user_id=%s AND id=%s AND lease_token=%s""", (str(error), owner, source_id, lease)
            )
        raise
    async with db.connection() as conn:
        claimed = await conn.execute(
            """UPDATE radar_sources SET last_error=NULL, last_fetched_at=now(),
                   lease_token=NULL, lease_until=NULL, next_fetch_at=now()+make_interval(mins=>interval_minutes)
               WHERE user_id=%s AND id=%s AND lease_token=%s AND lease_until>now()
                 AND EXISTS (SELECT 1 FROM users WHERE id=%s AND status='active')""",
            (owner,source_id,lease,owner),
        )
        if not claimed.rowcount:
            raise FeedError("订阅源已变更，本次结果未写入。")
        return await _ingest(conn, owner, topics, source_id)


@router.post("/sources/{source_id}/refresh", response_model=IntakeResult)
async def refresh_source(source_id: UUID, owner: Owner, db: DB):
    source = await _claim(db, owner, source_id)
    try:
        return await _collect_claimed(db, source)
    except FeedError as exc:
        raise HTTPException(502, str(exc)) from None


async def run_due_sources(db: AsyncConnectionPool, *, owner: UUID | None = None, limit: int = 10) -> dict[str, int]:
    """Celery/cron entry point. Process bounded batches, claim each feed once across workers."""
    owner = owner or Settings().app_user_id
    counts = {"fetched": 0, "failed": 0, "created": 0, "updated": 0}
    # Concurrent processing bounds duration when a provider is slow.
    async def one():
        source = await _claim(db, owner, None)
        if source is None:
            return
        try:
            result = await _collect_claimed(db, source)
        except FeedError:
            counts["failed"] += 1
            return
        counts["fetched"] += 1
        for key in ("created", "updated"):
            counts[key] += result[key]

    await asyncio.gather(*(one() for _ in range(min(max(0, limit), 10))))
    return counts
