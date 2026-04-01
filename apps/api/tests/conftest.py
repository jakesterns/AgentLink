"""
AgentLink API — pytest fixtures for async database tests

Provides an in-memory SQLite database for each test, replacing the Postgres
connection used in production. SQLite is compatible with all SQLAlchemy
model definitions in this project (JSON columns, foreign keys, etc.).

Fixtures:
  db_engine        — async SQLite engine (function-scoped: fresh DB per test)
  db_session        — open async session bound to the test engine
  client            — AsyncClient with the get_db dependency overridden to
                      use the test session
  operator_headers  — Authorization headers carrying a valid operator JWT
                      (obtained via POST /operator/login with the dev key)

Usage in tests:
    async def test_something(client: AsyncClient, operator_headers: dict):
        response = await client.post("/tasks/{id}/approve", json={}, headers=operator_headers)
        assert response.status_code == 200

Notes:
  - SQLite does not enforce foreign keys by default; enable with PRAGMA.
  - aiosqlite is required: pip install aiosqlite
  - pytest-asyncio mode is set to "auto" via pyproject.toml / pytest.ini.
    If missing, add:  asyncio_mode = "auto"  in pytest.ini or pyproject.toml
"""

import pytest
import pytest_asyncio
from httpx import AsyncClient, ASGITransport
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.connection_manager import ConnectionManager
from app.database import Base, get_db
from app.settings import settings
from main import app

# Default to demo mode for tests so existing unauthenticated test flows continue
# to pass.  Tests that need to validate auth-required behavior should override
# this per-test via `settings.require_auth_for_reads = True`.
settings.require_auth_for_reads = False

# Use in-memory SQLite for all tests.
# Each test gets a fresh engine + schema.
TEST_DB_URL = "sqlite+aiosqlite:///:memory:"


@pytest_asyncio.fixture
async def db_engine():
    """
    Create a fresh async SQLite in-memory engine with the full schema.
    Dropped after the test completes.
    """
    engine = create_async_engine(TEST_DB_URL, echo=False)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    yield engine
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
    await engine.dispose()


@pytest_asyncio.fixture
async def db_session(db_engine):
    """
    Open an async session bound to the test engine.
    Used to verify DB state directly in tests.
    """
    factory = async_sessionmaker(bind=db_engine, class_=AsyncSession, expire_on_commit=False)
    async with factory() as session:
        yield session


@pytest_asyncio.fixture
async def client(db_engine):
    """
    AsyncClient with the get_db dependency replaced by the test DB session.

    All router calls in tests will read/write the in-memory SQLite DB
    rather than the real Postgres instance.
    """
    factory = async_sessionmaker(
        bind=db_engine, class_=AsyncSession, expire_on_commit=False
    )

    async def override_get_db():
        async with factory() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db

    # ASGITransport does not run the FastAPI lifespan, so app.state resources
    # that are normally initialised there must be set up manually for tests.
    app.state.connection_manager = ConnectionManager()

    # M21: each test gets a fresh, empty denylist so logout/revocation tests
    # are fully isolated from one another.
    app.state.token_denylist = {}

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        yield ac

    app.dependency_overrides.clear()


@pytest_asyncio.fixture
async def async_client(db_engine):
    """
    Alias for the `client` fixture used by some test modules.
    Provides the same AsyncClient with get_db overridden to the test DB.
    """
    factory = async_sessionmaker(
        bind=db_engine, class_=AsyncSession, expire_on_commit=False
    )

    async def override_get_db():
        async with factory() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    app.state.connection_manager = ConnectionManager()
    app.state.token_denylist = {}

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        yield ac

    app.dependency_overrides.clear()


@pytest_asyncio.fixture
async def operator_headers(client: AsyncClient) -> dict:
    """
    Return Authorization headers carrying a valid operator session JWT.

    Calls POST /operator/login with the dev operator key so tests don't
    need to hardcode a raw API key or construct JWTs manually.
    """
    resp = await client.post(
        "/operator/login",
        json={"operator_id": "test-operator", "api_key": "dev-operator-key-change-in-production"},
    )
    assert resp.status_code == 200, f"operator login failed: {resp.text}"
    token = resp.json()["token"]
    return {"Authorization": f"Bearer {token}"}
