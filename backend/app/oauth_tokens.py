"""Fixed OAuth endpoints and strictly parsed responses. No credentials in a URL."""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from hashlib import sha256
import json
import os
import re

import httpx


PROVIDERS = {
    "x": ("x.com/i/oauth2/authorize", "api.x.com/2/oauth2/token", ("tweet.read", "tweet.write", "users.read")),
    "youtube": ("accounts.google.com/o/oauth2/v2/auth", "oauth2.googleapis.com/token",
                ("https://www.googleapis.com/auth/youtube.readonly", "https://www.googleapis.com/auth/youtube.upload")),
    "reddit": ("www.reddit.com/api/v1/authorize", "www.reddit.com/api/v1/access_token", ("identity", "read", "submit")),
}


@dataclass(frozen=True)
class Tokens:
    access: str = field(repr=False)
    expires_at: datetime
    scopes: tuple[str, ...]
    refresh: str | None = field(default=None, repr=False)
    refresh_expires_at: datetime | None = None
    client_fingerprint: str | None = None


def fingerprint(client_id: str) -> str:
    return sha256(client_id.encode()).hexdigest()


def requested_scopes(platform: str, offline: bool) -> tuple[str, ...]:
    scopes = PROVIDERS[platform][2]
    return (*scopes, "offline.access") if platform == "x" and offline else scopes


def _seconds(value, *, maximum=31 * 86400):
    if type(value) not in (str, int) or not re.fullmatch(r"[0-9]{1,10}", str(value)):
        raise ValueError("invalid OAuth lifetime")
    seconds = int(value)
    if not 30 <= seconds <= maximum:
        raise ValueError("invalid OAuth lifetime")
    return seconds


def valid_secret(value):
    return isinstance(value, str) and bool(re.fullmatch(r"[!-~]{1,8192}", value))


async def request_tokens(platform: str, client_id: str, secret: str, *, offline: bool,
                         form: dict, transport=None) -> Tokens:
    """Exchange a code or refresh grant. Callers must never retry uncertain rotation."""
    url = "https://" + PROVIDERS[platform][1]
    data = dict(form)
    basic = None
    if platform == "reddit" or (platform == "x" and secret):
        basic = httpx.BasicAuth(client_id, secret)
    else:
        data["client_id"] = client_id
        if secret:
            data["client_secret"] = secret
    headers = {"Accept": "application/json"}
    if platform == "reddit":
        headers["User-Agent"] = os.getenv("REDDIT_USER_AGENT", "OmniMedia/1.0 (local operator)")
    started = datetime.now(UTC)
    async with httpx.AsyncClient(timeout=httpx.Timeout(10, connect=4), trust_env=False,
                                 follow_redirects=False, transport=transport) as client:
        async with client.stream("POST", url, data=data, auth=basic, headers=headers) as response:
            response.raise_for_status()
            raw = bytearray()
            async for chunk in response.aiter_bytes():
                if len(raw) + len(chunk) > 65536:
                    raise ValueError("oversized OAuth response")
                raw.extend(chunk)
            result = json.loads(raw)
    if (not isinstance(result, dict) or "error" in result or not valid_secret(result.get("access_token"))
            or str(result.get("token_type", "bearer")).lower() != "bearer"):
        raise ValueError("invalid OAuth response")
    requested = requested_scopes(platform, offline)
    # RFC 6749 §5.1: scope may be omitted only if it is unchanged. Persist
    # only the permissions that this application actually requested.
    if "scope" in result:
        granted = result["scope"]
        if not isinstance(granted, str) or not set(requested).issubset(re.split(r"[\s,]+", granted)):
            raise ValueError("provider did not grant requested scopes")
    access_expiry = started + timedelta(seconds=_seconds(result.get("expires_in")))
    refresh = result.get("refresh_token") if offline else None
    if offline and "refresh_token" in result and not valid_secret(refresh):
        raise ValueError("invalid refresh grant")
    refresh_expiry = None
    if offline and "refresh_token_expires_in" in result:
        refresh_expiry = started + timedelta(
            seconds=_seconds(result["refresh_token_expires_in"], maximum=10*366*86400)
        )
    return Tokens(result["access_token"], access_expiry, requested, refresh, refresh_expiry,
                  fingerprint(client_id) if refresh else None)
