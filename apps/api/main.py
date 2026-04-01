"""
AgentLink Control Plane API

FastAPI application entry point.

Startup sequence (Milestone 3+):
  1. Load settings from environment / .env file
  2. Configure middleware (CORS)
  3. Create database tables (dev only — production uses Alembic migrations)
  4. Initialise ConnectionManager on app.state (M8)
  5. Start stale-node detector background task
  6. Register routers

Shutdown sequence:
  1. Cancel stale-node detector
  2. Dispose async database engine (close connection pool)

Run locally:
  uvicorn main:app --reload --host 0.0.0.0 --port 8000

Run with Alembic migrations applied (recommended):
  alembic upgrade head && uvicorn main:app --reload

TODO (Phase 7+):
  - Add request ID / trace ID middleware for distributed tracing
  - Restrict CORS origins to known dashboard URLs in production
  - Multi-instance ConnectionManager backed by Redis pub/sub
"""

import asyncio
import logging
from contextlib import asynccontextmanager
from collections.abc import AsyncGenerator

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from pathlib import Path

from app.connection_manager import ConnectionManager
from app.database import AsyncSessionLocal, Base, engine
from app.routers import artifacts, audit, health, nodes, agents, operator, orgs, tasks, ws
from app.settings import settings
from app.tasks.stale_detector import run_stale_detector
from app.tasks.artifact_cleanup import run_artifact_cleanup

logger = logging.getLogger(__name__)


# ── Application lifespan ──────────────────────────────────────────────────────


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncGenerator[None, None]:
    """
    Manage resources that must be created on startup and cleaned up on shutdown.

    Startup:
      - Create database tables (idempotent — safe to call if they already exist)
        In production, tables are managed by Alembic migrations instead.
      - Start the stale-node detector background task.

    Shutdown:
      - Cancel the stale-node detector gracefully.
      - Dispose the async database engine (closes the connection pool).
    """
    # ── Startup ───────────────────────────────────────────────────────────────
    logger.info("AgentLink API starting — initialising database")

    # Initialise the WebSocket connection manager (M8)
    app.state.connection_manager = ConnectionManager()

    # Initialise the operator token denylist (M21).
    # Maps jti (str) → expiry (datetime) for revoked operator tokens.
    # Entries are pruned lazily on each require_operator_auth call.
    # Cleared on restart — acceptable since tokens expire within OPERATOR_TOKEN_EXPIRE_HOURS.
    # Replace with a Redis-backed store for multi-instance production deployments.
    app.state.token_denylist: dict = {}

    # Ensure the artifact storage directory exists (M13)
    # File-backed artifacts are written here when payload exceeds the inline threshold.
    storage_dir = Path(settings.artifact_storage_dir)
    storage_dir.mkdir(parents=True, exist_ok=True)
    logger.info(
        "Artifact storage ready",
        extra={
            "storage_dir": str(storage_dir.resolve()),
            "inline_max_bytes": settings.artifact_inline_max_bytes,
        },
    )

    async with engine.begin() as conn:
        # create_all is idempotent: skips tables that already exist.
        # In production, run `alembic upgrade head` instead.
        await conn.run_sync(Base.metadata.create_all)

    logger.info("Database tables ready")

    stale_task = asyncio.create_task(
        run_stale_detector(AsyncSessionLocal),
        name="stale-node-detector",
    )
    logger.info("Stale node detector started")

    # Start artifact retention cleanup task (M22).
    # Runs every ARTIFACT_CLEANUP_INTERVAL_S; marks expired artifact payloads.
    cleanup_task = asyncio.create_task(
        run_artifact_cleanup(AsyncSessionLocal),
        name="artifact-cleanup",
    )
    logger.info(
        "Artifact cleanup task started",
        extra={
            "interval_s": settings.artifact_cleanup_interval_s,
            "default_retention_days": settings.artifact_default_retention_days,
        },
    )

    yield  # ← application is running

    # ── Shutdown ──────────────────────────────────────────────────────────────
    stale_task.cancel()
    try:
        await stale_task
    except asyncio.CancelledError:
        pass
    logger.info("Stale node detector stopped")

    cleanup_task.cancel()
    try:
        await cleanup_task
    except asyncio.CancelledError:
        pass
    logger.info("Artifact cleanup task stopped")

    await engine.dispose()
    logger.info("AgentLink API shutdown complete")


# ── Application ───────────────────────────────────────────────────────────────

app = FastAPI(
    title="AgentLink Control Plane API",
    description=(
        "Secure control plane for the AgentLink agent network platform. "
        "Manages node registration, identity, policies, and task coordination."
    ),
    version="0.1.0",
    docs_url="/docs",
    redoc_url="/redoc",
    lifespan=lifespan,
)

# ── CORS ──────────────────────────────────────────────────────────────────────
# TODO (Phase 4): Restrict origins to known dashboard URLs in production.
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000"],  # Next.js dev server
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# ── Routers ───────────────────────────────────────────────────────────────────
app.include_router(health.router, tags=["Health"])
app.include_router(nodes.router, prefix="/nodes", tags=["Nodes"])
app.include_router(ws.router, prefix="/nodes", tags=["Nodes"])  # WS at /nodes/{id}/ws
app.include_router(agents.router, prefix="/agents", tags=["Agents"])
app.include_router(tasks.router, prefix="/tasks", tags=["Tasks"])
app.include_router(artifacts.router, prefix="/artifacts", tags=["Artifacts"])  # M13
app.include_router(audit.router, prefix="/audit", tags=["Audit"])
app.include_router(operator.router, prefix="/operator", tags=["Operator"])
app.include_router(orgs.router, prefix="/orgs", tags=["Organizations"])
