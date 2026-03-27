"""
AgentLink API — M22 artifact retention tests

Covers:
  1.  Default expires_at applied when node does not supply one
  2.  Node-supplied expires_at preserved (not overwritten)
  3.  No expires_at when retention disabled (artifact_default_retention_days=0)
  4.  Inline artifact: cleanup sets storage_mode="expired", clears inline_payload
  5.  File-backed artifact: cleanup deletes file, sets storage_mode="expired"
  6.  GET /artifacts/{id}/payload → 410 Gone after cleanup
  7.  GET /artifacts/{id} → 200 with storage_mode="expired" (metadata intact)
  8.  Non-expired artifact not touched by cleanup
  9.  Cleanup is idempotent (double-run does not error)
  10. Cleanup only processes artifacts with expires_at <= cutoff, not others

Run: pytest apps/api/tests/test_artifact_retention.py -v
"""

import pytest
import pytest_asyncio
from datetime import datetime, timedelta, timezone
from pathlib import Path
from httpx import AsyncClient, ASGITransport
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.connection_manager import ConnectionManager
from app.database import Base, get_db
from app.db.models import ArtifactRecord
from app.db.repository import ArtifactRepository
from app.services.artifact_store import ArtifactStore, get_artifact_store, EXPIRED, INLINE, FILE
import app.settings as settings_module

TEST_DB_URL = "sqlite+aiosqlite:///:memory:"
INLINE_THRESHOLD = 64  # bytes — small enough to produce file-backed artifacts easily

# ── Fixtures ───────────────────────────────────────────────────────────────────


@pytest_asyncio.fixture
async def db_engine():
    engine = create_async_engine(TEST_DB_URL, echo=False)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    yield engine
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
    await engine.dispose()


@pytest_asyncio.fixture
async def db_session(db_engine):
    factory = async_sessionmaker(bind=db_engine, class_=AsyncSession, expire_on_commit=False)
    async with factory() as session:
        yield session


@pytest_asyncio.fixture
async def client(db_engine, tmp_path: Path):
    """
    AsyncClient with get_db and get_artifact_store overridden.
    Applies a small inline threshold so file-backed mode is easy to trigger.
    """
    factory = async_sessionmaker(
        bind=db_engine, class_=AsyncSession, expire_on_commit=False
    )

    async def override_get_db():
        async with factory() as session:
            yield session

    def override_get_artifact_store() -> ArtifactStore:
        return ArtifactStore(
            inline_max_bytes=INLINE_THRESHOLD,
            storage_dir=tmp_path / "artifacts",
        )

    from main import app
    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[get_artifact_store] = override_get_artifact_store
    app.state.connection_manager = ConnectionManager()
    app.state.token_denylist = {}

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        yield ac

    app.dependency_overrides.clear()


@pytest_asyncio.fixture
def artifact_store(tmp_path: Path) -> ArtifactStore:
    return ArtifactStore(
        inline_max_bytes=INLINE_THRESHOLD,
        storage_dir=tmp_path / "artifacts",
    )


# ── Helpers ────────────────────────────────────────────────────────────────────

NODE_ID = "ret-test-node"
AGENT_ID = "ret-agent-001"


async def _enroll_and_publish(client: AsyncClient) -> str:
    enroll = await client.post(
        "/nodes/enroll",
        json={
            "node_id": NODE_ID,
            "device_name": "retention-test-machine",
            "platform": "linux",
            "hardware_profile": {},
            "privacy_mode": "internal",
            "installed_adapters": [],
            "version": "0.1.0",
            "public_key": "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAtest\n-----END PUBLIC KEY-----",
        },
    )
    assert enroll.status_code == 201, f"enroll failed: {enroll.text}"
    node_token = enroll.json()["enrollment_token"]

    await client.post(
        f"/nodes/{NODE_ID}/capabilities",
        json={
            "capabilities": [],
            "agents": [
                {
                    "agent_id": AGENT_ID,
                    "node_id": NODE_ID,
                    "display_name": "Retention Test Agent",
                    "status": "available",
                    "runtime_type": "generic_rest",
                    "capabilities": [],
                    "input_modes": ["text"],
                    "output_modes": ["text"],
                    "supported_task_categories": ["research"],
                    "requires_approval": False,
                }
            ],
            "published_at": datetime.now(timezone.utc).isoformat(),
        },
        headers={"Authorization": f"Bearer {node_token}"},
    )
    return node_token


