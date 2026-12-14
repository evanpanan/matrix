"""One approved revision → one intent → at most one publication request.

Commit the claim *before* starting the remote operation. A lost response, worker
crash, or unrecognized receipt requires a human to reconcile, never auto-retry.
"""
from __future__ import annotations

import hashlib
import json
from datetime import UTC, datetime
from typing import Literal
from uuid import UUID, uuid4

import httpx
import psycopg
from fastapi import APIRouter, HTTPException, Request
from psycopg.types.json import Jsonb
from psycopg_pool import AsyncConnectionPool
from pydantic import AwareDatetime, Field, StrictBool

from app import publisher_auth, oauth_refresh
from app.config import Settings
from app.dependencies import DB, Config, Owner
from app.publisher_adapters import Outcome, permalink, publish, validate_payload
from app.publisher_auth import DASHBOARDS, OFFICIAL, get_access_token, official_enabled
from app.schemas import Input

router = APIRouter(tags=["发布排期"])
router.include_router(publisher_auth.router)


class Schedule(Input):
    draft_id: UUID
    revision: int = Field(ge=1)
    method: Literal["manual_handoff", "official_api"]
    scheduled_at: AwareDatetime | None = None
    idempotency_key: str = Field(min_length=1, max_length=200, pattern=r"^[^\s\x00]+$")
    confirm_publish: StrictBool = False


class Completion(Input):
    external_post_url: str = Field(min_length=10, max_length=2048)
    published_at: AwareDatetime | None = None


class Cancellation(Input):
    confirmed_not_published: StrictBool = False


PUBLIC_TASK = """
    SELECT t.id, t.draft_id, t.revision, t.social_account_id, a.platform,
           a.display_name AS account_name, r.title, r.body,
           COALESCE(t.target_snapshot->>'media_type',d.media_type) AS media_type,
           t.status, t.method, t.scheduled_at, t.published_at, t.external_post_url,
           t.last_error_code, t.attempts
    FROM publish_tasks t JOIN social_accounts a ON (a.user_id,a.id)=(t.user_id,t.social_account_id)
    JOIN content_drafts d ON (d.user_id,d.id)=(t.user_id,t.draft_id)
    JOIN content_revisions r ON (r.user_id,r.draft_id,r.revision)=(t.user_id,t.draft_id,t.revision)
    WHERE t.user_id=%s"""


def _public(row):
    if not row:
        raise HTTPException(404, "找不到发布任务。")
    return {**row, "dashboard_url": DASHBOARDS[row["platform"]]}


async def _task(conn, owner, task_id):
    return _public(await (await conn.execute(PUBLIC_TASK + " AND t.id=%s", (owner, task_id))).fetchone())


@router.get("/schedule")
async def calendar(db: DB, owner: Owner, from_at: AwareDatetime | None = None,
                   to_at: AwareDatetime | None = None, account_id: UUID | None = None):
    query, args = PUBLIC_TASK, [owner]
    for condition, value in [("t.scheduled_at >= %s", from_at), ("t.scheduled_at < %s", to_at),
                             ("t.social_account_id = %s", account_id)]:
        if value is not None:
            query += " AND " + condition
            args.append(value)
    async with db.connection() as conn:
        rows = await (await conn.execute(query + " ORDER BY t.scheduled_at DESC,t.id", args)).fetchall()
    return [_public(row) for row in rows]


@router.get("/schedule/{task_id}/attempts")
async def attempts(task_id: UUID, db: DB, owner: Owner):
    async with db.connection() as conn:
        await _task(conn, owner, task_id)
        return await (await conn.execute(
            """SELECT attempt_no,state,sanitized_error_code,started_at,finished_at
               FROM publish_attempts WHERE user_id=%s AND task_id=%s ORDER BY attempt_no""",
            (owner, task_id)
        )).fetchall()


