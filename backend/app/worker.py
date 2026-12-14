from celery import Celery

from .config import settings

celery = Celery("omni", broker=settings.redis_url, backend=settings.redis_url)
celery.conf.update(
    timezone="Asia/Shanghai", task_serializer="json", accept_content=["json"]
)


@celery.task
def ping():
    return "pong"


import logging
import os

from celery.schedules import crontab
from celery.signals import worker_process_init
from fastapi import HTTPException

from .config import pool
from .pipeline import Metric, account, generate, owner, record, review, root, scan
from .providers import credential, metrics, publish


@worker_process_init.connect
def start(**kwargs):
    pool.open()


@celery.task
def login_task(id):
    from .browser import login

    with pool.connection() as db:
        a = account(db, id)
    login(a)


def safe_error(e):
    return str(e.detail)[:250] if isinstance(e, HTTPException) else type(e).__name__


@celery.task
def produce(text_only=False):
    with pool.connection() as db:
        row = db.execute(
            """update content_drafts set status='generating', updated_at=now() where id=(select d.id from content_drafts d join social_accounts a on a.id=d.account_id where a.user_id=%s and a.archived_at is null and d.status='queued' and (not %s or d.format in ('thread','text')) order by d.created_at limit 1 for update of d skip locked) returning id""",
            (owner(db), text_only),
        ).fetchone()
    if row:
        try:
            generate(row["id"])
        except Exception as e:
            with pool.connection() as db:
                db.execute(
                    "update content_drafts set status='failed',breakdown=jsonb_build_object('error',%s::text) where id=%s and status='generating'",
                    (safe_error(e), row["id"]),
                )


@celery.task
def distribute(text_only=False):
    with pool.connection() as db:
        t = db.execute(
            """select p.*,d.account_id from publish_tasks p join content_drafts d on d.id=p.draft_id join social_accounts a on a.id=d.account_id where p.status='scheduled' and p.scheduled_at<=now() and a.user_id=%s and d.status='approved' and (not %s or (d.format in ('thread','text') and a.platform in ('x','reddit'))) and p.revision=d.revision order by scheduled_at limit 1 for update of p skip locked""",
            (owner(db), text_only),
        ).fetchone()
        if not t:
            return
        db.execute(
            "update publish_tasks set status='running',attempts=attempts+1 where id=%s",
            (t["id"],),
        )
        db.execute(
            "insert into publish_logs(task_id,step) values(%s,'领取任务')", (t["id"],)
        )
    state = "failed"
    remote = url = err = None
    try:
        with pool.connection() as db:
            a = account(db, t["account_id"])
            if (
                a["auth_status"] != "active"
                or not db.execute(
                    "select 1 from social_accounts where id=%s and (expires_at is null or expires_at>now())",
                    (a["id"],),
                ).fetchone()
            ):
                raise HTTPException(422, "授权失效")
            token = (
                credential(db, a)
                if a["platform"] in ("youtube", "reddit", "x")
                else None
            )
        state = "unknown"
        remote, url = publish(a, t, token)
        if not remote:
            raise HTTPException(409, "需在平台核对发布结果")
        state = "published"
    except Exception as e:
        err = safe_error(e)
    with pool.connection() as db:
        db.execute(
            "update publish_tasks set status=%s,remote_id=%s,post_url=%s,last_error=%s,published_at=case when %s::boolean then now() end where id=%s",
            (state, remote, url, err, state == "published", t["id"]),
        )
        shot = root / "logs" / (str(t["id"]) + ".png")
        db.execute(
            "insert into publish_logs(task_id,step,message,screenshot_uri) values(%s,%s,%s,%s)",
            (t["id"], state, err, str(shot) if shot.exists() else None),
        )


@celery.task
def routine(kind):
    with pool.connection() as db:
        rows = db.execute(
            "select * from social_accounts where user_id=%s and archived_at is null",
            (owner(db),),
        ).fetchall()
    for a in rows:
        try:
            if kind == "scan":
                scan(a["id"])
            elif kind == "review":
                review(a["id"])
            elif a["auth_status"] == "active":
                if a["platform"] not in ("x", "youtube", "reddit"):
                    from .browser import check

                    check(a)
                    continue
                with pool.connection() as db:
                    due = db.execute(
                        """select p.id,p.remote_id,h from publish_tasks p join content_drafts d on p.draft_id=d.id cross join unnest(array[24,72]) h where d.account_id=%s and p.status='published' and now()-p.published_at between h*interval '1 hour' and (h+2)*interval '1 hour' and not exists (select 1 from post_metrics where task_id=p.id and window_hours=h)""",
                        (a["id"],),
                    ).fetchall()
                    for t in due:
                        record(
                            t["id"],
                            Metric(
                                window_hours=t["h"], **metrics(db, a, t["remote_id"])
                            ),
                        )
        except Exception as exc:
            logging.warning(
                "job=%s account=%s reason=%s", kind, a["id"], safe_error(exc)
            )


celery.conf.beat_schedule = {
    "generate": {
        "task": produce.name,
        "schedule": 10.0,
        "options": {"expires": 10, "queue": "media"},
    },
    "publish": {"task": distribute.name, "schedule": 10.0, "options": {"expires": 10}},
    "metrics": {
        "task": routine.name,
        "schedule": crontab(minute=10),
        "args": ["metrics"],
    },
}
if os.getenv("AUTOMATE") == "1":
    celery.conf.beat_schedule.update(
        radar={
            "task": routine.name,
            "schedule": crontab(minute=0, hour="*/6"),
            "args": ["scan"],
        },
        reviews={
            "task": routine.name,
            "schedule": crontab(minute=0, hour=9, day_of_week=1),
            "args": ["review"],
        },
    )
