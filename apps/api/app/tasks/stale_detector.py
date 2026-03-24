"""
AgentLink API — stale node detector background task

Runs as a long-lived asyncio task started at application startup.
Periodically queries the database for nodes whose last_heartbeat is
older than the configured threshold and marks them offline.

A node is considered stale when:
  now() - last_heartbeat > STALE_NODE_THRESHOLD_S seconds

The threshold should be at least 2-3x the node's heartbeat interval
to tolerate transient network hiccups without false positives.

Configuration (via settings.py):
  STALE_NODE_THRESHOLD_S   — seconds before a node is marked offline (default: 90)
  STALE_CHECK_INTERVAL_S   — how often this task runs (default: 60)

Lifecycle:
  - Started as an asyncio background task during app lifespan startup
  - Cancelled cleanly on app shutdown (asyncio.CancelledError is caught)
  - Failures are caught and logged; the loop continues running

TODO (Phase 4):
  - Emit an AuditEvent when a node is marked stale
  - Notify linked nodes that a peer has gone offline (via pub/sub)
  - Support per-node custom heartbeat intervals
"""

from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timedelta, timezone

from sqlalchemy.ext.asyncio import async_sessionmaker

from app.db.repository import NodeRepository
from app.settings import settings

logger = logging.getLogger(__name__)


async def run_stale_detector(session_factory: async_sessionmaker) -> None:
    """
    Infinite loop: sleep → query → mark stale → repeat.

    Designed to be run as an asyncio background task via asyncio.create_task().
    Exits cleanly when cancelled.
    """
    logger.info(
        "Stale node detector started",
        extra={
            "threshold_s": settings.stale_node_threshold_s,
            "interval_s": settings.stale_check_interval_s,
        },
    )

    while True:
        try:
            await asyncio.sleep(settings.stale_check_interval_s)
            await _check_stale_nodes(session_factory)
        except asyncio.CancelledError:
            logger.info("Stale node detector cancelled — shutting down")
            return
        except Exception as exc:
            # Log but don't crash — the loop should survive DB hiccups
            logger.warning("Stale node detection pass failed: %s", exc)


async def _check_stale_nodes(session_factory: async_sessionmaker) -> None:
    """
    Single detection pass: find and mark stale nodes offline.
    """
    cutoff = datetime.now(timezone.utc) - timedelta(seconds=settings.stale_node_threshold_s)

    async with session_factory() as session:
        repo = NodeRepository(session)
        count = await repo.mark_stale_offline(cutoff)

    if count > 0:
        logger.info(
            "Marked stale nodes offline",
            extra={"count": count, "cutoff": cutoff.isoformat()},
        )
