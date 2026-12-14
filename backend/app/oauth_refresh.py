"""On-demand OAuth rotation. A one-use grant is never replayed after an uncertain exchange."""
from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from datetime import UTC, datetime
import json
from uuid import UUID, uuid4

import httpx
from cryptography.fernet import Fernet, InvalidToken
from fastapi import HTTPException

from app.oauth import _creds
from app.oauth_tokens import PROVIDERS, fingerprint, request_tokens, requested_scopes, valid_secret


@dataclass(frozen=True)
class Renewal:
    owner: UUID
    account_id: UUID
    lease: UUID
    row: dict = field(repr=False)
    refresh: str = field(repr=False)


class Busy(ValueError):
    """Another task owns this credential. No publication has been attempted."""


def _key(settings):
    return Fernet(settings.llm_encryption_key.get_secret_value())


def seal_refresh(vault, binding, refresh, client, scopes):
    # Domain separation prevents a refresh secret from being used as an access token.
    claims = ["matrix:refresh:v1", binding, client, sorted(scopes), refresh]
    return vault.encrypt(json.dumps(claims).encode()).decode()


def _open(settings, owner, account_id, row):
    from app.publisher_auth import _binding
    try:
        client_id, _ = _creds(row["platform"])
        signature = fingerprint(client_id)
        binding = _binding(owner, account_id, row, row["secret_ref"], row["subreddit"])
        claims = json.loads(_key(settings).decrypt(row["refresh_token_ciphertext"]))
        expected = sorted(requested_scopes(row["platform"], True))
        if (isinstance(claims, list) and len(claims) == 5
                and claims[:4] == ["matrix:refresh:v1", binding, signature, expected]
                and row["refresh_client_fingerprint"] == signature
                and sorted(row["scopes"]) == expected and valid_secret(claims[4])):
            return claims[4]
    except (InvalidToken, HTTPException, TypeError, KeyError, ValueError):
        pass
    raise ValueError("refresh_unavailable")


async def _row(conn, owner, account_id):
    # The caller commits before any HTTP request. Acquire the account first,
    # following the same lock order as disconnect, rebind and task cancellation.
    account = await (await conn.execute(
        """SELECT a.platform,a.platform_account_id,a.auth_expires_at
             FROM social_accounts a JOIN users u ON u.id=a.user_id
            WHERE a.user_id=%s AND a.id=%s AND a.archived_at IS NULL
              AND a.auth_status='connected' AND u.status='active' FOR UPDATE OF a""",
        (owner, account_id),
    )).fetchone()
    if not account or account["platform"] not in PROVIDERS:
        return None
    row = await (await conn.execute(
        """SELECT secret_ref,subreddit,scopes,expires_at,refresh_token_ciphertext,
                  refresh_expires_at,refresh_client_fingerprint,refresh_lease,
                  refresh_started_at > now()-interval '90 seconds' AS busy
             FROM social_authorizations
            WHERE user_id=%s AND social_account_id=%s AND method='oauth' AND revoked_at IS NULL
              AND refresh_token_ciphertext IS NOT NULL FOR UPDATE""",
        (owner, account_id),
    )).fetchone()
    return {**account, **row} if row else None


async def covers_due(conn, owner, account_id, settings, due):
    """Validate a future grant without spending a one-use refresh token at scheduling time."""
    row = await _row(conn, owner, account_id)
    if (not row or (row["refresh_lease"] and not row["busy"])
            or (row["refresh_expires_at"] and row["refresh_expires_at"] <= max(due, datetime.now(UTC)))):
        return False
    try:
        _open(settings, owner, account_id, row)
    except ValueError:
        return False
    return True


async def reserve(conn, owner, account_id, settings) -> Renewal | None:
    row = await _row(conn, owner, account_id)
    if not row:
        return None
    now = datetime.now(UTC)
    if row["refresh_lease"]:
        if row["busy"]:
            raise Busy("refresh_busy")
        # The previous process may have exchanged a one-use grant, then crashed.
        # Do not replay it, even if a new worker is now available.
        await _invalidate(conn, owner, account_id)
        raise ValueError("refresh_uncertain")
    if all(t is None or (t-now).total_seconds() > 45 for t in (row["auth_expires_at"], row["expires_at"])):
        return None
    if row["refresh_expires_at"] and row["refresh_expires_at"] <= now:
        return None  # Access may still be valid; caller checks independently.
    refresh = _open(settings, owner, account_id, row)
    lease = uuid4()
    await conn.execute(
        """UPDATE social_authorizations SET refresh_lease=%s,refresh_started_at=clock_timestamp()
           WHERE user_id=%s AND social_account_id=%s""", (lease, owner, account_id)
    )
    return Renewal(owner, account_id, lease, row, refresh)


