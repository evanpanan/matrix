"""Optional tests: use an isolated, migrated PostgreSQL database via TEST_DATABASE_URL."""
import os
import secrets
import unittest
from uuid import uuid4

import httpx
from cryptography.fernet import Fernet

from app.config import Settings
from app.main import create_app

DSN = os.getenv("TEST_DATABASE_URL")
PROFILE = {
    "display_name": "矩阵测试", "platform": "x", "handle": "@demo", "keywords": ["AI", "教育", "增长"],
    "audience": "产品经理", "persona_prompt": "用真实案例讲清楚", "benchmark_accounts": ["@sample"],
}
LLM = {"base_url": "https://api.example.org/v1/", "model": "fixture"}
API_KEY = "fixture-only-" + secrets.token_hex(10)


@unittest.skipUnless(DSN, "Set TEST_DATABASE_URL to a migrated, disposable test database.")
class APIIntegrationTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.uid = uuid4()
        self.other = uuid4()
        token = secrets.token_urlsafe(32)
        self.upstream = []

        def provider(req):
            self.upstream.append(req)
            return httpx.Response(200, json={"choices": [{"message": {"content": "OK"}}]})

        cfg = Settings(
            database_url=DSN, app_user_id=self.uid, app_api_token=token,
            llm_encryption_key=Fernet.generate_key().decode(), llm_allowed_hosts="api.example.org",
            _env_file=None,
        )
        app = create_app(cfg, transport=httpx.MockTransport(provider))
        await self.enterAsyncContext(app.router.lifespan_context(app))
        self.pool = app.state.pool
        self.api = await self.enterAsyncContext(httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://testserver/api/v1/",
            headers={"Authorization": f"Bearer {token}"},
        ))
        async with self.pool.connection() as conn:
            for uid in (self.uid, self.other):
                await conn.execute(
                    "INSERT INTO users (id,email,display_name) VALUES (%s,%s,'fixture')",
                    (uid, f"{uid}@example.invalid"),
                )
        self.addAsyncCleanup(self.remove_fixtures)

    async def remove_fixtures(self):
        async with self.pool.connection() as conn:
            for table in ("publish_tasks", "draft_approvals", "content_drafts", "viral_topics", "social_accounts"):
                await conn.execute(f"DELETE FROM {table} WHERE user_id IN (%s,%s)", (self.uid, self.other))
            await conn.execute("DELETE FROM users WHERE id IN (%s,%s)", (self.uid, self.other))

    async def test_auth_boundary(self):
        self.assertEqual((await self.api.get("overview", headers={"Authorization": "Bearer wrong"})).status_code, 401)
        async with self.pool.connection() as conn:
            await conn.execute("UPDATE users SET status='disabled' WHERE id=%s", (self.uid,))
        self.assertEqual((await self.api.get("overview")).status_code, 403)

    async def test_accounts_lifecycle_and_real_overview(self):
        for platform in ("wechat_mp", "wechat_channels", "douyin", "xiaohongshu", "x", "youtube", "reddit"):
            res = await self.api.post("accounts", json={**PROFILE, "platform": platform})
            self.assertEqual(res.status_code, 201, res.text)
            self.assertEqual(res.json()["auth_status"], "unconnected")
            self.assertNotIn("user_id", res.json())
            self.assertEqual(res.headers.get("Cache-Control"), "no-store")
        row = res.json()
        path = "accounts/" + row["id"]
        self.assertEqual((await self.api.get(path)).json(), row)
        self.assertEqual((await self.api.patch(path, json={"display_name": "新名"})).json()["display_name"], "新名")
        self.assertEqual((await self.api.patch(path, json={"platform": "douyin"})).status_code, 409)
        self.assertEqual((await self.api.patch(path, json={"auth_status": "connected"})).status_code, 422)
        self.assertEqual((await self.api.patch(path, json={"keywords": ["only"]})).status_code, 422)
        self.assertEqual((await self.api.post("accounts", json={**PROFILE, "handle": "@DEMO"})).status_code, 409)
        overview = (await self.api.get("overview")).json()
        self.assertEqual(overview["accounts_total"], 7)
        self.assertEqual(len(overview["platform_counts"]), 7)
        self.assertEqual((await self.api.delete(path)).status_code, 204)
        self.assertEqual((await self.api.get(path)).status_code, 404)
        self.assertEqual(len((await self.api.get("accounts")).json()), 6)
        self.assertEqual((await self.api.post("accounts", json={**PROFILE, "platform": "reddit"})).status_code, 201)

    async def test_decisions_only_show_actionable_versioned_work(self):
        async def check(**totals):
            response = await self.api.get("overview")
            self.assertEqual(response.status_code, 200, response.text)
            decisions = response.json()["decisions"]
            for kind in ("review", "reconcile", "handoff"):
                self.assertEqual(decisions[kind], totals.get(kind, 0))
            return decisions["items"]

        self.assertEqual(await check(), [])
        account = (await self.api.post("accounts", json=PROFILE)).json()["id"]
        topic_result = await self.api.post("topics", json={
            "title": "审核测试", "source_url": "https://example.org/inbox", "source_platform": "web",
        })
        self.assertIn(topic_result.status_code, (200, 201), topic_result.text)
        topic_body = topic_result.json()
        topic = topic_body["topics"][0] if "topics" in topic_body else topic_body
        queued = await self.api.post(f"topics/{topic['id']}/queue", json={"account_ids": [account], "media_type": "text"})
        self.assertIn(queued.status_code, (200, 201), queued.text)
        draft = queued.json()["drafts"][0]["id"]
        self.assertEqual(await check(), [])

        generated = await self.api.post(f"drafts/{draft}/generate", json={"expected_revision": 0, "mode": "template"})
        self.assertEqual(generated.status_code, 200, generated.text)
        revision = generated.json()["current_revision"]
        self.assertEqual([(i["id"],i["kind"]) for i in await check(review=1)], [(draft, "review")])

        approval = await self.api.post(f"drafts/{draft}/approve", json={"expected_revision": revision})
        self.assertEqual(approval.status_code, 200, approval.text)
        self.assertEqual(await check(), [])
        task_res = await self.api.post("schedule", json={
            "draft_id": draft, "revision": revision, "method": "manual_handoff", "idempotency_key": "dispatch-inbox",
        })
        self.assertEqual(task_res.status_code, 201, task_res.text)
        task = task_res.json()["id"]
        self.assertEqual([(i["id"],i["kind"]) for i in await check(handoff=1)], [(task, "handoff")])
        async with self.pool.connection() as conn:
            await conn.execute("UPDATE publish_tasks SET scheduled_at=now()+interval '1 day' WHERE id=%s", (task,))
        self.assertEqual(await check(), [])
        async with self.pool.connection() as conn:
            await conn.execute("UPDATE publish_tasks SET status='needs_reconciliation' WHERE id=%s", (task,))
        self.assertEqual([(i["id"],i["kind"]) for i in await check(reconcile=1)], [(task, "reconcile")])

    async def test_scope_ignores_headers_and_body(self):
        res = await self.api.post("accounts", json={**PROFILE, "user_id": str(self.other)})
        self.assertEqual(res.status_code, 422)
        row = (await self.api.post("accounts", json=PROFILE)).json()
        async with self.pool.connection() as conn:
            await conn.execute(
                "UPDATE social_accounts SET user_id=%s WHERE id=%s AND user_id=%s", (self.other, row["id"], self.uid)
            )
        self.api.headers["X-User-Id"] = str(self.other)
        path = "accounts/" + row["id"]
        self.assertEqual((await self.api.get("overview")).json()["accounts_total"], 0)
        self.assertEqual((await self.api.get("accounts")).json(), [])
        self.assertEqual((await self.api.patch(path, json={"display_name": "非法变更"})).status_code, 404)
        self.assertEqual((await self.api.delete(path)).status_code, 404)

    async def test_llm_key_save_probe_and_removal(self):
        path = "llm-configs/copy"
        self.assertEqual((await self.api.put(path, json=LLM)).status_code, 422)
        bad = await self.api.put(path, json={**LLM, "api_key": API_KEY + " invalid"})
        self.assertEqual(bad.status_code, 422)
        self.assertNotIn(API_KEY, bad.text)
        result = await self.api.post(path + "/test", json={**LLM, "api_key": API_KEY})
        self.assertTrue(result.json()["ok"])
        self.assertEqual((await self.api.get("llm-configs")).json(), [])
        saved = await self.api.put(path, json={**LLM, "api_key": API_KEY})
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertTrue(saved.json()["has_api_key"])
        self.assertNotIn(API_KEY, saved.text)
        async with self.pool.connection() as conn:
            db = await conn.execute("SELECT api_key_ciphertext FROM llm_configs WHERE user_id=%s", (self.uid,))
            self.assertNotIn(API_KEY, (await db.fetchone())["api_key_ciphertext"])
        updated = await self.api.put(path, json={**LLM, "model": "another"})
        self.assertEqual(updated.json()["model"], "another")
        self.assertNotIn(API_KEY, (await self.api.get("llm-configs")).text)
        self.assertEqual((await self.api.get("overview")).json()["llm_configs_total"], 1)
        result = await self.api.post(path + "/test", json=LLM)
        self.assertTrue(result.json()["ok"])
        self.assertEqual(self.upstream[-1].headers["Authorization"], "Bearer " + API_KEY)
        changed = {**LLM, "base_url": "https://api.example.org/other"}
        self.assertEqual((await self.api.put(path, json=changed)).status_code, 422)
        self.assertEqual((await self.api.post(path + "/test", json=changed)).status_code, 422)
        self.assertEqual(len(self.upstream), 2)
        self.assertEqual((await self.api.delete(path)).status_code, 204)
        self.assertEqual((await self.api.get("llm-configs")).json(), [])
