"""Shared worker entry point. Each lane owns its transaction and retry semantics."""
from __future__ import annotations

from typing import Literal
from asyncio import timeout

from app.main import create_app
from app.config import Settings


async def run_lane(lane: Literal["radar","generate","publish","metrics","reviews","render"]) -> int | dict:
    cfg = Settings()
    application = create_app(cfg)
    async with application.router.lifespan_context(application):
        pool = application.state.pool
        async with pool.connection() as conn:
            result = await conn.execute("SELECT 1 FROM users WHERE id=%s AND status='active'", (cfg.app_user_id,))
            if not await result.fetchone():
                return 0
        # Keep separate limits per job. The scheduler does not retry writes blindly.
        async with timeout(275 if lane=="render" else 105):
            if lane == "radar":
                from app.radar import run_due_sources
                return await run_due_sources(pool, owner=cfg.app_user_id,limit=3)
            if lane == "generate":
                from app.studio import run_pending_generations
                return await run_pending_generations(pool,cfg,application.state.llm,application.state.vault,limit=2)
            if lane == "render":
                from app.studio_jobs import run_render_jobs
                return await run_render_jobs(application,limit=1)
            if lane == "publish":
                from app.distribution import run_due
                return await run_due(pool,cfg.app_user_id,cfg,limit=3)
            if lane == "metrics":
                from app.analytics import run_due_metrics
                return await run_due_metrics(pool,cfg,limit=8)
            if lane == "reviews":
                from app.analytics import run_weekly_reviews
                return await run_weekly_reviews(pool,cfg,limit=2)
            raise ValueError("unknown worker lane")
