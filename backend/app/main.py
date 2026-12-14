import os
from contextlib import asynccontextmanager
from pathlib import Path
from secrets import compare_digest
from typing import Literal
from uuid import UUID

from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from psycopg.errors import UniqueViolation
from pydantic import BaseModel, ConfigDict, Field, field_validator

from .config import pool, settings
from .llm import Config, LLMClient, prepare


@asynccontextmanager
async def lifespan(app):
    pool.open(wait=True)
    with pool.connection() as db:
        if os.getenv("INIT_EMPTY_DATABASE") == "1":
            db.execute("select pg_advisory_xact_lock(1284321)")
            if not db.execute(
                "select exists(select 1 from pg_tables where schemaname=current_schema()) as populated"
            ).fetchone()["populated"]:
                schema = (
                    (Path(__file__).resolve().parents[1] / "schema.sql")
                    .read_text()
                    .strip()
                )
                db.execute(schema.removeprefix("BEGIN;").removesuffix("COMMIT;"))
        app.state.uid = db.execute(
            """INSERT INTO users(email,display_name) VALUES(%s,'管理员')
            ON CONFLICT(email) DO UPDATE SET email=excluded.email RETURNING id""",
            (settings.owner_email,),
        ).fetchone()["id"]
    yield
    pool.close()


def auth(x_studio_token: str = Header("")):
    if not settings.internal_token or not compare_digest(
        x_studio_token, settings.internal_token
    ):
        raise HTTPException(401, "未授权")


app = FastAPI(lifespan=lifespan, dependencies=[Depends(auth)])


@app.exception_handler(RequestValidationError)
async def invalid(request, exc):
    return JSONResponse(
        {"detail": "请检查字段：" + "、".join(str(e["loc"][-1]) for e in exc.errors())},
        422,
    )


def uid():
    return app.state.uid


def current(db):
    return db.execute("SELECT * FROM llm_configs WHERE user_id=%s", (uid(),)).fetchone()


@app.get("/settings")
def read():
    with pool.connection() as db:
        row = current(db)
        return {
            **(
                Config.model_validate(
                    {k: row[k] for k in Config.model_fields if k in row}
                )
                if row
                else Config()
            ).model_dump(exclude={"api_key"}),
            "configured": bool(row and row["key_cipher"]),
        }


@app.put("/settings")
def save(config: Config):
    with pool.connection() as db:
        key = prepare(config, current(db))
        db.execute(
            """INSERT INTO llm_configs(user_id,base_url,key_cipher,copy_model,vision_model,review_model,tts_provider,image_url,image_model)
          VALUES(%s,%s,%s,%s,%s,%s,%s,%s,%s) ON CONFLICT(user_id) DO UPDATE SET
          base_url=excluded.base_url,key_cipher=excluded.key_cipher,copy_model=excluded.copy_model,
          vision_model=excluded.vision_model,review_model=excluded.review_model,tts_provider=excluded.tts_provider,
          image_url=excluded.image_url,image_model=excluded.image_model,updated_at=now()""",
            (
                uid(),
                config.base_url.rstrip("/"),
                key,
                config.copy_model,
                config.vision_model,
                config.review_model,
                config.tts_provider,
                config.image_url,
                config.image_model,
            ),
        )
    return {"ok": True}


@app.post("/settings/test")
def test(config: Config, scene: Literal["copy", "vision", "review"] = "copy"):
    with pool.connection() as db:
        key = prepare(config, current(db))
    LLMClient(config, key).chat(scene, [{"role": "user", "content": "Reply only OK"}])
    return {"ok": True}


class Account(BaseModel):
    model_config = ConfigDict(
        str_strip_whitespace=True, str_min_length=1, extra="forbid"
    )
    platform: Literal[
        "wechat", "channels", "douyin", "xiaohongshu", "x", "youtube", "reddit"
    ]
    name: str
    handle: str
    keywords: list[str] = Field(min_length=3, max_length=5)
    audience: str
    persona: str
    benchmarks: list[str] = []

    @field_validator("keywords")
    @classmethod
    def distinct(cls, v):
        if len(set(map(str.casefold, v))) != len(v):
            raise ValueError("重复关键词")
        return v


@app.get("/accounts")
def accounts():
    with pool.connection() as db:
        return db.execute(
            """SELECT *, CASE WHEN expires_at<=now() THEN 'expired'
          WHEN expires_at<now()+interval '3 days' THEN 'expiring' ELSE auth_status END AS state
          FROM social_accounts WHERE user_id=%s AND archived_at IS NULL ORDER BY created_at DESC""",
            (uid(),),
        ).fetchall()


@app.post("/accounts")
@app.put("/accounts/{account_id}")
def write(data: Account, account_id: UUID | None = None):
    try:
        with pool.connection() as db:
            params = dict(data.model_dump(), owner=uid(), id=account_id)
            if account_id:
                sql = """UPDATE social_accounts SET name=%(name)s, keywords=%(keywords)s,
                    audience=%(audience)s,persona=%(persona)s,benchmarks=%(benchmarks)s,updated_at=now()
                    WHERE id=%(id)s AND user_id=%(owner)s AND archived_at IS NULL
                    AND platform=%(platform)s AND handle=%(handle)s RETURNING id"""
            else:
                sql = """INSERT INTO social_accounts(user_id,platform,name,handle,keywords,audience,persona,benchmarks)
                    VALUES(%(owner)s,%(platform)s,%(name)s,%(handle)s,%(keywords)s,%(audience)s,%(persona)s,%(benchmarks)s) RETURNING id"""
            row = db.execute(sql, params).fetchone()
            if not row:
                raise HTTPException(404, "账号不存在或身份已变更")
            return row
    except UniqueViolation:
        raise HTTPException(409, "平台账号已存在")


@app.delete("/accounts/{account_id}")
def archive(account_id: UUID):
    with pool.connection() as db:
        if not db.execute(
            "UPDATE social_accounts SET archived_at=now() WHERE id=%s AND user_id=%s AND archived_at IS NULL",
            (account_id, uid()),
        ).rowcount:
            raise HTTPException(404, "账号不存在")
    return {"ok": True}


@app.get("/overview")
def overview(days: Literal["7", "30"] = "7"):
    with pool.connection() as db:
        series = db.execute(
            """SELECT day, sum(views)::bigint AS views,sum(engagements)::bigint AS engagements
            FROM account_daily JOIN social_accounts ON account_id=id WHERE user_id=%s AND archived_at IS NULL
            AND day BETWEEN (now() AT TIME ZONE 'Asia/Shanghai')::date-%s+1 AND (now() AT TIME ZONE 'Asia/Shanghai')::date
            GROUP BY day ORDER BY day""",
            (uid(), int(days)),
        ).fetchall()
        posts = db.execute(
            """SELECT a.name,a.platform,d.title,t.status,t.scheduled_at FROM publish_tasks t
            JOIN content_drafts d ON t.draft_id=d.id JOIN social_accounts a ON d.account_id=a.id
            WHERE a.user_id=%s AND a.archived_at IS NULL ORDER BY t.created_at DESC LIMIT 8""",
            (uid(),),
        ).fetchall()
        return dict(series=series, posts=posts)


from .pipeline import router

app.include_router(router)

from .discovery import router as discovery_router

app.include_router(discovery_router)
