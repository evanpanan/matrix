"""Operator-initiated OAuth flows. No redirects are taken from the caller."""
from __future__ import annotations

from base64 import urlsafe_b64encode
from datetime import datetime, timedelta, timezone
from hashlib import sha256
import os
import re
import secrets
from urllib.parse import urlencode, urlsplit
from uuid import UUID

import httpx
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, ConfigDict, Field

from app.dependencies import DB, Owner

router = APIRouter(tags=["平台 OAuth"])
# Provider-owned endpoints, never read from user input.
PROVIDERS = {
    "x": ("x.com/i/oauth2/authorize", "api.x.com/2/oauth2/token", ("tweet.read","tweet.write","users.read")),
    "youtube": ("accounts.google.com/o/oauth2/v2/auth", "oauth2.googleapis.com/token",
               ("https://www.googleapis.com/auth/youtube.readonly","https://www.googleapis.com/auth/youtube.upload")),
    "reddit": ("www.reddit.com/api/v1/authorize", "www.reddit.com/api/v1/access_token", ("identity","read","submit")),
}
STATE_RE = re.compile(r"[A-Za-z0-9_-]{43}")


class OAuthStart(BaseModel):
    model_config=ConfigDict(extra="forbid")
    subreddit: str | None = Field(default=None,max_length=32)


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


def _redirect_uri(platform: str) -> str:
    default=f"http://127.0.0.1:{os.getenv('BACKEND_PORT','8000')}"
    return _local_origin(os.getenv("OAUTH_CALLBACK_ORIGIN") or default) + f"/api/v1/oauth/callback/{platform}"


def _frontend_result(result: str) -> RedirectResponse:
    try:
        default=f"http://localhost:{os.getenv('FRONTEND_PORT','3000')}"
        where=_local_origin(os.getenv("OAUTH_FRONTEND_ORIGIN") or default)
    except ValueError:
        where="http://localhost:3000"
    return RedirectResponse(where+"/accounts?"+urlencode({"oauth":result}),status_code=303,headers={
        "Cache-Control":"no-store","Referrer-Policy":"no-referrer"
    })


def _authorize_url(platform: str, client_id: str, state: str, verifier: str, callback: str) -> str:
    authorize,_,scopes=PROVIDERS[platform]
    parameters=dict(response_type="code",client_id=client_id,redirect_uri=callback,state=state,scope=" ".join(scopes))
    if verifier:
        parameters["code_challenge_method"]="S256"
        parameters["code_challenge"]=urlsafe_b64encode(sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    if platform=="reddit":
        parameters["duration"]="temporary"
    return f"https://{authorize}?{urlencode(parameters)}"


@router.post("/accounts/{account_id}/oauth/start")
async def begin(account_id: UUID, payload: OAuthStart, db: DB, owner: Owner):
    async with db.connection() as conn:
        result=await conn.execute(
            "SELECT platform,updated_at FROM social_accounts WHERE user_id=%s AND id=%s AND archived_at IS NULL",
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
            raise HTTPException(409,"OAuth 回调地址需要是显式端口的本地地址。") from None
        state=secrets.token_urlsafe(32)
        verifier=secrets.token_urlsafe(48) if platform in ("x","youtube") else ""
        await conn.execute("DELETE FROM social_oauth_states WHERE user_id=%s AND expires_at<=now()",(owner,))
        await conn.execute(
            """INSERT INTO social_oauth_states(state_digest,user_id,social_account_id,platform,code_verifier,subreddit,redirect_uri,expected_account_updated_at,expires_at)
               VALUES(%s,%s,%s,%s,%s,%s,%s,%s,now()+interval '10 minutes')
               ON CONFLICT(user_id,social_account_id) DO UPDATE SET state_digest=excluded.state_digest,
                 code_verifier=excluded.code_verifier,subreddit=excluded.subreddit,redirect_uri=excluded.redirect_uri,
                 platform=excluded.platform,expected_account_updated_at=excluded.expected_account_updated_at,
                 expires_at=excluded.expires_at,created_at=now()""",
            (sha256(state.encode()).digest(),owner,account_id,platform,verifier,subreddit,callback,account["updated_at"]),
        )
    return {"authorization_url":_authorize_url(platform,client_id,state,verifier,callback)}


async def exchange(platform: str, client_id: str, secret: str, record: dict, code: str,
                   *, transport: httpx.AsyncBaseTransport | None = None) -> tuple[str,datetime]:
    _,endpoint,scopes=PROVIDERS[platform]
    form=dict(grant_type="authorization_code",code=code,redirect_uri=record["redirect_uri"])
    basic=None
    if platform=="reddit" or (platform=="x" and secret):
        basic=httpx.BasicAuth(client_id,secret)
    else:
        form["client_id"]=client_id
        if secret:
            form["client_secret"]=secret
    if record["code_verifier"]:
        form["code_verifier"]=record["code_verifier"]
    async with httpx.AsyncClient(timeout=httpx.Timeout(12,connect=4),trust_env=False,
                                 follow_redirects=False,transport=transport) as client:
        async with client.stream("POST",f"https://{endpoint}",data=form,auth=basic,
                                 headers={"User-Agent":os.getenv("REDDIT_USER_AGENT","OmniMedia/1.0 (local operator)"),
                                          "Accept":"application/json"}) as response:
            response.raise_for_status()
            import json
            raw=bytearray()
            async for chunk in response.aiter_bytes():
                if len(raw)+len(chunk)>64*1024:
                    raise ValueError("oversized OAuth response")
                raw.extend(chunk)
            result=json.loads(raw)
    token=result["access_token"]
    expiration=result.get("expires_in")
    granted=result.get("scope")
    if (not isinstance(token,str) or not re.fullmatch(r"[!-~]{1,4096}",token)
        or not isinstance(expiration,(str,int,float)) or not 30<=int(expiration)<=2678400
        or str(result.get("token_type","bearer")).lower()!="bearer"):
        raise ValueError("invalid token response")
    if isinstance(granted,str) and not set(scopes).issubset(set(re.split(r"[\s,]+",granted))):
        raise ValueError("provider did not grant requested scopes")
    return token,datetime.now(timezone.utc)+timedelta(seconds=int(expiration))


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
               RETURNING s.social_account_id,s.code_verifier,s.redirect_uri,s.subreddit,s.expected_account_updated_at""",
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
        token,expires_at=await exchange(platform,client,secret,record,code)
        await bind_access_token(db,owner,record["social_account_id"],request.app.state.settings,
                                token,expires_at=expires_at,subreddit=record["subreddit"],
                                expected_account_updated_at=record["expected_account_updated_at"])
    except (HTTPException,httpx.HTTPError,ValueError,KeyError,TypeError,OverflowError):
        return _frontend_result("failed")
    return _frontend_result("connected")
