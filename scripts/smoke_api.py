"""Local end-to-end Phase 1 check; never calls providers or publishes content."""
import json
import os
from pathlib import Path
import urllib.request
import uuid

root = Path(__file__).resolve().parent.parent
cfg = {}
if (root / ".env").exists():
    for row in (root / ".env").read_text().splitlines():
        if row and not row.startswith("#") and "=" in row:
            k, v = row.split("=", 1)
            cfg[k] = v
port = os.getenv("BACKEND_PORT", cfg.get("BACKEND_PORT", "8000"))
token = os.getenv("APP_API_TOKEN", cfg.get("APP_API_TOKEN", ""))
if not token:
    raise SystemExit("Set APP_API_TOKEN or generate .env.")
base = f"http://127.0.0.1:{int(port)}"

def request(method, path, payload=None):
    r = urllib.request.Request(base + path, method=method, headers={
        "Authorization": f"Bearer {token}", "Content-Type": "application/json",
    }, data=json.dumps(payload).encode() if payload is not None else None)
    with urllib.request.urlopen(r, timeout=8) as res:
        return res.status, json.load(res) if res.status != 204 else None

assert request("GET", "/healthz")[0] == 200
prefix = "/api/v1"
before = request("GET", prefix + "/overview")[1]
assert isinstance(request("GET", prefix + "/llm-configs")[1], list)
payload = {
    "platform": "x", "display_name": "本机自检", "handle": "smoke-" + uuid.uuid4().hex[:10],
    "keywords": ["AI", "写作", "产品"],
    "audience": "本地自检", "persona_prompt": "不对外发布", "benchmark_accounts": [],
}
_, row = request("POST", prefix + "/accounts", payload)
identity = row["id"]
url = prefix + "/accounts/" + identity
try:
    assert row["auth_status"] == "unconnected"
    assert identity in [v["id"] for v in request("GET", prefix + "/accounts")[1]]
    _, updated = request("PATCH", url, {**payload, "display_name": "已编辑"})
    assert updated["display_name"] == "已编辑"
    assert request("GET", prefix + "/overview")[1]["accounts_total"] >= before["accounts_total"] + 1
finally:
    assert request("DELETE", url)[0] == 204
assert identity not in [v["id"] for v in request("GET", prefix + "/accounts")[1]]
print("PASS: FastAPI healthy; overview; LLM config list; create, read, edit and archive account.")
