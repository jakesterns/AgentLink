"""
AgentLink API — Policy evaluation tests (Milestone 9)

Tests:
  1.  evaluate_policy allows a normal task (default allow)
  2.  evaluate_policy requires approval when agent.requires_approval=True
  3.  evaluate_policy denies restricted privacy_class (PRIVACY_CLASS_RESTRICTED)
  4.  evaluate_policy denies blocked task type (TASK_TYPE_BLOCKED)
  5.  evaluate_policy denies anonymous + high priority (ANONYMOUS_HIGH_PRIORITY)
  6.  evaluate_policy allows anonymous with priority <= 7
  7.  evaluate_policy allows named user with high priority
  8.  deny rules take priority over requires_approval flag
  9.  POST /tasks with restricted privacy_class returns 201 with denied status
  10. POST /tasks with blocked task_type returns 201 with denied status
  11. POST /tasks with anonymous + priority 10 returns 201 with denied status
  12. Denied task has policy_decision with deny_code and correct reason
  13. Denied task cannot be claimed (409)
  14. Denied task emits policy_denied audit event

Run: pytest apps/api/tests/test_policy.py -v
"""

from __future__ import annotations

from datetime import datetime, timezone
from unittest.mock import patch

import pytest
from httpx import AsyncClient

from app.models.agent import Agent
from app.models.enums import AgentStatus, PolicyEffect, PrivacyClass, RuntimeType, TaskStatus
from app.models.task import CreateTaskRequest, TaskPayload
from app.services.policy import evaluate_policy


# ── Helper: build a minimal Agent ─────────────────────────────────────────────


def make_agent(requires_approval: bool = False, privacy_class: PrivacyClass = PrivacyClass.internal) -> Agent:
    now = datetime.now(timezone.utc)
    return Agent(
        agent_id="test-agent",
        node_id="test-node",
        display_name="Test Agent",
        runtime_type=RuntimeType.generic_rest,
        privacy_class=privacy_class,
        requires_approval=requires_approval,
        status=AgentStatus.available,
        created_at=now,
        updated_at=now,
    )


def make_request(
    task_type: str = "research",
    privacy_class: PrivacyClass = PrivacyClass.internal,
    requester_user_id: str = "alice",
    priority: int = 5,
) -> CreateTaskRequest:
    return CreateTaskRequest(
        task_type=task_type,
        payload=TaskPayload(instruction="test instruction"),
        privacy_class=privacy_class,
        priority=priority,
        requester_user_id=requester_user_id,
    )


# ── Unit tests: evaluate_policy() ─────────────────────────────────────────────


def test_default_allow():
    """Normal task with no special conditions → allow."""
    decision = evaluate_policy(make_request(), make_agent())
    assert decision.effect == PolicyEffect.allow
    assert decision.deny_code is None


def test_requires_approval():
    """Agent with requires_approval=True → require_approval."""
    decision = evaluate_policy(make_request(), make_agent(requires_approval=True))
    assert decision.effect == PolicyEffect.require_approval
    assert decision.deny_code is None


def test_deny_restricted_privacy_class():
    """Task with privacy_class=restricted → deny with PRIVACY_CLASS_RESTRICTED."""
    request = make_request(privacy_class=PrivacyClass.restricted)
    decision = evaluate_policy(request, make_agent())
    assert decision.effect == PolicyEffect.deny
    assert decision.deny_code == "PRIVACY_CLASS_RESTRICTED"
    assert "restricted" in decision.reason.lower()


def test_deny_blocked_task_type():
    """Task type in blocked_task_types → deny with TASK_TYPE_BLOCKED."""
    request = make_request(task_type="shell_exec")
    with patch("app.services.policy.settings") as mock_settings:
        mock_settings.blocked_task_types = ["shell_exec", "jailbreak"]
        decision = evaluate_policy(request, make_agent())
    assert decision.effect == PolicyEffect.deny
    assert decision.deny_code == "TASK_TYPE_BLOCKED"
    assert "shell_exec" in decision.reason


