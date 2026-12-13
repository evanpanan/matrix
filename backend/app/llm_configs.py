from uuid import UUID

from fastapi import APIRouter, HTTPException, Request, Response

from app.dependencies import DB, Owner
from app.llm import KeyVault, Provider, normalize_base_url
from app.schemas import LLMOut, LLMWrite, ProbeResult, Scenario

router = APIRouter(prefix="/llm-configs", tags=["模型设置"])
FIELDS = "scenario, base_url, model, api_key_ciphertext IS NOT NULL AS has_api_key, updated_at"


@router.get("", response_model=list[LLMOut])
async def list_llms(owner: Owner, db: DB):
    async with db.connection() as conn:
        result = await conn.execute(
            f"SELECT {FIELDS} FROM llm_configs WHERE user_id=%s ORDER BY scenario", (owner,)
        )
        return await result.fetchall()


async def resolve_provider(
    conn, request: Request, owner: UUID, scenario: Scenario, payload: LLMWrite, *, lock: bool
) -> Provider:
    base_url = normalize_base_url(payload.base_url, request.app.state.settings.allowed_hosts)
    secret = payload.api_key
    if secret is None:
        rows = await conn.execute(
            """SELECT base_url, api_key_ciphertext FROM llm_configs
               WHERE user_id=%s AND scenario=%s""" + (" FOR UPDATE" if lock else ""),
            (owner, scenario),
        )
        previous = await rows.fetchone()
        if previous is None:
            raise HTTPException(422, "首次配置请填写 API Key。")
        if previous["base_url"] != base_url:
            raise HTTPException(422, "修改服务地址时，必须重新填写 API Key。")
        vault: KeyVault = request.app.state.vault
        secret = vault.open(previous["api_key_ciphertext"], owner, scenario, base_url)
    return Provider(base_url, payload.model, secret)


@router.put("/{scenario}", response_model=LLMOut)
async def save_llm(scenario: Scenario, body: LLMWrite, request: Request, owner: Owner, db: DB):
    async with db.connection() as conn:
        provider = await resolve_provider(conn, request, owner, scenario, body, lock=True)
        cipher = request.app.state.vault.seal(provider.api_key, owner, scenario, provider.base_url)
        result = await conn.execute(
            f"""INSERT INTO llm_configs (user_id, scenario, base_url, model, api_key_ciphertext)
                VALUES (%s,%s,%s,%s,%s)
                ON CONFLICT (user_id,scenario) DO UPDATE SET
                  base_url=excluded.base_url, model=excluded.model,
                  api_key_ciphertext=excluded.api_key_ciphertext, updated_at=now()
                RETURNING {FIELDS}""",
            (owner, scenario, provider.base_url, provider.model, cipher),
        )
        return await result.fetchone()


@router.post("/{scenario}/test", response_model=ProbeResult)
async def test_llm(scenario: Scenario, body: LLMWrite, request: Request, owner: Owner, db: DB):
    """Send a fixed prompt with the draft settings. Never persist or return provider content."""
    async with db.connection() as conn:
        provider = await resolve_provider(conn, request, owner, scenario, body, lock=False)
    # Do not hold a Postgres connection while waiting on an external model.
    return await request.app.state.llm.probe(provider)


@router.delete("/{scenario}", status_code=204)
async def delete_llm(scenario: Scenario, owner: Owner, db: DB):
    async with db.connection() as conn:
        result = await conn.execute(
            "DELETE FROM llm_configs WHERE user_id=%s AND scenario=%s", (owner, scenario)
        )
        if not result.rowcount:
            raise HTTPException(404, "此场景尚未配置。")
    return Response(status_code=204)
