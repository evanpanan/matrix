FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_DISABLE_PIP_VERSION_CHECK=1
WORKDIR /service
# Chromium is optional at runtime; Pillow is the default card renderer.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg fonts-noto-cjk chromium chromium-sandbox \
    && rm -rf /var/lib/apt/lists/*
ARG INSTALL_WHISPER=false
COPY requirements.txt requirements-whisper.txt ./
RUN pip install --no-cache-dir -r requirements.txt \
    && if [ "$INSTALL_WHISPER" = "true" ]; then pip install --no-cache-dir -r requirements-whisper.txt; fi \
    && useradd -u 10001 --create-home worker \
    && install -d -m 0700 -o worker -g worker /data/media
COPY --chown=worker:worker app/ ./app/
USER worker
EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--no-proxy-headers", "--no-access-log"]