def test_deny_anonymous_high_priority():
    """Anonymous user with priority > 7 → deny with ANONYMOUS_HIGH_PRIORITY."""
    request = make_request(requester_user_id="anonymous", priority=8)
    decision = evaluate_policy(request, make_agent())
    assert decision.effect == PolicyEffect.deny
    assert decision.deny_code == "ANONYMOUS_HIGH_PRIORITY"
    assert "anonymous" in decision.reason.lower()


def test_allow_anonymous_low_priority():
    """Anonymous user with priority <= 7 → not denied by anonymous-priority rule."""
    for priority in [0, 5, 7]:
        request = make_request(requester_user_id="anonymous", priority=priority)
        decision = evaluate_policy(request, make_agent())
        assert decision.effect == PolicyEffect.allow, f"Expected allow for priority={priority}"


def test_allow_named_user_high_priority():
    """Named user with high priority → not blocked by anonymous-priority rule."""
    request = make_request(requester_user_id="alice", priority=10)
    decision = evaluate_policy(request, make_agent())
    assert decision.effect == PolicyEffect.allow


def test_deny_rules_take_priority_over_requires_approval():
    """Deny rules evaluated before agent.requires_approval — deny wins."""
    request = make_request(privacy_class=PrivacyClass.restricted)
    agent = make_agent(requires_approval=True)
    decision = evaluate_policy(request, agent)
    # restricted privacy should produce deny, not require_approval
    assert decision.effect == PolicyEffect.deny
    assert decision.deny_code == "PRIVACY_CLASS_RESTRICTED"


# ── Integration tests: denied tasks stored in DB ──────────────────────────────


@pytest.fixture
def enroll_agent_json():
    """JSON body for POST /nodes/{id}/capabilities to register a research agent."""
    return {
        "capabilities": [],
        "agents": [
            {
                "agent_id": "policy-test-agent",
                "node_id": "policy-test-node",
                "display_name": "Policy Test Agent",
                "runtime_type": "generic_rest",
                "capabilities": [],
                "input_modes": ["text"],
                "output_modes": ["text"],
                "supported_task_categories": ["research", "shell_exec"],
                "requires_approval": False,
                "status": "available",
                "privacy_class": "internal",
            }
        ],
        "published_at": "2026-01-01T00:00:00Z",
    }


async def _enroll_node_and_agent(client: AsyncClient, enroll_agent_json: dict) -> str:
    """Enroll a node + agent; return the node JWT."""
    resp = await client.post(
        "/nodes/enroll",
        json={
            "node_id": "policy-test-node",
            "device_name": "policy-test-machine",
            "platform": "linux",
            "hardware_profile": {},
            "privacy_mode": "internal",
            "installed_adapters": [],
            "version": "0.1.0",
            "public_key": "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAtest\n-----END PUBLIC KEY-----",
        },
    )
    assert resp.status_code == 201
    token = resp.json()["enrollment_token"]

    pub_resp = await client.post(
        "/nodes/policy-test-node/capabilities",
        json=enroll_agent_json,
        headers={"Authorization": f"Bearer {token}"},
    )
    assert pub_resp.status_code == 200
    return token


@pytest.mark.asyncio
async def test_denied_task_restricted_privacy(client: AsyncClient, enroll_agent_json: dict):
    """POST /tasks with privacy_class=restricted → 201 with status=denied."""
    await _enroll_node_and_agent(client, enroll_agent_json)

    resp = await client.post(
        "/tasks",
        json={
            "task_type": "research",
            "payload": {"instruction": "secret data"},
            "privacy_class": "restricted",
            "requester_user_id": "alice",
        },
    )
    assert resp.status_code == 201
    task = resp.json()
    assert task["status"] == "denied"
    assert task["policy_decision"]["deny_code"] == "PRIVACY_CLASS_RESTRICTED"
    assert task["policy_decision"]["effect"] == "deny"


