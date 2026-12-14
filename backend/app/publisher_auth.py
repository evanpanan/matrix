"""Identity-checked user OAuth grants; never pass credentials in API responses or URLs."""
from __future__ import annotations

import json
import os
import re
from datetime import UTC, datetime
from uuid import UUID, uuid4

import httpx
from cryptography.fernet import Fernet, InvalidToken
from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import AwareDatetime, SecretStr

from app.accounts import active_account
from app.config import Settings
from app.dependencies import DB, Config, Owner
from app.schemas import Input
from app.oauth_tokens import Tokens, fingerprint, requested_scopes
from app.oauth import _creds
from app.oauth_refresh import seal_refresh

router = APIRouter(prefix="/accounts", tags=["平台授权"])
DASHBOARDS = {
    "wechat_mp": "https://mp.weixin.qq.com/",
    "wechat_channels": "https://channels.weixin.qq.com/platform",
    "douyin": "https://creator.douyin.com/",
    "xiaohongshu": "https://creator.xiaohongshu.com/",
    "x": "https://x.com/compose/post",
    "reddit": "https://www.reddit.com/submit",
    "youtube": "https://studio.youtube.com/",
}
OFFICIAL = frozenset({"x", "reddit", "youtube", "douyin"})
USER_AGENT = "OmniMediaMatrixStudio/2.0 (operator-managed OAuth)"


def official_enabled() -> bool:
    return os.getenv("OFFICIAL_PUBLISH_ENABLED", "").strip().lower() == "true"


class Grant(Input):
    access_token: SecretStr
    expires_at: AwareDatetime | None = None
    subreddit: str | None = None


def _binding(owner, account_id, account, ref, subreddit) -> list:
    return [str(owner), str(account_id), account["platform"], account["platform_account_id"], ref, subreddit]


async def get_access_token(conn, owner: UUID, account_id: UUID, settings: Settings) -> str:
    """Resolve only an active, unexpired, identity-bound credential for this owner."""
    row = await (await conn.execute(
        """SELECT a.platform, a.platform_account_id, s.secret_ref, s.subreddit, s.access_token_ciphertext
           FROM social_accounts a JOIN social_authorizations s
             ON (s.user_id,s.social_account_id)=(a.user_id,a.id)
           WHERE a.user_id=%s AND a.id=%s AND a.archived_at IS NULL AND a.auth_status='connected'
             AND (a.auth_expires_at IS NULL OR a.auth_expires_at>now())
             AND s.method='oauth' AND s.revoked_at IS NULL AND (s.expires_at IS NULL OR s.expires_at>now())
             AND s.access_token_ciphertext IS NOT NULL""", (owner, account_id)
    )).fetchone()
    if not row:
        raise ValueError("authorization_unavailable")
    try:
        vault = Fernet(settings.llm_encryption_key.get_secret_value())
        binding, token = json.loads(vault.decrypt(row["access_token_ciphertext"]))
        if binding == _binding(owner, account_id, row, row["secret_ref"], row["subreddit"]) and isinstance(token, str):
            return token
    except (InvalidToken, ValueError, TypeError):
        pass
    raise ValueError("authorization_unavailable")


async def _verify(platform, handle, access_token, transport) -> tuple[str, str]:
    """Verify through a fixed HTTPS host; do not accept user-supplied verification URLs."""
    if platform == "douyin":
        from app.douyin import verify
        return await verify(handle, access_token, transport)
    urls = {
        "x": "https://api.x.com/2/users/me",
        "reddit": "https://oauth.reddit.com/api/v1/me",
        "youtube": "https://www.googleapis.com/youtube/v3/channels?part=id,snippet&mine=true",
    }
    try:
        async with httpx.AsyncClient(timeout=10, follow_redirects=False, trust_env=False, transport=transport) as client:
            agent = os.getenv("REDDIT_USER_AGENT", USER_AGENT) if platform == "reddit" else USER_AGENT
            async with client.stream("GET", urls[platform], headers={
                "Authorization": f"Bearer {access_token}", "User-Agent": agent,
            }) as result:
                result.raise_for_status()
                raw = bytearray()
                async for chunk in result.aiter_bytes():
                    if len(raw) + len(chunk) > 512 * 1024:
                        raise ValueError
                    raw.extend(chunk)
        data = json.loads(raw)
        if platform == "youtube":
            identities = [(item["id"], item["snippet"].get("customUrl") or item["id"]) for item in data["items"]]
        elif platform == "x":
            identities = [(data["data"]["id"], data["data"]["username"])]
        else:
            identities = [(data["id"], data["name"])]
        name = handle.strip().lstrip("@")
        if platform == "reddit":
            name = name.removeprefix("/u/").removeprefix("u/")
        matches = [(uid, label) for uid, label in identities
                   if isinstance(uid, str) and uid and isinstance(label, str) and label
                   and (name == uid or name.casefold() == label.lstrip("@").casefold())]
    except (httpx.HTTPError, ValueError, KeyError, TypeError, AttributeError):
        raise HTTPException(422, "官方身份校验失败，请检查访问令牌、授权范围和网络。") from None
    if len(matches) != 1:
        raise HTTPException(409, "令牌对应的账号与当前标识不匹配，请核对平台账号 ID 或用户名。")
    return matches[0]


