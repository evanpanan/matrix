"""Offline OAuth protocol checks + disposable PostgreSQL race/integration tests."""
import asyncio
import os
import unittest
from datetime import UTC, datetime, timedelta
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import httpx
from tests import test_distribution as fixtures

from app import oauth_refresh
from app.analytics_poll import run_due_metrics
from app.oauth import _authorize_url, _frontend_result, _redirect_uri
from app.oauth_tokens import request_tokens


class ProtocolTests(unittest.IsolatedAsyncioTestCase):
    def test_consent_requires_explicit_opt_in_for_all_providers(self):
        for site in ("x", "youtube", "reddit"):
            for offline in (False, True):
                url = _authorize_url(site, "cid", "state", "verifier", "https://site.example", offline=offline)
                query = parse_qs(urlsplit(url).query)
                self.assertEqual("offline.access" in query["scope"][0].split(), site == "x" and offline)
                self.assertEqual(query.get("access_type") == ["offline"], site == "youtube" and offline)
                self.assertEqual(query.get("duration") == ["permanent"], site == "reddit" and offline)

    def test_operator_origin_is_strict_and_supersedes_local_redirects(self):
        for origin in ("https://matrix.example.com", "https://a.org:8443"):
            with patch.dict(os.environ, {"OPERATOR_ORIGIN": origin,
                                         "OAUTH_CALLBACK_ORIGIN": "http://localhost:8000",
                                         "OAUTH_FRONTEND_ORIGIN": "http://localhost:3000"}):
                self.assertEqual(_redirect_uri("x"), origin + "/api/v1/oauth/callback/x")
                self.assertEqual(_frontend_result("failed").headers["location"], origin + "/accounts?oauth=failed")
        for suffix in ("localhost", "localhost.example.org", "127.0.0.1", "user@a.org", "a.org/#",
                       "a.org/", "a.org:443", "a.org:0", "a.org:08", "a.org:99999", "a.org?abc", "A.org"):
            with patch.dict(os.environ, {"OPERATOR_ORIGIN": "https://" + suffix}):
                with self.assertRaises(ValueError):
                    _redirect_uri("x")

    async def test_correct_secret_transport_and_nonrotating_refresh(self):
        for site, secret, endpoint in [
            ("x", "", "https://api.x.com/2/oauth2/token"),
            ("x", "x-secret", "https://api.x.com/2/oauth2/token"),
            ("reddit", "reddit-secret", "https://www.reddit.com/api/v1/access_token"),
            ("youtube", "yt-secret", "https://oauth2.googleapis.com/token"),
        ]:
            def handler(req):
                self.assertEqual(str(req.url), endpoint)
                body = parse_qs(req.content.decode())
                self.assertEqual(body["refresh_token"], ["test-rotate"])
                self.assertEqual(body["grant_type"], ["refresh_token"])
                if site == "youtube" or not secret:
                    self.assertEqual(body["client_id"], ["cid"])
                    self.assertNotIn("authorization", req.headers)
                    if secret:
                        self.assertEqual(body["client_secret"], [secret])
                else:
                    self.assertTrue(req.headers["authorization"].startswith("Basic "))
                    self.assertNotIn("client_secret", body)
                return httpx.Response(200, json={"access_token": "new-token", "expires_in": 3600})
            result = await request_tokens(site, "cid", secret, offline=True,
                                          form={"grant_type": "refresh_token", "refresh_token": "test-rotate"},
                                          transport=httpx.MockTransport(handler))
            self.assertIsNone(result.refresh)
            self.assertNotIn("new-token", repr(result))

    async def test_reduced_scope_invalid_lifetime_or_bad_secret_rejected(self):
        for edit in [{"scope": "tweet.read tweet.write users.read"}, {"scope": []}, {"refresh_token": ""},
                     {"token_type": "basic"}, {"expires_in": 0}, {"expires_in": True}, {"error": "invalid_grant"}]:
            with self.assertRaises(ValueError):
                await request_tokens("x", "cid", "", offline=True, form={},
                                     transport=httpx.MockTransport(lambda req: httpx.Response(200, json={
                                         "access_token": "tok", "expires_in": 3600, **edit,
                                     })))


