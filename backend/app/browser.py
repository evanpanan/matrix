import fcntl
import json
import time
from contextlib import contextmanager

from fastapi import HTTPException
from playwright.sync_api import sync_playwright

from .pipeline import pool, root

SITES = {
    "wechat": "https://mp.weixin.qq.com/",
    "channels": "https://channels.weixin.qq.com/platform",
    "douyin": "https://creator.douyin.com/",
    "xiaohongshu": "https://creator.xiaohongshu.com/",
}


def config(a):
    f = root / "recipes" / (a["platform"] + ".json")
    if not f.exists():
        raise HTTPException(422, "请先配置平台登录与发布选择器")
    return json.loads(f.read_text())


@contextmanager
def session(a):
    folder = root / "profiles" / str(a["id"])
    folder.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (folder / ".lock").open("w") as lock, sync_playwright() as pw:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        context = pw.chromium.launch_persistent_context(str(folder), headless=True)
        try:
            yield context.pages[0]
        finally:
            context.close()


def verified(page, c, a):
    return (
        page.locator(c["identity"]).first.is_visible()
        and page.locator(c["identity"]).first.inner_text().strip() == a["handle"]
    )


def update(a, ok):
    with pool.connection() as db:
        if ok:
            db.execute(
                "insert into account_credentials(account_id,method,profile_dir) values(%s,'browser',%s) on conflict(account_id) do update set updated_at=now()",
                (a["id"], str(root / "profiles" / str(a["id"]))),
            )
        db.execute(
            "update social_accounts set auth_status=%s,checked_at=now() where id=%s",
            ("active" if ok else "expired", a["id"]),
        )


def login(a):
    c = config(a)
    file = root / "qr" / (str(a["id"]) + ".png")
    file.parent.mkdir(parents=True, exist_ok=True)
    with session(a) as page:
        page.goto(SITES[a["platform"]], wait_until="domcontentloaded")
        try:
            for _ in range(60):
                if verified(page, c, a):
                    return update(a, True)
                qr = page.locator(c["qr"]).first
                if qr.is_visible():
                    file.write_bytes(qr.screenshot())
                time.sleep(2)
            update(a, False)
        finally:
            file.unlink(missing_ok=True)


def check(a):
    c = config(a)
    with session(a) as page:
        page.goto(SITES[a["platform"]], wait_until="domcontentloaded")
        page.wait_for_timeout(5000)
        if verified(page, c, a):
            update(a, True)
        elif page.locator(c["qr"]).first.is_visible():
            update(a, False)


def submit(a, task):
    c = config(a)
    b = task["payload"]
    with session(a) as page:
        page.goto(c["editor"], wait_until="domcontentloaded")
        page.locator(c["identity"]).first.wait_for()
        if not verified(page, c, a):
            raise HTTPException(409, "登录账号不匹配")
        folder = root / "logs"
        folder.mkdir(exist_ok=True)
        try:
            for k in ("video", "image", "cover"):
                files = [v["uri"] for v in b["files"] if v["kind"] == k]
                if files:
                    page.locator(c[k]).set_input_files(files)
            if b["files"]:
                page.locator(c["uploaded"]).wait_for(timeout=240000)
            page.locator(c["title"]).fill(b["title"])
            page.locator(c["body"]).fill(b["body"])
            page.locator(c["publish"]).click()
            link = page.locator(c["result"])
            link.wait_for(timeout=60000)
            url = link.get_attribute("href")
            if not url or not url.startswith("https://"):
                raise HTTPException(409, "请核对平台发布结果")
            return url, url
        finally:
            page.screenshot(path=str(folder / (str(task["id"]) + ".png")))
