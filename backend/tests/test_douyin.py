"""Official API contract tests. No real tokens, accounts, network or public writes."""
import asyncio
import hashlib
import json
import os
import secrets
import tempfile
import unittest
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

import httpx
from cryptography.fernet import Fernet
from fastapi import HTTPException

from app.config import Settings
from app.main import create_app
from app.publisher_adapters import publish, validate_payload
from app.publisher_auth import _verify

DSN = os.getenv("TEST_DATABASE_URL")
UID = "Exact-OpenID_001"
TOKEN = "fake.oauth.example-" + secrets.token_hex(8)


def ok(**data):
    return httpx.Response(200, json={"data": {"error_code": 0, **data}, "extra": {"error_code": 0}})


def asset(root, row, index, video):
    key = Path(str(row["user_id"]), str(row["draft_id"]), "1", "test", str(index) + (".mp4" if video else ".png"))
    path = Path(root, key)
    path.parent.mkdir(parents=True, exist_ok=True)
    data = f"reviewed-fixture-bytes-{index}".encode()
    path.write_bytes(data)
    return dict(object_key=str(key), sha256=hashlib.sha256(data).hexdigest(), position=index,
                mime_type="video/mp4" if video else "image/png")


class DouyinTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.root = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.dict(os.environ, {"MEDIA_ROOT": self.root}))
        self.row = dict(user_id=uuid4(), draft_id=uuid4(), platform="douyin", title="图文标题", body="正文",
                        media_type="image_set", handle=UID, platform_account_id=UID)
        self.row["images"] = [asset(self.root, self.row, i, False) for i in range(2)]

    async def test_open_id_exact_identity_required_and_label_not_trusted(self):
        def identity(request):
            self.assertEqual(str(request.url), "https://open.douyin.com/oauth/userinfo/")
            self.assertEqual(request.method, "POST")
            self.assertEqual(json.loads(request.content), {"open_id": UID, "access_token": TOKEN})
            return httpx.Response(200, json={"err_no": 0, "data": {
                "error_code": "0", "open_id": UID, "nickname": "同名账号"}})
        self.assertEqual(await _verify("douyin", UID, TOKEN, httpx.MockTransport(identity)), (UID, "同名账号"))
        for result in (ok(open_id=UID.lower(), nickname=UID), httpx.Response(200, json={
                "data": {"error_code": 28001003, "open_id": UID, "nickname": TOKEN}}),
                httpx.Response(302, headers={"location": "https://other.invalid/"})):
            with self.assertRaises(HTTPException) as rejected:
                await _verify("douyin", UID, TOKEN, httpx.MockTransport(lambda _: result))
            self.assertNotIn(TOKEN, str(rejected.exception))
        with self.assertRaises(HTTPException):
            await _verify("douyin", "@example", TOKEN, httpx.MockTransport(lambda _: self.fail("network")))

    def test_media_types_limits_and_stable_order(self):
        validate_payload(self.row)
        for field, value in [("media_type", "text"), ("body", "长" * 1000),
                             ("images", []), ("images", self.row["images"][::-1])]:
            with self.assertRaises(ValueError):
                validate_payload({**self.row, field: value})

    async def test_ordered_image_upload_then_single_submission(self):
        calls = []
        def provider(request):
            self.assertEqual(request.method, "POST")
            self.assertEqual(request.url.scheme, "https")
            self.assertEqual(request.url.host, "open.douyin.com")
            self.assertEqual(request.url.params["open_id"], UID)
            self.assertEqual(request.headers["access-token"], TOKEN)
            self.assertNotIn(TOKEN, str(request.url))
            calls.append(request.url.path)
            if request.url.path.endswith("/upload_image/"):
                index = len(calls) - 1
                self.assertIn(b'name="image"', request.content)
                self.assertIn(f"reviewed-fixture-bytes-{index}".encode(), request.content)
                return ok(image={"image_id": f"@card{index}"})
            self.assertEqual(request.url.path, "/api/douyin/v1/video/create_image_text/")
            self.assertEqual(json.loads(request.content), {"image_list": ["@card0", "@card1"],
                             "text": "图文标题\n正文", "private_status": 0})
            return ok(item_id="@opaque+receipt==", video_id="7211234567890123456")
        result = await publish(self.row, TOKEN, transport=httpx.MockTransport(provider))
        self.assertEqual(len(calls), 3)
        self.assertEqual(result.status, "needs_reconciliation")
        self.assertEqual(result.code, "douyin_awaiting_review")
        self.assertEqual(result.url, "https://www.douyin.com/note/7211234567890123456")
        self.assertEqual(result.provider_request_id, "@opaque+receipt==")
        self.assertNotIn(TOKEN, repr(result))

    async def test_replaced_last_card_stops_before_first_upload(self):
        Path(self.root, self.row["images"][1]["object_key"]).write_bytes(b"replaced")
        result = await publish(self.row, TOKEN, transport=httpx.MockTransport(lambda _: self.fail("any upload")))
        self.assertEqual((result.status, result.code), ("failed", "douyin_upload_failed"))

    async def test_upload_before_create_failure_boundaries(self):
        for response, expected in [
            (httpx.Response(200, json={"data": {"error_code": 28001008}}), "provider_401"),
            (httpx.Response(307, headers={"location": "https://other.invalid/"}), "douyin_upload_failed"),
            (ok(image={"image_id": "bad\nheader"}), "douyin_upload_failed"),
            (httpx.Response(500), "douyin_upload_failed"),
        ]:
            calls = []
            def provider(r):
                calls.append(str(r.url))
                return response
            result = await publish(self.row, TOKEN, transport=httpx.MockTransport(provider))
            self.assertEqual((result.status, result.code), ("failed", expected))
            self.assertEqual(len(calls), 1)

    async def test_mp4_unknown_creation_outcomes_never_reposted(self):
        row = {**self.row, "media_type": "video", **asset(self.root, self.row, 0, True)}
        for response, code in [
            (None, "douyin_create_uncertain"),
            (httpx.Response(500), "douyin_create_uncertain"),
            (httpx.Response(200, json={"data": {"error_code": 2100004}}), "douyin_create_uncertain"),
            (ok(video_id="777"), "douyin_create_uncertain"),
            (httpx.Response(200, json={"data": {"error_code": 2100005}}), "douyin_rejected"),
            (ok(item_id="@opaque", video_id="777"), "douyin_awaiting_review"),
        ]:
            calls = []
            def provider(r):
                calls.append(r.url.path)
                if r.url.path.endswith("/upload_video/"):
                    self.assertIn(b'name="video"', r.content)
                    self.assertIn(b"video/mp4", r.content)
                    return ok(video={"video_id": "@upload+fixture="})
                self.assertEqual(r.url.path, "/api/douyin/v1/video/create_video/")
                self.assertEqual(json.loads(r.content)["video_id"], "@upload+fixture=")
                if response is None:
                    raise httpx.ReadTimeout("secret " + TOKEN)
                return response
            outcome = await publish(row, TOKEN, transport=httpx.MockTransport(provider))
            self.assertEqual(len(calls), 2)
            self.assertEqual(outcome.status, "failed" if code == "douyin_rejected" else "needs_reconciliation")
            self.assertEqual(outcome.code, code)
            self.assertNotIn(TOKEN, repr(outcome))