async def _create_and_claim(client: AsyncClient, node_token: str) -> str:
    """Create a task, claim it, return task_id."""
    create = await client.post(
        "/tasks",
        json={
            "task_type": "research",
            "requester_node_id": NODE_ID,
            "requester_user_id": "test-user",
            "payload": {"instruction": "test artifact retention"},
            "privacy_class": "internal",
            "priority": 5,
        },
    )
    assert create.status_code == 201, create.text
    task_id = create.json()["task_id"]

    claim = await client.post(
        f"/tasks/{task_id}/claim",
        json={"node_id": NODE_ID},
        headers={"Authorization": f"Bearer {node_token}"},
    )
    assert claim.status_code == 200, claim.text
    return task_id


def _make_artifact(
    artifact_id: str,
    payload: str = "small payload",
    expires_at: str | None = None,
    task_id: str = "ret-task-placeholder",
) -> dict:
    return {
        "artifact_id": artifact_id,
        "task_id": task_id,
        "produced_by_node_id": NODE_ID,
        "artifact_type": "text",
        "label": "test artifact",
        "payload": payload,
        "mime_type": "text/plain",
        "privacy_class": "internal",
        "created_at": datetime.now(timezone.utc).isoformat(),
        **({"expires_at": expires_at} if expires_at is not None else {}),
    }


# ── 1. Default expires_at applied ─────────────────────────────────────────────


@pytest.mark.asyncio
async def test_default_expires_at_applied(client: AsyncClient, db_session: AsyncSession) -> None:
    """When node does not supply expires_at, API applies default retention."""
    original_retention = settings_module.settings.artifact_default_retention_days
    try:
        settings_module.settings.artifact_default_retention_days = 30
        node_token = await _enroll_and_publish(client)
        task_id = await _create_and_claim(client, node_token)

        resp = await client.post(
            f"/tasks/{task_id}/result",
            json={
                "status": "completed",
                "artifacts": [_make_artifact("art-default-1")],
            },
            headers={"Authorization": f"Bearer {node_token}"},
        )
        assert resp.status_code == 200

        record = await db_session.get(ArtifactRecord, "art-default-1")
        assert record is not None
        assert record.expires_at is not None
        # Should be roughly 30 days from now
        expected = datetime.now(timezone.utc) + timedelta(days=30)
        delta = abs((record.expires_at.replace(tzinfo=timezone.utc) - expected).total_seconds())
        assert delta < 5  # within 5 seconds
    finally:
        settings_module.settings.artifact_default_retention_days = original_retention


# ── 2. Node-supplied expires_at preserved ─────────────────────────────────────


@pytest.mark.asyncio
async def test_node_supplied_expires_at_preserved(client: AsyncClient, db_session: AsyncSession) -> None:
    """When node supplies expires_at, that value is stored without override."""
    custom_expiry = (datetime.now(timezone.utc) + timedelta(days=7)).isoformat()
    node_token = await _enroll_and_publish(client)
    task_id = await _create_and_claim(client, node_token)

    await client.post(
        f"/tasks/{task_id}/result",
        json={
            "status": "completed",
            "artifacts": [_make_artifact("art-custom-expiry", expires_at=custom_expiry)],
        },
        headers={"Authorization": f"Bearer {node_token}"},
    )

    record = await db_session.get(ArtifactRecord, "art-custom-expiry")
    assert record is not None
    stored_expiry = record.expires_at.replace(tzinfo=timezone.utc) if record.expires_at.tzinfo is None else record.expires_at
    expected = datetime.fromisoformat(custom_expiry.replace("Z", "+00:00"))
    delta = abs((stored_expiry - expected).total_seconds())
    assert delta < 2


# ── 3. No expires_at when retention disabled ───────────────────────────────────


@pytest.mark.asyncio
async def test_no_expires_at_when_retention_disabled(client: AsyncClient, db_session: AsyncSession) -> None:
    """When artifact_default_retention_days=0, expires_at is not set automatically."""
    original = settings_module.settings.artifact_default_retention_days
    try:
        settings_module.settings.artifact_default_retention_days = 0
        node_token = await _enroll_and_publish(client)
        task_id = await _create_and_claim(client, node_token)

        await client.post(
            f"/tasks/{task_id}/result",
            json={
                "status": "completed",
                "artifacts": [_make_artifact("art-no-expiry")],
            },
            headers={"Authorization": f"Bearer {node_token}"},
        )

        record = await db_session.get(ArtifactRecord, "art-no-expiry")
        assert record is not None
        assert record.expires_at is None
    finally:
        settings_module.settings.artifact_default_retention_days = original


