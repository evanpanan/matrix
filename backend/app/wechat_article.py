"""Offline WeChat handoff; approved text is data, never HTML or a URL to fetch."""
from __future__ import annotations

from html import escape

BODY_STYLE = (
    "margin:0;color:#263448;font-size:16px;line-height:1.85;"
    "letter-spacing:.035em;white-space:pre-wrap;overflow-wrap:anywhere;"
    "word-break:break-word;text-align:left"
)


def _text(value: str) -> str:
    # The original (including CR/LF) remains in the plain-text ZIP files.
    return escape(value, quote=True).replace("\r\n", "\n").replace("\r", "\n").replace("\n", "<br>")


def article_html(title: str, body: str) -> str:
    """Static, standalone UTF-8 article preview. No account data, embeds or active markup."""
    return (
        '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'
        '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; '
        "base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'\">"
        '<meta name="referrer" content="no-referrer">'
        '<meta name="format-detection" content="telephone=no,email=no,address=no,date=no,url=no">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        '<title>公众号排版预览</title></head>'
        '<body style="margin:0;background:#fff;font-family:system-ui,sans-serif">'
        '<article style="max-width:660px;margin:0 auto;padding:36px 20px 64px">'
        '<h1 style="margin:0 0 28px;font-size:24px;font-weight:650;line-height:1.5;color:#0f172a;'
        'white-space:pre-wrap;overflow-wrap:anywhere">'
        + _text(title)
        + '</h1><p style="' + BODY_STYLE + '">'
        + _text(body)
        + '</p></article></body></html>'
    )
