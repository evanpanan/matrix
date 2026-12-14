import asyncio
import os
from unittest import TestCase
from unittest.mock import patch
import httpx
from app.discovery import (
    Search,
    discover,
    posts,
    dy_chart,
    x_chart,
    xhs_mcp,
    keywords,
    public_table,
)


class DiscoveryTests(TestCase):
    def test_boards(self):
        _, dy = dy_chart({"data": {"word_list": [{"word": "测试", "hot_value": 15}]}})
        self.assertEqual(dy[0]["metrics"], {"热度": 15})
        _, rows = x_chart(
            '<h3 data-timestamp=1788888888>date</h3><ol class=trend-card__list><li><a href="/" class=trend-link>#X</a><span data-count=50></span></li></ol>'
        )
        self.assertEqual(rows[0]["metrics"], {"帖子量": 50})
        _, rows = public_table(
            '2026-12-14 14:05（北京时间）<tr><td class="bl__rank num">2</td><th><a href="https://www.douyin.com/video/123">测试</a></th><td class="bl__heat num"><span>1万</span></td></tr>',
            "douyin",
        )
        self.assertEqual(rows[0]["metrics"], {"播放": "1万"})
        self.assertEqual(keywords("专注新能源汽车资讯"), ["新能源汽车"])

    def test_filter_and_partial_failure(self):
        async def mock(client, k):
            if k != "dy":
                raise ValueError()
            return {
                "source": "抖音",
                "items": [{"title": "低碳出行", "rank": 7}, {"title": "其他"}],
            }

        with patch("app.discovery.chart", mock), patch.dict(os.environ, XHS_MCP_URL=""):
            result = asyncio.run(discover(Search(query="低碳")))
            self.assertEqual(len(result["errors"]), 3)
            self.assertEqual(
                result["boards"][0]["items"], [{"title": "低碳出行", "rank": 7}]
            )
            self.assertFalse(
                asyncio.run(discover(Search(query="空结果")))["boards"][0]["items"]
            )

    def test_untrusted_url_and_unknown_counts(self):
        rows = posts(
            "x",
            {
                "data": {
                    "items": [
                        {"url": "https://x.com.evil.org/status/1", "text": "bad"},
                        {
                            "url": "https://x.com/i/status/2",
                            "text": "测试",
                            "metrics": {"likes": 0, "comments": None},
                        },
                    ]
                }
            },
        )
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["metrics"], {"点赞": 0})

    def test_mcp(self):
        async def run():
            def reply(r):
                return httpx.Response(
                    200,
                    json={
                        "data": {
                            "feeds": [
                                {
                                    "id": "123",
                                    "noteCard": {
                                        "displayTitle": "test",
                                        "interactInfo": {"likedCount": "2万"},
                                    },
                                }
                            ]
                        }
                    },
                )

            async with httpx.AsyncClient(
                transport=httpx.MockTransport(reply)
            ) as client:
                return await xhs_mcp(client, "test")

        with patch.dict(os.environ, XHS_MCP_URL="http://localhost:18060"):
            self.assertEqual(asyncio.run(run())["items"][0]["metrics"]["点赞"], "2万")

    def test_x_fallback(self):
        from datetime import datetime
        from app.discovery import CN, chart, _cache

        def respond(request):
            if request.url.host == "trends24.in":
                return httpx.Response(403)
            self.assertEqual(request.url.path, "/zh/tools/hot-search/x/")
            page = (
                datetime.now(CN).strftime("%Y-%m-%d %H:%M")
                + '（北京时间）<tr><td class="bl__rank num">1</td><th><a href="https://x.com/search?q=keyword">keyword</a></th></tr>'
            )
            return httpx.Response(200, text=page)

        async def get():
            async with httpx.AsyncClient(
                transport=httpx.MockTransport(respond)
            ) as client:
                return await chart(client, "x")

        with patch.dict(_cache, {}, clear=True):
            b = asyncio.run(get())
            self.assertEqual(b["source"], "okdata")
            self.assertEqual(b["items"][0]["metrics"], {})
