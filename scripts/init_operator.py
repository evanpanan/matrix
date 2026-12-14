#!/usr/bin/env python3
"""Generate private access files without modifying existing settings or logging secrets."""
import argparse
import hashlib
import os
from pathlib import Path
import re
import secrets
from urllib.parse import urlsplit


def valid_origin(origin: str) -> str:
    try:
        u = urlsplit(origin)
        host = u.hostname or ""
        port = u.port
        if (origin == "https://" + host + ("" if port is None else f":{port}")
                and port not in (0, 443) and "localhost" not in host.split(".")
                and re.fullmatch(r"(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}", host)):
            return origin
    except ValueError:
        pass
    raise argparse.ArgumentTypeError("请填写小写的 HTTPS 域名，可带非默认端口，不含路径和末尾斜杠。")


def write_new(path: Path, data: str) -> None:
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as f:
        f.write(data)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="创建独立的单人工作台访问密钥与验签设置。")
    parser.add_argument("--origin", required=True, type=valid_origin)
    args = parser.parse_args()
    root = Path(__file__).resolve().parent.parent
    settings, key_file = root / ".env.operator.local", root / ".env.operator-password.local"
    if settings.exists() or key_file.exists():
        raise SystemExit("访问设置或密钥文件已存在，不会覆盖。请先按操作手册处理旧文件。")
    password = secrets.token_urlsafe(32)
    digest = hashlib.sha256(password.encode("ascii")).hexdigest()
    write_new(key_file, password + "\n")
    write_new(settings, f"OPERATOR_ORIGIN={args.origin}\nOPERATOR_SECRET_SHA256={digest}\n"
              f"OPERATOR_SIGNING_KEY={secrets.token_hex(32)}\n")
    print("已生成 .env.operator.local。请在本机将 .env.operator-password.local 中的密钥"
          "保存到密码管理器后移除明文文件；两份文件都不要上传。")
