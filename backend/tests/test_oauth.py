import unittest
from urllib.parse import parse_qs,urlsplit
from unittest.mock import patch

import httpx

from app.oauth import _authorize_url,_local_origin,exchange


class OAuthTests(unittest.IsolatedAsyncioTestCase):
    def test_local_only_redirect(self):
        self.assertEqual(_local_origin("http://127.0.0.1:8000"),"http://127.0.0.1:8000")
        for value in ("https://example.org:8000","http://localhost@evil.test:8000",
                      "http://127.0.0.1:8000/untrusted","http://127.0.0.1:8000/?state=x","http://localhost"):
            with self.subTest(value=value),self.assertRaises(ValueError):
                _local_origin(value)

    async def test_x_pkce_exchange_is_server_side(self):
        callback="http://127.0.0.1:8000/api/v1/oauth/callback/x"
        verifier="safe-fixture-verifier"
        q=parse_qs(urlsplit(_authorize_url("x","fixture_client","fixture_state",verifier,callback)).query)
        self.assertEqual(q["code_challenge_method"],["S256"])
        self.assertNotIn(verifier,str(q))
        def accept(r):
            self.assertEqual(str(r.url),"https://api.x.com/2/oauth2/token")
            self.assertTrue(r.headers["Authorization"].startswith("Basic "))
            body=parse_qs(r.content.decode())
            self.assertEqual(body["redirect_uri"],[callback])
            self.assertEqual(body["code_verifier"],[verifier])
            self.assertNotIn("client_secret",body)
            return httpx.Response(200,json={"access_token":"fake-token","expires_in":7200,"scope":"tweet.read tweet.write users.read"})
        token,_=await exchange("x","fixture_client","fixture-secret",{"redirect_uri":callback,"code_verifier":verifier},
                               "fixture-code",transport=httpx.MockTransport(accept))
        self.assertEqual(token,"fake-token")

    async def test_missing_scope_fails_closed(self):
        callback="http://127.0.0.1:8000/api/v1/oauth/callback/reddit"
        transport=httpx.MockTransport(lambda _:httpx.Response(
            200,json={"access_token":"fake-token","expires_in":3600,"scope":"identity read"}
        ))
        with self.assertRaisesRegex(ValueError,"scopes"):
            await exchange("reddit","fixture_client","fixture-secret",{"redirect_uri":callback,"code_verifier":""},
                           "fixture-code",transport=transport)
