"""Queue skeleton. Deliberately does not scrape, schedule, or publish in Phase 1."""
from celery import Celery
from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class BrokerSettings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore", hide_input_in_errors=True)
    redis_url: SecretStr


celery_app = Celery("omnimedia", broker=BrokerSettings().redis_url.get_secret_value())
celery_app.conf.update(
    accept_content=["json"],
    task_serializer="json",
    task_ignore_result=True,
    enable_utc=True,
    timezone="UTC",
    broker_connection_retry_on_startup=True,
    worker_prefetch_multiplier=1,
    task_soft_time_limit=120,
    task_time_limit=150,
)


@celery_app.task(name="omnimedia.ping")
def ping() -> str:
    return "pong"
