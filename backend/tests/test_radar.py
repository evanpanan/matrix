"""No network access is required. Integration tests use an explicitly migrated test DB."""
from __future__ import annotations

import asyncio
import json
import os
import secrets
import unittest
from datetime import datetime, timezone
from decimal import Decimal
from unittest.mock import AsyncMock, patch
from uuid import uuid4

import httpx
from cryptography.fernet import Fernet
from pydantic import ValidationError

from app.config import Settings
from app.main import create_app
from app.radar import engagement, router, run_due_sources
from app.radar_feeds import (
    FeedError, RadarSettings, SourceWrite, TopicWrite, YOUTUBE_SEARCH,
    _resolve, collect, fetch_bytes, parse_json, parse_rss, query_batch,
)


RSS = b"""<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/">
<channel><item><title>AI field notes</title><link>https://news.example.org/one?utm_source=rss</link>
<pubDate>Wed, 01 Jul 2026 12:00:00 GMT</pubDate>
<media:thumbnail url="https://img.example.org/cover.jpg"/></item></channel></rss>"""
ATOM = b"""<feed xmlns="http://www.w3.org/2005/Atom"><entry>
<title>Ideas</title><link href="/feature"/><author><name>Editor</name></author>
<updated>2026-07-01T12:00:00Z</updated></entry></feed>"""
BASE_URL = "https://news.example.org/rss"
TOPIC = {"title": "AI 集成方法", "source_url": "https://news.example.org/ai"}
SOURCE = {"kind": "rss", "name": "每日资讯", "url": BASE_URL, "source_platform": "web"}
ACCOUNT = {
    "platform": "x", "display_name": "测试运营", "handle": "one", "keywords": ["AI", "生活", "财经"],
    "audience": "读者", "persona_prompt": "具体案例", "benchmark_accounts": [],
}
DSN = os.getenv("TEST_DATABASE_URL")


class RadarFeedTests(unittest.IsolatedAsyncioTestCase):
    def test_ranking_does_not_guess_counts(self):
        self.assertEqual(engagement(TopicWrite(**TOPIC)), (None,None))
        self.assertEqual(engagement(TopicWrite(**TOPIC, views=700)), (None,None))
        self.assertEqual(engagement(TopicWrite(**TOPIC, views=0, likes=500)), (None,None))
        score, version = engagement(TopicWrite(**TOPIC, views=300, likes=1, comments=1))
        self.assertEqual(score,Decimal("0.667"))
        self.assertEqual(version,"known_engagement_pct_v1:likes+comments")
        self.assertEqual(engagement(TopicWrite(**TOPIC, views=300, likes=0))[0],Decimal("0.000"))
        self.assertEqual(engagement(TopicWrite(**TOPIC, views=300, likes=1000))[0],100)

    def test_rss_atom_json_are_normalized(self):
        item = parse_rss(RSS, BASE_URL, "web")[0]
        self.assertEqual(item.source_url, "https://news.example.org/one")
        self.assertEqual(item.cover_url,"https://img.example.org/cover.jpg")
        self.assertEqual(item.published_at.tzinfo,timezone.utc)
        self.assertIsNone(item.views)
        entry = parse_rss(ATOM, BASE_URL, "web")[0]
        self.assertEqual(entry.source_author,"Editor")
        self.assertEqual(entry.source_url,"https://news.example.org/feature")
        self.assertEqual(parse_json(json.dumps([TOPIC]).encode(), "web")[0].title,TOPIC["title"])
        self.assertEqual(parse_json(b'{"items":[{"title":"abc","url":"https://example.org/a"}]}', "web")[0].title,"abc")
        with self.assertRaises(FeedError):
            parse_json(b'[{"title":"abc"}]', "web")

    def test_unsafe_or_unexpected_feeds(self):
        with self.assertRaises(FeedError):
            parse_rss(b'<!DOCTYPE rss [<!ENTITY dummy "bad">]><rss/>', BASE_URL, "web")
        with self.assertRaises(FeedError):
            parse_rss(b"<html/>", BASE_URL, "web")
        for url in ("http://example.org/a", "https://name:p@public.test/", "https://example.org/rss?token=private"):
            with self.assertRaises(ValidationError):
                SourceWrite(**{**SOURCE,"url":url})

    async def test_only_allowlisted_hosts_and_public_addresses(self):
        settings = RadarSettings(radar_allowed_hosts="news.example.org",_env_file=None)
        with self.assertRaises(FeedError):
            await fetch_bytes("https://other.example.org", settings)
        with patch.object(asyncio.get_running_loop(), "getaddrinfo", AsyncMock(return_value=[
            (0,0,0,"",("127.0.0.1",443))
        ])):
            with self.assertRaises(FeedError):
                await _resolve("news.example.org")

    async def test_keyword_injection_is_only_in_query(self):
        with patch("app.radar_feeds.fetch_bytes",AsyncMock(return_value=RSS)) as fetch:
            items = await collect({**SOURCE,"url":BASE_URL+"?q={keywords}"}, ["AI & 通讯","运营"])
            self.assertEqual(len(items),1)
            url = fetch.await_args.args[0]
            self.assertIn("q=AI+%26+",url)
            self.assertNotIn("&",url)

    def test_rotating_keyword_batches_cover_every_persona(self):
        words = ["标签" + str(i) for i in range(23)]
        seen = []
        for n in range(3):
            source = {"next_fetch_at":datetime.fromtimestamp(3600*n,timezone.utc),"interval_minutes":60}
            seen.extend(query_batch(source, words))
        self.assertEqual(seen, words)

    async def test_official_youtube_two_stage_response(self):
        responses = [
            {"items":[{"id":{"videoId":"v-test"}}]},
            {"items":[{"id":"v-test","snippet":{"title":"AI notes","channelTitle":"news"},
                       "statistics":{"viewCount":"100","likeCount":"5"}}]},
        ]
        with patch("app.radar_feeds.fetch_bytes",AsyncMock(side_effect=[json.dumps(x).encode() for x in responses])) as fetch:
            items = await collect({"kind":"youtube","url":YOUTUBE_SEARCH}, ["AI"])
            self.assertEqual([item.views for item in items],[100])
            self.assertEqual(items[0].likes,5)
            self.assertIsNone(items[0].comments)
            self.assertEqual(fetch.await_count,2)
            self.assertTrue(all(c.kwargs["youtube"] for c in fetch.await_args_list))
            self.assertNotIn("key=",fetch.await_args_list[0].args[0])


