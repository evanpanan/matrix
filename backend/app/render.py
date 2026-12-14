import asyncio
import base64
import html
import os
import subprocess
import textwrap
from uuid import uuid4

import httpx
from fastapi import HTTPException

from .config import cipher


def render(d, root, client):
    folder = root / "media" / str(uuid4())
    folder.mkdir(parents=True, exist_ok=True)
    video = d["format"] == "video"
    width, height = (
        (1920, 1080)
        if d["generation_config"]["landscape"]
        else (1080, 1920 if video else 1440)
    )
    files = []
    if d["generation_config"]["mode"] == "image":
        cfg = client.config
        url = (cfg.image_url or cfg.base_url).rstrip("/")
        key = (
            os.getenv("IMAGE_API_KEY")
            if url != cfg.base_url.rstrip("/")
            else cipher.decrypt(client.encrypted).decode()
        )
        if not key or not cfg.image_model or not url.startswith("https://"):
            raise HTTPException(422, "请配置生图模型和对应密钥")
        r = httpx.post(
            url + "/images/generations",
            headers={"Authorization": "Bearer " + key},
            json=dict(
                model=cfg.image_model,
                prompt="Editorial illustration, no text: " + d["title"],
                n=1,
                response_format="b64_json",
            ),
            timeout=150,
        )
        r.raise_for_status()
        f = folder / "art.png"
        f.write_bytes(base64.b64decode(r.json()["data"][0]["b64_json"], validate=True))
        files.append(("image", f))
    else:
        from playwright.sync_api import sync_playwright

        with sync_playwright() as pw:
            browser = pw.chromium.launch(channel=os.getenv("CHROME_CHANNEL") or None)
            page = browser.new_page(viewport=dict(width=width, height=height))
            lines = textwrap.wrap(d["body"], 16, break_long_words=True)
            pages = (
                [""]
                if video
                else ["\n".join(lines[i : i + 10]) for i in range(0, len(lines), 10)]
            )
            for i, part in enumerate(pages):
                page.set_content(
                    f"""<meta charset=utf-8><style>body{{margin:0;background:linear-gradient(148deg,#052c29,#101525);color:white;padding:80px;font:48px/1.6 sans-serif}}header{{font-size:32px;color:#34d399;letter-spacing:3px}}h1{{font-size:70px;line-height:1.25;overflow-wrap:anywhere}}article{{white-space:pre-wrap;overflow-wrap:anywhere}}</style><header>OMNIMEDIA　/　{i + 1:02d}</header><h1>{html.escape(d["title"])}</h1><article>{html.escape(part)}</article>"""
                )
                page.evaluate(
                    """()=>{const h=document.querySelector("h1");while(document.body.scrollHeight>innerHeight && parseFloat(getComputedStyle(h).fontSize)>26)h.style.fontSize=parseFloat(getComputedStyle(h).fontSize)-2+"px"}"""
                )
                if page.evaluate("document.body.scrollHeight>innerHeight"):
                    raise HTTPException(422, "卡片标题过长，请缩短")
                f = folder / f"{i}.png"
                page.screenshot(path=str(f))
                files.append(("image", f))
            browser.close()
    if not video:
        return files
    import edge_tts
    from faster_whisper import WhisperModel

    asyncio.run(
        edge_tts.Communicate(
            d["body"], os.getenv("VOICE", "zh-CN-XiaoxiaoNeural")
        ).save(str(folder / "voice.mp3"))
    )
    model = WhisperModel(
        os.getenv("WHISPER_MODEL", "small"), device="cpu", compute_type="int8"
    )
    segs, _ = model.transcribe(str(folder / "voice.mp3"), word_timestamps=True)

    def timestamp(t):
        ms = round(t * 1000)
        return f"{ms // 3600000:02}:{ms // 60000 % 60:02}:{ms // 1000 % 60:02},{ms % 1000:03}"

    with (folder / "caption.srt").open("w") as f:
        for i, s in enumerate(segs):
            f.write(
                f"{i + 1}\n{timestamp(s.start)} --> {timestamp(s.end)}\n{s.text.strip()}\n\n"
            )
    if not (folder / "caption.srt").stat().st_size:
        raise HTTPException(422, "没有识别到有效字幕")
    vf = f"scale={width}:{height}:force_original_aspect_ratio=increase,crop={width}:{height},subtitles=caption.srt:force_style='FontName=Noto Sans CJK SC,FontSize=15,MarginV=30,Outline=1'"
    subprocess.run(
        [
            "ffmpeg",
            "-loglevel",
            "error",
            "-loop",
            "1",
            "-i",
            files[0][1].name,
            "-i",
            "voice.mp3",
            "-vf",
            vf,
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-preset",
            "veryfast",
            "-c:a",
            "aac",
            "-shortest",
            "-movflags",
            "+faststart",
            "out.mp4",
        ],
        cwd=folder,
        check=True,
        timeout=1800,
    )
    return [("cover", files[0][1]), ("video", folder / "out.mp4")]
