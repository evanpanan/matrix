import os
from cryptography.fernet import Fernet

os.environ.update(
    DATABASE_URL=os.environ["TEST_DATABASE_URL"],
    OWNER_EMAIL="test-" + os.urandom(8).hex() + "@local",
    INTERNAL_TOKEN="test",
    ENCRYPTION_KEY=Fernet.generate_key().decode(),
)
from app.main import app, pool
from fastapi.testclient import TestClient
from unittest.mock import patch
import httpx

with TestClient(app) as c:
    assert c.get("/accounts").status_code == 401
    c.headers.update({"x-studio-token": "test"})
    a = dict(
        name="test",
        platform="x",
        handle="omni",
        keywords=["a", "b", "c"],
        audience="a",
        persona="b",
    )
    i = c.post("/accounts", json=a).json()["id"]
    assert c.post("/accounts", json=a).status_code == 409
    assert c.put("/accounts/" + i, json=a).is_success
    assert c.get("/accounts").json()[0]["id"] == i
    assert c.get("/overview").is_success
    assert c.put("/settings", json={"api_key": "secret"}).is_success
    assert "secret" not in c.get("/settings").text
    with patch(
        "httpx.Client.post",
        return_value=httpx.Response(
            200,
            request=httpx.Request("POST", "https://example.org"),
            json={"choices": [{"message": {"content": "OK"}}]},
        ),
    ):
        from app.main import test, Config

        assert test(Config(), "copy")["ok"]
    with pool.connection() as db:
        draft = db.execute(
            "insert into content_drafts(account_id,format) values(%s,'text') returning id",
            (i,),
        ).fetchone()["id"]
        import psycopg

        try:
            with db.transaction():
                db.execute(
                    "insert into publish_tasks(draft_id,revision,payload) values(%s,1,'{}')",
                    (draft,),
                )
            assert False
        except psycopg.errors.RaiseException:
            pass
    assert c.delete("/accounts/" + i).is_success
    print("PASS")