# ── 4. Cleanup expires inline artifact ────────────────────────────────────────


@pytest.mark.asyncio
async def test_cleanup_expires_inline_artifact(db_session: AsyncSession, artifact_store: ArtifactStore) -> None:
    """Cleanup marks an inline artifact as expired and clears inline_payload."""
    now = datetime.now(timezone.utc)
    record = ArtifactRecord(
        artifact_id="art-inline-expired",
        task_id="task-001",
        produced_by_node_id=NODE_ID,
        artifact_type="text",
        storage_mode=INLINE,
        inline_payload="hello world",
        storage_path=None,
        privacy_class="internal",
        created_at=now - timedelta(days=5),
        expires_at=now - timedelta(hours=1),  # already past
    )
    db_session.add(record)
    await db_session.commit()

    repo = ArtifactRepository(db_session)
    count = await repo.expire_artifacts(cutoff=now, store=artifact_store)

    assert count == 1
    await db_session.refresh(record)
    assert record.storage_mode == EXPIRED
    assert record.inline_payload is None
    assert record.storage_path is None


# ── 5. Cleanup deletes file and expires file-backed artifact ──────────────────


@pytest.mark.asyncio
async def test_cleanup_expires_file_backed_artifact(
    db_session: AsyncSession, artifact_store: ArtifactStore, tmp_path: Path
) -> None:
    """Cleanup deletes the payload file and marks file-backed artifact as expired."""
    # Write the file manually to simulate a stored artifact
    file_path = await artifact_store.write("art-file-expired", "large payload content")

    now = datetime.now(timezone.utc)
    record = ArtifactRecord(
        artifact_id="art-file-expired",
        task_id="task-002",
        produced_by_node_id=NODE_ID,
        artifact_type="text",
        storage_mode=FILE,
        inline_payload=None,
        storage_path=file_path,
        privacy_class="internal",
        created_at=now - timedelta(days=5),
        expires_at=now - timedelta(hours=1),
    )
    db_session.add(record)
    await db_session.commit()

    assert Path(file_path).exists()

    repo = ArtifactRepository(db_session)
    count = await repo.expire_artifacts(cutoff=now, store=artifact_store)

    assert count == 1
    await db_session.refresh(record)
    assert record.storage_mode == EXPIRED
    assert record.storage_path is None
    assert not Path(file_path).exists()


# ── 6. GET /payload returns 410 after expiry ──────────────────────────────────


