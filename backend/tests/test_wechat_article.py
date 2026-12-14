"""Structural safety and fidelity of the local, offline HTML handoff."""
import unittest
from html.parser import HTMLParser

from app.wechat_article import article_html


class _Article(HTMLParser):
    def __init__(self):
        super().__init__()
        self.tags = []
        self.attributes = []
        self.sections = {"p": "", "h1": ""}
        self.section = None

    def handle_starttag(self, tag, attrs):
        self.tags.append(tag)
        self.attributes.extend(attrs)
        if tag in self.sections:
            self.section = tag
        if tag == "br":
            self.sections[self.section] += "\n"

    def handle_endtag(self, tag):
        if self.section == tag:
            self.section = None

    def handle_data(self, data):
        if self.section:
            self.sections[self.section] += data


class WeChatArticleTests(unittest.TestCase):
    def test_inert_offline_html_for_approved_text(self):
        title = '测试 </h1><meta http-equiv="refresh" content="0;url=https://invalid.example">'
        body = (
            '  首段 & 中文\r\n\r\n第二段  \t🎵\n'
            '<img src="https://invalid.example/p" onerror="alert(1)">\n'
            '<style>body{background:url(//invalid.example)}</style>'
            '</p><script>alert(1)</script><video autoplay src="https://invalid.example/v"></video>\r'
            '<a href="javascript:alert(1)">点我</a>&lt;svg/onload=bad&gt;'
        )
        doc = article_html(title, body)
        parsed = _Article()
        parsed.feed(doc)
        self.assertEqual(parsed.sections["h1"], title)
        self.assertEqual(parsed.sections["p"], body.replace("\r\n", "\n").replace("\r", "\n"))
        self.assertEqual(set(parsed.tags), {
            "html", "head", "meta", "title", "body", "article", "h1", "p", "br"
        })
        self.assertEqual(parsed.tags.count("p"), 1)
        self.assertEqual(parsed.tags.count("h1"), 1)
        self.assertEqual(parsed.tags.count("meta"), 5)
        for key, value in parsed.attributes:
            self.assertIn(key, {"lang", "charset", "http-equiv", "content", "name", "style"})
            self.assertNotIn("invalid.example", value)
        self.assertIn("default-src 'none'", doc)
        self.assertIn("base-uri 'none'", doc)
        self.assertIn("form-action 'none'", doc)
        self.assertIn('content="no-referrer"', doc)

    def test_escaped_entities_and_spaces_are_not_reinterpreted(self):
        body = "&amp; &lt; #链接  / ' \"\n    一  二\n\n  "
        parsed = _Article()
        parsed.feed(article_html("项目", body))
        self.assertEqual(parsed.sections, {"h1": "项目", "p": body})