@unittest.skipUnless(DSN, "Set TEST_DATABASE_URL for an isolated migrated database.")
class RadarIntegration(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.uid, self.other = uuid4(), uuid4()
        token = secrets.token_urlsafe(32)
        cfg = Settings(database_url=DSN,app_user_id=self.uid,app_api_token=token,
                       llm_encryption_key=Fernet.generate_key().decode(),_env_file=None)
        app = create_app(cfg)
        if "/api/v1/topics" not in app.openapi()["paths"]:
            app.include_router(router,prefix="/api/v1")
        await self.enterAsyncContext(app.router.lifespan_context(app))
        self.pool = app.state.pool
        self.api = await self.enterAsyncContext(httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://testserver/api/v1/",
            headers={"Authorization":f"Bearer {token}"},
        ))
        async with self.pool.connection() as conn:
            for who in (self.uid,self.other):
                await conn.execute("INSERT INTO users(id,email,display_name) VALUES (%s,%s,'fixture')",
                                   (who,f"{who}@example.invalid"))
        self.addAsyncCleanup(self.cleanup)
        self.env = patch.dict(os.environ, {"RADAR_ALLOWED_HOSTS":"news.example.org"})
        self.env.start()
        self.addCleanup(self.env.stop)

    async def cleanup(self):
        async with self.pool.connection() as conn:
            await conn.execute("DELETE FROM users WHERE id IN (%s,%s)",(self.uid,self.other))

    async def test_matching_refresh_and_snapshot(self):
        acc = (await self.api.post("accounts",json=ACCOUNT)).json()
        raw = await self.api.post("topics",json={**TOPIC,"views":100,"likes":12})
        self.assertEqual(raw.status_code,200,raw.text)
        original = raw.json()
        self.assertEqual(original["viral_score"],12)
        self.assertEqual(original["matched_keywords"],["AI"])
        rows = await self.api.post("topics/import",json={"items":[
            {**TOPIC,"source_url":TOPIC["source_url"]+"?utm_campaign=feed"},TOPIC,
            {"title":"新闻","source_url":"https://news.example.org/no-match"}
        ]})
        self.assertEqual(rows.status_code,200,rows.text)
        self.assertEqual(rows.json()["created"],1)
        self.assertEqual(rows.json()["updated"],1)
        self.assertEqual(rows.json()["topics"][0]["id"],original["id"])
        matched = await self.api.get("topics",params={"q":"AI","account_id":acc["id"],"min_score":10})
        self.assertEqual(len(matched.json()),1)
        await self.api.patch("accounts/"+acc["id"],json={"keywords":["音乐","体育","阅读"]})
        updated = await self.api.get("topics",params={"account_id":acc["id"]})
        self.assertEqual(updated.json(),[])
        self.assertEqual(len((await self.api.get("topics",params={"min_score":0})).json()),1)

    async def test_benchmark_match_is_exact_platform_scoped_and_dynamic(self):
        acc = (await self.api.post("accounts", json={**ACCOUNT, "benchmark_accounts": ["@FocusLab"]})).json()
        for idx, (platform, author) in enumerate([("x", "focuslab"), ("reddit", "@FocusLab"), ("x", "FocusLab News")]):
            r = await self.api.post("topics", json={
                "title": f"来源 {idx}", "source_url": f"https://news.example.org/benchmark/{idx}",
                "source_platform": platform, "source_author": author,
            })
            self.assertEqual(r.status_code, 200, r.text)
        params = {"account_id": acc["id"]}
        scoped = (await self.api.get("topics", params=params)).json()
        self.assertEqual([row["title"] for row in scoped], ["来源 0"])
        self.assertEqual(scoped[0]["matched_benchmarks"], ["@FocusLab"])
        self.assertEqual(scoped[0]["matched_keywords"], [])
        p = await self.api.patch(f"accounts/{acc['id']}", json={"benchmark_accounts": []})
        self.assertEqual(p.status_code, 200, p.text)
        self.assertEqual((await self.api.get("topics", params=params)).json(), [])

    async def test_atomic_owner_scoped_selection_and_concurrent_dedup(self):
        aid = (await self.api.post("accounts",json=ACCOUNT)).json()["id"]
        bid = (await self.api.post("accounts",json={**ACCOUNT,"handle":"two"})).json()["id"]
        tid = (await self.api.post("topics",json=TOPIC)).json()["id"]
        async with self.pool.connection() as conn:
            result = await conn.execute(
                """INSERT INTO social_accounts(user_id,platform,display_name,handle,keywords)
                   VALUES (%s,'x','other','other',ARRAY['1','2','3']) RETURNING id""",(self.other,)
            )
            other_id = str((await result.fetchone())["id"])
        bad = await self.api.post(f"topics/{tid}/queue",json={"account_ids":[aid,other_id]})
        self.assertEqual(bad.status_code,404)
        self.assertEqual((await self.api.get("overview")).json()["drafts_total"],0)
        body = {"topic_ids":[tid,tid],"account_ids":[aid,bid,bid],"media_type":"text"}
        results = await asyncio.gather(*(self.api.post("topics/queue",json=body) for _ in range(3)))
        self.assertTrue(all(r.status_code==200 for r in results), [r.text for r in results])
        self.assertEqual(sum(r.json()["created"] for r in results),2)
        self.assertEqual(sum(r.json()["existing"] for r in results),4)
        self.assertEqual((await self.api.get("overview")).json()["drafts_total"],2)
        self.assertEqual(set((await self.api.get("topics")).json()[0]["queued_account_ids"]),{aid,bid})
        async with self.pool.connection() as conn:
            cur = await conn.execute(
                "SELECT status, persona_snapshot FROM content_drafts WHERE user_id=%s",(self.uid,)
            )
            rows = await cur.fetchall()
            self.assertEqual(rows[0]["status"],"pending")
            self.assertEqual(rows[0]["persona_snapshot"]["persona_prompt"],ACCOUNT["persona_prompt"])
        await self.api.delete(f"accounts/{bid}")
        self.assertEqual((await self.api.post("topics/queue",json=body)).status_code,404)

    async def test_feed_scheduling_and_last_error(self):
        created = await self.api.post("topics/sources",json=SOURCE)
        self.assertEqual(created.status_code,201,created.text)
        sid = created.json()["id"]
        path = "topics/sources/"+sid
        self.assertEqual((await self.api.post("topics/sources",json=SOURCE)).status_code,409)
        with patch("app.radar_feeds.fetch_bytes",AsyncMock(return_value=RSS)) as fetch:
            other = await run_due_sources(self.pool, owner=self.other, limit=2)
            self.assertEqual(other["fetched"],0)
            result = await run_due_sources(self.pool, owner=self.uid, limit=3)
            self.assertEqual(result["created"],1)
            self.assertEqual(result["fetched"],1)
            self.assertEqual((await run_due_sources(self.pool, owner=self.uid))["fetched"],0)
            self.assertEqual(fetch.await_count,1)
            manual = await self.api.post(path+"/refresh")
            self.assertEqual(manual.json()["updated"],1)
        with patch("app.radar_feeds.fetch_bytes",AsyncMock(side_effect=FeedError("服务暂不可用"))):
            self.assertEqual((await self.api.post(path+"/refresh")).status_code,502)
        self.assertEqual((await self.api.get("topics/sources")).json()[0]["last_error"],"服务暂不可用")
        self.assertFalse((await self.api.patch(path,json={"enabled":False})).json()["enabled"])
        self.assertEqual((await self.api.delete(path)).status_code,204)
        self.assertEqual((await self.api.get("topics/sources")).json(),[])
        self.assertEqual(len((await self.api.get("topics")).json()),1)
