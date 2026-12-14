"""Operator-initiated OAuth flows. No redirects are taken from the caller."""
from __future__ import annotations

from base64 import urlsafe_b64encode
from datetime import datetime
from hashlib import sha256
import os
import re
import secrets
from urllib.parse import urlencode, urlsplit
from uuid import UUID

import httpx
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, ConfigDict, Field, StrictBool

from app.config import HOSTNAME
from app.dependencies import DB, Owner
from app.oauth_tokens import PROVIDERS, Tokens, fingerprint, request_tokens, requested_scopes

router = APIRouter(tags=["平台 OAuth"])
STATE_RE = re.compile(r"[A-Za-z0-9_-]{43}")


class OAuthStart(BaseModel):
    model_config=ConfigDict(extra="forbid")
    subreddit: str | None = Field(default=None,max_length=32)
    offline_access: StrictBool = False


def _local_origin(value: str) -> str:
    u=urlsplit(value)
    if (u.scheme not in ("http","https") or u.hostname not in ("localhost","127.0.0.1","::1")
        or u.username or u.password or u.path not in ("","/") or u.query or u.fragment or not u.port
        or not re.fullmatch(r"(?:localhost|127\.0\.0\.1|\[::1\]):[0-9]{1,5}", u.netloc)):
        raise ValueError("OAuth local origin must have an explicit loopback host and port")
    return f"{u.scheme}://{u.netloc}"


def _creds(platform: str) -> tuple[str,str]:
    if platform not in PROVIDERS:
        raise HTTPException(409,"该平台尚未提供应用内 OAuth；请使用官方入口手工交接。")
    token_name=platform.upper()
    client_id=os.getenv(f"OAUTH_{token_name}_CLIENT_ID","").strip()
    client_secret=os.getenv(f"OAUTH_{token_name}_CLIENT_SECRET","").strip()
    if not client_id or (platform!="x" and not client_secret):
        raise HTTPException(409,"请先配置该平台 OAuth 应用的 Client ID / Secret 和回调地址。")
    return client_id,client_secret


def _operator_origin() -> str | None:
    value = os.getenv("OPERATOR_ORIGIN")
    if not value:
        return None
    parsed = urlsplit(value)
    host = parsed.hostname or ""
    port = parsed.port
    canonical = f"https://{host}" + (f":{port}" if port and port != 443 else "")
    if value != canonical or not HOSTNAME.fullmatch(host) or "localhost" in host.split("."):
        raise ValueError("invalid operator origin")
    return value


def _redirect_uri(platform: str) -> str:
    private = _operator_origin()
    if private:
        return private + f"/api/v1/oauth/callback/{platform}"
    default=f"http://127.0.0.1:{os.getenv('BACKEND_PORT','8000')}"
    return _local_origin(os.getenv("OAUTH_CALLBACK_ORIGIN") or default) + f"/api/v1/oauth/callback/{platform}"


def _frontend_result(result: str) -> RedirectResponse:
    try:
        default=f"http://localhost:{os.getenv('FRONTEND_PORT','3000')}"
        where=_operator_origin() or _local_origin(os.getenv("OAUTH_FRONTEND_ORIGIN") or default)
    except ValueError:
        where="" if os.getenv("OPERATOR_ORIGIN") else "http://localhost:3000"
    return RedirectResponse(where+"/accounts?"+urlencode({"oauth":result}),status_code=303,headers={
        "Cache-Control":"no-store","Referrer-Policy":"no-referrer"
    })