@unittest.skipUnless(fixtures.DSN, "Set TEST_DATABASE_URL to a migrated disposable PostgreSQL database.")
class RenewalTests(unittest.IsolatedAsyncioTestCase):
    cleanup = fixtures.DistributionTests.cleanup
    payload = fixtures.DistributionTests.payload
    submit = fixtures.DistributionTests.submit

    async def asyncSetUp(self):
        await fixtures.DistributionTests.asyncSetUp(self)
        self.enterContext(patch.dict(os.environ, {"OAUTH_X_CLIENT_ID": "fixture-client", "OAUTH_X_CLIENT_SECRET": "",
                                                 "OPERATOR_ORIGIN": "", "ANALYTICS_API_ENABLED": "true"}))
        self.transport = self.app.state.publisher_transport
        self.rotations = []
        self.calls = []
        self.identity = "1000"
        self.mode = None
        self.started, self.release = asyncio.Event(), asyncio.Event()

    async def provider(self, req):
        self.calls.append(req.url.path)
        self.assertEqual(req.url.host, "api.x.com")
        if req.url.path == "/2/oauth2/token":
            form = parse_qs(req.content.decode())
            result = {"access_token": "test-access", "expires_in": 3600,
                      "refresh_token": "test-refresh", "refresh_token_expires_in": 86400 * 10}
            if form["grant_type"] == ["refresh_token"]:
                self.rotations.append(form["refresh_token"][0])
                if self.mode == "pause":
                    self.started.set()
                    await asyncio.wait_for(self.release.wait(), 4)
                if self.mode == "timeout":
                    raise httpx.ReadTimeout("fixture uncertain exchange")
                result = {"access_token": "new-access", "expires_in": 3600}
                if self.mode != "same":
                    result["refresh_token"] = "rotated-secret"
            return httpx.Response(200, json=result)
        if req.url.path == "/2/users/me":
            return httpx.Response(200, json={"data": {"id": self.identity, "username": "demo"}})
        self.assertEqual(req.headers["authorization"], "Bearer new-access")
        if req.url.path == "/2/tweets/123456":
            return httpx.Response(200, json={"data": {"id": "123456", "public_metrics": {"like_count": 22}}})
        self.assertEqual(req.url.path, "/2/tweets")
        self.posts += 1
        return httpx.Response(201, json={"data": {"id": "123456"}})

    async def consent(self, offline=True):
        start = await self.api.post(f"accounts/{self.account}/oauth/start", json={"offline_access": offline})
        self.assertEqual(start.status_code, 200, start.text)
        state = parse_qs(urlsplit(start.json()["authorization_url"]).query)["state"][0]
        path = "oauth/callback/x?state=" + state + "&code=test-code"
        result = await self.api.get(path)
        self.assertEqual(result.status_code, 303)
        self.assertTrue(result.headers["location"].endswith("?oauth=connected"))
        self.assertTrue((await self.api.get(path)).headers["location"].endswith("?oauth=failed"))
        connection = await self.api.get(self.path)
        self.assertEqual(connection.json()["refresh_enabled"], offline)
        self.assertNotIn("test-refresh", connection.text)
        self.assertNotIn("test-access", connection.text)
        self.assertNotIn("fingerprint", connection.text)

    async def dbrow(self):
        async with self.pool.connection() as c:
            return await (await c.execute("SELECT * FROM social_authorizations WHERE user_id=%s", (self.uid,))).fetchone()

    async def expire(self):
        async with self.pool.connection() as c:
            await c.execute("UPDATE social_accounts SET auth_expires_at=now()-interval '1 hour' WHERE user_id=%s",
                            (self.uid,))
            await c.execute("UPDATE social_authorizations SET expires_at=now()-interval '1 hour' WHERE user_id=%s",
                            (self.uid,))

    async def test_access_only_never_stores_unsolicited_refresh_or_permits_late_schedule(self):
        await self.consent(False)
        self.assertIsNone((await self.dbrow())["refresh_token_ciphertext"])
        task = self.payload(True, scheduled_at=(datetime.now(UTC) + timedelta(days=1)).isoformat())
        self.assertEqual((await self.api.post("schedule", json=task)).status_code, 409)
        await self.consent()
        self.assertEqual((await self.api.post("schedule", json=task)).status_code, 201)
        self.assertFalse(self.rotations)

    async def test_rotate_before_sending_and_collect_later_with_new_token(self):
        await self.consent()
        grant = await self.dbrow()
        self.assertNotIn("test-refresh", str(grant))
        self.assertNotIn("test-access", str(grant))
        await self.expire()
        await self.submit(self.payload(True))
        await asyncio.gather(self.api.post("schedule/run"), self.api.post("schedule/run"))
        self.assertEqual(self.posts, 1)
        self.assertEqual(self.rotations, ["test-refresh"])
        rotated = await self.dbrow()
        self.assertNotIn("rotated-secret", str(rotated))
        self.assertNotEqual(grant["secret_ref"], rotated["secret_ref"])
        self.assertEqual(grant["refresh_expires_at"], rotated["refresh_expires_at"])
        async with self.pool.connection() as c:
            await c.execute("UPDATE publish_tasks SET published_at=now()-interval '25 hours' WHERE user_id=%s",
                            (self.uid,))
        await self.expire()
        with patch.dict(os.environ, {"ANALYTICS_API_ENABLED": "false"}):
            self.assertEqual(await run_due_metrics(self.pool, self.cfg, transport=self.transport), 0)
        self.assertEqual(self.rotations, ["test-refresh"])
        self.assertEqual(await run_due_metrics(self.pool, self.cfg, transport=self.transport), 1)
        self.assertEqual(self.rotations, ["test-refresh", "rotated-secret"])
        self.assertEqual((await self.api.get("analytics")).json()["totals"]["likes"], 22)

    async def test_nonrotating_grant_and_rebind_as_manual(self):
        self.mode = "same"
        await self.consent()
        for _ in range(2):
            await self.expire()
            async with self.pool.connection() as c:
                ticket = await oauth_refresh.reserve(c, self.uid, self.account, self.cfg)
            self.assertTrue(await oauth_refresh.renew(self.pool, self.cfg, ticket, transport=self.transport))
        self.assertEqual(self.rotations, ["test-refresh"] * 2)
        await self.api.put(self.path, json={"access_token": "manual"})
        self.assertIsNone((await self.dbrow())["refresh_token_ciphertext"])

    async def test_concurrent_disconnect_during_exchange_cancels_without_rebinding(self):
        await self.consent()
        await self.expire()
        await self.submit(self.payload(True))
        self.mode = "pause"
        dispatch = asyncio.create_task(self.api.post("schedule/run"))
        await asyncio.wait_for(self.started.wait(), 4)
        self.assertTrue((await self.api.get(self.path)).json()["refresh_pending"])
        self.assertEqual((await self.api.delete(self.path)).status_code, 204)
        self.release.set()
        await dispatch
        self.assertEqual(self.posts, 0)
        self.assertIsNone(await self.dbrow())
        self.assertEqual(self.calls.count("/2/users/me"), 1)
        self.assertEqual((await self.api.get("schedule")).json()[0]["status"], "cancelled")

    async def test_reapproval_guard_after_exchange(self):
        await self.consent()
        await self.expire()
        await self.submit(self.payload(True))
        self.mode = "pause"
        dispatch = asyncio.create_task(self.api.post("schedule/run"))
        await asyncio.wait_for(self.started.wait(), 4)
        async with self.pool.connection() as c:
            await c.execute("UPDATE draft_approvals SET revoked_at=now() WHERE user_id=%s", (self.uid,))
        self.release.set()
        await dispatch
        self.assertEqual(self.posts, 0)
        self.assertEqual((await self.api.get("schedule")).json()[0]["status"], "failed")

    async def test_timeout_or_identity_change_requires_reauth_no_replay(self):
        for failure in ("timeout", "identity"):
            self.mode = failure
            await self.consent()
            await self.expire()
            if failure == "identity":
                self.identity = "2000"
            await self.submit(self.payload(True))
            before = len(self.rotations)
            await self.api.post("schedule/run")
            await self.api.post("schedule/run")
            self.assertEqual(self.posts, 0)
            self.assertEqual(len(self.rotations), before + 1)
            self.assertEqual((await self.api.get(self.path)).json()["auth_status"], "expired")
            self.assertIsNone((await self.dbrow())["refresh_token_ciphertext"])

    async def test_crashed_worker_does_not_replay_uncertain_grant(self):
        await self.consent()
        await self.expire()
        await self.submit(self.payload(True))
        async with self.pool.connection() as c:
            await c.execute("""UPDATE social_authorizations SET refresh_lease=gen_random_uuid(),
                               refresh_started_at=now()-interval '5 minutes' WHERE user_id=%s""", (self.uid,))
        await self.api.post("schedule/run")
        self.assertFalse(self.rotations)
        self.assertFalse(self.posts)
        self.assertFalse((await self.api.get(self.path)).json()["refresh_enabled"])
        self.assertIsNone((await self.dbrow())["refresh_token_ciphertext"])

    async def test_scope_or_client_mismatch_cannot_authorize_offline_task(self):
        await self.consent()
        await self.expire()
        with patch.dict(os.environ, {"OAUTH_X_CLIENT_ID": "different"}):
            self.assertFalse((await self.api.get(self.path)).json()["refresh_enabled"])
            self.assertEqual((await self.api.post("schedule", json=self.payload(True))).status_code, 409)
        async with self.pool.connection() as c:
            await c.execute("UPDATE social_authorizations SET scopes='{tweet.read}' WHERE user_id=%s", (self.uid,))
        self.assertEqual((await self.api.post("schedule", json=self.payload(True))).status_code, 409)
        self.assertFalse(self.rotations)

    async def test_rebinding_during_refresh_never_restores_old_grant(self):
        await self.consent()
        await self.expire()
        self.mode = "pause"
        async with self.pool.connection() as c:
            ticket = await oauth_refresh.reserve(c, self.uid, self.account, self.cfg)
        operation = asyncio.create_task(oauth_refresh.renew(self.pool, self.cfg, ticket, transport=self.transport))
        await asyncio.wait_for(self.started.wait(), 4)
        self.assertEqual((await self.api.put(self.path, json={"access_token": "manual"})).status_code, 200)
        replacement = await self.dbrow()
        self.release.set()
        self.assertFalse(await operation)
        self.assertEqual(await self.dbrow(), replacement)
        self.assertFalse((await self.api.get(self.path)).json()["refresh_enabled"])

    async def test_expired_refresh_cannot_extend_later_schedule(self):
        await self.consent()
        task = self.payload(True, scheduled_at=(datetime.now(UTC) + timedelta(days=12)).isoformat())
        self.assertEqual((await self.api.post("schedule", json=task)).status_code, 409)
        self.assertFalse(self.rotations)