async def _approved(conn, owner, draft_id, revision, approval_id=None):
    """Lock exact affirmative, unrevoked human approval; load only media for that revision."""
    return await (await conn.execute(
        """SELECT d.user_id, d.id AS draft_id, d.media_type, d.social_account_id, r.revision, r.title, r.body,
                  ap.id AS approval_id, a.platform,a.handle,a.platform_account_id,a.auth_expires_at,
                  s.subreddit, s.secret_ref, m.object_key, m.sha256, m.duration_ms,
                  CASE WHEN a.platform='douyin' AND d.media_type='image_set' THEN (
                      SELECT jsonb_agg(jsonb_build_object(
                          'position',i.position,'object_key',i.object_key,'sha256',i.sha256,'mime_type',i.mime_type
                      ) ORDER BY i.position)
                      FROM media_assets i
                      WHERE (i.user_id,i.draft_id,i.revision)=(r.user_id,r.draft_id,r.revision)
                        AND i.kind='image'
                  ) END AS images
           FROM content_drafts d JOIN users u ON u.id=d.user_id AND u.status='active'
           JOIN social_accounts a ON (a.user_id,a.id)=(d.user_id,d.social_account_id) AND a.archived_at IS NULL
           JOIN content_revisions r ON (r.user_id,r.draft_id,r.revision)=(d.user_id,d.id,d.current_revision)
           JOIN draft_approvals ap ON (ap.user_id,ap.draft_id,ap.revision)=(r.user_id,r.draft_id,r.revision)
           LEFT JOIN social_authorizations s ON (s.user_id,s.social_account_id)=(a.user_id,a.id)
                                                   AND s.revoked_at IS NULL
           LEFT JOIN media_assets m ON (m.user_id,m.draft_id,m.revision)=(r.user_id,r.draft_id,r.revision)
                AND m.kind='video' AND m.mime_type='video/mp4' AND m.position=0
           WHERE d.user_id=%s AND d.id=%s AND d.status='approved' AND r.revision=%s
             AND ap.revoked_at IS NULL AND ap.approved_by=d.user_id
             AND (%s::uuid IS NULL OR ap.id=%s)
           ORDER BY ap.approved_at DESC,ap.id LIMIT 1 FOR UPDATE OF d,a,ap""",
        (owner, draft_id, revision, approval_id, approval_id)
    )).fetchone()


def _snapshot(row, method):
    content = json.dumps([row["title"], row["body"], row["media_type"], row["sha256"]]).encode()
    target = {"platform": row["platform"], "handle": row["handle"], "media_type": row["media_type"],
              "digest": hashlib.sha256(content).hexdigest()}
    if method == "official_api":
        target.update(uid=row["platform_account_id"], subreddit=row["subreddit"])
        if row["platform"] == "douyin" and row["media_type"] == "image_set":
            target["image_digest"] = hashlib.sha256(
                json.dumps(row["images"], sort_keys=True).encode()
            ).hexdigest()
    return target


@router.post("/schedule", status_code=201)
async def schedule(payload: Schedule, db: DB, owner: Owner, cfg: Config):
    official = payload.method == "official_api"
    if official and not payload.confirm_publish:
        raise HTTPException(422, "请明确确认使用官方接口向所选账号发布。")
    async with db.connection() as conn:
        # Serialize operator actions on the draft before looking up an idempotency key.
        await conn.execute("SELECT id FROM content_drafts WHERE user_id=%s AND id=%s FOR UPDATE",
                           (owner, payload.draft_id))
        old = await (await conn.execute(
            """SELECT id,draft_id,revision,method,scheduled_at,immediate FROM publish_tasks
               WHERE user_id=%s AND idempotency_key=%s""", (owner, payload.idempotency_key)
        )).fetchone()
        if old:
            if ((old["draft_id"], old["revision"], old["method"]) !=
                    (payload.draft_id, payload.revision, payload.method)
                    or old["immediate"] != (payload.scheduled_at is None)
                    or (not old["immediate"] and old["scheduled_at"] != payload.scheduled_at)):
                raise HTTPException(409, "请求标识已用于另一项发布。")
            return await _task(conn, owner, old["id"])
        row = await _approved(conn, owner, payload.draft_id, payload.revision)
        if not row:
            raise HTTPException(409, "只能发布当前已审核版本，请检查账号和审核状态。")
        due = payload.scheduled_at or datetime.now(UTC)
        if official:
            if not official_enabled() or row["platform"] not in OFFICIAL:
                raise HTTPException(409, "官方自动发布未开启或平台不支持，请选择人工交接。")
            try:
                validate_payload(row)
            except ValueError as exc:
                raise HTTPException(422, str(exc)) from None
            if not await oauth_refresh.covers_due(conn, owner, row["social_account_id"], cfg, due):
                try:
                    await get_access_token(conn, owner, row["social_account_id"], cfg)
                except ValueError:
                    raise HTTPException(409, "请先连接有效的平台授权。") from None
                if row["auth_expires_at"] and row["auth_expires_at"] <= due:
                    raise HTTPException(409, "授权将在排期前过期，请重新授权或改用人工交接。")
        inserted = await (await conn.execute(
            """INSERT INTO publish_tasks
               (user_id,draft_id,revision,approval_id,social_account_id,method,scheduled_at,available_at,
                status,idempotency_key,official_confirmed_at,target_snapshot,immediate)
               VALUES (%s,%s,%s,%s,%s,%s,%s,%s,CASE WHEN %s<=clock_timestamp() THEN 'queued' ELSE 'scheduled' END,
                       %s,CASE WHEN %s THEN now() END,%s,%s)
               ON CONFLICT DO NOTHING RETURNING id""",
            (owner,payload.draft_id,payload.revision,row["approval_id"],row["social_account_id"],
             payload.method,due,due,due,payload.idempotency_key,official,Jsonb(_snapshot(row,payload.method)),
             payload.scheduled_at is None)
        )).fetchone()
        if not inserted:
            raise HTTPException(409, "该版本已存在排期或已发布，不能重复提交。")
        return await _task(conn, owner, inserted["id"])


