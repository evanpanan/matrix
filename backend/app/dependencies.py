from __future__ import annotations

from secrets import compare_digest
from typing import Annotated
from uuid import UUID

from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from psycopg_pool import AsyncConnectionPool

from app.config import Settings


def pool(request: Request) -> AsyncConnectionPool:
    return request.app.state.pool


def settings(request: Request) -> Settings:
    return request.app.state.settings


DB = Annotated[AsyncConnectionPool, Depends(pool)]
Config = Annotated[Settings, Depends(settings)]
bearer = HTTPBearer(auto_error=False)


async def operator(
    db: DB,
    cfg: Config,
    auth: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)],
) -> UUID:
    if not auth or not compare_digest(
        auth.credentials.encode(), cfg.app_api_token.get_secret_value().encode()
    ):
        raise HTTPException(401, "需要有效的服务凭证。", headers={"WWW-Authenticate": "Bearer"})
    async with db.connection() as conn:
        result = await conn.execute(
            "SELECT 1 FROM users WHERE id = %s AND status = 'active'", (cfg.app_user_id,)
        )
        if not await result.fetchone():
            raise HTTPException(403, "工作台账号未启用。")
    return cfg.app_user_id


Owner = Annotated[UUID, Depends(operator)]
