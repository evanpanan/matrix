from celery import Celery
from .config import settings

celery = Celery("omni", broker=settings.redis_url, backend=settings.redis_url)
celery.conf.update(
    timezone="Asia/Shanghai", task_serializer="json", accept_content=["json"]
)


@celery.task
def ping():
    return "pong"
