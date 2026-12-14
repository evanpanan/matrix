from unittest import TestCase
from unittest.mock import patch

import httpx
from fastapi import FastAPI
from fastapi.testclient import TestClient
from app.discovery import router

app = FastAPI()
app.include_router(router)


class DiscoveryTests(TestCase):
    def test_no_account_and_no_model(self):
        xml = b"""<rss><channel><item><title>Title - Source</title><source>Source</source>
        <link>https://example.org/news</link></item><item><title>Title</title>
        <link>https://example.org/duplicate</link></item>
        <item><title>Unsafe</title><link>javascript:void(0)</link></item></channel></rss>"""
        with (
            TestClient(app) as c,
            patch(
                "httpx.Client.get",
                return_value=httpx.Response(
                    200,
                    request=httpx.Request("GET", "https://news.google.com"),
                    content=xml,
                ),
            ),
        ):
            for q, term in [("马斯克", "马斯克"), ("专注新能源汽车资讯", "新能源汽车")]:
                r = c.post("/studio/discover", json={"query": q})
                self.assertEqual(r.json()["terms"], [term])
                self.assertEqual(len(r.json()["items"]), 1)
                self.assertEqual(r.json()["items"][0]["title"], "Title")
            self.assertEqual(
                c.post("/studio/discover", json={"query": "  "}).status_code, 422
            )

    def test_no_fake_fallback(self):
        with (
            TestClient(app) as c,
            patch("httpx.Client.get", side_effect=httpx.ReadTimeout("offline")),
        ):
            self.assertEqual(
                c.post("/studio/discover", json={"query": "马斯克"}).status_code, 503
            )
