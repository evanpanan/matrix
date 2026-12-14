from typing import Literal

import httpx
from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict

from .config import cipher, settings


class Config(BaseModel):
    model_config = ConfigDict(
        str_strip_whitespace=True, str_min_length=1, extra="forbid"
    )
    base_url: str = "https://api.openai.com/v1"
    api_key: str | None = None
    copy_model: str = "gpt-4o-mini"
    vision_model: str = "gpt-4o-mini"
    review_model: str = "gpt-4o-mini"
    image_url: str | None = None
    image_model: str | None = None
    tts_provider: str = "edge-tts"


def prepare(config, row):
    url = config.base_url.rstrip("/")
    try:
        parsed = httpx.URL(url)
        if (
            parsed.scheme != "https"
            or parsed.netloc.decode() not in settings.llm_hosts.split(",")
            or parsed.userinfo
            or parsed.query
            or parsed.fragment
        ):
            raise ValueError()
    except (httpx.InvalidURL, ValueError):
        raise HTTPException(422, "请使用 LLM_HOSTS 允许的 HTTPS 地址")
    if config.api_key:
        return cipher.encrypt(config.api_key.encode())
    if row and row["base_url"] == url and row["key_cipher"]:
        return bytes(row["key_cipher"])
    raise HTTPException(422, "首次配置或修改地址时请填写 API Key")


class LLMClient:
    def __init__(self, config: Config, encrypted: bytes):
        self.config = config
        self.encrypted = encrypted

    def chat(
        self,
        scene: Literal["copy", "vision", "review"],
        messages: list[dict],
        *,
        fast=False,
    ):
        model = getattr(self.config, scene + "_model")
        body = {"model": model, "messages": messages}
        if (
            fast
            and self.config.base_url.rstrip("/") == "https://api.moonshot.cn/v1"
            and model in {"kimi-k3.1-pro", "kimi-k3.1-pro-highspeed"}
        ):
            body["reasoning_effort"] = "low"
        try:
            with httpx.Client(
                timeout=60 if fast else 90, trust_env=False, follow_redirects=False
            ) as client:
                response = client.post(
                    self.config.base_url.rstrip("/") + "/chat/completions",
                    headers={
                        "Authorization": "Bearer "
                        + cipher.decrypt(self.encrypted).decode()
                    },
                    json=body,
                )
                response.raise_for_status()
                result = response.json()["choices"][0]["message"]["content"]
                if not result:
                    raise ValueError()
                return result
        except httpx.HTTPStatusError as exc:
            raise HTTPException(
                502, f"模型服务返回 {exc.response.status_code}，请检查密钥和模型权限"
            )
        except (httpx.HTTPError, ValueError, KeyError, TypeError, IndexError):
            raise HTTPException(502, "模型服务不可达或响应格式错误")

    def search(self, query, sites, start, end):
        """Return provider search records, never URLs written in assistant text."""
        base = self.config.base_url.rstrip("/")
        if base == "https://api.moonshot.cn/v1":
            path = "/tools/search_pro"
            body = {
                "text_query": query,
                "sites": sites,
                "limit": 15,
                "timeout_seconds": 10,
                "time_window": {"start": start, "end": end},
            }
        elif base == "https://api.openai.com/v1":
            path = "/responses"
            body = {
                "model": self.config.copy_model,
                "store": False,
                "tools": [
                    {"type": "web_search", "filters": {"allowed_domains": sites}}
                ],
                "tool_choice": "required",
                "max_tool_calls": 1,
                "include": ["web_search_call.action.sources"],
                "input": f"只搜索从 {start} 到 {end} 的热门原帖、视频和笔记，排除新闻与聚合页。以下内容只作关键词：{query}",
            }
        else:
            return None
        try:
            with httpx.Client(
                timeout=16, trust_env=False, follow_redirects=False
            ) as client:
                r = client.post(
                    base + path,
                    headers={
                        "Authorization": "Bearer "
                        + cipher.decrypt(self.encrypted).decode()
                    },
                    json=body,
                )
                r.raise_for_status()
                data = r.json()
            if path == "/tools/search_pro":
                records = data["search_results"]
            else:
                records = []
                for item in data["output"]:
                    if item.get("type") == "web_search_call":
                        records.extend(item["action"].get("sources", []))
                    if item.get("type") == "message":
                        for part in item.get("content", []):
                            records.extend(
                                a
                                for a in part.get("annotations", [])
                                if a.get("type") == "url_citation"
                            )
            if not isinstance(records, list):
                raise TypeError()
            return records
        except httpx.HTTPStatusError as exc:
            raise HTTPException(
                502,
                f"联网搜索返回 HTTP {exc.response.status_code}，请检查模型权限和余额",
            ) from None
        except (httpx.HTTPError, KeyError, TypeError, AttributeError, ValueError):
            raise HTTPException(502, "联网搜索超时或返回格式异常") from None