async def _lock(conn, owner, task_id):
    # Same order as draft edits and account revocation: draft, account, then task.
    row = await (await conn.execute(
        """SELECT t.draft_id,t.social_account_id FROM publish_tasks t JOIN content_drafts d
           ON (d.user_id,d.id)=(t.user_id,t.draft_id) WHERE t.user_id=%s AND t.id=%s FOR UPDATE OF d""",
        (owner, task_id)
    )).fetchone()
    if not row:
        raise HTTPException(404, "找不到发布任务。")
    await conn.execute("SELECT id FROM social_accounts WHERE user_id=%s AND id=%s FOR UPDATE",
                       (owner, row["social_account_id"]))
    return await (await conn.execute(
        "SELECT * FROM publish_tasks WHERE user_id=%s AND id=%s FOR UPDATE", (owner, task_id)
    )).fetchone()


async def _manual_attempt(conn, task, code):
    await conn.execute(
        """INSERT INTO publish_attempts(user_id,task_id,attempt_no,state,sanitized_error_code,finished_at)
           VALUES (%s,%s,%s,'manual_action',%s,now())""", (task["user_id"], task["id"], task["attempts"] + 1, code)
    )


@router.post("/schedule/{task_id}/cancel")
async def cancel(task_id: UUID, db: DB, owner: Owner, payload: Cancellation | None = None):
    async with db.connection() as conn:
        task = await _lock(conn, owner, task_id)
        if task["status"] == "cancelled":
            return await _task(conn, owner, task_id)
        uncertain = task["status"] == "needs_reconciliation"
        if uncertain:
            if payload is None or not payload.confirmed_not_published:
                raise HTTPException(409, "请先在平台核实尚未发布，再确认取消。")
            await _manual_attempt(conn, task, "confirmed_not_published")
        elif task["status"] not in ("scheduled", "queued"):
            raise HTTPException(409, "当前发布状态不允许取消。")
        await conn.execute(
            """UPDATE publish_tasks SET status='cancelled', attempts=attempts+%s,updated_at=now()
               WHERE user_id=%s AND id=%s""", (int(uncertain), owner, task_id)
        )
        return await _task(conn, owner, task_id)


