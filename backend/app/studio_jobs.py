"""Durable render queue. Primary state is in PostgreSQL, not the broker."""
from __future__ import annotations

from uuid import UUID

import httpx
from fastapi import APIRouter, HTTPException
from psycopg.types.json import Jsonb

from app.dependencies import DB, Owner

router=APIRouter(tags=["素材队列"])
_SELECT="id,draft_id,status,result,public_error AS error,created_at,claimed_at,completed_at"


@router.post("/drafts/{draft_id}/render/queue",status_code=202)
async def enqueue_render(draft_id: UUID, payload: dict, db: DB, owner: Owner):
    from app.studio import Render
    from pydantic import ValidationError
    try:
        params=Render.model_validate(payload).model_dump(mode="json")
    except ValidationError:
        raise HTTPException(422,"请检查渲染格式、素材类型和稿件版本。") from None
    async with db.connection() as conn:
        result=await conn.execute(
            """SELECT d.current_revision FROM content_drafts d
               JOIN social_accounts a ON a.id=d.social_account_id AND a.user_id=d.user_id AND a.archived_at IS NULL
               WHERE d.id=%s AND d.user_id=%s AND d.status NOT IN ('archived','generating','approved') FOR UPDATE OF d""",
            (draft_id,owner)
        )
        draft=await result.fetchone()
        if not draft:
            raise HTTPException(404,"稿件不存在，或当前不可渲染。")
        if draft["current_revision"] is None or draft["current_revision"]!=params["expected_revision"]:
            raise HTTPException(409,"稿件已有更新，请刷新再提交渲染。")
        result=await conn.execute(
            f"""INSERT INTO studio_jobs(user_id,draft_id,payload) VALUES(%s,%s,%s)
                ON CONFLICT(user_id,draft_id) WHERE status IN ('queued','running') DO NOTHING
                RETURNING {_SELECT}""",
            (owner,draft_id,Jsonb(params))
        )
        row=await result.fetchone()
        if not row:
            prior=await conn.execute(
                f"SELECT {_SELECT},payload FROM studio_jobs WHERE user_id=%s AND draft_id=%s AND status IN ('queued','running')",
                (owner,draft_id)
            )
            row=await prior.fetchone()
            if not row or row.pop("payload")!=params:
                raise HTTPException(409,"此稿件已有另一个渲染任务，请等待完成。")
    return row


@router.get("/studio-jobs/{job_id}")
async def get_render(job_id: UUID, db: DB, owner: Owner):
    async with db.connection() as conn:
        result=await conn.execute(f"SELECT {_SELECT} FROM studio_jobs WHERE user_id=%s AND id=%s",(owner,job_id))
        row=await result.fetchone()
    if row is None:
        raise HTTPException(404,"渲染任务不存在。")
    return row


async def run_render_jobs(application, *, limit: int=1) -> int:
    cfg=application.state.settings
    owner=cfg.app_user_id
    pool=application.state.pool
    async with pool.connection() as conn:
        await conn.execute(
            """UPDATE studio_jobs SET status='failed',public_error='渲染超时，请检查后重新提交。',completed_at=now()
               WHERE user_id=%s AND status='running' AND claimed_at<now()-interval '15 minutes'""",(owner,)
        )
        jobs=await conn.execute(
            """WITH picked AS (
                   SELECT id FROM studio_jobs WHERE user_id=%s AND status='queued'
                   ORDER BY created_at,id FOR UPDATE SKIP LOCKED LIMIT %s
               ) UPDATE studio_jobs j SET status='running',claimed_at=now()
                 FROM picked WHERE j.id=picked.id RETURNING j.id,j.draft_id,j.payload""",
            (owner,min(max(limit,1),3))
        )
        queued=await jobs.fetchall()
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=application,raise_app_exceptions=False),
        base_url="http://render.internal",headers={"Authorization":"Bearer "+cfg.app_api_token.get_secret_value()},
    ) as client:
        for job in queued:
            result=None; error="渲染失败，请检查稿件和服务配置。"
            try:
                response=await client.post(f"/api/v1/drafts/{job['draft_id']}/render",json=job["payload"])
                if response.is_success:
                    result=response.json()
                    if not isinstance(result,dict):
                        result=None
                    else:
                        error=None
                elif response.status_code==409:
                    error="稿件版本已变化，请重新提交渲染。"
                elif response.status_code in (400,422):
                    error="渲染配置不可用，请检查素材和配置后重试。"
            except (httpx.HTTPError,ValueError):
                pass
            async with pool.connection() as conn:
                await conn.execute(
                    """UPDATE studio_jobs SET status=%s,result=%s,public_error=%s,completed_at=now()
                       WHERE id=%s AND user_id=%s AND status='running'""",
                    ("completed" if result is not None else "failed",Jsonb(result) if result is not None else None,error,job["id"],owner)
                )
    return len(queued)
