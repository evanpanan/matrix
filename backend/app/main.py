from __future__ import annotations

from contextlib import asynccontextmanager

import httpx
import psycopg
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from psycopg.rows import dict_row
from psycopg_pool import AsyncConnectionPool, PoolTimeout

from app import accounts, analytics, distribution, llm_configs, oauth, overview, radar, studio, studio_jobs
from app import handoff
from app.config import Settings
from app.dependencies import DB
from app.llm import InvalidEndpoint, KeyUnavailable, KeyVault, OpenAICompatibleClient


def create_app(cfg: Settings | None = None, *, transport: httpx.AsyncBaseTransport | None = None) -> FastAPI:
    @asynccontextmanager
    async def lifespan(api: FastAPI):
        config = cfg or Settings()
        api.state.settings = config
        api.state.vault = KeyVault(config.llm_encryption_key)
        pool = AsyncConnectionPool(
            conninfo=config.database_url.get_secret_value(),
            open=False, min_size=0, max_size=8, timeout=5,
            kwargs={"row_factory": dict_row, "connect_timeout": 5, "options": "-c statement_timeout=8000"},
        )
        async with pool, httpx.AsyncClient(
            timeout=httpx.Timeout(20, connect=5), follow_redirects=False,
            trust_env=False, transport=transport,
            limits=httpx.Limits(max_connections=10, max_keepalive_connections=5),
        ) as http:
            api.state.pool = pool
            api.state.llm = OpenAICompatibleClient(http, config.allowed_hosts)
            yield

    api = FastAPI(title="OmniMedia Matrix Studio API", version="2.0.0", lifespan=lifespan)

    @api.middleware("http")
    async def protect_responses(request: Request, call_next):
        response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        return response

    @api.exception_handler(RequestValidationError)
    async def validation_error(_: Request, exc: RequestValidationError):
        # Default validation responses can echo the entire request, including bad API keys.
        field = exc.errors()[0].get("loc", ("body",))[-1]
        detail = {
            "keywords": "请填写 3–5 个不重复的关键词，每项最多 40 字。",
            "benchmark_accounts": "对标账号最多 20 个，不能重复，每项最多 120 字。",
            "api_key": "API Key 只能包含可见 ASCII 字符，最长 4096 位。",
            "platform": "请选择支持的平台。",
            "scenario": "场景必须是 copy、vision 或 review。",
        }.get(field, "参数不符合要求，请检查字段、长度和格式。")
        return JSONResponse(status_code=422, content={"detail": detail})

    @api.exception_handler(InvalidEndpoint)
    @api.exception_handler(KeyUnavailable)
    async def config_error(_: Request, exc: Exception):
        return JSONResponse(status_code=422, content={"detail": str(exc)})

    @api.exception_handler(psycopg.errors.UniqueViolation)
    async def duplicate(_: Request, exc: Exception):
        return JSONResponse(status_code=409, content={"detail": "同一平台已存在该账号标识。"})

    @api.exception_handler(psycopg.IntegrityError)
    async def integrity_error(_: Request, exc: Exception):
        return JSONResponse(status_code=409, content={"detail": "数据存在冲突，请检查输入或刷新后重试。"})

    @api.exception_handler(psycopg.Error)
    @api.exception_handler(PoolTimeout)
    async def database_error(_: Request, exc: Exception):
        return JSONResponse(status_code=503, content={"detail": "数据库暂不可用，请检查服务与迁移状态。"})

    @api.get("/healthz", include_in_schema=False)
    async def healthz(db: DB):
        async with db.connection() as conn:
            state = await conn.execute("SELECT count(*) AS required FROM schema_migrations WHERE version IN (1,10,12,13,14,15,16)")
            if (await state.fetchone())["required"] != 7:
                return JSONResponse(status_code=503, content={"detail":"数据库迁移尚未完成。"})
        return {"status": "ok"}

    for router in (overview.router, accounts.router, llm_configs.router,
                   radar.router, studio.router, studio_jobs.router, distribution.router,
                   analytics.router, oauth.router, handoff.router):
        api.include_router(router, prefix="/api/v1")
    return api


app = create_app()
