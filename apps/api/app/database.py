"""
AgentLink API — async database engine and session factory

Provides the SQLAlchemy async engine, session factory, and FastAPI
dependency for injecting a per-request database session.

Configuration:
  DATABASE_URL — async SQLAlchemy URL (set in settings.py)
    Postgres: postgresql+asyncpg://user:pass@host:5432/dbname
    SQLite:   sqlite+aiosqlite:///./agentlink.db (for tests)

Usage in routers:
    from app.database import get_db
    from sqlalchemy.ext.asyncio import AsyncSession

    @router.get("/example")
    async def example(session: AsyncSession = Depends(get_db)):
        ...

TODO (post-MVP):
  - Add connection pool tuning (pool_size, max_overflow) for production
  - Add read replica routing for heavy read workloads
"""

from __future__ import annotations

from collections.abc import AsyncGenerator

from sqlalchemy.ext.asyncio import (
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.orm import DeclarativeBase

from .settings import settings

# ── Engine ────────────────────────────────────────────────────────────────────

engine = create_async_engine(
    settings.database_url,
    echo=(settings.api_env == "development"),
    # Disable pre-ping for SQLite (not needed; causes issues with SQLite driver)
    pool_pre_ping=not settings.database_url.startswith("sqlite"),
)

# ── Session factory ───────────────────────────────────────────────────────────

AsyncSessionLocal = async_sessionmaker(
    bind=engine,
    class_=AsyncSession,
    expire_on_commit=False,
    autoflush=False,
)

# ── Declarative base ──────────────────────────────────────────────────────────


class Base(DeclarativeBase):
    """Shared SQLAlchemy declarative base for all ORM models."""


# ── FastAPI dependency ────────────────────────────────────────────────────────


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    """
    Yield a database session for the duration of a single request.

    The session is automatically closed (and transaction rolled back on error)
    when the request completes. Use Depends(get_db) in route handlers.
    """
    async with AsyncSessionLocal() as session:
        yield session
