FROM python:3.12-slim-bookworm AS api
WORKDIR /srv
COPY requirements.lock .
RUN pip install --no-cache-dir -r requirements.lock && mkdir /data && chown 10001 /data
COPY app app
USER 10001
CMD ["uvicorn","app.main:app","--host","0.0.0.0","--port","8000"]

FROM api AS worker
USER root
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/browsers HOME=/data
COPY requirements-media.txt .
RUN pip install --no-cache-dir -r requirements-media.txt && python -m playwright install --with-deps chromium && apt-get update && apt-get install -y --no-install-recommends fonts-noto-cjk ffmpeg && rm -rf /var/lib/apt/lists/*
USER 10001