@pytest.mark.asyncio
async def test_denied_task_blocked_type(client: AsyncClient, enroll_agent_json: dict):
    """POST /tasks with a blocked task_type → 201 with status=denied."""
    await _enroll_node_and_agent(client, enroll_agent_json)

    with patch("app.routers.tasks.evaluate_policy") as mock_eval:
        from app.models.task import PolicyDecision
        from app.models.enums import PolicyEffect
        mock_eval.return_value = PolicyDecision(
            policy_id="org.blocked_task_types",
            rule_id="TASK_TYPE_BLOCKED",
            effect=PolicyEffect.deny,
            reason="Task type 'shell_exec' is blocked by org policy.",
            deny_code="TASK_TYPE_BLOCKED",
        )

        resp = await client.post(
            "/tasks",
            json={
                "task_type": "shell_exec",
                "payload": {"instruction": "rm -rf /"},
                "requester_user_id": "alice",
            },
        )
    assert resp.status_code == 201
    task = resp.json()
    assert task["status"] == "denied"
    assert task["policy_decision"]["deny_code"] == "TASK_TYPE_BLOCKED"


@pytest.mark.asyncio
async def test_denied_task_anonymous_high_priority(client: AsyncClient, enroll_agent_json: dict):
    """POST /tasks with anonymous + priority 10 → 201 with status=denied."""
    await _enroll_node_and_agent(client, enroll_agent_json)

    resp = await client.post(
        "/tasks",
        json={
            "task_type": "research",
            "payload": {"instruction": "high priority anon"},
            "requester_user_id": "anonymous",
            "priority": 10,
        },
    )
    assert resp.status_code == 201
    task = resp.json()
    assert task["status"] == "denied"
    assert task["policy_decision"]["deny_code"] == "ANONYMOUS_HIGH_PRIORITY"


@pytest.mark.asyncio
async def test_denied_task_has_policy_decision_fields(client: AsyncClient, enroll_agent_json: dict):
    """Denied task response contains policy_decision with all required fields."""
    await _enroll_node_and_agent(client, enroll_agent_json)

    resp = await client.post(
        "/tasks",
        json={
            "task_type": "research",
            "payload": {"instruction": "restricted"},
            "privacy_class": "restricted",
            "requester_user_id": "alice",
        },
    )
    assert resp.status_code == 201
    task = resp.json()
    pd = task["policy_decision"]
    assert pd["effect"] == "deny"
    assert pd["deny_code"] == "PRIVACY_CLASS_RESTRICTED"
    assert pd["policy_id"] == "org.privacy_class"
    assert pd["rule_id"] == "PRIVACY_CLASS_RESTRICTED"
    assert len(pd["reason"]) > 0
    # Task is retrievable by ID with same data
    get_resp = await client.get(f"/tasks/{task['task_id']}")
    assert get_resp.status_code == 200
    assert get_resp.json()["status"] == "denied"


@pytest.mark.asyncio
async def test_denied_task_cannot_be_claimed(client: AsyncClient, enroll_agent_json: dict):
    """A denied task must not be claimable (409 conflict)."""
    node_token = await _enroll_node_and_agent(client, enroll_agent_json)

    create_resp = await client.post(
        "/tasks",
        json={
            "task_type": "research",
            "payload": {"instruction": "restricted"},
            "privacy_class": "restricted",
            "requester_user_id": "alice",
        },
    )
    assert create_resp.status_code == 201
    task_id = create_resp.json()["task_id"]

    claim_resp = await client.post(
        f"/tasks/{task_id}/claim",
        headers={"Authorization": f"Bearer {node_token}"},
    )
    assert claim_resp.status_code == 409


@pytest.mark.asyncio
async def test_denied_task_emits_audit_event(
    client: AsyncClient,
    enroll_agent_json: dict,
    operator_headers: dict,
):
    """Creating a denied task emits a policy_denied audit event."""
    await _enroll_node_and_agent(client, enroll_agent_json)

    create_resp = await client.post(
        "/tasks",
        json={
            "task_type": "research",
            "payload": {"instruction": "restricted"},
            "privacy_class": "restricted",
            "requester_user_id": "alice",
        },
    )
    assert create_resp.status_code == 201
    task_id = create_resp.json()["task_id"]

    audit_resp = await client.get(
        "/audit/events",
        params={"resource_id": task_id},
        headers=operator_headers,
    )
    assert audit_resp.status_code == 200
    events = audit_resp.json()["events"]
    assert any(e["action"] == "policy_denied" for e in events), (
        f"No policy_denied event found for task {task_id}. Events: {events}"
    )
