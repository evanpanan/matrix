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

    def chat(self, scene: Literal["copy", "vision", "review"], messages: list[dict]):
        model = getattr(self.config, scene + "_model")
        try:
            with httpx.Client(
                timeout=90, trust_env=False, follow_redirects=False
            ) as client:
                response = client.post(
                    self.config.base_url.rstrip("/") + "/chat/completions",
                    headers={
                        "Authorization": "Bearer "
                        + cipher.decrypt(self.encrypted).decode()
                    },
                    json={"model": model, "messages": messages},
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