@router.post("/schedule/{task_id}/complete")
async def complete(task_id: UUID, payload: Completion, db: DB, owner: Owner):
    async with db.connection() as conn:
        task = await _lock(conn, owner, task_id)
        if task["status"] == "succeeded" and task["external_post_url"] == payload.external_post_url:
            if payload.published_at is not None and payload.published_at != task["published_at"]:
                raise HTTPException(409, "作品已登记，不能重新指定发布时间。")
            return await _task(conn, owner, task_id)
        if payload.published_at and payload.published_at > datetime.now(UTC):
            raise HTTPException(422, "实际发布时间不能在未来。")
        manual = task["method"] == "manual_handoff" and task["status"] in ("queued", "scheduled")
        if not (manual or task["status"] == "needs_reconciliation") or task["scheduled_at"] > datetime.now(UTC):
            raise HTTPException(409, "仅可确认已到期的人工交接或待核实的发布。")
        row = await _approved(conn, owner, task["draft_id"], task["revision"], task["approval_id"])
        if not row or _snapshot(row, task["method"]) != task["target_snapshot"]:
            raise HTTPException(409, "审核版本失效或账号目标已变更。")
        try:
            post_id = permalink(row["platform"], payload.external_post_url)
        except ValueError:
            raise HTTPException(422, "请填写目标平台的 HTTPS 作品永久链接。") from None
        if row["platform"] == "douyin" and task["method"] == "official_api":
            from urllib.parse import urlsplit
            # A v.douyin.com short code is not a stable work ID. Do not
            # overwrite a numeric receipt with another work or share token.
            if (urlsplit(payload.external_post_url).hostname not in ("douyin.com", "www.douyin.com")
                    or not post_id.isascii() or not post_id.isdigit() or len(post_id) > 24
                    or (task["external_post_id"] and task["external_post_id"] != post_id)):
                raise HTTPException(422, "请填写与本次投稿一致的抖音作品完整链接，不支持短链接。")
        try:
            await conn.execute(
                """UPDATE publish_tasks SET status='succeeded',attempts=attempts+1,external_post_id=%s,
                   external_post_url=%s,published_at=coalesce(%s::timestamptz,now()),last_error_code=NULL,updated_at=now()
                   WHERE user_id=%s AND id=%s""", (post_id,payload.external_post_url,payload.published_at,owner,task_id)
            )
        except psycopg.errors.UniqueViolation:
            raise HTTPException(409, "该作品链接已关联其他发布任务。") from None
        await _manual_attempt(conn, task, None)
        return await _task(conn, owner, task_id)


async def _expire_claims(conn, owner):
    expired = await (await conn.execute(
        """UPDATE publish_tasks SET status='needs_reconciliation',last_error_code='claim_expired',
             claim_token=NULL, claimed_at=NULL,updated_at=now()
           WHERE user_id=%s AND status='running' AND method='official_api'
             AND claimed_at<now()-interval '5 minutes' RETURNING id,attempts""", (owner,)
    )).fetchall()
    for task in expired:
        await conn.execute(
            """UPDATE publish_attempts SET state='unknown_outcome',sanitized_error_code='claim_expired',
                finished_at=now() WHERE user_id=%s AND task_id=%s AND attempt_no=%s AND state='started'""",
            (owner, task["id"], task["attempts"])
        )
    return len(expired)


async def _claim(conn, owner, settings, *, after_refresh=None):
    task = await (await conn.execute(
        """SELECT t.* FROM publish_tasks t
           JOIN content_drafts d ON (d.user_id,d.id)=(t.user_id,t.draft_id)
           JOIN social_accounts a ON (a.user_id,a.id)=(t.user_id,t.social_account_id)
           WHERE t.user_id=%s AND t.scheduled_at<=now() AND t.available_at<=now()
             AND (t.status='scheduled' OR (t.status='queued' AND t.method='official_api'))
             AND (%s::uuid IS NULL OR t.id=%s)
             AND (t.method!='official_api' OR NOT EXISTS (
                   SELECT 1 FROM social_authorizations s
                    WHERE (s.user_id,s.social_account_id)=(a.user_id,a.id)
                      AND s.refresh_started_at>now()-interval '90 seconds'))
           ORDER BY t.available_at,t.scheduled_at,t.id LIMIT 1 FOR UPDATE OF d,a,t SKIP LOCKED""",
        (owner, after_refresh, after_refresh)
    )).fetchone()
    if not task:
        return None
    row = await _approved(conn, owner, task["draft_id"], task["revision"], task["approval_id"])
    error = None
    if not row or _snapshot(row, task["method"]) != task["target_snapshot"]:
        error = "approval_or_target_changed"
    elif task["method"] == "manual_handoff":
        await conn.execute("UPDATE publish_tasks SET status='queued',updated_at=now() WHERE id=%s", (task["id"],))
        return {}
    elif task["method"] != "official_api" or not official_enabled() or not task["official_confirmed_at"]:
        error = "official_publish_disabled"
    else:
        try:
            validate_payload(row)
            if after_refresh is None:
                renewal = await oauth_refresh.reserve(conn, owner, row["social_account_id"], settings)
                if renewal:
                    return {"renewal": renewal, "id": task["id"]}
            token = await get_access_token(conn, owner, row["social_account_id"], settings)
        except oauth_refresh.Busy:
            return {}
        except ValueError:
            error = "authorization_or_payload_invalid"
    attempt = task["attempts"] + 1
    claim = uuid4() if not error else None
    await conn.execute(
        """UPDATE publish_tasks SET status=%s,attempts=%s,claim_token=%s,
           claimed_at=CASE WHEN %s THEN now() END,last_error_code=%s,updated_at=now()
           WHERE user_id=%s AND id=%s""",
        ("failed" if error else "running", attempt, claim, not error, error, owner, task["id"])
    )
    await conn.execute(
        """INSERT INTO publish_attempts(user_id,task_id,attempt_no,state,sanitized_error_code,finished_at)
           VALUES (%s,%s,%s,%s,%s,CASE WHEN %s THEN now() END)""",
        (owner, task["id"], attempt, "failed_safe" if error else "started", error, bool(error))
    )
    if error:
        return {}
    return {"row": row, "token": token, "id": task["id"], "claim": claim, "attempt": attempt}


