"""No external calls. Integration tests opt in via a migrated, disposable PostgreSQL URL."""

import asyncio
import base64
import json
import os
import secrets
import shutil
import subprocess
import tempfile
import unittest
from io import BytesIO
from pathlib import Path
from unittest.mock import patch
from uuid import UUID, uuid4

import httpx
from cryptography.fernet import Fernet
from PIL import Image
from pydantic import SecretStr

from app.config import Settings
from app.llm import Provider
from app.main import create_app
from app.studio import run_pending_generations
from app.studio_jobs import run_render_jobs
from app.studio_media import (
    FONT_NAMES,
    FONT_ROOT,
    RenderFailure,
    asset_path,
    new_directory,
    render_media,
)

DSN = os.getenv("TEST_DATABASE_URL")
FONT = (FONT_ROOT / FONT_NAMES[0]).is_file() or bool(os.getenv("STUDIO_FONT"))
FFMPEG = shutil.which("ffmpeg") and shutil.which("ffprobe")
COPY = {
    "title": "观察工作流的两个指标",
    "body": "先观察，再优化。",
    "video_script": "从一次记录开始。",
    "hook": "哪一步最花时间？",
    "emotion": "好奇",
    "outline": ["观察", "调整"],
}
PROFILE = {
    "display_name": "案例编辑",
    "platform": "x",
    "handle": "@example",
    "keywords": ["AI", "产品", "增长"],
    "audience": "内容团队",
    "persona_prompt": "先给事实，不喊口号",
}