@unittest.skipUnless(DSN, "Needs isolated migrated PostgreSQL")
class DouyinWorkflow(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        root = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.dict(os.environ, {"OFFICIAL_PUBLISH_ENABLED": "true", "MEDIA_ROOT": root}))
        self.user, self.account, self.draft = uuid4(), uuid4(), uuid4()
        api_token = secrets.token_urlsafe(32)
        cfg = Settings(database_url=DSN, app_user_id=self.user, app_api_token=api_token,
                       llm_encryption_key=Fernet.generate_key().decode(), _env_file=None)
        app = create_app(cfg)
        await self.enterAsyncContext(app.router.lifespan_context(app))
        self.pool = app.state.pool
        self.creates = self.uploads = 0
        app.state.publisher_transport = httpx.MockTransport(self.provider)
        self.api = await self.enterAsyncContext(httpx.AsyncClient(
            base_url="http://testserver/api/v1/", transport=httpx.ASGITransport(app=app),
            headers={"Authorization": f"Bearer {api_token}"}))
        async with self.pool.connection() as conn:
            await conn.execute("INSERT INTO users(id,email,display_name) VALUES (%s,%s,'fixture')",
                               (self.user, f"{self.user}@example.invalid"))
            await conn.execute("""INSERT INTO social_accounts(id,user_id,platform,display_name,handle,keywords)
                VALUES (%s,%s,'douyin','同名账号',%s,'{one,two,three}')""", (self.account,self.user,UID))
            await conn.execute("""INSERT INTO content_drafts(id,user_id,social_account_id,title,media_type,status,current_revision)
                VALUES (%s,%s,%s,'Test','image_set','approved',1)""", (self.draft,self.user,self.account))
            await conn.execute("""INSERT INTO content_revisions(user_id,draft_id,revision,title,body,origin)
                VALUES (%s,%s,1,'Test','final copy','human')""", (self.user,self.draft))
            await conn.execute("""INSERT INTO draft_approvals(user_id,draft_id,revision,approved_by)
                VALUES (%s,%s,1,%s)""", (self.user,self.draft,self.user))
            for i in range(2):
                image = asset(root, {"user_id": self.user, "draft_id": self.draft}, i, False)
                await conn.execute("""INSERT INTO media_assets(user_id,draft_id,revision,kind,object_key,sha256,mime_type,position)
                    VALUES (%s,%s,1,'image',%s,%s,'image/png',%s)""",
                    (self.user,self.draft,image["object_key"],image["sha256"],i))
        self.addAsyncCleanup(self.cleanup)

    async def cleanup(self):
        async with self.pool.connection() as conn:
            await conn.execute("DELETE FROM publish_tasks WHERE user_id=%s", (self.user,))
            await conn.execute("DELETE FROM draft_approvals WHERE user_id=%s", (self.user,))
            await conn.execute("DELETE FROM users WHERE id=%s", (self.user,))

    def provider(self, r):
        self.assertEqual(r.url.host, "open.douyin.com")
        if r.url.path == "/oauth/userinfo/":
            return ok(open_id=UID, nickname="同名账号")
        self.assertEqual(r.headers["access-token"], TOKEN)
        if r.url.path.endswith("/upload_image/"):
            self.uploads += 1
            return ok(image={"image_id": "@card" + str(self.uploads)})
        self.assertTrue(r.url.path.endswith("/create_image_text/"))
        self.creates += 1
        return ok(item_id="@hidden-provider-reference", video_id="7211234567890123456")

    async def schedule(self):
        url = f"accounts/{self.account}/connection"
        self.assertEqual((await self.api.put(url, json={"access_token": TOKEN})).status_code, 422)
        credentials = {"access_token": TOKEN, "expires_at": (datetime.now(UTC) + timedelta(hours=1)).isoformat()}
        connected = await self.api.put(url, json=credentials)
        self.assertEqual(connected.status_code, 200, connected.text)
        self.assertTrue(connected.json()["official_supported"])
        self.assertNotIn(TOKEN, connected.text)
        body = {"draft_id": str(self.draft), "revision": 1, "method": "official_api", "idempotency_key": str(uuid4())}
        self.assertEqual((await self.api.post("schedule", json=body)).status_code, 422)
        body["confirm_publish"] = True
        result = await self.api.post("schedule", json=body)
        self.assertEqual(result.status_code, 201, result.text)
        return "schedule/" + result.json()["id"]

    async def test_review_completion_preserves_receipt_and_only_one_claim(self):
        url = await self.schedule()
        await asyncio.gather(self.api.post("schedule/run"), self.api.post("schedule/run"))
        await self.api.post("schedule/run")
        self.assertEqual((self.uploads, self.creates), (2, 1))
        task = (await self.api.get("schedule")).json()[0]
        self.assertEqual(task["status"], "needs_reconciliation")
        self.assertEqual(task["last_error_code"], "douyin_awaiting_review")
        self.assertIsNone(task["published_at"])
        for bad in ("https://www.douyin.com/note/12345", "https://v.douyin.com/7211234567890123456"):
            self.assertEqual((await self.api.post(url + "/complete", json={"external_post_url": bad})).status_code, 422)
        result = await self.api.post(url + "/complete", json={"external_post_url": task["external_post_url"]})
        self.assertEqual(result.json()["status"], "succeeded")
        history = await self.api.get(url + "/attempts")
        self.assertNotIn("@hidden-provider-reference", history.text)
        self.assertNotIn(TOKEN, history.text)
        async with self.pool.connection() as conn:
            record = await (await conn.execute("""SELECT t.external_post_id, a.provider_request_id
                FROM publish_tasks t JOIN publish_attempts a ON t.id=a.task_id
                WHERE t.user_id=%s AND a.attempt_no=1""", (self.user,))).fetchone()
        self.assertEqual(record["external_post_id"], "7211234567890123456")
        self.assertEqual(record["provider_request_id"], "@hidden-provider-reference")

    async def test_image_manifest_mutation_invalidates_scheduled_submission(self):
        await self.schedule()
        async with self.pool.connection() as conn:
            await conn.execute("DELETE FROM media_assets WHERE user_id=%s AND position=1", (self.user,))
        await self.api.post("schedule/run")
        self.assertEqual((self.creates, self.uploads), (0, 0))
        task = (await self.api.get("schedule")).json()[0]
        self.assertEqual((task["status"], task["last_error_code"]), ("failed", "approval_or_target_changed"))
