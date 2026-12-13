"""Celery transport for the Matrix workflow. PostgreSQL owns durable state."""
import asyncio
import logging

from celery import Celery
from celery.schedules import crontab
from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

log = logging.getLogger(__name__)


class BrokerSettings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore", hide_input_in_errors=True)
    redis_url: SecretStr


celery_app = Celery("omnimedia", broker=BrokerSettings().redis_url.get_secret_value())
celery_app.conf.update(
    accept_content=["json"],
    task_serializer="json",
    task_ignore_result=True,
    task_track_started=False,
    enable_utc=True,
    timezone="UTC",
    broker_connection_retry_on_startup=True,
    worker_prefetch_multiplier=1,
    task_soft_time_limit=110,
    task_time_limit=120,
    beat_schedule={
        "radar-source-refresh": {"task":"omnimedia.tick","schedule":60.0,"args":["radar"],"options":{"expires":55}},
        "radar-draft-generation": {"task":"omnimedia.tick","schedule":45.0,"args":["generate"],"options":{"expires":40}},
        "queued-rendering": {"task":"omnimedia.tick","schedule":15.0,"args":["render"],"options":{"expires":14,"soft_time_limit":280,"time_limit":290}},
        "due-publishing": {"task":"omnimedia.tick","schedule":30.0,"args":["publish"],"options":{"expires":25}},
        "due-metrics": {"task":"omnimedia.tick","schedule":300.0,"args":["metrics"],"options":{"expires":270}},
        # Poll weekly report eligibility hourly to survive an offline Monday.
        "weekly-reviews": {"task":"omnimedia.tick","schedule":crontab(minute=13),"args":["reviews"],"options":{"expires":1800}},
    },
)


@celery_app.task(name="omnimedia.ping")
def ping() -> str:
    return "pong"


@celery_app.task(name="omnimedia.tick")
def tick(lane: str) -> int | dict:
    if lane not in {"radar","generate","publish","metrics","reviews","render"}:
        raise ValueError("unknown worker lane")
    from app.workflows import run_lane
    try:
        result = asyncio.run(run_lane(lane))
    except Exception as exc:
        # Prevent Celery tracebacks from retaining provider exception bodies/credentials.
        log.warning("lane=%s event=failed error_type=%s",lane, type(exc).__name__)
        raise RuntimeError(f"{lane} worker tick failed") from None
    log.info("lane=%s processed=%s",lane,result)
    return result