class MediaUnit(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.root = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(
            patch.dict(
                os.environ,
                {"MEDIA_ROOT": self.root, "STUDIO_CARD_RENDERER": "pillow", "ENABLE_EDGE_TTS": "false"},
            )
        )
        self.owner, self.draft = uuid4(), uuid4()
        self.path = new_directory(self.owner, self.draft, 2)

    async def test_asset_scope_and_narration_fail_closed(self):
        with self.assertRaises(RenderFailure):
            await render_media(
                self.path,
                account="A",
                title="B",
                body="C",
                script=None,
                kind="video",
                ratio="9:16",
                narration="edge",
                image_provider=None,
                allowed_hosts=frozenset(),
            )
        other = Path(self.root) / "unrelated.png"
        other.write_bytes(b"unrelated")
        (self.path / "link.png").symlink_to(other)
        for key in [str(other), str(self.path / "link.png"), "../outside.mp4", "", str(self.path)]:
            with self.assertRaises(ValueError):
                asset_path(self.owner, self.draft, key)

    @unittest.skipUnless(FONT, "Requires CJK fonts.")
    async def test_mock_image_service_requires_inline_binary_and_never_follows_urls(self):
        seen = []
        png = BytesIO()
        Image.new("RGB", (32, 32), "#123456").save(png, format="PNG")
        samples = [
            {"url": "https://example.invalid/not-fetched.png"},
            {"b64_json": base64.b64encode(png.getvalue()).decode()},
        ]

        def reply(request):
            seen.append(str(request.url))
            return httpx.Response(200, json={"data": [samples.pop(0)]})

        client = httpx.AsyncClient
        provider = Provider("https://api.example.org/v1", "example-image", SecretStr("fixture"))
        with patch(
            "app.studio_media.httpx.AsyncClient",
            side_effect=lambda **kw: client(transport=httpx.MockTransport(reply), **kw),
        ):

            async def cards():
                return await render_media(
                    self.path,
                    account="案例",
                    title="标题",
                    body="背景配图",
                    script=None,
                    kind="image_set",
                    ratio="9:16",
                    narration="none",
                    image_provider=provider,
                    allowed_hosts=frozenset(["api.example.org"]),
                )

            with self.assertRaises(RenderFailure):
                await cards()
            assets, track = await cards()
        self.assertEqual(track, "ai_background")
        self.assertEqual(assets[0]["mime_type"], "image/png")
        self.assertEqual(seen, ["https://api.example.org/v1/images/generations"] * 2)

    @unittest.skipUnless(FONT and os.getenv("CHROMIUM_PATH"), "Set CHROMIUM_PATH for the optional HTML engine.")
    async def test_html_card_render_with_untrusted_text(self):
        os.environ["STUDIO_CARD_RENDERER"] = "html"
        assets, track = await render_media(
            self.path,
            account="账号",
            title="<script>标题</script>",
            body="<iframe src='https://example.invalid'>测试",
            script=None,
            kind="image_set",
            ratio="9:16",
            narration="none",
            image_provider=None,
            allowed_hosts=frozenset(),
        )
        self.assertEqual(track, "html_cards")
        path = asset_path(self.owner, self.draft, assets[0]["object_key"])
        with Image.open(path) as card:
            self.assertEqual(card.size, (1080, 1350))

    @unittest.skipUnless(FONT and FFMPEG, "Requires FFmpeg and CJK fonts.")
    async def test_horizontal_movie_is_a_real_silent_h264_file(self):
        assets, track = await render_media(
            self.path,
            account="账号",
            title="标题",
            body="正文",
            script="本地短视频。",
            kind="video",
            ratio="16:9",
            narration="none",
            image_provider=None,
            allowed_hosts=frozenset(),
        )
        self.assertEqual(track, "silent_estimated")
        path = asset_path(self.owner, self.draft, assets[0]["object_key"])
        streams = json.loads(
            await asyncio.to_thread(
                subprocess.check_output,
                [
                    "ffprobe",
                    "-v",
                    "error",
                    "-show_entries",
                    "stream=codec_name,width,height",
                    "-of",
                    "json",
                    str(path),
                ],
                timeout=10,
            )
        )["streams"]
        self.assertEqual(streams, [{"codec_name": "h264", "width": 1280, "height": 720}])


@unittest.skipUnless(DSN, "Set TEST_DATABASE_URL to a migrated disposable database.")
class StudioIntegration(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.root = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(
            patch.dict(
                os.environ,
                {
                    "MEDIA_ROOT": self.root,
                    "AUTO_GENERATE": "false",
                    "STUDIO_CARD_RENDERER": "pillow",
                    "ENABLE_EDGE_TTS": "false",
                },
            )
        )
        self.owner, self.other = uuid4(), uuid4()
        self.calls = []
        self.output = json.dumps(COPY, ensure_ascii=False)

        def provider(req):
            self.calls.append(req)
            return httpx.Response(200, json={"choices": [{"message": {"content": self.output}}]})

        self.cfg = Settings(
            app_user_id=self.owner,
            database_url=DSN,
            llm_allowed_hosts="api.example.org",
            app_api_token=secrets.token_urlsafe(32),
            llm_encryption_key=Fernet.generate_key().decode(),
            _env_file=None,
        )
        self.app = create_app(self.cfg, transport=httpx.MockTransport(provider))
        await self.enterAsyncContext(self.app.router.lifespan_context(self.app))
        self.pool = self.app.state.pool
        self.client = await self.enterAsyncContext(
            httpx.AsyncClient(
                base_url="http://testserver/api/v1/",
                transport=httpx.ASGITransport(app=self.app),
                headers={"Authorization": "Bearer " + self.cfg.app_api_token.get_secret_value()},
            )
        )
        async with self.pool.connection() as conn:
            for uid in (self.owner, self.other):
                await conn.execute(
                    "INSERT INTO users(id,display_name,email) VALUES (%s,'fixture',%s)",
                    (uid, f"{uid}@example.invalid"),
                )
        self.addAsyncCleanup(self.cleanup)
        account = await self.client.post("accounts", json=PROFILE)
        self.account = account.json()["id"]
        topic = await self.client.post(
            "topics", json={"title": "AI 工作流", "source_url": "https://example.org/story"}
        )
        self.assertEqual(topic.status_code, 200, topic.text)
        queued = await self.client.post(
            "topics/" + topic.json()["id"] + "/queue", json={"account_ids": [self.account]}
        )
        self.assertEqual(queued.status_code, 200, queued.text)
        self.id = queued.json()["drafts"][0]["id"]
        self.path = "drafts/" + self.id

    async def cleanup(self):
        async with self.pool.connection() as conn:
            await conn.execute("DELETE FROM publish_tasks WHERE user_id=%s", (self.owner,))
            await conn.execute("DELETE FROM draft_approvals WHERE user_id=%s", (self.owner,))
            await conn.execute("DELETE FROM users WHERE id IN (%s,%s)", (self.owner, self.other))

    async def configure(self):
        res = await self.client.put(
            "llm-configs/copy",
            json={
                "api_key": "not-a-real-credential",
                "model": "fixture-copy",
                "base_url": "https://api.example.org/v1",
            },
        )
        self.assertEqual(res.status_code, 200, res.text)

    async def run_worker(self):
        return await run_pending_generations(
            self.pool, self.cfg, self.app.state.llm, self.app.state.vault, limit=1
        )

    async def post(self, action, revision, status=200, **fields):
        response = await self.client.post(
            self.path + "/" + action, json={"expected_revision": revision, **fields}
        )
        self.assertEqual(response.status_code, status, response.text)
        return response.json()

    async def test_worker_opt_in_atomic_claim_and_targeted_rewrite(self):
        self.assertEqual(await self.run_worker(), 0)
        await self.configure()
        self.assertEqual(await self.run_worker(), 0)
        os.environ["AUTO_GENERATE"] = "true"
        self.assertEqual(sum(await asyncio.gather(self.run_worker(), self.run_worker())), 1)
        self.assertEqual(len(self.calls), 1)
        prompt = json.loads(self.calls[0].content)["messages"]
        self.assertIn("X：", prompt[0]["content"])
        self.assertIn(PROFILE["persona_prompt"], prompt[1]["content"])
        self.assertNotIn("not-a-real-credential", str(prompt))
        draft = (await self.client.get(self.path)).json()
        self.assertEqual(draft["current_revision"], 1)
        self.assertEqual(draft["status"], "needs_review")
        self.assertNotIn("persona_snapshot", draft)
        self.assertNotIn("claim", draft)
        self.assertEqual(draft["platform_payload"]["outline"], COPY["outline"])
        self.output = json.dumps({**COPY, "title": "新标题", "body": "不得覆盖正文"})
        updated = await self.post("generate", 1, target="title", instruction="短一点")
        self.assertEqual(updated["title"], "新标题")
        self.assertEqual(updated["body"], COPY["body"])
        self.assertEqual(updated["current_revision"], 2)

    async def test_failed_worker_does_not_loop_or_expose_provider_output(self):
        os.environ["AUTO_GENERATE"] = "true"
        self.assertEqual(await self.run_worker(), 0)
        await self.configure()
        self.output = "upstream-secret <script>not executable</script>"
        self.assertEqual(await self.run_worker(), 0)
        self.assertEqual(await self.run_worker(), 0)
        self.assertEqual(len(self.calls), 1)
        draft = await self.client.get(self.path)
        self.assertNotIn("upstream-secret", draft.text)
        self.assertEqual(draft.json()["status"], "failed")
        self.assertIsNone(draft.json()["current_revision"])
        retry = await self.post("generate", 0, mode="template")
        self.assertEqual(retry["platform_payload"]["mode"], "template")
        self.assertIsNone(retry["generation_error"])

    async def test_concurrent_edit_exact_approval_task_guard_and_revoke(self):
        data = {"title": "标题", "body": "真实文稿", "expected_revision": 0}
        a, b = await asyncio.gather(*(self.client.patch(self.path, json=data) for _ in range(2)))
        self.assertEqual(sorted([a.status_code, b.status_code]), [200, 409])
        approved = await self.post("approve", 1)
        self.assertEqual(approved, await self.post("approve", 1))
        await self.post("generate", 1, status=409, mode="template")
        await self.post("render", 1, status=409, kind="image_set")
        async with self.pool.connection() as conn:
            await conn.execute(
                """INSERT INTO publish_tasks(user_id,draft_id,revision,approval_id,social_account_id,method,status,idempotency_key)
                   VALUES(%s,%s,1,%s,%s,'manual_handoff','needs_reconciliation','fixture')""",
                (self.owner, self.id, approved["approval_id"], self.account),
            )
        data.update(expected_revision=1, body="第二版")
        self.assertEqual((await self.client.patch(self.path, json=data)).status_code, 409)
        async with self.pool.connection() as conn:
            await conn.execute("UPDATE publish_tasks SET status='queued' WHERE user_id=%s", (self.owner,))
        updated = (await self.client.patch(self.path, json=data)).json()
        self.assertEqual(updated["status"], "needs_review")
        self.assertIsNone(updated["approval_id"])
        await self.post("approve", 1, status=409)
        async with self.pool.connection() as conn:
            task = await (
                await conn.execute(
                    """SELECT t.status,p.revoked_at,r.body FROM publish_tasks t
                   JOIN draft_approvals p ON t.approval_id=p.id
                   JOIN content_revisions r ON (r.user_id,r.draft_id,r.revision)=(t.user_id,t.draft_id,t.revision)
                   WHERE t.user_id=%s""",
                    (self.owner,),
                )
            ).fetchone()
        self.assertEqual(task["status"], "cancelled")
        self.assertIsNotNone(task["revoked_at"])
        self.assertEqual(task["body"], "真实文稿")

    @unittest.skipUnless(FONT and FFMPEG, "Requires FFmpeg and CJK fonts.")
    async def test_manual_to_cards_to_queued_portrait_mp4_with_authenticated_previews(self):
        await self.post("generate", 0, status=409)
        self.assertEqual(len(self.calls), 0)
        edited = await self.client.patch(
            self.path,
            json={
                "title": "测试",
                "body": "核对问题。" * 48,
                "video_script": "从今天开始记录。",
                "expected_revision": 0,
                "media_type": "image_set",
            },
        )
        self.assertEqual(edited.status_code, 200, edited.text)
        await self.post("approve", 1, status=409)
        cards = await self.post("render", 1, kind="image_set")
        self.assertGreater(len(cards["assets"]), 1)
        url = "http://testserver" + cards["assets"][0]["url"]
        preview = await self.client.get(url)
        self.assertEqual(preview.headers["content-type"], "image/png")
        self.assertEqual(len(preview.content), int(preview.headers["content-length"]))
        with Image.open(BytesIO(preview.content)) as image:
            self.assertEqual(image.size, (1080, 1350))
        self.assertEqual((await self.client.get(url, headers={"Authorization": "Bearer bad"})).status_code, 401)
        self.cfg.app_user_id = self.other
        self.assertEqual((await self.client.get(self.path)).status_code, 404)
        self.assertEqual((await self.client.get("drafts")).json(), [])
        self.assertEqual((await self.client.get(url)).status_code, 404)
        self.cfg.app_user_id = self.owner
        job = await self.post("render/queue", 2, status=202, kind="video", ratio="9:16")
        self.assertEqual(await run_render_jobs(self.app), 1)
        completed = (await self.client.get("studio-jobs/" + job["id"])).json()
        self.assertEqual(completed["status"], "completed", completed)
        movie = completed["result"]
        self.assertEqual(movie["current_revision"], 3)
        self.assertEqual((await self.client.get(url)).status_code, 404)
        assets = {asset["kind"]: asset for asset in movie["assets"]}
        self.assertEqual(set(assets), {"video", "cover", "subtitle"})
        self.assertEqual(assets["video"]["width"], 720)
        self.assertEqual(assets["video"]["height"], 1280)
        self.assertEqual(
            (await self.client.get("http://testserver" + assets["video"]["url"])).content[4:8], b"ftyp"
        )
        self.assertIn(
            "从今天开始记录", (await self.client.get("http://testserver" + assets["subtitle"]["url"])).text
        )
        self.assertEqual((await self.post("approve", 3))["status"], "approved")
        local = next((Path(self.root) / str(self.owner) / str(UUID(self.id))).rglob("video.mp4"))
        local.write_bytes(b"tampered")
        self.assertEqual((await self.client.get("http://testserver" + assets["video"]["url"])).status_code, 409)
