"""No provider access: all Chat Completions requests use httpx.MockTransport."""
import json
import unittest
from uuid import uuid4

import httpx
from cryptography.fernet import Fernet
from pydantic import SecretStr, ValidationError

from app.llm import InvalidEndpoint, KeyUnavailable, KeyVault, OpenAICompatibleClient, Provider, normalize_base_url
from app.schemas import AccountPatch, LLMWrite

HOSTS = frozenset({"api.example.org"})
BASE = "https://api.example.org/v1"
SECRET = SecretStr("not-a-provider-key")
PROVIDER = Provider(BASE, "fixture", SECRET)


class ValidationTests(unittest.TestCase):
    def test_strict_url_policy(self):
        self.assertEqual(normalize_base_url(" HTTPS://Api.Example.org:443/v1/ ", HOSTS), BASE)
        for url in (
            "http://api.example.org/v1", "https://api.example.org.evil.test/v1",
            "https://api.example.org@other.example.org/v1", "https://u:p@api.example.org/v1",
            "https://api.example.org:8443/v1", "https://127.0.0.1/v1",
            "https://api.example.org/v1?secret=abc", "https://api.example.org/v1#not-api",
            "https://api.example.org/../other", "https://api.example.org/v1/%2e%2e",
        ):
            with self.subTest(url=url), self.assertRaises(InvalidEndpoint):
                normalize_base_url(url, HOSTS)

    def test_key_binds_owner_scenario_and_destination(self):
        uid = uuid4()
        vault = KeyVault(SecretStr(Fernet.generate_key().decode()))
        token = vault.seal(SECRET, uid, "copy", BASE)
        self.assertNotIn(SECRET.get_secret_value(), token)
        self.assertEqual(vault.open(token, uid, "copy", BASE), SECRET)
        for owner, scenario, endpoint in (
            (uuid4(), "copy", BASE), (uid, "vision", BASE), (uid, "copy", BASE + "/other")
        ):
            with self.assertRaises(KeyUnavailable):
                vault.open(token, owner, scenario, endpoint)

    def test_nulls_invalid_keys_and_duplicate_keywords_are_rejected(self):
        for bad in ({"auth_status": "connected"}, {"handle": None}, {}, {"keywords": ["AI", "ai", "文案"]}):
            with self.assertRaises(ValidationError):
                AccountPatch.model_validate(bad)
        with self.assertRaises(ValidationError):
            LLMWrite(base_url=BASE, model="test", api_key="bad key")
        self.assertIsNone(LLMWrite(base_url=BASE, model="test", api_key=" ").api_key)


class ClientTests(unittest.IsolatedAsyncioTestCase):
    async def probe(self, handle):
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as http:
            return await OpenAICompatibleClient(http, HOSTS).probe(PROVIDER)

    async def test_request_and_response(self):
        def handle(req):
            self.assertEqual(str(req.url), BASE + "/chat/completions")
            self.assertEqual(req.headers["Authorization"], "Bearer " + SECRET.get_secret_value())
            body = json.loads(req.content)
            self.assertEqual(body["model"], "fixture")
            self.assertEqual(body["max_completion_tokens"], 64)
            return httpx.Response(200, json={"choices": [{"message": {"content": "private"}}]})

        result = await self.probe(handle)
        self.assertTrue(result.ok)
        self.assertNotIn("private", result.message)

    async def test_old_compatible_budget(self):
        calls = []

        def handle(req):
            calls.append(json.loads(req.content))
            if len(calls) == 1:
                return httpx.Response(400, text="unknown max_completion_tokens")
            return httpx.Response(200, json={"choices": [{"message": {"content": "OK"}}]})

        self.assertTrue((await self.probe(handle)).ok)
        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[1]["max_tokens"], 64)

    async def test_no_redirect_or_secret_reflection(self):
        for status in (301, 307, 400, 401, 403, 429, 503):
            with self.subTest(status=status):
                calls = []

                def handle(req):
                    calls.append(req)
                    return httpx.Response(
                        status, text=SECRET.get_secret_value(), headers={"Location": "https://other.example.org"}
                    )

                result = await self.probe(handle)
                self.assertFalse(result.ok)
                self.assertNotIn(SECRET.get_secret_value(), result.message)
                self.assertEqual(len(calls), 1)

    async def test_bad_response_and_timeout(self):
        def timeout(_):
            raise httpx.ReadTimeout("private")

        for handle in (timeout, lambda _: httpx.Response(200, text="private"), lambda _: httpx.Response(200, json={})):
            result = await self.probe(handle)
            self.assertFalse(result.ok)
            self.assertNotIn("private", result.message)
