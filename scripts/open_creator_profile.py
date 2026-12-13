#!/usr/bin/env python3
"""Open an isolated interactive creator browser; never reads or exports cookies."""
import argparse
import os
from pathlib import Path
from uuid import UUID

CREATOR = {
    "wechat_mp": "https://mp.weixin.qq.com/",
    "wechat_channels": "https://channels.weixin.qq.com/platform",
    "douyin": "https://creator.douyin.com/",
    "xiaohongshu": "https://creator.xiaohongshu.com/",
}


def private_directory(path: Path):
    path.mkdir(mode=0o700,exist_ok=True)
    if path.is_symlink() or not path.is_dir():
        raise SystemExit("拒绝使用非目录或软链接作为浏览器状态目录。")
    if os.name=="posix" and path.stat().st_mode & 0o077:
        raise SystemExit("浏览器状态目录权限过宽，请检查权限后再运行。")
    return path


def main():
    parser=argparse.ArgumentParser(description="打开每个账号独立的官方创作中心浏览器，由本人扫码并完成平台操作。")
    parser.add_argument("platform",choices=CREATOR)
    parser.add_argument("account_id",type=UUID,help="工作台账号档案的 UUID（不是用户名）")
    args=parser.parse_args()
    try:
        from playwright.sync_api import sync_playwright
    except ModuleNotFoundError:
        raise SystemExit("请先在本机虚拟环境安装 playwright 并安装其 Chromium 浏览器。") from None
    app=private_directory(Path.home()/".omnimedia")
    profiles=private_directory(app/"browser-profiles")
    account=private_directory(profiles/str(args.account_id))
    profile=private_directory(account/args.platform)
    print("请在打开的官方页面中亲自登录、扫码和发布。关闭浏览器时保留本机独立会话。")
    with sync_playwright() as p:
        context=p.chromium.launch_persistent_context(
            str(profile),headless=False,accept_downloads=False,chromium_sandbox=True,no_viewport=True
        )
        page=context.pages[0] if context.pages else context.new_page()
        try:
            page.goto(CREATOR[args.platform],wait_until="domcontentloaded",timeout=30000)
            # Block while the page is open. No reading, filling or submitting page controls.
            page.wait_for_event("close",timeout=0)
        except KeyboardInterrupt:
            pass
        finally:
            context.close()


if __name__=="__main__":
    main()