def _authorize_url(platform: str, client_id: str, state: str, verifier: str, callback: str, *,
                   offline: bool = False) -> str:
    authorize=PROVIDERS[platform][0]
    scopes=requested_scopes(platform, offline)
    parameters=dict(response_type="code",client_id=client_id,redirect_uri=callback,state=state,scope=" ".join(scopes))
    if verifier:
        parameters["code_challenge_method"]="S256"
        parameters["code_challenge"]=urlsafe_b64encode(sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    if platform=="reddit":
        parameters["duration"]="permanent" if offline else "temporary"
    if platform=="youtube" and offline:
        parameters.update(access_type="offline", prompt="consent")
    return f"https://{authorize}?{urlencode(parameters)}"


@router.post("/accounts/{account_id}/oauth/start")
async def begin(account_id: UUID, payload: OAuthStart, db: DB, owner: Owner):
    async with db.connection() as conn:
        result=await conn.execute(
            """UPDATE social_accounts SET updated_at=clock_timestamp() WHERE user_id=%s AND id=%s AND archived_at IS NULL
               RETURNING platform,updated_at""",
            (owner,account_id),
        )
        account=await result.fetchone()
        if not account:
            raise HTTPException(404,"找不到此账号。")
        platform=account["platform"]
        client_id,_=_creds(platform)
        subreddit=None
        if platform=="reddit":
            subreddit=(payload.subreddit or "").strip().removeprefix("r/")
            if not re.fullmatch(r"[A-Za-z0-9_]{2,21}",subreddit):
                raise HTTPException(422,"请填写要投稿的 Reddit 社区，例如 r/example。")
        try:
            callback=_redirect_uri(platform)
        except ValueError:
            raise HTTPException(409,"请检查 OAuth 本地回调地址或 HTTPS 工作台域名。") from None
        state=secrets.token_urlsafe(32)
        verifier=secrets.token_urlsafe(48) if platform in ("x","youtube") else ""
        await conn.execute("DELETE FROM social_oauth_states WHERE user_id=%s AND expires_at<=now()",(owner,))
        await conn.execute(
            """INSERT INTO social_oauth_states(state_digest,user_id,social_account_id,platform,code_verifier,subreddit,redirect_uri,expected_account_updated_at,offline_access,client_fingerprint,expires_at)
               VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,now()+interval '10 minutes')
               ON CONFLICT(user_id,social_account_id) DO UPDATE SET state_digest=excluded.state_digest,
                 code_verifier=excluded.code_verifier,subreddit=excluded.subreddit,redirect_uri=excluded.redirect_uri,
                 platform=excluded.platform,expected_account_updated_at=excluded.expected_account_updated_at,
                 offline_access=excluded.offline_access,client_fingerprint=excluded.client_fingerprint,
                 expires_at=excluded.expires_at,created_at=now()""",
            (sha256(state.encode()).digest(),owner,account_id,platform,verifier,subreddit,callback,account["updated_at"],
             payload.offline_access,fingerprint(client_id)),
        )
    return {"authorization_url":_authorize_url(platform,client_id,state,verifier,callback, offline=payload.offline_access)}


async def exchange_grant(platform: str, client_id: str, secret: str, record: dict,
                         code: str, *, transport=None) -> Tokens:
    form = dict(grant_type="authorization_code", code=code, redirect_uri=record["redirect_uri"])
    if record["code_verifier"]:
        form["code_verifier"] = record["code_verifier"]
    return await request_tokens(platform, client_id, secret, offline=record.get("offline_access", False),
                                form=form, transport=transport)


async def exchange(platform: str, client_id: str, secret: str, record: dict, code: str,
                   *, transport: httpx.AsyncBaseTransport | None = None) -> tuple[str, datetime]:
    result = await exchange_grant(platform, client_id, secret, record, code, transport=transport)
    return result.access, result.expires_at


@router.get("/oauth/callback/{platform}", include_in_schema=False)
async def callback(platform: str, request: Request, db: DB):
    from app.publisher_auth import bind_access_token
    query=request.query_params
    state=query.get("state","")
    code=query.get("code","")
    if platform not in PROVIDERS or not STATE_RE.fullmatch(state):
        return _frontend_result("failed")
    owner=request.app.state.settings.app_user_id
    async with db.connection() as conn:
        response=await conn.execute(
            """DELETE FROM social_oauth_states AS s
               WHERE s.state_digest=%s AND s.platform=%s AND s.user_id=%s AND s.expires_at>now()
                 AND EXISTS (SELECT 1 FROM users u WHERE u.id=s.user_id AND u.status='active')
               RETURNING s.social_account_id,s.code_verifier,s.redirect_uri,s.subreddit,s.expected_account_updated_at,
                         s.offline_access,s.client_fingerprint""",
            (sha256(state.encode()).digest(),platform,owner),
        )
        record=await response.fetchone()
    if not record:
        return _frontend_result("failed")
    if query.get("error"):
        return _frontend_result("denied")
    if not re.fullmatch(r"[!-~]{1,2048}",code):
        return _frontend_result("failed")
    try:
        if _redirect_uri(platform)!=record["redirect_uri"]:
            raise ValueError("callback wiring changed")
        client,secret=_creds(platform)
        if record["client_fingerprint"] != fingerprint(client):
            raise ValueError("OAuth application changed")
        transport = getattr(request.app.state, "publisher_transport", None)
        grant = await exchange_grant(platform,client,secret,record,code,transport=transport)
        await bind_access_token(db,owner,record["social_account_id"],request.app.state.settings,
                                grant.access,expires_at=grant.expires_at,subreddit=record["subreddit"],
                                oauth_grant=grant,transport=transport,
                                expected_account_updated_at=record["expected_account_updated_at"])
    except (HTTPException,httpx.HTTPError,ValueError,KeyError,TypeError,OverflowError):
        return _frontend_result("failed")
    return _frontend_result("connected")