async def _invalidate(conn, owner, account_id):
    await conn.execute(
        """UPDATE social_authorizations SET access_token_ciphertext=NULL,refresh_token_ciphertext=NULL,
                  refresh_client_fingerprint=NULL,refresh_expires_at=NULL,
                  refresh_lease=NULL,refresh_started_at=NULL,updated_at=now()
            WHERE user_id=%s AND social_account_id=%s""", (owner, account_id)
    )
    await conn.execute(
        """UPDATE social_accounts SET auth_status='expired',auth_expires_at=now(),last_auth_check_at=now()
            WHERE user_id=%s AND id=%s""", (owner, account_id)
    )


async def renew(pool, settings, ticket: Renewal, *, transport=None) -> bool:
    """Exchange outside DB locks. Only a matching live lease may replace a credential."""
    from app.publisher_auth import _binding, _verify
    owner, account_id, old = ticket.owner, ticket.account_id, ticket.row
    platform = old["platform"]
    try:
        async with asyncio.timeout(25):
            client, secret = _creds(platform)
            if fingerprint(client) != old["refresh_client_fingerprint"]:
                raise ValueError("client_changed")
            tokens = await request_tokens(
                platform, client, secret, offline=True, transport=transport,
                form={"grant_type": "refresh_token", "refresh_token": ticket.refresh},
            )
            # A disconnect or explicit reauthorization while the exchange was in
            # flight also prevents a follow-up identity request on that old lease.
            async with pool.connection() as conn:
                active = await _row(conn, owner, account_id)
                if not active or active["refresh_lease"] != ticket.lease or active["secret_ref"] != old["secret_ref"]:
                    return False
            uid, label = await _verify(platform, old["platform_account_id"], tokens.access, transport)
            if uid != old["platform_account_id"]:
                raise ValueError("identity_changed")
    except (httpx.HTTPError, HTTPException, ValueError, TypeError, KeyError, TimeoutError, OverflowError):
        # A timeout or a bad reply may still have rotated the provider-side token.
        # Do not repeat the grant or let a stale access token publish.
        tokens = None
    async with pool.connection() as conn:
        row = await _row(conn, owner, account_id)
        if (not row or row["secret_ref"] != old["secret_ref"] or row["refresh_lease"] != ticket.lease
                or row["platform_account_id"] != old["platform_account_id"] or row["platform"] != platform
                or row["subreddit"] != old["subreddit"] or row["refresh_token_ciphertext"] != old["refresh_token_ciphertext"]):
            return False
        if not row["busy"] or not tokens or tokens.expires_at <= datetime.now(UTC):
            await _invalidate(conn, owner, account_id)
            return False
        ref = f"oauth:{uuid4()}"
        binding = _binding(owner, account_id, row, ref, row["subreddit"])
        vault = _key(settings)
        cipher = vault.encrypt(json.dumps([binding, tokens.access]).encode()).decode()
        rotated = seal_refresh(vault, binding, tokens.refresh or ticket.refresh,
                               row["refresh_client_fingerprint"], tokens.scopes)
        await conn.execute(
            """UPDATE social_authorizations
                  SET secret_ref=%s,access_token_ciphertext=%s,expires_at=%s,
                      refresh_token_ciphertext=%s,refresh_expires_at=%s,verified_identity=%s,
                      refresh_lease=NULL,refresh_started_at=NULL,last_verified_at=now(),updated_at=now()
                WHERE user_id=%s AND social_account_id=%s""",
            (ref, cipher, tokens.expires_at, rotated,
             tokens.refresh_expires_at or row["refresh_expires_at"], label, owner, account_id),
        )
        # Do not perturb the user's profile edit/version stamp: a pending explicit
        # reauthorization supersedes a background rotation, not vice versa.
        await conn.execute(
            """UPDATE social_accounts SET auth_expires_at=%s,last_auth_check_at=now()
                WHERE user_id=%s AND id=%s""", (tokens.expires_at, owner, account_id)
        )
        return True
