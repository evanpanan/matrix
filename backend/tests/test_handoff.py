"""No network: exercise the manual handoff via ASGI, a disposable DB, and private temp media."""
import hashlib
import io
import json
import os
import secrets
import tempfile
import unittest
import zipfile
from datetime import UTC, datetime, timedelta
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

import httpx
from cryptography.fernet import Fernet
from fastapi import HTTPException
from app.config import Settings
from app.handoff import _tags, _write
from app.main import create_app

DSN = os.getenv("TEST_DATABASE_URL")


class FileTests(unittest.TestCase):
    def test_exact_hashtags_only(self):
        self.assertEqual(_tags("开头 #灵感[话题]# #测试 #测试 #AI-产品 网址 https://sample.org/#anchor\n# 标题"),
                         ["#灵感[话题]#", "#测试", "#AI-产品"])

    def test_article_is_static_and_filenames_are_not_user_input(self):
        title, body = "../<img src=x onerror=alert(1)>", "<script>unsafe</script>\n#文章"
        row = dict(platform="wechat_mp", title=title, body=body, tags=_tags(body), files=[])
        archive = io.BytesIO()
        _write(archive, row, uuid4(), uuid4(), [])
        with zipfile.ZipFile(archive) as z:
            self.assertEqual(z.read("title.txt").decode(), title)
            self.assertEqual(z.read("body.txt").decode(), body)
            self.assertNotIn(b"<script>", z.read("article.html"))
            self.assertNotIn(b"<img", z.read("article.html"))
            self.assertNotIn("..", "".join(z.namelist()))
        with patch("app.handoff.MAX_PACKAGE", 100), self.assertRaises(HTTPException) as exc:
            _write(io.BytesIO(), row, uuid4(), uuid4(), [])
        self.assertEqual(exc.exception.status_code, 413)


