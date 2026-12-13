"""Strict provider boundary. Neither prompts nor credentials are written to logs."""
from __future__ import annotations

import asyncio
import json
import re
from dataclasses import dataclass
from time import perf_counter
from typing import Any
from urllib.parse import urlsplit
from uuid import UUID

import httpx
from cryptography.fernet import Fernet, InvalidToken
from pydantic import SecretStr

from app.schemas import ProbeResult, Scenario


class InvalidEndpoint(ValueError):
    pass


class KeyUnavailable(ValueError):
    pass


class ProviderFailure(Exception):
    """Exception messages here are static or sanitized; never reflect the upstream body."""


def normalize_base_url(raw: str, allowed_hosts: frozenset[str]) -> str:
    raw = raw.strip()
    try:
        url = urlsplit(raw)
        host = (url.hostname or "").lower()
        valid = (
            url.scheme == "https"
            and host in allowed_hosts
            and url.netloc.lower() in (host, host + ":443")
            and not any(ch.isspace() or ord(ch) < 32 for ch in raw)
            and not any(ch in raw for ch in "?#\\")
            and re.fullmatch(r"[a-zA-Z0-9_./~+:-]*", url.path)
            and "//" not in url.path
            and not any(p in (".", "..") for p in url.path.split("/"))
        )
    except ValueError:
        valid = False
    if not valid:
        raise InvalidEndpoint("仅支持允许列表内的 HTTPS 地址（443 端口），请检查服务地址和 LLM_ALLOWED_HOSTS。")
    return f"https://{host}{url.path.rstrip('/')}"


@dataclass(frozen=True)
class Provider:
    base_url: str
    model: str
    api_key: SecretStr


class KeyVault:
    """Authenticate owner, scenario and endpoint together with the encrypted key."""

    def __init__(self, master: SecretStr) -> None:
        self._cipher = Fernet(master.get_secret_value())

    def seal(self, value: SecretStr, user_id: UUID, scenario: Scenario, base_url: str) -> str:
        envelope = json.dumps([str(user_id), scenario, base_url, value.get_secret_value()])
        return self._cipher.encrypt(envelope.encode()).decode()

    def open(self, ciphertext: str, user_id: UUID, scenario: Scenario, base_url: str) -> SecretStr:
        try:
            envelope = json.loads(self._cipher.decrypt(ciphertext.encode()))
            if len(envelope) != 4 or envelope[:3] != [str(user_id), scenario, base_url]:
                raise InvalidToken
            return SecretStr(envelope[3])
        except (InvalidToken, ValueError, TypeError, UnicodeError):
            raise KeyUnavailable("无法读取已保存的密钥，请重新填写 API Key。") from None


class OpenAICompatibleClient:
    """Use one transport across scenarios; callers supply text or multimodal chat messages."""

    def __init__(self, http: httpx.AsyncClient, allowed_hosts: frozenset[str]):
        self._http = http
        self._allowed_hosts = allowed_hosts

    async def complete(
        self,
        provider: Provider,
        messages: list[dict[str, Any]],
        *,
        token_limit: int = 1024,
    ) -> str:
        if not 1 <= token_limit <= 32_768:
            raise ValueError("token_limit out of range")
        base = normalize_base_url(provider.base_url, self._allowed_hosts)
        headers = {"Authorization": f"Bearer {provider.api_key.get_secret_value()}"}
        try:
            async with asyncio.timeout(25):
                for budget in ("max_completion_tokens", "max_tokens"):
                    body = {"model": provider.model, "messages": messages, budget: token_limit}
                    async with self._http.stream(
                        "POST", base + "/chat/completions", json=body, headers=headers, follow_redirects=False
                    ) as response:
                        raw = bytearray()
                        async for chunk in response.aiter_bytes():
                            if len(raw) + len(chunk) > 4 * 1024 * 1024:
                                raise ProviderFailure("模型服务返回内容过大。")
                            raw.extend(chunk)
                        # Retry only a rejected token-parameter name, not arbitrary generation failures.
                        if (
                            response.status_code in (400, 422)
                            and budget == "max_completion_tokens"
                            and b"max_completion_tokens" in raw
                        ):
                            continue
                        if response.status_code != 200:
                            raise ProviderFailure(f"模型服务响应 HTTP {response.status_code}，请检查地址、密钥和模型权限。")
                        result = json.loads(raw)["choices"][0]["message"]["content"]
                        if not isinstance(result, str) or not result.strip():
                            raise ProviderFailure("模型未返回可读文本，请确认支持 Chat Completions。")
                        return result
        except (httpx.TimeoutException, TimeoutError):
            raise ProviderFailure("模型服务连接超时，请稍后再试。") from None
        except httpx.HTTPError:
            raise ProviderFailure("无法连接模型服务，请检查网络和 HTTPS 证书。") from None
        except (ValueError, KeyError, TypeError, IndexError, UnicodeError, RecursionError):
            raise ProviderFailure("模型响应不符合 Chat Completions 格式。") from None
        raise ProviderFailure("模型不支持指定的参数。")

    async def probe(self, provider: Provider) -> ProbeResult:
        started = perf_counter()
        try:
            await self.complete(
                provider, [{"role": "user", "content": "Reply with the single word OK."}], token_limit=64
            )
            ok, message = True, "连接成功，模型已返回文本响应。"
        except ProviderFailure as exc:
            ok, message = False, str(exc)
        return ProbeResult(ok=ok, latency_ms=round(1000 * (perf_counter() - started)), message=message)