async def _connection(conn, owner, account_id):
    row = await (await conn.execute(
        """SELECT a.platform, CASE WHEN a.auth_status='connected' AND a.auth_expires_at<=now()
                        THEN 'expired' ELSE a.auth_status END AS auth_status,
                  a.auth_expires_at AS expires_at, s.verified_identity AS identity, s.subreddit,
                  s.refresh_expires_at,s.refresh_client_fingerprint,s.scopes AS renewal_scopes,
                  COALESCE(s.refresh_started_at>now()-interval '90 seconds',false) AS refresh_pending,
                  a.auth_status='connected' AND s.refresh_token_ciphertext IS NOT NULL
                    AND (s.refresh_expires_at IS NULL OR s.refresh_expires_at>now())
                    AND (s.refresh_lease IS NULL OR s.refresh_started_at>now()-interval '90 seconds')
                    AS refresh_enabled
           FROM social_accounts a LEFT JOIN social_authorizations s
             ON (s.user_id,s.social_account_id)=(a.user_id,a.id) AND s.revoked_at IS NULL
           WHERE a.user_id=%s AND a.id=%s AND a.archived_at IS NULL""", (owner, account_id)
    )).fetchone()
    if not row:
        raise HTTPException(404, "账号不存在或已归档。")
    signature = row.pop("refresh_client_fingerprint")
    scopes = row.pop("renewal_scopes")
    if row["refresh_enabled"]:
        try:
            row["refresh_enabled"] = (
                signature == fingerprint(_creds(row["platform"])[0])
                and sorted(scopes) == sorted(requested_scopes(row["platform"], True))
            )
        except HTTPException:
            row["refresh_enabled"] = False
    return {**row, "official_supported": row["platform"] in OFFICIAL,
            "official_enabled": official_enabled(), "dashboard_url": DASHBOARDS[row["platform"]]}


async def _guard_target(conn, owner, account_id, *, disconnect=False):
    # No new publish can be scheduled while the account is locked. A running remote
    # write cannot be cancelled safely: let the operator resolve its outcome first.
    active = await (await conn.execute(
        """SELECT status FROM publish_tasks WHERE user_id=%s AND social_account_id=%s
           AND method='official_api' AND status IN ('running','needs_reconciliation','queued','scheduled')""",
        (owner, account_id)
    )).fetchall()
    if any(t["status"] in ("running", "needs_reconciliation") for t in active):
        raise HTTPException(409, "请先核实进行中的发布结果。")
    if active and not disconnect:
        raise HTTPException(409, "请先取消该账号的待发布任务，再更换目标。")
    if active:
        await conn.execute(
            """UPDATE publish_tasks SET status='cancelled', last_error_code='authorization_revoked',updated_at=now()
               WHERE user_id=%s AND social_account_id=%s AND method='official_api'
               AND status IN ('queued','scheduled')""", (owner, account_id)
        )


