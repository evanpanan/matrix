"""Run against a migrated disposable TEST_DATABASE_URL. Upstream traffic is always mocked."""
import asyncio
import json
import os
import secrets
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch
from uuid import uuid4
from zoneinfo import ZoneInfo

import httpx
from cryptography.fernet import Fernet

from app import analytics
from app.analytics_poll import _fetch
from app.config import Settings
from app.main import create_app

DSN = os.getenv("TEST_DATABASE_URL")
KEYWORDS = ["效率", "工具", "工作流"]


class AdapterTests(unittest.IsolatedAsyncioTestCase):
    async def test_adapters_map_known_fields_only(self):
        def reply(req):
            self.assertEqual(req.headers["authorization"], "Bearer fixture")
            if req.url.host == "www.googleapis.com":
                return httpx.Response(200, json={"items": [{"id": "hello_world", "statistics": {
                    "viewCount": "150", "likeCount": "0", "commentCount": None,
                }}]})
            if req.url.host == "oauth.reddit.com":
                self.assertEqual(req.headers["user-agent"], "test-read-1")
                return httpx.Response(200, json={"data": {"children": [{"data": {
                    "name": "t3_abc", "num_comments": 2, "score": 42, "saved": True,
                }}]}})
            self.assertEqual(req.url.host, "api.x.com")
            return httpx.Response(200, json={"data": {"id": "123", "public_metrics": {
                "like_count": 2, "impression_count": 340, "bookmark_count": "2",
                "reply_count": True, "retweet_count": -5,
            }}})

        async with httpx.AsyncClient(transport=httpx.MockTransport(reply)) as client:
            with patch.dict(os.environ, {"REDDIT_USER_AGENT": "test-read-1"}):
                self.assertEqual(await _fetch(client, "reddit", "abc", "fixture"), {"comments": 2})
            self.assertEqual(await _fetch(client, "youtube", "hello_world", "fixture"),
                             {"views": 150, "likes": 0})
            self.assertEqual(await _fetch(client, "x", "123", "fixture"),
                             {"likes": 2, "impressions": 340, "saves": 2})
            for bad in ["124", "../creds", "https://example.invalid"]:
                with self.assertRaises(ValueError):
                    await _fetch(client, "x", bad, "fixture")


