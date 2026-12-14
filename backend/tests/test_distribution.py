"""All external calls in this suite use in-process MockTransport, never real accounts."""
import asyncio
import hashlib
import os
import secrets
import tempfile
import unittest
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs
from uuid import uuid4

import httpx
from cryptography.fernet import Fernet
from fastapi import HTTPException

from app.config import Settings
from app.main import create_app
from app.publisher_adapters import permalink, publish
from app.publisher_auth import bind_access_token, get_access_token

DSN = os.getenv("TEST_DATABASE_URL")


class AdapterTests(unittest.IsolatedAsyncioTestCase):
    def test_permalink_is_tenant_supplied_but_platform_bound(self):
        for platform, link, identity in [
            ("x", "https://x.com/example/status/123?s=20", "123"),
            ("youtube", "https://youtu.be/A1234567890", "A1234567890"),
            ("youtube", "https://www.youtube.com/watch?v=A1234567890", "A1234567890"),
            ("reddit", "https://www.reddit.com/r/test/comments/abc/post/", "abc"),
            ("wechat_mp", "https://mp.weixin.qq.com/s/abc", "abc"),
            ("wechat_channels", "https://channels.weixin.qq.com/web/pages/feed?id=abc", "abc"),
            ("douyin", "https://www.douyin.com/video/1234", "1234"),
            ("xiaohongshu", "https://www.xiaohongshu.com/explore/abcd", "abcd"),
        ]:
            with self.subTest(platform=platform):
                self.assertEqual(permalink(platform, link), identity)
        for url in ("https://x.com", "http://x.com/a/status/123", "https://x.com.evil.test/a/status/123",
                    "https://other.test@x.com/a/status/123", "https://x.com/a/status/abc"):
            with self.assertRaises(ValueError):
                permalink("x", url)

    async def test_reddit_form_and_failure_classification(self):
        def provider(r):
            self.assertEqual(r.url.host, "oauth.reddit.com")
            self.assertEqual(parse_qs(r.content.decode())["sr"], ["learn"])
            return httpx.Response(200, json={"json": {"errors": [], "data": {"id": "abc"}}})
        row = dict(platform="reddit", title="title", body="text", subreddit="learn")
        result = await publish(row, "fixture", transport=httpx.MockTransport(provider))
        self.assertEqual(result.post_id, "abc")
        for response, expected in [
            (httpx.Response(403), "failed"), (httpx.Response(500), "needs_reconciliation"),
            (httpx.Response(200, json={"json": {"errors": [["SUBREDDIT_NOEXIST"]]}}), "failed"),
            (httpx.Response(200, json={}), "needs_reconciliation"),
        ]:
            result = await publish(row, "fixture", transport=httpx.MockTransport(lambda _: response))
            self.assertEqual(result.status, expected)

    async def test_youtube_only_uploads_reviewed_asset(self):
        with tempfile.TemporaryDirectory() as root, patch.dict(os.environ, {"MEDIA_ROOT": root}):
            owner, draft = uuid4(), uuid4()
            key = Path(str(owner), str(draft), "1", "a", "test.mp4")
            data = b"fake-media"
            file = Path(root, key)
            file.parent.mkdir(parents=True)
            file.write_bytes(data)
            calls = []

            def provider(r):
                calls.append(1)
                self.assertEqual(r.url.host, "www.googleapis.com")
                self.assertIn(data, r.content)
                self.assertIn(b'"privacyStatus": "public"', r.content)
                return httpx.Response(200, json={"id": "ABCDEFGHIJK", "status": {"privacyStatus": "public"}})

            row = dict(user_id=owner, draft_id=draft, object_key=str(key), sha256=hashlib.sha256(data).hexdigest(),
                       platform="youtube", title="title", body="description")
            result = await publish(row, "fixture", transport=httpx.MockTransport(provider))
            self.assertEqual(result.post_id, "ABCDEFGHIJK")
            file.write_bytes(b"replaced")
            result = await publish(row, "fixture", transport=httpx.MockTransport(provider))
            self.assertEqual(result.status, "failed")
            self.assertEqual(len(calls), 1)