async def _finish(conn, owner, operation, outcome: Outcome):
    if outcome.code == "provider_401":
        # A delayed 401 from the previous credential must not invalidate a fresh one.
        await conn.execute("SELECT id FROM social_accounts WHERE user_id=%s AND id=%s FOR UPDATE",
                           (owner, operation["row"]["social_account_id"]))
        await conn.execute(
            """UPDATE social_accounts a SET auth_status=CASE WHEN s.refresh_token_ciphertext IS NULL
                       THEN 'expired' ELSE 'connected' END,auth_expires_at=now(),last_auth_check_at=now()
               FROM social_authorizations s WHERE (s.user_id,s.social_account_id)=(a.user_id,a.id)
               AND a.user_id=%s AND a.id=%s AND s.secret_ref=%s""",
            (owner, operation["row"]["social_account_id"], operation["row"]["secret_ref"])
        )
    result = await conn.execute(
        """UPDATE publish_tasks SET status=%s,last_error_code=%s,external_post_id=%s,external_post_url=%s,
            published_at=CASE WHEN %s THEN now() END,claim_token=NULL,claimed_at=NULL,updated_at=now()
           WHERE user_id=%s AND id=%s AND status='running' AND claim_token=%s""",
        (outcome.status, outcome.code, outcome.post_id, outcome.url, outcome.status == "succeeded",
         owner, operation["id"], operation["claim"])
    )
    if result.rowcount:
        state = {"succeeded": "succeeded", "failed": "failed_safe", "needs_reconciliation": "unknown_outcome"}
        await conn.execute(
            """UPDATE publish_attempts SET state=%s,sanitized_error_code=%s,provider_request_id=%s,finished_at=now()
               WHERE user_id=%s AND task_id=%s AND attempt_no=%s""",
            (state[outcome.status], outcome.code, outcome.provider_request_id, owner, operation["id"], operation["attempt"])
        )


async def run_due(pool: AsyncConnectionPool, owner: UUID, settings: Settings, *, limit: int = 10,
                  transport: httpx.AsyncBaseTransport | None = None) -> int:
    async with pool.connection() as conn:
        processed = await _expire_claims(conn, owner)
    for _ in range(limit):
        async with pool.connection() as conn:
            operation = await _claim(conn, owner, settings)
        if operation is None:
            break
        processed += 1
        if not operation:
            continue
        if "renewal" in operation:
            # No durable publish claim or HTTP write until the exact intent, human
            # approval, feature flag and target have all been checked a second time.
            await oauth_refresh.renew(pool, settings, operation["renewal"], transport=transport)
            async with pool.connection() as conn:
                operation = await _claim(conn, owner, settings, after_refresh=operation["id"])
            if not operation:
                continue
        # No transaction or lock across network I/O. Edits, cancellations and target
        # switches are blocked once this exact claim is durable.
        outcome = await publish(operation["row"], operation["token"], transport=transport)
        try:
            async with pool.connection() as conn:
                await _finish(conn, owner, operation, outcome)
        except psycopg.errors.UniqueViolation:
            async with pool.connection() as conn:
                await _finish(conn, owner, operation, Outcome("needs_reconciliation", "duplicate_receipt"))
    return processed


@router.post("/schedule/run")
async def dispatch(request: Request, db: DB, owner: Owner, cfg: Config):
    processed = await run_due(db, owner, cfg, limit=3, transport=getattr(request.app.state, "publisher_transport", None))
    return {"processed": processed}
