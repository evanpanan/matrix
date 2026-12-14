from pathlib import Path
from secrets import token_hex
from base64 import urlsafe_b64encode
from os import urandom, open as secure_open, O_CREAT, O_EXCL, O_WRONLY, fdopen

root = Path(__file__).resolve().parent
template = (root / ".env.example").read_text()
for _ in range(2):
    template = template.replace("REPLACE_RANDOM_HEX", token_hex(32), 1)
with fdopen(secure_open(root / ".env", O_WRONLY | O_CREAT | O_EXCL, 0o600), "w") as f:
    f.write(
        template.replace("REPLACE_FERNET_KEY", urlsafe_b64encode(urandom(32)).decode())
    )
