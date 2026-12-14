import os, tempfile
from unittest.mock import patch
from cryptography.fernet import Fernet
from fastapi.testclient import TestClient

os.environ.update(
    DATABASE_URL=os.environ["TEST_DATABASE_URL"],
    OWNER_EMAIL=os.urandom(6).hex() + "@local",
    INTERNAL_TOKEN="test",
    ENCRYPTION_KEY=Fernet.generate_key().decode(),
    MEDIA_ROOT=tempfile.mkdtemp(),
)
from app.main import app, pool
from app.worker import produce, distribute

with TestClient(app, headers={"x-studio-token": "test"}) as c:

    def post(path, **data):
        r = c.post("/studio/" + path, json=data)
        assert r.is_success, r.text
        return r.json()

    a = c.post(
        "/accounts",
        json=dict(
            name="Test",
            platform="x",
            handle="test",
            keywords=["one", "two", "three"],
            persona="test",
            audience="test",
        ),
    ).json()["id"]
    assert c.put("/settings", json={"api_key": "test"}).is_success
    tid = post(
        "topics",
        account_id=a,
        platform="x",
        url="https://example.org/test",
        title="原文",
        likes=4,
        views=100,
    )["id"]
    assert len(c.get("/studio/topics").json()) == 1
    post("drafts", topics=[tid], accounts=[a], format="cards")
    with patch(
        "app.pipeline.ask",
        return_value={
            "title": "渲染测试",
            "body": "这是一段用于渲染验证的测试文字。",
            "breakdown": {"hook": "测试"},
        },
    ):
        produce()

    def draft():
        return c.get("/studio/drafts").json()[0]

    d = draft()
    assert d["status"] == "review", d
    assert c.get("/studio/media/" + d["assets"][0]["id"]).content[:4] == b"\x89PNG"
    assert c.put(
        "/studio/drafts/" + d["id"],
        json={"title": "新标题", "body": "正文", "revision": 1},
    ).is_success
    produce()
    assert draft()["revision"] == 2
    with patch("app.providers.identity", return_value="test"):
        post("token/" + a, token="test")
    assert c.post("/studio/approve/" + d["id"], json={"revision": 1}).status_code == 409
    task = post("approve/" + d["id"], revision=2)["id"]
    post("cancel/" + task)
    assert draft()["revision"] == 3
    task = post("approve/" + d["id"], revision=3)["id"]
    with patch(
        "app.worker.publish", return_value=("test", "https://example.org/test")
    ) as mock:
        distribute()
        distribute()
        assert mock.call_count == 1
    post("metrics/" + task, views=100, likes=5, window_hours=24)
    post("daily/" + a, day="2026-01-01", followers=10)
    with patch(
        "app.pipeline.ask",
        return_value=dict(
            strengths="a", diagnoses="b", suggestions="c", keywords=["d", "e", "f"]
        ),
    ):
        post("apply/" + post("reviews/" + a)["id"])
    assert c.get("/accounts").json()[0]["keywords"] == ["d", "e", "f"]
    assert float(c.get("/studio/analytics/" + a).json()["posts"][0]["rate"]) == 5
    print("PIPELINE PASS")