@pytest.mark.asyncio
async def test_payload_endpoint_returns_410_after_expiry(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    """GET /artifacts/{id}/payload returns 410 Gone for expired artifacts."""
    now = datetime.now(timezone.utc)
    record = ArtifactRecord(
        artifact_id="art-gone-payload",
        task_id="task-003",
        produced_by_node_id=NODE_ID,
        artifact_type="text",
        storage_mode=EXPIRED,
        inline_payload=None,
        storage_path=None,
        privacy_class="internal",
        created_at=now - timedelta(days=35),
        expires_at=now - timedelta(days=5),
    )
    db_session.add(record)
    await db_session.commit()

    resp = await client.get("/artifacts/art-gone-payload/payload")
    assert resp.status_code == 410
    assert "expired" in resp.json()["detail"].lower()


# ── 7. GET metadata returns 200 with storage_mode=expired ─────────────────────


@pytest.mark.asyncio
async def test_metadata_endpoint_returns_200_for_expired(
    client: AsyncClient, db_session: AsyncSession
) -> None:
    """GET /artifacts/{id} returns full metadata even after expiry."""
    now = datetime.now(timezone.utc)
    record = ArtifactRecord(
        artifact_id="art-meta-expired",
        task_id="task-004",
        produced_by_node_id=NODE_ID,
        artifact_type="text",
        label="retained metadata",
        mime_type="text/plain",
        size_bytes=512,
        storage_mode=EXPIRED,
        inline_payload=None,
        storage_path=None,
        privacy_class="internal",
        created_at=now - timedelta(days=35),
        expires_at=now - timedelta(days=5),
    )
    db_session.add(record)
    await db_session.commit()

    resp = await client.get("/artifacts/art-meta-expired")
    assert resp.status_code == 200
    data = resp.json()
    assert data["storage_mode"] == "expired"
    assert data["payload"] is None
    assert data["uri"] is None
    assert data["label"] == "retained metadata"
    assert data["size_bytes"] == 512
    assert data["mime_type"] == "text/plain"


# ── 8. Non-expired artifact not touched ───────────────────────────────────────


@pytest.mark.asyncio
async def test_non_expired_artifact_not_touched(
    db_session: AsyncSession, artifact_store: ArtifactStore
) -> None:
    """Cleanup does not affect artifacts whose expires_at is in the future."""
    now = datetime.now(timezone.utc)
    record = ArtifactRecord(
        artifact_id="art-future-expiry",
        task_id="task-005",
        produced_by_node_id=NODE_ID,
        artifact_type="text",
        storage_mode=INLINE,
        inline_payload="still valid",
        storage_path=None,
        privacy_class="internal",
        created_at=now - timedelta(days=1),
        expires_at=now + timedelta(days=29),  # future
    )
    db_session.add(record)
    await db_session.commit()

    repo = ArtifactRepository(db_session)
    count = await repo.expire_artifacts(cutoff=now, store=artifact_store)

    assert count == 0
    await db_session.refresh(record)
    assert record.storage_mode == INLINE
    assert record.inline_payload == "still valid"


# ── 9. Cleanup is idempotent ──────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_cleanup_idempotent(
    db_session: AsyncSession, artifact_store: ArtifactStore
) -> None:
    """Running cleanup twice on the same artifact does not error."""
    now = datetime.now(timezone.utc)
    record = ArtifactRecord(
        artifact_id="art-idempotent",
        task_id="task-006",
        produced_by_node_id=NODE_ID,
        artifact_type="text",
        storage_mode=INLINE,
        inline_payload="to be expired",
        storage_path=None,
        privacy_class="internal",
        created_at=now - timedelta(days=5),
        expires_at=now - timedelta(hours=1),
    )
    db_session.add(record)
    await db_session.commit()

    repo = ArtifactRepository(db_session)
    first_count = await repo.expire_artifacts(cutoff=now, store=artifact_store)
    second_count = await repo.expire_artifacts(cutoff=now, store=artifact_store)

    assert first_count == 1
    assert second_count == 0  # already expired, not re-processed


# ── 10. Cleanup selectivity ───────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_cleanup_only_processes_eligible_artifacts(
    db_session: AsyncSession, artifact_store: ArtifactStore
) -> None:
    """Cleanup only touches artifacts with expires_at <= cutoff and not already expired."""
    now = datetime.now(timezone.utc)

    past_inline = ArtifactRecord(
        artifact_id="art-past-inline", task_id="t", produced_by_node_id=NODE_ID,
        artifact_type="text", storage_mode=INLINE, inline_payload="old",
        storage_path=None, privacy_class="internal",
        created_at=now - timedelta(days=35), expires_at=now - timedelta(hours=1),
    )
    future_inline = ArtifactRecord(
        artifact_id="art-future-inline", task_id="t", produced_by_node_id=NODE_ID,
        artifact_type="text", storage_mode=INLINE, inline_payload="new",
        storage_path=None, privacy_class="internal",
        created_at=now - timedelta(days=1), expires_at=now + timedelta(days=29),
    )
    already_expired = ArtifactRecord(
        artifact_id="art-already-expired", task_id="t", produced_by_node_id=NODE_ID,
        artifact_type="text", storage_mode=EXPIRED, inline_payload=None,
        storage_path=None, privacy_class="internal",
        created_at=now - timedelta(days=40), expires_at=now - timedelta(days=10),
    )
    no_expiry = ArtifactRecord(
        artifact_id="art-no-expiry-rec", task_id="t", produced_by_node_id=NODE_ID,
        artifact_type="text", storage_mode=INLINE, inline_payload="eternal",
        storage_path=None, privacy_class="internal",
        created_at=now - timedelta(days=100), expires_at=None,
    )

    db_session.add_all([past_inline, future_inline, already_expired, no_expiry])
    await db_session.commit()

    repo = ArtifactRepository(db_session)
    count = await repo.expire_artifacts(cutoff=now, store=artifact_store)

    assert count == 1  # only past_inline

    await db_session.refresh(past_inline)
    await db_session.refresh(future_inline)
    await db_session.refresh(no_expiry)

    assert past_inline.storage_mode == EXPIRED
    assert future_inline.storage_mode == INLINE
    assert future_inline.inline_payload == "new"
    assert no_expiry.storage_mode == INLINE
    assert no_expiry.inline_payload == "eternal"
