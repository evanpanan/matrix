from uuid import UUID

from fastapi import APIRouter, HTTPException, Response

from app.dependencies import DB, Owner
from app.schemas import AccountCreate, AccountOut, AccountPatch

router = APIRouter(prefix="/accounts", tags=["账号矩阵"])
FIELDS = """id, platform, display_name, handle, keywords, audience, persona_prompt,
            benchmark_accounts, CASE WHEN auth_status='connected' AND auth_expires_at <= now()
            THEN 'expired' ELSE auth_status END AS auth_status, created_at, updated_at"""


@router.get("", response_model=list[AccountOut])
async def list_accounts(owner: Owner, db: DB):
    async with db.connection() as conn:
        rows = await conn.execute(
            f"""SELECT {FIELDS} FROM social_accounts
                WHERE user_id=%s AND archived_at IS NULL ORDER BY created_at DESC, id""",
            (owner,),
        )
        return await rows.fetchall()


@router.post("", response_model=AccountOut, status_code=201)
async def create_account(body: AccountCreate, owner: Owner, db: DB):
    async with db.connection() as conn:
        row = await conn.execute(
            f"""INSERT INTO social_accounts
                (user_id, platform, display_name, handle, keywords, audience, persona_prompt, benchmark_accounts)
                VALUES (%(user_id)s, %(platform)s, %(display_name)s, %(handle)s, %(keywords)s,
                        %(audience)s, %(persona_prompt)s, %(benchmark_accounts)s)
                RETURNING {FIELDS}""",
            {"user_id": owner, **body.model_dump()},
        )
        return await row.fetchone()


async def active_account(conn, owner: UUID, account_id: UUID, *, lock: bool = False):
    rows = await conn.execute(
        f"""SELECT {FIELDS} FROM social_accounts
            WHERE user_id=%s AND id=%s AND archived_at IS NULL""" + (" FOR UPDATE" if lock else ""),
        (owner, account_id),
    )
    row = await rows.fetchone()
    if row is None:
        raise HTTPException(404, "账号不存在或已归档。")
    return row


@router.get("/{account_id}", response_model=AccountOut)
async def get_account(account_id: UUID, owner: Owner, db: DB):
    async with db.connection() as conn:
        return await active_account(conn, owner, account_id)


@router.patch("/{account_id}", response_model=AccountOut)
async def patch_account(account_id: UUID, body: AccountPatch, owner: Owner, db: DB):
    async with db.connection() as conn:
        current = await active_account(conn, owner, account_id, lock=True)
        if body.platform and body.platform != current["platform"]:
            raise HTTPException(409, "不能更换已有账号的平台，请新增另一账号。")
        if body.handle and body.handle != current["handle"] and current["auth_status"] != "unconnected":
            raise HTTPException(409, "请先解除授权，再更改账号标识。")
        values = {**current, **body.model_dump(exclude_unset=True), "user_id": owner}
        rows = await conn.execute(
            f"""UPDATE social_accounts SET display_name=%(display_name)s, handle=%(handle)s,
                  keywords=%(keywords)s, audience=%(audience)s, persona_prompt=%(persona_prompt)s,
                  benchmark_accounts=%(benchmark_accounts)s, updated_at=now()
                WHERE user_id=%(user_id)s AND id=%(id)s AND archived_at IS NULL RETURNING {FIELDS}""",
            values,
        )
        return await rows.fetchone()


@router.delete("/{account_id}", status_code=204)
async def archive_account(account_id: UUID, owner: Owner, db: DB):
    async with db.connection() as conn:
        current = await active_account(conn, owner, account_id, lock=True)
        if current["auth_status"] != "unconnected":
            raise HTTPException(409, "请先解除平台授权，再归档账号。")
        queued = await conn.execute(
            """SELECT 1 FROM publish_tasks WHERE user_id=%s AND social_account_id=%s
               AND status IN ('queued','scheduled','running','needs_reconciliation') LIMIT 1""",
            (owner, account_id),
        )
        if await queued.fetchone():
            raise HTTPException(409, "有未完成的发布任务，请先处理后再归档。")
        await conn.execute(
            """UPDATE social_accounts SET archived_at=now(), updated_at=now()
               WHERE user_id=%s AND id=%s AND archived_at IS NULL""",
            (owner, account_id),
        )
    return Response(status_code=204)