async def bind_access_token(pool, owner: UUID, account_id: UUID, settings: Settings, access_token: str, *,
                            expires_at: datetime | None = None, subreddit: str | None = None,
                            expected_account_updated_at: datetime | None = None,
                            oauth_grant: Tokens | None = None,
                            transport: httpx.AsyncBaseTransport | None = None) -> dict:
    if not isinstance(access_token, str) or not re.fullmatch(r"[!-~]{1,8192}", access_token):
        raise HTTPException(422, "访问令牌格式无效。")
    if expires_at is not None and (expires_at.tzinfo is None or expires_at <= datetime.now(UTC)):
        raise HTTPException(422, "请输入有效的令牌过期时间。")
    async with pool.connection() as conn:
        account = await active_account(conn, owner, account_id)
    expected = expected_account_updated_at or account["updated_at"]
    if account["updated_at"] != expected:
        raise HTTPException(409, "账号已变化，请重新授权。")
    platform = account["platform"]
    if platform == "douyin" and expires_at is None:
        raise HTTPException(422, "请填写抖音授权令牌的实际过期时间。")
    if platform not in OFFICIAL:
        raise HTTPException(422, "该平台请通过官方创作中心手动交接。")
    if platform == "reddit":
        subreddit = (subreddit or "").strip().removeprefix("/r/").removeprefix("r/")
        if not re.fullmatch(r"[A-Za-z0-9_]{2,21}", subreddit):
            raise HTTPException(422, "请填写 Reddit 目标社区名称。")
    else:
        subreddit = None
    uid, label = await _verify(platform, account["handle"], access_token, transport)
    async with pool.connection() as conn:
        current = await active_account(conn, owner, account_id, lock=True)
        if current["updated_at"] != expected or current["handle"] != account["handle"] or current["platform"] != platform:
            raise HTTPException(409, "账号已变化，请重新授权。")
        previous = await (await conn.execute(
            """SELECT a.platform_account_id,s.subreddit FROM social_accounts a LEFT JOIN social_authorizations s
               ON (s.user_id,s.social_account_id)=(a.user_id,a.id) WHERE a.user_id=%s AND a.id=%s""",
            (owner, account_id)
        )).fetchone()
        if (previous["platform_account_id"], previous["subreddit"]) != (uid, subreddit):
            await _guard_target(conn, owner, account_id)
        ref = f"oauth:{uuid4()}"
        binding = _binding(owner, account_id, {**account, "platform_account_id": uid}, ref, subreddit)
        vault = Fernet(settings.llm_encryption_key.get_secret_value())
        cipher = vault.encrypt(json.dumps([binding, access_token]).encode()).decode()
        refresh_cipher = signature = refresh_expiry = None
        scopes = list(oauth_grant.scopes) if oauth_grant else []
        if oauth_grant and oauth_grant.refresh:
            signature = oauth_grant.client_fingerprint
            refresh_expiry = oauth_grant.refresh_expires_at
            refresh_cipher = seal_refresh(vault, binding, oauth_grant.refresh, signature, scopes)
        await conn.execute(
            """INSERT INTO social_authorizations
                  (user_id,social_account_id,method,secret_ref,expires_at,last_verified_at,
                   access_token_ciphertext,verified_identity,subreddit,scopes,
                   refresh_token_ciphertext,refresh_expires_at,refresh_client_fingerprint)
               VALUES (%s,%s,'oauth',%s,%s,now(),%s,%s,%s,%s,%s,%s,%s)
               ON CONFLICT (user_id,social_account_id) DO UPDATE SET
                 method='oauth',secret_ref=excluded.secret_ref,expires_at=excluded.expires_at,
                 last_verified_at=now(),revoked_at=NULL,updated_at=now(),scopes=excluded.scopes,
                 refresh_token_ciphertext=excluded.refresh_token_ciphertext,
                 refresh_expires_at=excluded.refresh_expires_at,
                 refresh_client_fingerprint=excluded.refresh_client_fingerprint,
                 refresh_lease=NULL,refresh_started_at=NULL,
                 access_token_ciphertext=excluded.access_token_ciphertext,
                 verified_identity=excluded.verified_identity,subreddit=excluded.subreddit""",
            (owner, account_id, ref, expires_at, cipher, label, subreddit, scopes, refresh_cipher, refresh_expiry, signature)
        )
        await conn.execute(
            """UPDATE social_accounts SET auth_status='connected',platform_account_id=%s,
                  last_auth_check_at=now(),auth_expires_at=%s,updated_at=now() WHERE user_id=%s AND id=%s""",
            (uid, expires_at, owner, account_id)
        )
        return await _connection(conn, owner, account_id)


@router.get("/{account_id}/connection")
async def connection(account_id: UUID, db: DB, owner: Owner):
    async with db.connection() as conn:
        return await _connection(conn, owner, account_id)


@router.put("/{account_id}/connection")
async def connect(account_id: UUID, grant: Grant, request: Request, db: DB, owner: Owner, cfg: Config):
    return await bind_access_token(db, owner, account_id, cfg, grant.access_token.get_secret_value(),
                                   expires_at=grant.expires_at, subreddit=grant.subreddit,
                                   transport=getattr(request.app.state, "publisher_transport", None))


@router.delete("/{account_id}/connection", status_code=204)
async def disconnect(account_id: UUID, db: DB, owner: Owner):
    async with db.connection() as conn:
        await active_account(conn, owner, account_id, lock=True)
        await _guard_target(conn, owner, account_id, disconnect=True)
        await conn.execute(
            "DELETE FROM social_oauth_states WHERE user_id=%s AND social_account_id=%s", (owner, account_id)
        )
        await conn.execute(
            "DELETE FROM social_authorizations WHERE user_id=%s AND social_account_id=%s", (owner, account_id)
        )
        await conn.execute(
            """UPDATE social_accounts SET auth_status='unconnected',platform_account_id=NULL,
                  auth_expires_at=NULL,last_auth_check_at=NULL,updated_at=now() WHERE user_id=%s AND id=%s""",
            (owner, account_id)
        )
    return Response(status_code=204)