@unittest.skipUnless(DSN, "Set TEST_DATABASE_URL to a migrated, disposable test database.")
class AnalyticsTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.uid, self.other = uuid4(), uuid4()
        token = secrets.token_urlsafe(32)
        self.cfg = Settings(
            database_url=DSN, app_user_id=self.uid, app_api_token=token,
            llm_encryption_key=Fernet.generate_key().decode(), llm_allowed_hosts="api.example.org",
            _env_file=None,
        )
        self.requests = []
        self.content = json.dumps({
            "highlights": ["标题清楚"], "diagnoses": ["样本有限"],
            "suggestions": ["测试第二个标题"], "keywords": ["工具", "实验", "产品"],
        })

        def provider(req):
            self.requests.append(req)
            return httpx.Response(200, json={"choices": [{"message": {"content": self.content}}]})

        self.transport = httpx.MockTransport(provider)
        app = create_app(self.cfg, transport=self.transport)
        await self.enterAsyncContext(app.router.lifespan_context(app))
        self.pool = app.state.pool
        self.api = await self.enterAsyncContext(httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://testserver/api/v1/",
            headers={"Authorization": f"Bearer {token}"},
        ))
        self.account, self.foreign = uuid4(), uuid4()
        async with self.pool.connection() as c:
            for owner, account in [(self.uid, self.account), (self.other, self.foreign)]:
                await c.execute(
                    "INSERT INTO users (id,email,display_name) VALUES (%s,%s,'fixture')",
                    (owner, f"{owner}@example.invalid"),
                )
                await c.execute(
                    """INSERT INTO social_accounts (id,user_id,platform,display_name,handle,keywords)
                       VALUES (%s,%s,'x','sample','test',%s)""", (account, owner, KEYWORDS),
                )
        self.addAsyncCleanup(self.cleanup)

    async def cleanup(self):
        async with self.pool.connection() as c:
            for table in ["ai_reviews", "publish_tasks", "draft_approvals",
                          "content_drafts", "social_accounts"]:
                await c.execute(f"DELETE FROM {table} WHERE user_id IN (%s,%s)", (self.uid, self.other))
            await c.execute("DELETE FROM users WHERE id IN (%s,%s)", (self.uid, self.other))

    async def create_post(self, hours=76, *, foreign=False, post_id="123", published_at=None):
        owner, account = (self.other, self.foreign) if foreign else (self.uid, self.account)
        task, draft, approval = uuid4(), uuid4(), uuid4()
        date = published_at or datetime.now(timezone.utc) - timedelta(hours=hours)
        async with self.pool.connection() as c:
            await c.execute(
                """INSERT INTO content_drafts(id,user_id,social_account_id,title,media_type,current_revision)
                   VALUES (%s,%s,%s,'editable title','text',1)""", (draft, owner, account),
            )
            await c.execute(
                """INSERT INTO content_revisions(user_id,draft_id,revision,title,body,origin)
                   VALUES (%s,%s,1,'published revision','sensitive body','human')""", (owner, draft),
            )
            await c.execute(
                """INSERT INTO draft_approvals(id,user_id,draft_id,revision,approved_by)
                   VALUES (%s,%s,%s,1,%s)""", (approval, owner, draft, owner),
            )
            await c.execute(
                """INSERT INTO publish_tasks(id,user_id,draft_id,revision,approval_id,social_account_id,
                       method,status,idempotency_key,external_post_id,published_at)
                   VALUES (%s,%s,%s,1,%s,%s,'official_api','succeeded',%s,%s,%s)""",
                (task, owner, draft, approval, account, str(task), post_id, date),
            )
        return str(task)

    async def metric(self, post, hours=24, **kwargs):
        return await self.api.post("analytics/metrics", json={
            "publish_task_id": post, "window_hours": hours, **kwargs,
        })

    async def settings(self):
        res = await self.api.put("llm-configs/review", json={
            "base_url": "https://api.example.org/v1", "api_key": "fixture-secret", "model": "test-review",
        })
        self.assertEqual(res.status_code, 200, res.text)

    async def test_scope_null_and_growth(self):
        other_post = await self.create_post(foreign=True)
        self.assertEqual((await self.metric(other_post, likes=5)).status_code, 404)
        self.assertEqual((await self.api.get(f"analytics?account_id={self.foreign}")).status_code, 404)
        self.assertEqual((await self.api.get("analytics")).json()["published_total"], 0)
        post = await self.create_post()
        early = await self.create_post(6, post_id="124")
        self.assertEqual((await self.metric(early, likes=4)).status_code, 409)
        for invalid in [{"views": -1}, {"likes": True}, {"completion_rate": 1.1},
                        {"views": None}, {"user_id": str(self.other), "views": 2}, {}]:
            self.assertEqual((await self.metric(post, **invalid)).status_code, 422)
        created = await self.metric(post, views=200, likes=20, comments=0, saves=4)
        self.assertEqual(created.status_code, 200, created.text)
        self.assertEqual(created.json()["capture_status"], "partial")
        patched = await self.metric(post, comments=4, saves=None)
        self.assertEqual(patched.json()["views"], 200)
        self.assertIsNone(patched.json()["saves"])
        data = (await self.api.get("analytics")).json()
        self.assertEqual(data["posts"][0]["title"], "published revision")
        self.assertEqual(data["posts"][0]["engagement_rate"], .12)
        self.assertEqual(data["posts"][0]["due_windows"], [72])
        self.assertEqual(data["posts"][1]["due_windows"], [])
        await self.metric(post, 72, views=350, likes=28, comments=0, completion_rate=.25)
        data = (await self.api.get("analytics")).json()
        self.assertEqual(data["published_total"], 2)
        self.assertEqual(data["measured_total"], 1)
        self.assertEqual(data["accounts"][0]["totals"]["views"], 350)
        self.assertEqual(data["totals"]["likes"], 28)
        self.assertEqual(data["totals"]["comments"], 0)
        self.assertIsNone(data["totals"]["saves"])
        self.assertEqual(data["trend"][0]["totals"]["completion_rate"], .25)
        self.assertEqual(data["posts"][0]["engagement_rate"], .08)
        self.assertEqual(data["posts"][0]["due_windows"], [])
        self.assertEqual(len(data["posts"][0]["metrics"]), 2)

    async def test_batch_import_is_atomic_and_preserves_omitted_values(self):
        task = await self.create_post()
        first = {"publish_task_id": task, "window_hours": 24, "views": 55}
        invalid = {"publish_task_id": task, "window_hours": 72, "likes": None}
        path = "analytics/metrics/import"
        for error in [first, invalid]:
            result = await self.api.post(path, json={"items": [first, error]})
            self.assertEqual(result.status_code, 422)
            self.assertEqual((await self.api.get("analytics")).json()["measured_total"], 0)
        second = {**invalid, "views": 90, "likes": 4}
        result = await self.api.post(path, json={"items": [first, second]})
        self.assertEqual(result.json(), {"imported": 2})
        result = await self.api.post(path, json={"items": [{**invalid, "comments": 0}]})
        self.assertEqual(result.json(), {"imported": 1})
        data = (await self.api.get("analytics")).json()
        self.assertEqual(data["totals"]["views"], 90)
        self.assertIsNone(data["totals"]["likes"])
        self.assertEqual(data["totals"]["comments"], 0)

    async def test_review_validation_and_atomic_apply(self):
        post = await self.create_post()
        account = str(self.account)
        body = {"account_id": account, "use_ai": True}
        create = lambda payload: self.api.post("analytics/reviews", json=payload)
        self.assertEqual((await create({})).status_code, 409)
        await self.metric(post, views=10, likes=2, comments=1)
        self.assertEqual((await create(body)).status_code, 409)
        vanilla = (await create({})).json()
        self.assertEqual(vanilla["insights"]["mode"], "descriptive")
        self.assertIn("30.00%", str(vanilla["insights"]))
        self.assertEqual(len(self.requests), 0)
        await self.settings()
        review = await create({**body, "publish_task_ids": [post]})
        self.assertEqual(review.status_code, 200, review.text)
        self.assertNotIn("sensitive body", self.requests[-1].content.decode())
        self.assertNotIn("fixture-secret", review.text)
        self.assertEqual(review.json()["insights"]["mode"], "ai")
        self.assertEqual(self.requests[-1].headers["authorization"], "Bearer fixture-secret")
        self.content = '{"highlights":["private-provider-info"],"extra":true}'
        bad = await create(body)
        self.assertEqual(bad.status_code, 502)
        self.assertNotIn("private-provider-info", bad.text)
        self.assertEqual(len((await self.api.get("analytics/reviews")).json()), 2)
        endpoint = "analytics/reviews/" + review.json()["id"] + "/apply"
        proposal = {"keywords": ["产品", "体验", "设计"], "confirm": True}
        for invalid in [{"confirm": False}, {"confirm": 1}, {"keywords": ["A", "a", "B"]}]:
            self.assertEqual((await self.api.post(endpoint, json={**proposal, **invalid})).status_code, 422)
        self.assertEqual((await self.api.post(
            f"analytics/reviews/{vanilla['id']}/apply", json=proposal,
        )).status_code, 409)
        self.assertEqual((await self.api.get("accounts/" + account)).json()["keywords"], KEYWORDS)
        results = await asyncio.gather(*(self.api.post(endpoint, json=proposal) for _ in range(2)))
        self.assertEqual(sorted(x.status_code for x in results), [200, 409])
        self.assertEqual((await self.api.get("accounts/" + account)).json()["keywords"], proposal["keywords"])

    async def test_stale_and_foreign_reports(self):
        post = await self.create_post()
        await self.metric(post, likes=0)
        body = {"account_id": str(self.account)}
        res = await self.api.post("analytics/reviews", json=body)
        self.assertEqual(res.status_code, 200, res.text)
        async with self.pool.connection() as c:
            await c.execute("UPDATE social_accounts SET keywords=%s WHERE id=%s",
                            (["最新", "选题", "指数"], self.account))
            foreign_id = (await (await c.execute(
                """INSERT INTO ai_reviews(user_id,social_account_id,range_start,range_end,model,
                       prompt_version,status) VALUES (%s,%s,now()-interval '1 day',now(),'a','b','succeeded')
                       RETURNING id""", (self.other, self.foreign),
            )).fetchone())["id"]
        for review, status in [(res.json()["id"], 409), (foreign_id, 404)]:
            applied = await self.api.post(f"analytics/reviews/{review}/apply", json={
                "keywords": KEYWORDS, "confirm": True,
            })
            self.assertEqual(applied.status_code, status)
        reviews = (await self.api.get("analytics/reviews")).json()
        self.assertEqual(len(reviews), 1)
        self.assertIsNone(reviews[0]["applied_at"])

    async def test_weekly_once_even_concurrently(self):
        now = (datetime.now(timezone.utc) - timedelta(hours=72)).astimezone(ZoneInfo("Asia/Shanghai"))
        post = await self.create_post(published_at=now - timedelta(days=now.weekday() + 2))
        await self.metric(post, views=500)
        await self.settings()
        env = {"ANALYTICS_WEEKLY_ENABLED": "true", "ANALYTICS_WEEKLY_AI": "true"}
        with patch.dict(os.environ, env):
            totals = await asyncio.gather(*(
                analytics.run_weekly_reviews(self.pool, self.cfg, transport=self.transport) for _ in range(2)
            ))
        self.assertEqual(sum(totals), 1)
        self.assertEqual(len(self.requests), 1)
        self.assertEqual((await self.api.get("analytics/reviews")).json()[0]["model"], "test-review")

    async def test_authorized_poll_only_elapsed_windows_once(self):
        await self.create_post(24.5)
        await self.create_post(72.5, post_id="124")
        await self.create_post(80, post_id="125")
        await self.create_post(0, post_id="126")
        await self.create_post(24.5, post_id="127", foreign=True)
        cipher = Fernet(self.cfg.llm_encryption_key.get_secret_value()).encrypt(json.dumps([
            [str(self.uid), str(self.account), "x", "bound", "ref", None], "fixture",
        ]).encode()).decode()
        async with self.pool.connection() as c:
            await c.execute(
                "UPDATE social_accounts SET auth_status='connected',platform_account_id='bound' WHERE id=%s",
                (self.account,),
            )
            await c.execute(
                """INSERT INTO social_authorizations(user_id,social_account_id,method,
                       secret_ref,access_token_ciphertext) VALUES (%s,%s,'oauth','ref',%s)""",
                (self.uid, self.account, cipher),
            )
        observed = []

        def responder(req):
            self.assertEqual(req.url.host, "api.x.com")
            self.assertEqual(req.headers["authorization"], "Bearer fixture")
            remote = req.url.path.split("/")[-1]
            observed.append(remote)
            return httpx.Response(200, json={"data": {
                "id": remote, "public_metrics": {"like_count": 0, "impression_count": 50},
            }})

        transport = httpx.MockTransport(responder)
        with patch.dict(os.environ, {"ANALYTICS_API_ENABLED": "false"}):
            self.assertEqual(await analytics.run_due_metrics(self.pool, self.cfg, transport=transport), 0)
        with patch.dict(os.environ, {"ANALYTICS_API_ENABLED": "true"}):
            totals = await asyncio.gather(*(
                analytics.run_due_metrics(self.pool, self.cfg, transport=transport) for _ in range(2)
            ))
            self.assertEqual(sum(totals), 2)
            self.assertEqual(await analytics.run_due_metrics(self.pool, self.cfg, transport=transport), 0)
        self.assertEqual(sorted(observed), ["123", "124"])
        data = (await self.api.get("analytics")).json()
        self.assertEqual(data["totals"]["impressions"], 100)
        self.assertEqual(data["measured_total"], 2)
        self.assertIsNone(data["totals"]["comments"])
        checkpoints = [m for p in data["posts"] for m in p["metrics"]]
        self.assertEqual(sorted(m["window_hours"] for m in checkpoints), [24, 72])
        self.assertTrue(all(m["source"] == "official_api" for m in checkpoints))
