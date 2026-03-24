"""
AgentLink API — artifact retention cleanup background task (M22)

Runs as a long-lived asyncio task started at application startup.
Periodically queries the database for artifacts whose expires_at is in the
past and marks them as expired (storage_mode="expired"), removing the payload.

Behavior:
  - File-backed artifacts: the payload file is deleted from the filesystem
    and storage_path is cleared. ArtifactStore.delete() is idempotent.
  - Inline artifacts: inline_payload is cleared.
  - In both cases: storage_mode is set to "expired".
  - Artifact metadata (artifact_id, task_id, label, size_bytes, etc.)
    is NEVER deleted — task history remains intact.

After cleanup:
  - GET /artifacts/{id}          → 200 with storage_mode="expired", payload=null
  - GET /artifacts/{id}/payload  → 410 Gone

Configuration (via settings.py):
  ARTIFACT_DEFAULT_RETENTION_DAYS — default retention applied at store time
                                    (0 = no automatic expiry)
  ARTIFACT_CLEANUP_INTERVAL_S     — how often this task runs (default: 3600)

Lifecycle:
  - Started as an asyncio background task during app lifespan startup
  - Cancelled cleanly on app shutdown (asyncio.CancelledError is caught)
  - Failures are caught and logged; the loop continues running
"""

from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timezone
from pathlib import Path

from sqlalchemy.ext.asyncio import async_sessionmaker

from app.db.repository import ArtifactRepository
from app.services.artifact_store import ArtifactStore
from app.settings import settings

logger = logging.getLogger(__name__)


async def run_artifact_cleanup(session_factory: async_sessionmaker) -> None:
    """
    Infinite loop: sleep → query → expire → repeat.

    Designed to be run as an asyncio background task via asyncio.create_task().
    Exits cleanly when cancelled.
    """
    logger.info(
        "Artifact cleanup task started",
        extra={
            "interval_s": settings.artifact_cleanup_interval_s,
            "default_retention_days": settings.artifact_default_retention_days,
        },
    )

    while True:
        try:
            await asyncio.sleep(settings.artifact_cleanup_interval_s)
            await _expire_artifacts(session_factory)
        except asyncio.CancelledError:
            logger.info("Artifact cleanup task cancelled — shutting down")
            return
        except Exception as exc:
            # Log but don't crash — the loop should survive transient errors
            logger.warning("Artifact cleanup pass failed: %s", exc)


async def _expire_artifacts(session_factory: async_sessionmaker) -> None:
    """
    Single cleanup pass: find and expire artifacts whose expires_at has passed.
    """
    if settings.artifact_default_retention_days == 0:
        # Retention disabled — skip (artifacts may still have explicit expires_at
        # set by nodes, but if default is 0 those edge cases are rare enough to
        # still run the pass; this guard is informational only)
        pass

    now = datetime.now(timezone.utc)
    store = ArtifactStore(
        inline_max_bytes=settings.artifact_inline_max_bytes,
        storage_dir=Path(settings.artifact_storage_dir),
    )

    async with session_factory() as session:
        repo = ArtifactRepository(session)
        count = await repo.expire_artifacts(cutoff=now, store=store)

    if count > 0:
        logger.info(
            "Expired artifact payloads",
            extra={"count": count, "cutoff": now.isoformat()},
        )
