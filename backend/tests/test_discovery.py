import asyncio
import os
from unittest import TestCase
from unittest.mock import patch

import httpx

from app.discovery import (
    Search,
    discover,
    dy_chart,
    ideas,
    keywords,
    sources,
    x_chart,
    xhs_mcp,
)


class DiscoveryTests(TestCase):
    def test_boards(self):
        _, dy = dy_chart({"data": {"word_list": [{"word": "测试", "hot_value": 15}]}})
        self.assertEqual(dy[0]["metrics"], {"热度": 15})
        _, rows = x_chart(
            '<h3 data-timestamp=1788888888>date</h3><ol class=trend-card__list><li><a href="/" class=trend-link>#X</a><span data-count=50></span></li></ol>'
        )
        self.assertEqual(rows[0]["metrics"], {"帖子量": 50})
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
            self.assertEqual(len(result["errors"]), 1)
            self.assertEqual(
                result["boards"][0]["items"], [{"title": "低碳出行", "rank": 7}]
            )
            self.assertFalse(
                asyncio.run(discover(Search(query="空结果")))["boards"][0]["items"]
            )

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

    def test_sources(self):
        records = [
            {"title": "test", "url": u}
            for u in [
                "https://x.com/a/status/12",
                "https://x.com/a/status/12?x=1",
                "https://x.com/search?q=a",
                "https://x.com.evil.org/a/status/12",
                "https://www.douyin.com/video/345",
                "https://www.xiaohongshu.com/explore/ab11",
                "https://news.example.com/video/456",
            ]
        ]
        records.append(
            {
                "title": "expired",
                "url": "https://x.com/a/status/13",
                "date": "2020-01-01",
            }
        )
        self.assertEqual(len(sources(records, ["x"], "2026-01-01", "2026-01-07")), 1)
        self.assertEqual(
            len(
                sources(
                    records, ["x", "douyin", "xiaohongshu"], "2026-01-01", "2026-01-07"
                )
            ),
            3,
        )

    def test_citations(self):
        ref = {"url": "https://x.com/a/status/12"}
        data = {
            "ideas": [
                {
                    "title": str(n),
                    "angle": "angle",
                    "hook": "hook",
                    "source": n,
                    "url": "https://fake.invalid",
                }
                for n in [1, 0, -1, "1", True, 99]
            ]
        }
        cards = ideas(data, [ref])
        self.assertEqual(cards[0]["source"], ref)
        self.assertTrue(all(v["source"] is None for v in cards[1:]))
        self.assertNotIn("fake.invalid", str(cards))

    def test_empty(self):
        from fastapi import HTTPException

        with self.assertRaises(HTTPException):
            asyncio.run(discover(Search(query=" ", ai=True)))
        with self.assertRaises(HTTPException):
            ideas({"ideas": []}, [])

    def test_ai_route(self):
        with (
            patch("app.discovery.brainstorm", return_value={"ideas": []}) as fn,
            patch.dict(os.environ, XHS_MCP_URL=""),
        ):
            asyncio.run(discover(Search(query="定位", platform="xiaohongshu")))
            fn.assert_not_called()
            asyncio.run(discover(Search(query="定位", platform="xiaohongshu", ai=True)))
            fn.assert_called_once_with("定位", ["xiaohongshu"], [])

    def test_search_clients(self):
        from cryptography.fernet import Fernet

        with patch.dict(
            os.environ,
            DATABASE_URL="postgresql://localhost/db",
            ENCRYPTION_KEY=Fernet.generate_key().decode(),
            INTERNAL_TOKEN="local",
        ):
            from app.llm import Config, LLMClient, cipher
        with patch("app.llm.httpx.Client") as client:
            post = client.return_value.__enter__.return_value.post
            key = cipher.encrypt(b"test-only")

            def run(url):
                return LLMClient(Config(base_url=url), key).search(
                    "主题", ["x.com"], "2026-01-01", "2026-01-07"
                )

            self.assertIsNone(run("https://api.deepseek.com"))
            post.assert_not_called()
            post.return_value.json.return_value = {"search_results": []}
            self.assertEqual(run("https://api.moonshot.cn/v1"), [])
            self.assertEqual(post.call_args.kwargs["json"]["sites"], ["x.com"])
            self.assertEqual(
                post.call_args.args[0], "https://api.moonshot.cn/v1/tools/search_pro"
            )
            post.return_value.json.return_value = {
                "output": [
                    {
                        "type": "message",
                        "content": [
                            {
                                "text": "https://fake.invalid",
                                "annotations": [
                                    {
                                        "type": "url_citation",
                                        "title": "test",
                                        "url": "https://x.com/a/status/12",
                                    }
                                ],
                            }
                        ],
                    }
                ]
            }
            self.assertEqual(run("https://api.openai.com/v1")[0]["title"], "test")

    def test_streaming_lookup(self):
        import json
        from types import SimpleNamespace

        from app.discovery import events

        service = SimpleNamespace(
            config=SimpleNamespace(base_url="https://api.moonshot.cn/v1")
        )

        async def run():
            return [
                json.loads(e)
                async for e in events(
                    Search(query="主题", ai=True, platform="xiaohongshu")
                )
            ]

        with (
            patch("app.discovery.lookup", return_value=(service, [], [], None)),
            patch("app.discovery.brainstorm") as gen,
            patch.dict(os.environ, XHS_MCP_URL=""),
        ):
            result = asyncio.run(run())
            gen.assert_not_called()
            self.assertEqual(result[-1]["stage"], "done")
            self.assertTrue(any("sources" in r for r in result))

    def test_media(self):
        from app.discovery import media_kind, social_counts

        self.assertEqual(
            media_kind("douyin", "https://www.douyin.com/video/12", ""), "视频"
        )
        self.assertEqual(
            media_kind("douyin", "https://www.douyin.com/note/12", ""), "图文"
        )
        self.assertEqual(media_kind("x", "https://x.com/test/status/1", ""), "文字")
        self.assertEqual(
            social_counts("点赞：123 评论：4"), {"点赞": "123", "评论": "4"}
        )
        self.assertEqual(social_counts("热门"), {})

    def test_youtube(self):
        import json

        from app.discovery import youtube_rows

        def result(vid, age, count):
            return '"videoRenderer":' + json.dumps(
                {
                    "videoId": vid,
                    "title": {"runs": [{"text": "测试"}]},
                    "publishedTimeText": {"simpleText": age},
                    "viewCountText": {"simpleText": count},
                }
            )

        html = (
            result("11111111111", "3d ago", "201 views")
            + result("22222222222", "1 year ago", "2,000 views")
            + result("33333333333", "1 day ago", "1,001 views")
        )
        items = youtube_rows(html)
        self.assertEqual([x["metrics"]["播放"] for x in items], [1001, 201])

    def test_picture_search_skips_video_requests(self):
        import json
        from types import SimpleNamespace

        from app.discovery import events

        service = SimpleNamespace(
            config=SimpleNamespace(base_url="https://api.moonshot.cn/v1")
        )

        async def run():
            return [
                json.loads(e)
                async for e in events(Search(query="主题", ai=True, pictures=True))
            ]

        with (
            patch(
                "app.discovery.lookup", return_value=(service, [], [], None)
            ) as search,
            patch("app.discovery.youtube") as youtube,
            patch("app.discovery.discover", return_value={"boards": []}),
        ):
            result = asyncio.run(run())
            youtube.assert_not_called()
            self.assertTrue(search.call_args.args[-1])
            self.assertEqual(result[-1]["stage"], "done")
