"""
AgentLink API — artifact storage tests (Milestone 13)

Covers:
  1. Small artifact → stored inline in DB; GET /tasks/{id}/artifacts returns payload
  2. Large artifact (above threshold) → stored on filesystem; response has uri, no payload
  3. GET /artifacts/{id}/payload for inline artifact → returns raw payload text
  4. GET /artifacts/{id}/payload for file-backed artifact → reads from filesystem
  5. GET /artifacts/{id}/payload for nonexistent artifact → 404
  6. Submit result with no artifacts → empty artifact list
  7. Backward-compatible legacy flow: inline payload column on tasks.artifacts JSON still served

Run: pytest apps/api/tests/test_artifacts.py -v
"""

import pytest
import pytest_asyncio
from pathlib import Path
from httpx import AsyncClient, ASGITransport
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.connection_manager import ConnectionManager
from app.database import Base, get_db
from app.services.artifact_store import ArtifactStore, get_artifact_store
from main import app

TEST_DB_URL = "sqlite+aiosqlite:///:memory:"

# ── Shared inline threshold for all tests ─────────────────────────────────────
# Set well below the real 32 KB default so we can produce file-backed artifacts
# from a test without writing megabytes of data.
INLINE_THRESHOLD = 64  # bytes


# ── Fixtures ──────────────────────────────────────────────────────────────────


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
async def client(db_engine, tmp_path: Path):
    """
    AsyncClient with both get_db and get_artifact_store overridden:
      - get_db → in-memory SQLite
      - get_artifact_store → ArtifactStore with a small inline threshold (64 B)
                             and a tmp_path storage dir so files are isolated
                             per test and cleaned up automatically.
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

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[get_artifact_store] = override_get_artifact_store
    app.state.connection_manager = ConnectionManager()

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        yield ac

    app.dependency_overrides.clear()


# ── Helpers ───────────────────────────────────────────────────────────────────


async def _enroll_and_publish(client: AsyncClient) -> str:
    """Enroll a node, publish an available agent, and return the node token."""
    enroll = await client.post(
        "/nodes/enroll",
        json={
            "node_id": "art-test-node",
            "device_name": "art-test-machine",
            "platform": "linux",
            "hardware_profile": {},
            "privacy_mode": "internal",
            "installed_adapters": [],
            "version": "0.1.0",
            "public_key": "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAtest\n-----END PUBLIC KEY-----",
        },
    )
    assert enroll.status_code == 201
    token = enroll.json()["enrollment_token"]

    await client.post(
        "/nodes/art-test-node/capabilities",
        json={
            "capabilities": [],
            "agents": [
                {
                    "agent_id": "art-agent-001",
                    "node_id": "art-test-node",
                    "display_name": "Artifact Agent",
                    "runtime_type": "generic_rest",
                    "capabilities": [],
                    "input_modes": ["text"],
                    "output_modes": ["text"],
                    "supported_task_categories": ["research"],
                    "requires_approval": False,
                    "status": "available",
                }
            ],
            "published_at": "2026-01-01T00:00:00Z",
        },
        headers={"Authorization": f"Bearer {token}"},
    )
    return token


async def _create_and_claim_task(client: AsyncClient, token: str) -> str:
    """Create a task and claim it; returns the task_id."""
    created = (
        await client.post(
            "/tasks",
            json={
                "task_type": "research",
                "payload": {"instruction": "Summarise the results."},
            },
        )
    ).json()
    task_id = created["task_id"]

    claim = await client.post(
        f"/tasks/{task_id}/claim",
        headers={"Authorization": f"Bearer {token}"},
    )
    assert claim.status_code == 200
    return task_id


# ── Tests: inline artifacts ───────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_small_artifact_stored_inline(client: AsyncClient):
    """
    An artifact whose payload fits within the inline threshold (64 B) must be
    stored inline. GET /tasks/{id}/artifacts should return it with payload set
    and uri=None.
    """
    token = await _enroll_and_publish(client)
    task_id = await _create_and_claim_task(client, token)

    small_payload = "Paris"  # well under 64 bytes

    resp = await client.post(
        f"/tasks/{task_id}/result",
        json={
            "status": "completed",
            "artifacts": [
                {
                    "artifact_id": "inline-art-001",
                    "task_id": task_id,
                    "produced_by_node_id": "art-test-node",
                    "artifact_type": "text",
                    "label": "Answer",
                    "payload": small_payload,
                    "privacy_class": "internal",
                    "created_at": "2026-01-01T00:00:00Z",
                }
            ],
            "error": None,
        },
        headers={"Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 200

    arts = (await client.get(f"/tasks/{task_id}/artifacts")).json()
    assert len(arts) == 1
    art = arts[0]
    assert art["artifact_id"] == "inline-art-001"
    assert art["payload"] == small_payload
    assert art.get("uri") is None


@pytest.mark.asyncio
async def test_inline_artifact_payload_endpoint(client: AsyncClient):
    """
    GET /artifacts/{id}/payload for an inline artifact returns the raw payload
    as plain text with status 200.
    """
    token = await _enroll_and_publish(client)
    task_id = await _create_and_claim_task(client, token)

    await client.post(
        f"/tasks/{task_id}/result",
        json={
            "status": "completed",
            "artifacts": [
                {
                    "artifact_id": "inline-payload-test",
                    "task_id": task_id,
                    "produced_by_node_id": "art-test-node",
                    "artifact_type": "text",
                    "payload": "Inline content here",
                    "privacy_class": "internal",
                    "created_at": "2026-01-01T00:00:00Z",
                }
            ],
            "error": None,
        },
        headers={"Authorization": f"Bearer {token}"},
    )

    resp = await client.get("/artifacts/inline-payload-test/payload")
    assert resp.status_code == 200
    assert resp.text == "Inline content here"


# ── Tests: file-backed artifacts ──────────────────────────────────────────────


@pytest.mark.asyncio
async def test_large_artifact_stored_as_file(client: AsyncClient):
    """
    An artifact whose payload exceeds the inline threshold (64 B) must be
    stored on the filesystem. GET /tasks/{id}/artifacts should return it with
    payload=None and uri pointing to /artifacts/{id}/payload.
    """
    token = await _enroll_and_publish(client)
    task_id = await _create_and_claim_task(client, token)

    # 65 bytes > 64-byte threshold → file-backed
    large_payload = "A" * 65

    resp = await client.post(
        f"/tasks/{task_id}/result",
        json={
            "status": "completed",
            "artifacts": [
                {
                    "artifact_id": "file-art-001",
                    "task_id": task_id,
                    "produced_by_node_id": "art-test-node",
                    "artifact_type": "text",
                    "label": "Large result",
                    "payload": large_payload,
                    "privacy_class": "internal",
                    "created_at": "2026-01-01T00:00:00Z",
                }
            ],
            "error": None,
        },
        headers={"Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 200

    arts = (await client.get(f"/tasks/{task_id}/artifacts")).json()
    assert len(arts) == 1
    art = arts[0]
    assert art["artifact_id"] == "file-art-001"
    assert art.get("payload") is None
    assert art["uri"] == "/artifacts/file-art-001/payload"


@pytest.mark.asyncio
async def test_file_backed_artifact_payload_endpoint(client: AsyncClient):
    """
    GET /artifacts/{id}/payload for a file-backed artifact reads the payload
    from the filesystem and returns it as plain text.
    """
    token = await _enroll_and_publish(client)
    task_id = await _create_and_claim_task(client, token)

    large_payload = "B" * 65

    await client.post(
        f"/tasks/{task_id}/result",
        json={
            "status": "completed",
            "artifacts": [
                {
                    "artifact_id": "file-payload-test",
                    "task_id": task_id,
                    "produced_by_node_id": "art-test-node",
                    "artifact_type": "text",
                    "payload": large_payload,
                    "privacy_class": "internal",
                    "created_at": "2026-01-01T00:00:00Z",
                }
            ],
            "error": None,
        },
        headers={"Authorization": f"Bearer {token}"},
    )

    resp = await client.get("/artifacts/file-payload-test/payload")
    assert resp.status_code == 200
    assert resp.text == large_payload


# ── Tests: size_bytes computed ─────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_size_bytes_computed_when_absent(client: AsyncClient):
    """
    If size_bytes is omitted in the submitted artifact, the repository must
    compute it from the UTF-8 byte length of the payload.
    """
    token = await _enroll_and_publish(client)
    task_id = await _create_and_claim_task(client, token)

    payload_str = "hello"  # 5 bytes

    await client.post(
        f"/tasks/{task_id}/result",
        json={
            "status": "completed",
            "artifacts": [
                {
                    "artifact_id": "size-compute-test",
                    "task_id": task_id,
                    "produced_by_node_id": "art-test-node",
                    "artifact_type": "text",
                    "payload": payload_str,
                    # size_bytes intentionally omitted
                    "privacy_class": "internal",
                    "created_at": "2026-01-01T00:00:00Z",
                }
            ],
            "error": None,
        },
        headers={"Authorization": f"Bearer {token}"},
    )

    arts = (await client.get(f"/tasks/{task_id}/artifacts")).json()
    assert arts[0]["size_bytes"] == len(payload_str.encode("utf-8"))


# ── Tests: 404 cases ──────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_artifact_payload_not_found(client: AsyncClient):
    """GET /artifacts/{id}/payload returns 404 for a nonexistent artifact ID."""
    resp = await client.get("/artifacts/does-not-exist/payload")
    assert resp.status_code == 404


# ── Tests: no artifacts ───────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_submit_result_with_no_artifacts(client: AsyncClient):
    """
    Submitting a result with an empty artifacts list completes successfully
    and the task artifact list remains empty.
    """
    token = await _enroll_and_publish(client)
    task_id = await _create_and_claim_task(client, token)

    resp = await client.post(
        f"/tasks/{task_id}/result",
        json={"status": "completed", "artifacts": [], "error": None},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 200
    assert resp.json()["status"] == "completed"

    arts = (await client.get(f"/tasks/{task_id}/artifacts")).json()
    assert arts == []


# ── Tests: multiple artifacts mixed storage ───────────────────────────────────


@pytest.mark.asyncio
async def test_mixed_inline_and_file_artifacts(client: AsyncClient):
    """
    A result submission with one small and one large artifact must produce
    one inline artifact (with payload) and one file-backed artifact (with uri).
    """
    token = await _enroll_and_publish(client)
    task_id = await _create_and_claim_task(client, token)

    resp = await client.post(
        f"/tasks/{task_id}/result",
        json={
            "status": "completed",
            "artifacts": [
                {
                    "artifact_id": "mixed-inline",
                    "task_id": task_id,
                    "produced_by_node_id": "art-test-node",
                    "artifact_type": "text",
                    "payload": "Short",  # inline
                    "privacy_class": "internal",
                    "created_at": "2026-01-01T00:00:00Z",
                },
                {
                    "artifact_id": "mixed-file",
                    "task_id": task_id,
                    "produced_by_node_id": "art-test-node",
                    "artifact_type": "text",
                    "payload": "C" * 65,  # file-backed
                    "privacy_class": "internal",
                    "created_at": "2026-01-01T00:00:00Z",
                },
            ],
            "error": None,
        },
        headers={"Authorization": f"Bearer {token}"},
    )
    assert resp.status_code == 200

    arts = (await client.get(f"/tasks/{task_id}/artifacts")).json()
    by_id = {a["artifact_id"]: a for a in arts}

    assert by_id["mixed-inline"]["payload"] == "Short"
    assert by_id["mixed-inline"].get("uri") is None

    assert by_id["mixed-file"].get("payload") is None
    assert by_id["mixed-file"]["uri"] == "/artifacts/mixed-file/payload"

    # Verify file-backed payload is retrievable
    payload_resp = await client.get("/artifacts/mixed-file/payload")
    assert payload_resp.status_code == 200
    assert payload_resp.text == "C" * 65


# ── Tests: backward compatibility ─────────────────────────────────────────────


@pytest.mark.asyncio
async def test_legacy_task_artifacts_json_fallback(client: AsyncClient, db_engine):
    """
    Pre-M13 tasks store artifact metadata (and possibly payload) in the
    tasks.artifacts JSON column. The GET /tasks/{id}/artifacts endpoint must
    fall back to reading that column when no rows exist in the artifacts table.

    This test inserts a task record directly with the legacy JSON format and
    verifies the fallback returns the expected ArtifactRef data.
    """
    from datetime import datetime, timezone
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
    from app.db.models import TaskRecord

    # Insert a legacy task record directly (bypassing the router)
    factory = async_sessionmaker(
        bind=db_engine, class_=AsyncSession, expire_on_commit=False
    )
    now = datetime.now(timezone.utc)
    legacy_artifact = {
        "artifact_id": "legacy-art-001",
        "task_id": "legacy-task-001",
        "artifact_type": "text",
        "label": "Old result",
        "size_bytes": 12,
        "privacy_class": "internal",
        "created_at": now.isoformat(),
    }
    async with factory() as session:
        record = TaskRecord(
            task_id="legacy-task-001",
            task_type="research",
            requester_node_id="api",
            status="completed",
            priority=5,
            privacy_class="internal",
            requester_user_id="test-user",
            payload={"instruction": "Old task"},
            artifacts=[legacy_artifact],
            created_at=now,
            updated_at=now,
        )
        session.add(record)
        await session.commit()

    # No rows in the artifacts table for this task_id — fallback must trigger
    arts = (await client.get("/tasks/legacy-task-001/artifacts")).json()
    assert len(arts) == 1
    assert arts[0]["artifact_id"] == "legacy-art-001"
    assert arts[0]["artifact_type"] == "text"


# ── Tests: M15 — storage_mode field and metadata endpoint ─────────────────────


@pytest.mark.asyncio
async def test_storage_mode_inline_in_artifact_response(client: AsyncClient):
    """GET /tasks/{id}/artifacts includes storage_mode='inline' for inline artifacts."""
    token = await _enroll_and_publish(client)
    task_id = await _create_and_claim_task(client, token)

    await client.post(
        f"/tasks/{task_id}/result",
        json={
            "status": "completed",
            "artifacts": [
                {
                    "artifact_id": "sm-inline-test",
                    "task_id": task_id,
                    "produced_by_node_id": "art-test-node",
                    "artifact_type": "text",
                    "payload": "Short payload",  # under 64-byte threshold
                    "privacy_class": "internal",
                    "created_at": "2026-01-01T00:00:00Z",
                }
            ],
            "error": None,
        },
        headers={"Authorization": f"Bearer {token}"},
    )

    arts = (await client.get(f"/tasks/{task_id}/artifacts")).json()
    assert arts[0]["storage_mode"] == "inline"


@pytest.mark.asyncio
async def test_storage_mode_file_in_artifact_response(client: AsyncClient):
    """GET /tasks/{id}/artifacts includes storage_mode='file' for file-backed artifacts."""
    token = await _enroll_and_publish(client)
    task_id = await _create_and_claim_task(client, token)

    await client.post(
        f"/tasks/{task_id}/result",
        json={
            "status": "completed",
            "artifacts": [
                {
                    "artifact_id": "sm-file-test",
                    "task_id": task_id,
                    "produced_by_node_id": "art-test-node",
                    "artifact_type": "text",
                    "payload": "F" * 65,  # over 64-byte threshold → file-backed
                    "privacy_class": "internal",
                    "created_at": "2026-01-01T00:00:00Z",
                }
            ],
            "error": None,
        },
        headers={"Authorization": f"Bearer {token}"},
    )

    arts = (await client.get(f"/tasks/{task_id}/artifacts")).json()
    assert arts[0]["storage_mode"] == "file"


@pytest.mark.asyncio
async def test_get_artifact_metadata_endpoint(client: AsyncClient):
    """
    GET /artifacts/{id} returns artifact metadata with all fields including
    storage_mode. Payload routing follows the same rules as GET /tasks/{id}/artifacts:
    inline artifacts include payload; file-backed have uri and no payload.
    """
    token = await _enroll_and_publish(client)
    task_id = await _create_and_claim_task(client, token)

    await client.post(
        f"/tasks/{task_id}/result",
        json={
            "status": "completed",
            "artifacts": [
                {
                    "artifact_id": "meta-endpoint-test",
                    "task_id": task_id,
                    "produced_by_node_id": "art-test-node",
                    "artifact_type": "text",
                    "label": "My result",
                    "payload": "hello world",
                    "mime_type": "text/plain",
                    "privacy_class": "internal",
                    "created_at": "2026-01-01T00:00:00Z",
                }
            ],
            "error": None,
        },
        headers={"Authorization": f"Bearer {token}"},
    )

    resp = await client.get("/artifacts/meta-endpoint-test")
    assert resp.status_code == 200
    data = resp.json()
    assert data["artifact_id"] == "meta-endpoint-test"
    assert data["task_id"] == task_id
    assert data["artifact_type"] == "text"
    assert data["label"] == "My result"
    assert data["storage_mode"] == "inline"
    assert data["payload"] == "hello world"
    assert data["mime_type"] == "text/plain"
    assert data["produced_by_node_id"] == "art-test-node"


@pytest.mark.asyncio
async def test_get_artifact_metadata_not_found(client: AsyncClient):
    """GET /artifacts/{id} returns 404 for an unknown artifact ID."""
    resp = await client.get("/artifacts/does-not-exist-m15")
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_get_artifact_metadata_file_backed(client: AsyncClient):
    """
    GET /artifacts/{id} for a file-backed artifact returns metadata with
    uri set and payload null, matching the /tasks/{id}/artifacts response.
    """
    token = await _enroll_and_publish(client)
    task_id = await _create_and_claim_task(client, token)

    await client.post(
        f"/tasks/{task_id}/result",
        json={
            "status": "completed",
            "artifacts": [
                {
                    "artifact_id": "meta-file-backed-test",
                    "task_id": task_id,
                    "produced_by_node_id": "art-test-node",
                    "artifact_type": "text",
                    "payload": "G" * 65,  # over threshold
                    "privacy_class": "internal",
                    "created_at": "2026-01-01T00:00:00Z",
                }
            ],
            "error": None,
        },
        headers={"Authorization": f"Bearer {token}"},
    )

    resp = await client.get("/artifacts/meta-file-backed-test")
    assert resp.status_code == 200
    data = resp.json()
    assert data["storage_mode"] == "file"
    assert data["payload"] is None
    assert data["uri"] == "/artifacts/meta-file-backed-test/payload"


@pytest.mark.asyncio
async def test_payload_endpoint_content_type_from_mime_type(client: AsyncClient):
    """
    GET /artifacts/{id}/payload sets Content-Type from the artifact's mime_type
    field rather than always returning text/plain.
    """
    token = await _enroll_and_publish(client)
    task_id = await _create_and_claim_task(client, token)

    json_payload = '{"answer": 42}'

    await client.post(
        f"/tasks/{task_id}/result",
        json={
            "status": "completed",
            "artifacts": [
                {
                    "artifact_id": "ct-test-art",
                    "task_id": task_id,
                    "produced_by_node_id": "art-test-node",
                    "artifact_type": "json",
                    "payload": json_payload,
                    "mime_type": "application/json",
                    "privacy_class": "internal",
                    "created_at": "2026-01-01T00:00:00Z",
                }
            ],
            "error": None,
        },
        headers={"Authorization": f"Bearer {token}"},
    )

    resp = await client.get("/artifacts/ct-test-art/payload")
    assert resp.status_code == 200
    assert resp.text == json_payload
    assert "application/json" in resp.headers["content-type"]


@pytest.mark.asyncio
async def test_payload_endpoint_default_content_type(client: AsyncClient):
    """
    GET /artifacts/{id}/payload defaults to text/plain when mime_type is not set.
    """
    token = await _enroll_and_publish(client)
    task_id = await _create_and_claim_task(client, token)

    await client.post(
        f"/tasks/{task_id}/result",
        json={
            "status": "completed",
            "artifacts": [
                {
                    "artifact_id": "ct-default-test",
                    "task_id": task_id,
                    "produced_by_node_id": "art-test-node",
                    "artifact_type": "text",
                    "payload": "plain text content",
                    # mime_type intentionally omitted
                    "privacy_class": "internal",
                    "created_at": "2026-01-01T00:00:00Z",
                }
            ],
            "error": None,
        },
        headers={"Authorization": f"Bearer {token}"},
    )

    resp = await client.get("/artifacts/ct-default-test/payload")
    assert resp.status_code == 200
    assert "text/plain" in resp.headers["content-type"]