@unittest.skipUnless(DSN, "Set TEST_DATABASE_URL to a migrated disposable PostgreSQL database.")
class DistributionTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.enterContext(patch.dict(os.environ, {"OFFICIAL_PUBLISH_ENABLED": "true"}))
        self.uid, self.account, self.draft = uuid4(), uuid4(), uuid4()
        token = secrets.token_urlsafe(32)
        self.cfg = Settings(database_url=DSN, app_user_id=self.uid, app_api_token=token,
                            llm_encryption_key=Fernet.generate_key().decode(), _env_file=None)
        self.app = create_app(self.cfg)
        await self.enterAsyncContext(self.app.router.lifespan_context(self.app))
        self.pool = self.app.state.pool
        self.app.state.publisher_transport = httpx.MockTransport(self.provider)
        self.api = await self.enterAsyncContext(httpx.AsyncClient(
            transport=httpx.ASGITransport(app=self.app), base_url="http://testserver/api/v1/",
            headers={"Authorization": f"Bearer {token}"},
        ))
        self.grant = "fixture-oauth-" + secrets.token_hex(8)
        self.authorized_as = "demo"
        self.posts = 0
        self.drop_response = False
        self.path = f"accounts/{self.account}/connection"
        async with self.pool.connection() as c:
            await c.execute("INSERT INTO users(id,email,display_name) VALUES (%s,%s,'fixture')",
                            (self.uid, f"{self.uid}@example.invalid"))
            await c.execute("""INSERT INTO social_accounts(id,user_id,platform,display_name,handle,keywords)
                              VALUES (%s,%s,'x','Account','@demo','{one,two,three}')""", (self.account,self.uid))
            await c.execute("""INSERT INTO content_drafts(id,user_id,social_account_id,title,media_type,status,current_revision)
                               VALUES (%s,%s,%s,'Test','text','approved',1)""", (self.draft,self.uid,self.account))
            await c.execute("""INSERT INTO content_revisions(user_id,draft_id,revision,title,body,origin)
                               VALUES (%s,%s,1,'Test','final copy','human')""", (self.uid,self.draft))
            await c.execute("""INSERT INTO draft_approvals(user_id,draft_id,revision,approved_by)
                               VALUES (%s,%s,1,%s)""", (self.uid,self.draft,self.uid))
        self.addAsyncCleanup(self.cleanup)

    async def cleanup(self):
        async with self.pool.connection() as c:
            await c.execute("DELETE FROM publish_tasks WHERE user_id=%s", (self.uid,))
            await c.execute("DELETE FROM draft_approvals WHERE user_id=%s", (self.uid,))
            await c.execute("DELETE FROM users WHERE id=%s", (self.uid,))

    async def provider(self, request):
        self.assertEqual(request.url.host, "api.x.com")
        self.assertEqual(request.headers["Authorization"], f"Bearer {self.grant}")
        if request.method == "GET":
            self.assertEqual(request.url.path, "/2/users/me")
            return httpx.Response(200, json={"data": {"id": "1000", "username": self.authorized_as}})
        self.assertEqual(request.url.path, "/2/tweets")
        self.assertIn(b"final copy", request.content)
        self.posts += 1
        await asyncio.sleep(0.02)
        if self.drop_response:
            raise httpx.ReadTimeout("simulated")
        return httpx.Response(201, json={"data": {"id": "123456"}})

    async def connect(self):
        res = await self.api.put(self.path, json={"access_token": self.grant})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertNotIn(self.grant, res.text)

    def payload(self, official=False, **override):
        return {"draft_id": str(self.draft), "revision": 1, "idempotency_key": str(uuid4()),
                "method": "official_api" if official else "manual_handoff", "confirm_publish": official, **override}

    async def submit(self, data):
        res = await self.api.post("schedule", json=data)
        self.assertEqual(res.status_code, 201, res.text)
        return res.json()

    async def test_grant_verification_encryption_and_revocation(self):
        self.authorized_as = "other"
        self.assertEqual((await self.api.put(self.path, json={"access_token": self.grant})).status_code, 409)
        self.authorized_as = "demo"
        await self.connect()
        async with self.pool.connection() as c:
            row = await (await c.execute("SELECT * FROM social_authorizations WHERE user_id=%s", (self.uid,))).fetchone()
            self.assertNotIn(self.grant, str(row))
            self.assertEqual(await get_access_token(c, self.uid, self.account, self.cfg), self.grant)
            with self.assertRaises(ValueError):
                await get_access_token(c, uuid4(), self.account, self.cfg)
        await self.submit(self.payload(True))
        self.assertEqual((await self.api.delete(self.path)).status_code, 204)
        self.assertEqual((await self.api.get("schedule")).json()[0]["status"], "cancelled")
        self.assertEqual((await self.api.post("schedule/run")).json()["processed"], 0)

    async def test_manual_idempotency_future_cancel_and_verified_confirmation(self):
        future = (datetime.now(UTC) + timedelta(days=2)).isoformat()
        payload = self.payload(scheduled_at=future)
        task = await self.submit(payload)
        self.assertEqual(task["status"], "scheduled")
        self.assertEqual(task["id"], (await self.submit(payload))["id"])
        self.assertEqual((await self.api.post("schedule/run")).json()["processed"], 0)
        path = "schedule/" + task["id"]
        link = {"external_post_url": "https://x.com/demo/status/123"}
        self.assertEqual((await self.api.post(path + "/complete", json=link)).status_code, 409)
        self.assertEqual((await self.api.post(path + "/cancel")).json()["status"], "cancelled")
        row = await self.submit(self.payload())
        self.assertEqual(row["status"], "queued")
        path = "schedule/" + row["id"]
        bad = {"external_post_url": "https://invalid.test/post"}
        self.assertEqual((await self.api.post(path + "/complete", json=bad)).status_code, 422)
        self.assertEqual((await self.api.post(path + "/complete", json={**link,"published_at":future})).status_code, 422)
        published = datetime.now(UTC) - timedelta(hours=25)
        confirmation = {**link, "published_at":published.isoformat()}
        result = await self.api.post(path + "/complete", json=confirmation)
        self.assertEqual(result.json()["status"], "succeeded", result.text)
        self.assertEqual(datetime.fromisoformat(result.json()["published_at"]), published)
        self.assertEqual((await self.api.post(path + "/complete", json=confirmation)).json()["attempts"], 1)
        self.assertEqual((await self.api.post(path + "/complete", json={**link,"published_at":future})).status_code, 409)
        self.assertEqual((await self.api.post("schedule", json=self.payload())).status_code, 409)
        self.assertEqual(self.posts, 0)

    async def test_official_requires_live_approval_and_operator_confirmation(self):
        await self.connect()
        denied = self.payload(True, confirm_publish=False)
        self.assertEqual((await self.api.post("schedule", json=denied)).status_code, 422)
        with patch.dict(os.environ, {"OFFICIAL_PUBLISH_ENABLED": "false"}):
            self.assertEqual((await self.api.post("schedule", json=self.payload(True))).status_code, 409)
        self.assertEqual((await self.api.post("schedule", json=self.payload(True, revision=2))).status_code, 409)
        await self.submit(self.payload(True))
        async with self.pool.connection() as c:
            await c.execute("UPDATE draft_approvals SET revoked_at=now() WHERE user_id=%s", (self.uid,))
        self.assertEqual((await self.api.post("schedule/run")).json()["processed"], 1)
        self.assertEqual((await self.api.get("schedule")).json()[0]["status"], "failed")
        self.assertEqual(self.posts, 0)

    async def test_two_workers_only_one_post(self):
        await self.connect()
        row = await self.submit(self.payload(True))
        self.assertEqual((await self.api.post("schedule", json=self.payload(True))).status_code, 409)
        results = await asyncio.gather(self.api.post("schedule/run"), self.api.post("schedule/run"))
        self.assertEqual(sum(r.json()["processed"] for r in results), 1)
        self.assertEqual(self.posts, 1)
        history = await self.api.get(f"schedule/{row['id']}/attempts")
        self.assertEqual(history.json()[0]["state"], "succeeded")
        self.assertNotIn(self.grant, history.text)
        self.assertEqual((await self.api.get("schedule")).json()[0]["status"], "succeeded")

    async def test_disconnect_blocks_oauth_callback_before_and_during_identity_check(self):
        async with self.pool.connection() as c:
            stamp = (await (await c.execute(
                "SELECT updated_at FROM social_accounts WHERE id=%s", (self.account,)
            )).fetchone())["updated_at"]
        calls = []

        async def disconnect_first(request):
            calls.append(1)
            self.assertEqual((await self.api.delete(self.path)).status_code, 204)
            return await self.provider(request)

        for _ in range(2):
            with self.assertRaises(HTTPException) as result:
                await bind_access_token(self.pool, self.uid, self.account, self.cfg, self.grant,
                                        expected_account_updated_at=stamp,
                                        transport=httpx.MockTransport(disconnect_first))
            self.assertEqual(result.exception.status_code, 409)
        self.assertEqual(len(calls), 1)
        self.assertEqual((await self.api.get(self.path)).json()["auth_status"], "unconnected")

    async def test_worker_crash_is_not_replayed(self):
        await self.connect()
        task = await self.submit(self.payload(True))
        async with self.pool.connection() as c:
            await c.execute(
                """UPDATE publish_tasks SET status='running',attempts=1,claim_token=gen_random_uuid(),
                   claimed_at=now()-interval '10 minutes' WHERE user_id=%s""", (self.uid,)
            )
            await c.execute(
                """INSERT INTO publish_attempts(user_id,task_id,attempt_no,state)
                   VALUES (%s,%s,1,'started')""", (self.uid, task["id"])
            )
        self.assertEqual((await self.api.post("schedule/run")).json()["processed"], 1)
        self.assertEqual((await self.api.post("schedule/run")).json()["processed"], 0)
        self.assertEqual((await self.api.get("schedule")).json()[0]["status"], "needs_reconciliation")
        path = f"schedule/{task['id']}"
        result = await self.api.post(path + "/cancel", json={"confirmed_not_published": True})
        self.assertEqual(result.json()["status"], "cancelled")
        self.assertEqual(self.posts, 0)

    async def test_lost_response_never_retried(self):
        await self.connect()
        self.drop_response = True
        row = await self.submit(self.payload(True))
        path = "schedule/" + row["id"]
        for _ in range(3):
            await self.api.post("schedule/run")
        self.assertEqual(self.posts, 1)
        self.assertEqual((await self.api.get("schedule")).json()[0]["status"], "needs_reconciliation")
        self.assertEqual((await self.api.post(path + "/cancel", json={})).status_code, 409)
        self.assertEqual((await self.api.delete(self.path)).status_code, 409)
        link = {"external_post_url": "https://x.com/demo/status/123"}
        self.assertEqual((await self.api.post(path + "/complete", json=link)).json()["status"], "succeeded")
        self.assertEqual(self.posts, 1)
