#!/usr/bin/env python3
"""Create a private .env without printing its secrets or overwriting it."""
import base64
import secrets
import os
from pathlib import Path

root = Path(__file__).resolve().parent.parent
data = (root / ".env.example").read_text()
values = {
    "POSTGRES_PASSWORD": secrets.token_hex(24),
    "APP_API_TOKEN": secrets.token_urlsafe(48),
    "LLM_ENCRYPTION_KEY": base64.urlsafe_b64encode(secrets.token_bytes(32)).decode(),
}
for name, value in values.items():
    data = data.replace(f"{name}=\n", f"{name}={value}\n")
try:
    fd = os.open(root / ".env", os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
except FileExistsError:
    raise SystemExit(".env 已存在，未覆盖；请保留原 LLM_ENCRYPTION_KEY 以便解密已保存密钥。")
with os.fdopen(fd, "w") as f:
    f.write(data)
print("已生成本地 .env，凭据未输出。")
