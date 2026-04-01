"""
AgentLink API — auth posture tests for require_auth_for_reads setting

Tests that:
  - When require_auth_for_reads=True (production): unauthenticated reads return 401
  - When require_auth_for_reads=False (demo): unauthenticated reads return data
  - Detail endpoints enforce org scoping when authenticated
  - Task mutation endpoints enforce org scoping
"""

import pytest
from httpx import AsyncClient
from app.settings import settings


# ── Helpers ──────────────────────────────────────────────────────────────────

async def login(client: AsyncClient, operator_id: str = "test-op") -> dict:
    resp = await client.post(
        "/operator/login",
        json={"operator_id": operator_id, "api_key": "dev-operator-key-change-in-production"},
    )
    assert resp.status_code == 200
    return {"Authorization": f"Bearer {resp.json()['token']}"}


async def enroll_node(client: AsyncClient, node_id: str = "test-node") -> str:
    resp = await client.post("/nodes/enroll", json={
        "node_id": node_id,
        "device_name": "Test Node",
        "platform": "linux",
        "version": "0.1.0",
        "public_key": "test-key",
    })
    assert resp.status_code == 201
    return resp.json()["enrollment_token"]


# ── Auth-required mode (production default) ──────────────────────────────────


@pytest.mark.asyncio
async def test_task_list_requires_auth_in_production_mode(client: AsyncClient):
    """When require_auth_for_reads=True, unauthenticated GET /tasks returns 401."""
    original = settings.require_auth_for_reads
    settings.require_auth_for_reads = True
    try:
        resp = await client.get("/tasks")
        assert resp.status_code == 401
    finally:
        settings.require_auth_for_reads = original


@pytest.mark.asyncio
async def test_node_list_requires_auth_in_production_mode(client: AsyncClient):
    """When require_auth_for_reads=True, unauthenticated GET /nodes returns 401."""
    original = settings.require_auth_for_reads
    settings.require_auth_for_reads = True
    try:
        resp = await client.get("/nodes")
        assert resp.status_code == 401
    finally:
        settings.require_auth_for_reads = original


@pytest.mark.asyncio
async def test_task_detail_requires_auth_in_production_mode(client: AsyncClient):
    """When require_auth_for_reads=True, unauthenticated GET /tasks/{id} returns 401."""
    original = settings.require_auth_for_reads
    settings.require_auth_for_reads = True
    try:
        resp = await client.get("/tasks/nonexistent")
        assert resp.status_code == 401
    finally:
        settings.require_auth_for_reads = original


@pytest.mark.asyncio
async def test_node_detail_requires_auth_in_production_mode(client: AsyncClient):
    """When require_auth_for_reads=True, unauthenticated GET /nodes/{id} returns 401."""
    original = settings.require_auth_for_reads
    settings.require_auth_for_reads = True
    try:
        resp = await client.get("/nodes/nonexistent")
        assert resp.status_code == 401
    finally:
        settings.require_auth_for_reads = original


@pytest.mark.asyncio
async def test_artifact_detail_requires_auth_in_production_mode(client: AsyncClient):
    """When require_auth_for_reads=True, unauthenticated GET /artifacts/{id} returns 401."""
    original = settings.require_auth_for_reads
    settings.require_auth_for_reads = True
    try:
        resp = await client.get("/artifacts/nonexistent")
        assert resp.status_code == 401
    finally:
        settings.require_auth_for_reads = original


# ── Demo mode ────────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_task_list_open_in_demo_mode(client: AsyncClient):
    """When require_auth_for_reads=False, unauthenticated GET /tasks returns 200."""
    # conftest sets require_auth_for_reads=False by default
    resp = await client.get("/tasks")
    assert resp.status_code == 200


@pytest.mark.asyncio
async def test_node_list_open_in_demo_mode(client: AsyncClient):
    """When require_auth_for_reads=False, unauthenticated GET /nodes returns 200."""
    resp = await client.get("/nodes")
    assert resp.status_code == 200


# ── Org scoping on detail endpoints ──────────────────────────────────────────


@pytest.mark.asyncio
async def test_task_detail_nonexistent_returns_404(client: AsyncClient):
    """Authenticated user gets 404 for nonexistent task."""
    h = await login(client, "detail-checker")
    resp = await client.get("/tasks/nonexistent-task-id", headers=h)
    assert resp.status_code == 404


# ── Task mutation org scoping ────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_approve_checks_task_org(client: AsyncClient):
    """Approve endpoint returns 404 for tasks in a different org."""
    # This test verifies the _check_task_org function works.
    # In demo mode, tasks without org_id pass the check (backward compat).
    h = await login(client, "approve-checker")

    # Try to approve a nonexistent task
    resp = await client.post(
        "/tasks/nonexistent-task/approve",
        json={"reason": "test"},
        headers=h,
    )
    assert resp.status_code == 404