@unittest.skipUnless(DSN, "Set TEST_DATABASE_URL to an isolated, migrated PostgreSQL database.")
class HandoffTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.uid, self.account, self.draft = uuid4(), uuid4(), uuid4()
        token = secrets.token_urlsafe(32)
        cfg = Settings(database_url=DSN, app_user_id=self.uid, app_api_token=token,
                       llm_encryption_key=Fernet.generate_key().decode(), _env_file=None)
        self.app = create_app(cfg)
        await self.enterAsyncContext(self.app.router.lifespan_context(self.app))
        self.pool = self.app.state.pool
        self.api = await self.enterAsyncContext(httpx.AsyncClient(
            transport=httpx.ASGITransport(app=self.app), base_url="http://fixture/api/v1/",
            headers={"Authorization": f"Bearer {token}"},
        ))
        root = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(patch.dict(os.environ, {"MEDIA_ROOT": root, "OFFICIAL_PUBLISH_ENABLED": "false"}))
        self.key = Path(str(self.uid), str(self.draft), "2", "original.png")
        self.source = Path(root, self.key)
        self.source.parent.mkdir(parents=True)
        self.data = b"approved-media" * 35000  # More than a single chunk.
        self.source.write_bytes(self.data)
        async with self.pool.connection() as c:
            await c.execute("INSERT INTO users(id,email,display_name) VALUES (%s,%s,'fixture')",
                            (self.uid, f"{self.uid}@example.invalid"))
            await c.execute("""INSERT INTO social_accounts(id,user_id,platform,display_name,handle,keywords)
                               VALUES (%s,%s,'xiaohongshu','Account','@demo','{one,two,three}')""",
                            (self.account, self.uid))
            await c.execute("""INSERT INTO content_drafts(id,user_id,social_account_id,title,media_type,status,current_revision)
                               VALUES (%s,%s,%s,'Title','image_set','approved',2)""",
                            (self.draft, self.uid, self.account))
            for revision, body in [(1, "outdated"), (2, "approved #原稿")]:
                await c.execute("""INSERT INTO content_revisions(user_id,draft_id,revision,title,body,origin)
                                   VALUES (%s,%s,%s,'Title',%s,'human')""", (self.uid, self.draft, revision, body))
                await c.execute("""INSERT INTO media_assets(user_id,draft_id,revision,kind,object_key,mime_type,sha256)
                                   VALUES (%s,%s,%s,'image',%s,'image/png',%s)""",
                                (self.uid, self.draft, revision, str(self.key) if revision == 2 else "missing-old-file",
                                 hashlib.sha256(self.data).hexdigest()))
            await c.execute("""INSERT INTO draft_approvals(user_id,draft_id,revision,approved_by)
                               VALUES (%s,%s,2,%s)""", (self.uid, self.draft, self.uid))
        self.addAsyncCleanup(self.cleanup)

    async def cleanup(self):
        async with self.pool.connection() as c:
            await c.execute("DELETE FROM publish_tasks WHERE user_id=%s", (self.uid,))
            await c.execute("DELETE FROM draft_approvals WHERE user_id=%s", (self.uid,))
            await c.execute("DELETE FROM users WHERE id=%s", (self.uid,))

    async def submit(self, **extra):
        res = await self.api.post("schedule", json={
            "draft_id": str(self.draft), "revision": 2, "idempotency_key": str(uuid4()),
            "method": "manual_handoff", **extra,
        })
        self.assertEqual(res.status_code, 201, res.text)
        return f"schedule/{res.json()['id']}"

    async def blocked(self, path, status=409):
        for suffix in ("/handoff", "/handoff/package"):
            self.assertEqual((await self.api.get(path + suffix)).status_code, status)

    async def test_exact_version_and_only_safe_fields_without_mutation(self):
        path = await self.submit()
        manifest = (await self.api.get(path + "/handoff")).json()
        self.assertEqual(manifest["tags"], ["#原稿"])
        self.assertNotIn("object_key", str(manifest))
        for _ in range(3):
            r = await self.api.get(path + "/handoff/package")
            self.assertEqual(r.status_code, 200)
            self.assertIn("no-store", r.headers["cache-control"])
            self.assertEqual(r.headers["content-type"], "application/zip")
            self.assertEqual(int(r.headers["content-length"]), len(r.content))
            self.assertRegex(r.headers["content-disposition"], r'^attachment; filename="matrix-[a-f0-9]{8}-v2\.zip"$')
            with zipfile.ZipFile(io.BytesIO(r.content)) as z:
                self.assertIsNone(z.testzip())
                self.assertEqual(z.namelist(), ["title.txt", "body.txt", "tags.txt", "manifest.json", "image-01.png"])
                self.assertEqual(z.read("image-01.png"), self.data)
                self.assertEqual(z.read("body.txt").decode(), "approved #原稿")
                self.assertEqual(json.loads(z.read("manifest.json")), manifest)
        self.assertEqual((await self.api.get(path + "/attempts")).json(), [])
        self.assertEqual((await self.api.get("schedule")).json()[0]["status"], "queued")
        res = await self.api.post(path + "/complete", json={"external_post_url": "https://www.xiaohongshu.com/explore/abcd"})
        self.assertEqual(res.status_code, 200)
        await self.blocked(path)

    async def test_changed_media_and_revoked_approval_never_leak_partial_zip(self):
        path = await self.submit()
        self.source.write_bytes(b"modified bytes")
        r = await self.api.get(path + "/handoff/package")
        self.assertEqual(r.status_code, 409)
        self.assertNotIn(b"modified bytes", r.content)
        self.assertNotIn(b"approved", r.content)
        self.source.write_bytes(self.data)
        async with self.pool.connection() as c:
            await c.execute("UPDATE draft_approvals SET revoked_at=now() WHERE user_id=%s", (self.uid,))
        await self.blocked(path)

    async def test_future_cancelled_unknown_and_changed_target_are_blocked(self):
        path = await self.submit(scheduled_at=(datetime.now(UTC) + timedelta(days=1)).isoformat())
        await self.blocked(path)
        self.assertEqual((await self.api.post(path + "/cancel")).status_code, 200)
        await self.blocked(path)
        await self.blocked(f"schedule/{uuid4()}", 404)
        path = await self.submit()
        async with self.pool.connection() as c:
            await c.execute("UPDATE social_accounts SET handle='renamed' WHERE id=%s", (self.account,))
        await self.blocked(path)

    async def test_only_authorized_manual_tasks(self):
        path = await self.submit()
        r = await self.api.get(path + "/handoff/package", headers={"Authorization": "Bearer wrong"})
        self.assertEqual(r.status_code, 401)
        async with self.pool.connection() as c:
            await c.execute("UPDATE publish_tasks SET method='official_api', official_confirmed_at=now() WHERE user_id=%s",
                            (self.uid,))
        await self.blocked(path)
