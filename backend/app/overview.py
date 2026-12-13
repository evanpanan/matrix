from fastapi import APIRouter

from app.dependencies import DB, Owner
from app.schemas import Overview

router = APIRouter(tags=["工作台"])


@router.get("/overview", response_model=Overview)
async def get_overview(owner: Owner, db: DB):
    # One PostgreSQL statement gives all seven fields the same MVCC snapshot.
    async with db.connection() as conn:
        result = await conn.execute(
            """
            WITH accounts AS (
                SELECT id, platform FROM social_accounts
                WHERE user_id=%(uid)s AND archived_at IS NULL
            ), pending AS (
                SELECT t.id, a.platform, t.status, t.scheduled_at
                FROM publish_tasks t JOIN accounts a ON a.id=t.social_account_id
                WHERE t.user_id=%(uid)s AND t.status IN ('queued','scheduled')
            )
            SELECT
              (SELECT count(*) FROM accounts) AS accounts_total,
              (SELECT count(*) FROM llm_configs WHERE user_id=%(uid)s) AS llm_configs_total,
              (SELECT count(*) FROM content_drafts WHERE user_id=%(uid)s AND status <> 'archived') AS drafts_total,
              (SELECT count(*) FROM pending) AS queued_tasks_total,
              COALESCE((SELECT jsonb_agg(pc ORDER BY pc.count DESC, pc.platform)
                FROM (SELECT platform, count(*) AS count FROM accounts GROUP BY platform) pc), '[]') AS platform_counts,
              COALESCE((SELECT jsonb_agg(d ORDER BY d.updated_at DESC, d.id) FROM
                (SELECT id,title,status,updated_at FROM content_drafts
                 WHERE user_id=%(uid)s AND status <> 'archived' ORDER BY updated_at DESC,id LIMIT 5) d), '[]') AS recent_drafts,
              COALESCE((SELECT jsonb_agg(p ORDER BY p.scheduled_at, p.id)
                FROM (SELECT * FROM pending ORDER BY scheduled_at,id LIMIT 5) p), '[]') AS upcoming_tasks
            """,
            {"uid": owner},
        )
        return await result.fetchone()
