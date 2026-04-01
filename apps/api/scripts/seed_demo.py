#!/usr/bin/env python3
"""
AgentLink — local demo data seed script

Creates realistic demo nodes, agents, tasks, artifacts, and audit events
so the operator UI has meaningful data immediately after startup.

Usage:
    cd apps/api
    python scripts/seed_demo.py

    # Optional: wipe existing data first
    python scripts/seed_demo.py --reset

Prerequisites:
    - Postgres running (docker compose -f docker-compose.dev.yml up -d postgres)
    - Migrations applied (alembic upgrade head)

Seeded credentials:
    Operator login:
        operator_id  : demo
        api_key      : dev-operator-key-change-in-production

This script is DEVELOPMENT ONLY. Never run against a production database.
"""

import asyncio
import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

# ---------------------------------------------------------------------------
# Path setup — allow running as `python scripts/seed_demo.py` from apps/api/
# ---------------------------------------------------------------------------
repo_api = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(repo_api))

from sqlalchemy import text  # noqa: E402
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine  # noqa: E402
from sqlalchemy.orm import sessionmaker  # noqa: E402

from app.db.models import (  # noqa: E402
    AgentRecord,
    ArtifactRecord,
    AuditEventRecord,
    NodeRecord,
    OrganizationRecord,
    OrgMembershipRecord,
    TaskRecord,
)
from app.settings import settings  # noqa: E402


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def ago(**kwargs) -> datetime:
    return utcnow() - timedelta(**kwargs)


def uid(prefix: str, n: int) -> str:
    return f"{prefix}-{n:03d}"


# ---------------------------------------------------------------------------
# Demo data definitions
# ---------------------------------------------------------------------------

def _cap(cap_id: str, category: str, display_name: str, version: str = "1.0.0") -> dict:
    """Build a Capability dict matching the Pydantic Capability model."""
    return {
        "capability_id": cap_id,
        "category": category,
        "display_name": display_name,
        "description": None,
        "version": version,
        "metadata": None,
    }


def _caps_summary(caps: list[dict]) -> dict:
    """Build a CapabilitySummary dict as stored in NodeRecord.capabilities."""
    return {
        "capabilities": caps,
        "last_updated": ago(hours=1).isoformat(),
    }


NODES = [
    {
        "node_id": "node-alpha-001",
        "owner_id": "user-jake-001",
        "org_id": "default",
        "device_name": "Alpha Workstation",
        "platform": "linux",
        "version": "0.1.0",
        "status": "online",
        "public_key": "demo-public-key-alpha",
        "installed_adapters": ["generic_rest"],
        "capabilities": _caps_summary([
            _cap("browser_research", "browser_research", "Browser Research"),
            _cap("web_search", "web_search", "Web Search"),
            _cap("execute_code", "execute_code", "Execute Code"),
            _cap("shell_tooling", "shell_tooling", "Shell Tooling"),
        ]),
        "adapter_statuses": [
            {"adapter_type": "generic_rest", "last_status": "ok", "agent_count": 2}
        ],
        "last_heartbeat": ago(seconds=15),
        "created_at": ago(hours=72),
        "updated_at": ago(seconds=15),
    },
    {
        "node_id": "node-beta-001",
        "owner_id": "user-jake-001",
        "org_id": "default",
        "device_name": "Beta Server",
        "platform": "linux",
        "version": "0.1.0",
        "status": "online",
        "public_key": "demo-public-key-beta",
        "installed_adapters": ["generic_rest"],
        "capabilities": _caps_summary([
            _cap("sql_query", "sql_query", "SQL Query"),
            _cap("vector_search", "vector_search", "Vector Search"),
            _cap("file_artifact_processing", "file_artifact_processing", "File Artifact Processing"),
            _cap("execute_code", "execute_code", "Execute Code"),
        ]),
        "adapter_statuses": [
            {"adapter_type": "generic_rest", "last_status": "ok", "agent_count": 2}
        ],
        "last_heartbeat": ago(seconds=28),
        "created_at": ago(hours=48),
        "updated_at": ago(seconds=28),
    },
    {
        "node_id": "node-gamma-001",
        "owner_id": "user-jake-001",
        "org_id": "default",
        "device_name": "Gamma Device",
        "platform": "darwin",
        "version": "0.1.0",
        "status": "offline",
        "public_key": "demo-public-key-gamma",
        "installed_adapters": [],
        "capabilities": _caps_summary([
            _cap("execute_code", "execute_code", "Execute Code"),
        ]),
        "adapter_statuses": None,
        "last_heartbeat": ago(minutes=45),
        "created_at": ago(days=14),
        "updated_at": ago(minutes=45),
    },
]

AGENTS = [
    {
        "agent_id": "agent-researcher-001",
        "node_id": "node-alpha-001",
        "display_name": "Research Agent",
        "role": "research",
        "description": "Performs web research, summarises findings, and produces structured reports.",
        "runtime_type": "generic_rest",
        "capabilities": [_cap("browser_research", "browser_research", "Browser Research"), _cap("web_search", "web_search", "Web Search")],
        "input_modes": ["text"],
        "output_modes": ["text", "json"],
        "supported_task_categories": ["research", "summarisation"],
        "privacy_class": "internal",
        "requires_approval": False,
        "status": "available",
        "last_discovered_at": ago(minutes=2),
        "created_at": ago(hours=72),
        "updated_at": ago(minutes=2),
    },
    {
        "agent_id": "agent-coderunner-001",
        "node_id": "node-alpha-001",
        "display_name": "Code Runner",
        "role": "execution",
        "description": "Executes code in a sandboxed environment and returns structured results.",
        "runtime_type": "generic_rest",
        "capabilities": [_cap("execute_code", "execute_code", "Execute Code"), _cap("shell_tooling", "shell_tooling", "Shell Tooling")],
        "input_modes": ["text", "json"],
        "output_modes": ["text", "json"],
        "supported_task_categories": ["code_execution", "automation"],
        "privacy_class": "internal",
        "requires_approval": True,
        "status": "available",
        "last_discovered_at": ago(minutes=2),
        "created_at": ago(hours=72),
        "updated_at": ago(minutes=2),
    },
    {
        "agent_id": "agent-dataproc-001",
        "node_id": "node-beta-001",
        "display_name": "Data Processor",
        "role": "data",
        "description": "Queries structured data sources and returns results as artifacts.",
        "runtime_type": "generic_rest",
        "capabilities": [_cap("sql_query", "sql_query", "SQL Query"), _cap("vector_search", "vector_search", "Vector Search")],
        "input_modes": ["text", "json"],
        "output_modes": ["json"],
        "supported_task_categories": ["data_query", "retrieval"],
        "privacy_class": "internal",
        "requires_approval": False,
        "status": "available",
        "last_discovered_at": ago(minutes=3),
        "created_at": ago(hours=48),
        "updated_at": ago(minutes=3),
    },
    {
        "agent_id": "agent-fileproc-001",
        "node_id": "node-beta-001",
        "display_name": "File Processor",
        "role": "processing",
        "description": "Processes file-backed artifacts and produces transformed outputs.",
        "runtime_type": "generic_rest",
        "capabilities": [_cap("file_artifact_processing", "file_artifact_processing", "File Artifact Processing")],
        "input_modes": ["json"],
        "output_modes": ["json", "text"],
        "supported_task_categories": ["file_processing"],
        "privacy_class": "internal",
        "requires_approval": False,
        "status": "available",
        "last_discovered_at": ago(minutes=3),
        "created_at": ago(hours=48),
        "updated_at": ago(minutes=3),
    },
    {
        "agent_id": "agent-legacy-001",
        "node_id": "node-gamma-001",
        "display_name": "Legacy Agent",
        "role": "execution",
        "description": "General-purpose execution agent on legacy hardware.",
        "runtime_type": "generic_rest",
        "capabilities": [_cap("execute_code", "execute_code", "Execute Code")],
        "input_modes": ["text"],
        "output_modes": ["text"],
        "supported_task_categories": ["code_execution"],
        "privacy_class": "internal",
        "requires_approval": False,
        "status": "unavailable",
        "last_discovered_at": ago(minutes=45),
        "created_at": ago(days=14),
        "updated_at": ago(minutes=45),
    },
]

# ---------------------------------------------------------------------------
# Task definitions
# ---------------------------------------------------------------------------
# These are returned as a list of dicts with an extra "_artifacts" key that
# hold ArtifactRecord kwargs to insert after the task.

def _tasks() -> list[dict]:
    now = utcnow()
    return [
        # 1 — completed research task with text artifact
        {
            "task_id": "task-001",
            "task_type": "research",
            "requester_node_id": "node-alpha-001",
            "requester_user_id": "user-jake-001",
            "target_node_id": "node-alpha-001",
            "target_agent_id": "agent-researcher-001",
            "payload": {
                "instruction": "Summarise the current state of local-first agent networking standards."
            },
            "priority": 7,
            "status": "completed",
            "attempt_count": 1,
            "max_attempts": 3,
            "artifacts": [
                {
                    "artifact_id": "artifact-001",
                    "artifact_type": "text",
                    "label": "Research Report",
                    "mime_type": "text/plain",
                    "size_bytes": 312,
                    "storage_mode": "inline",
                }
            ],
            "created_at": ago(hours=6),
            "updated_at": ago(hours=5, minutes=45),
        },
        # 2 — completed code execution with JSON artifact
        {
            "task_id": "task-002",
            "task_type": "code_execution",
            "requester_node_id": "node-beta-001",
            "requester_user_id": "user-jake-001",
            "target_node_id": "node-alpha-001",
            "target_agent_id": "agent-coderunner-001",
            "payload": {
                "instruction": "Run the data validation pipeline and return a summary.",
                "context": {"language": "python"},
            },
            "priority": 6,
            "status": "completed",
            "attempt_count": 1,
            "max_attempts": 3,
            "artifacts": [
                {
                    "artifact_id": "artifact-002",
                    "artifact_type": "json",
                    "label": "Validation Results",
                    "mime_type": "application/json",
                    "size_bytes": 218,
                    "storage_mode": "inline",
                }
            ],
            "created_at": ago(hours=5),
            "updated_at": ago(hours=4, minutes=50),
        },
        # 3 — failed (terminal failure)
        {
            "task_id": "task-003",
            "task_type": "data_query",
            "requester_node_id": "node-alpha-001",
            "requester_user_id": "user-jake-001",
            "target_node_id": "node-beta-001",
            "target_agent_id": "agent-dataproc-001",
            "payload": {"instruction": "Query the events table for the last 7 days of activity."},
            "priority": 5,
            "status": "failed",
            "attempt_count": 3,
            "max_attempts": 3,
            "last_failure_class": "terminal",
            "error": {
                "code": "QUERY_TIMEOUT",
                "message": "Database query exceeded the 30s execution limit after 3 attempts.",
            },
            "artifacts": [],
            "created_at": ago(hours=4),
            "updated_at": ago(hours=3, minutes=20),
        },
        # 4 — currently executing
        {
            "task_id": "task-004",
            "task_type": "research",
            "requester_node_id": "node-beta-001",
            "requester_user_id": "user-jake-001",
            "target_node_id": "node-alpha-001",
            "target_agent_id": "agent-researcher-001",
            "payload": {
                "instruction": "Research recent developments in MCP tool protocol adoption."
            },
            "priority": 8,
            "status": "executing",
            "attempt_count": 1,
            "max_attempts": 3,
            "artifacts": [],
            "created_at": ago(minutes=12),
            "updated_at": ago(minutes=3),
        },
        # 5 — pending (waiting to be claimed)
        {
            "task_id": "task-005",
            "task_type": "code_execution",
            "requester_node_id": "node-alpha-001",
            "requester_user_id": "user-jake-001",
            "target_node_id": "node-alpha-001",
            "target_agent_id": "agent-coderunner-001",
            "payload": {
                "instruction": "Run the nightly metric aggregation script.",
                "context": {"language": "python"},
            },
            "priority": 4,
            "status": "pending",
            "attempt_count": 0,
            "max_attempts": 2,
            "artifacts": [],
            "created_at": ago(minutes=5),
            "updated_at": ago(minutes=5),
        },
        # 6 — awaiting operator approval (policy gate)
        {
            "task_id": "task-006",
            "task_type": "file_processing",
            "requester_node_id": "node-alpha-001",
            "requester_user_id": "user-jake-001",
            "target_node_id": "node-beta-001",
            "target_agent_id": "agent-fileproc-001",
            "payload": {
                "instruction": "Process and transform the uploaded dataset archive.",
                "context": {"file_ref": "upload-abc123"},
            },
            "priority": 6,
            "status": "pending_approval",
            "policy_decision": {
                "policy_id": "policy-approval-required",
                "effect": "require_approval",
                "reason": "File processing tasks require operator approval before execution.",
            },
            "attempt_count": 0,
            "max_attempts": 1,
            "artifacts": [],
            "created_at": ago(minutes=18),
            "updated_at": ago(minutes=18),
        },
        # 7 — denied by operator
        {
            "task_id": "task-007",
            "task_type": "shell_exec",
            "requester_node_id": "node-alpha-001",
            "requester_user_id": "user-jake-001",
            "target_node_id": "node-alpha-001",
            "target_agent_id": "agent-coderunner-001",
            "payload": {"instruction": "rm -rf /tmp/cache/*", "context": {"language": "bash"}},
            "priority": 3,
            "status": "denied",
            "policy_decision": {
                "policy_id": "policy-block-destructive",
                "effect": "deny",
                "reason": "Shell exec tasks with destructive flags are not permitted.",
            },
            "operator_note": "Denied — destructive shell commands require explicit approval with audit trail.",
            "attempt_count": 0,
            "max_attempts": 1,
            "artifacts": [],
            "created_at": ago(hours=2),
            "updated_at": ago(hours=1, minutes=50),
        },
        # 8 — cancelled
        {
            "task_id": "task-008",
            "task_type": "code_execution",
            "requester_node_id": "node-beta-001",
            "requester_user_id": "user-jake-001",
            "target_node_id": "node-alpha-001",
            "target_agent_id": "agent-coderunner-001",
            "payload": {"instruction": "Run the full regression suite.", "context": {"language": "python"}},
            "priority": 5,
            "status": "cancelled",
            "operator_note": "Cancelled — superseded by task-005.",
            "attempt_count": 0,
            "max_attempts": 2,
            "artifacts": [],
            "created_at": ago(hours=3),
            "updated_at": ago(hours=2, minutes=55),
        },
        # 9 — awaiting_retry (transient failure, scheduled backoff)
        {
            "task_id": "task-009",
            "task_type": "research",
            "requester_node_id": "node-alpha-001",
            "requester_user_id": "user-jake-001",
            "target_node_id": "node-alpha-001",
            "target_agent_id": "agent-researcher-001",
            "payload": {"instruction": "Fetch and summarise the latest arXiv abstracts for LLM routing."},
            "priority": 5,
            "status": "pending",
            "attempt_count": 1,
            "max_attempts": 3,
            "last_failure_class": "transient",
            "retry_after": now + timedelta(seconds=45),
            "retry_origin": "automatic",
            "error": {
                "code": "UPSTREAM_TIMEOUT",
                "message": "External research API returned 503. Scheduled retry in 45s.",
            },
            "artifacts": [],
            "created_at": ago(minutes=8),
            "updated_at": ago(minutes=1),
        },
        # 10 — pending with no live target (gamma is offline)
        {
            "task_id": "task-010",
            "task_type": "data_query",
            "requester_node_id": "node-alpha-001",
            "requester_user_id": "user-jake-001",
            "target_node_id": "node-gamma-001",
            "target_agent_id": "agent-legacy-001",
            "payload": {"instruction": "Run legacy inventory reconciliation script."},
            "priority": 2,
            "status": "pending",
            "attempt_count": 0,
            "max_attempts": 1,
            "artifacts": [],
            "created_at": ago(minutes=3),
            "updated_at": ago(minutes=3),
        },
    ]


ARTIFACTS = [
    {
        "artifact_id": "artifact-001",
        "task_id": "task-001",
        "produced_by_node_id": "node-alpha-001",
        "artifact_type": "text",
        "label": "Research Report",
        "mime_type": "text/plain",
        "size_bytes": 312,
        "privacy_class": "internal",
        "storage_mode": "inline",
        "inline_payload": (
            "# Local-First Agent Networking — State of Standards\n\n"
            "Several emerging protocols aim to standardise agent interoperability:\n\n"
            "- **MCP (Model Context Protocol)**: Tool access layer from Anthropic, gaining adoption.\n"
            "- **A2A (Agent-to-Agent)**: Google's draft peer messaging spec.\n"
            "- **AgentLink Protocol**: Local-first enrollment, policy, and task envelope.\n\n"
            "No dominant standard has emerged yet. Fragmentation remains high across runtimes."
        ),
        "created_at": ago(hours=5, minutes=50),
        "expires_at": ago(hours=5, minutes=50) + timedelta(days=30),
    },
    {
        "artifact_id": "artifact-002",
        "task_id": "task-002",
        "produced_by_node_id": "node-alpha-001",
        "artifact_type": "json",
        "label": "Validation Results",
        "mime_type": "application/json",
        "size_bytes": 218,
        "privacy_class": "internal",
        "storage_mode": "inline",
        "inline_payload": json.dumps({
            "status": "passed",
            "checks": 47,
            "passed": 47,
            "failed": 0,
            "warnings": 2,
            "duration_ms": 1843,
            "warnings_detail": ["deprecated field 'legacy_id'", "field 'org_id' is null for 3 records"],
        }),
        "created_at": ago(hours=4, minutes=52),
        "expires_at": ago(hours=4, minutes=52) + timedelta(days=30),
    },
]


def _audit_events() -> list[dict]:
    return [
        {
            "event_id": "audit-001",
            "action": "node_linked",
            "node_id": "node-alpha-001",
            "actor_id": "node-alpha-001",
            "actor_type": "node",
            "resource_id": "node-alpha-001",
            "resource_type": "node",
            "outcome": "success",
            "description": "Node 'Alpha Workstation' enrolled successfully.",
            "metadata_": {"platform": "linux", "version": "0.1.0"},
            "occurred_at": ago(hours=72),
        },
        {
            "event_id": "audit-002",
            "action": "node_linked",
            "node_id": "node-beta-001",
            "actor_id": "node-beta-001",
            "actor_type": "node",
            "resource_id": "node-beta-001",
            "resource_type": "node",
            "outcome": "success",
            "description": "Node 'Beta Server' enrolled successfully.",
            "metadata_": {"platform": "linux", "version": "0.1.0"},
            "occurred_at": ago(hours=48),
        },
        {
            "event_id": "audit-003",
            "action": "agent_exposed",
            "node_id": "node-alpha-001",
            "actor_id": "node-alpha-001",
            "actor_type": "node",
            "resource_id": "agent-researcher-001",
            "resource_type": "node",
            "outcome": "success",
            "description": "Agent 'Research Agent' discovered on Alpha Workstation.",
            "metadata_": {"runtime_type": "generic_rest"},
            "occurred_at": ago(hours=71),
        },
        {
            "event_id": "audit-004",
            "action": "task_created",
            "node_id": "control_plane",
            "actor_id": "user-jake-001",
            "actor_type": "user",
            "resource_id": "task-001",
            "resource_type": "task",
            "outcome": "success",
            "description": "Task 'research' created and routed to node-alpha-001.",
            "metadata_": {"task_type": "research", "target_node_id": "node-alpha-001"},
            "occurred_at": ago(hours=6),
        },
        {
            "event_id": "audit-005",
            "action": "task_completed",
            "node_id": "node-alpha-001",
            "actor_id": "node-alpha-001",
            "actor_type": "node",
            "resource_id": "task-001",
            "resource_type": "task",
            "outcome": "success",
            "description": "Task 'research' completed. 1 artifact produced.",
            "metadata_": {"artifact_count": 1, "attempt_count": 1},
            "occurred_at": ago(hours=5, minutes=45),
        },
        {
            "event_id": "audit-006",
            "action": "approval_denied",
            "node_id": "control_plane",
            "actor_id": "demo",
            "actor_type": "operator",
            "resource_id": "task-007",
            "resource_type": "task",
            "outcome": "success",
            "description": "Operator denied task-007 (shell_exec). Reason: destructive flags not permitted.",
            "metadata_": {"task_type": "shell_exec", "operator_id": "demo"},
            "occurred_at": ago(hours=1, minutes=50),
        },
        {
            "event_id": "audit-007",
            "action": "task_cancelled",
            "node_id": "control_plane",
            "actor_id": "demo",
            "actor_type": "operator",
            "resource_id": "task-008",
            "resource_type": "task",
            "outcome": "success",
            "description": "Operator cancelled task-008. Note: superseded by task-005.",
            "metadata_": {"task_type": "code_execution", "operator_id": "demo"},
            "occurred_at": ago(hours=2, minutes=55),
        },
        {
            "event_id": "audit-008",
            "action": "task_failed",
            "node_id": "node-beta-001",
            "actor_id": "node-beta-001",
            "actor_type": "node",
            "resource_id": "task-003",
            "resource_type": "task",
            "outcome": "error",
            "description": "Task 'data_query' failed after 3 attempts. Failure class: terminal.",
            "metadata_": {"failure_class": "terminal", "attempt_count": 3, "error_code": "QUERY_TIMEOUT"},
            "occurred_at": ago(hours=3, minutes=20),
        },
        {
            "event_id": "audit-009",
            "action": "artifact_transferred",
            "node_id": "node-alpha-001",
            "actor_id": "node-alpha-001",
            "actor_type": "node",
            "resource_id": "artifact-001",
            "resource_type": "task",
            "outcome": "success",
            "description": "Artifact 'Research Report' created for task-001. Storage: inline.",
            "metadata_": {"task_id": "task-001", "storage_mode": "inline", "size_bytes": 312},
            "occurred_at": ago(hours=5, minutes=50),
        },
        {
            "event_id": "audit-010",
            "action": "permission_granted",
            "node_id": "control_plane",
            "actor_id": "demo",
            "actor_type": "operator",
            "resource_id": None,
            "resource_type": None,
            "outcome": "success",
            "description": "Operator 'demo' authenticated successfully.",
            "metadata_": {"operator_id": "demo"},
            "occurred_at": ago(minutes=30),
        },
    ]


# ---------------------------------------------------------------------------
# Seed logic
# ---------------------------------------------------------------------------

async def reset_demo_data(session: AsyncSession) -> None:
    """Delete all existing demo data before re-seeding."""
    print("  Resetting existing demo data...")
    # Delete in FK-safe order
    await session.execute(text("DELETE FROM audit_events"))
    await session.execute(text("DELETE FROM artifacts"))
    await session.execute(text("DELETE FROM tasks"))
    await session.execute(text("DELETE FROM agents"))
    await session.execute(text("DELETE FROM nodes"))
    await session.execute(text("DELETE FROM org_invites"))
    await session.execute(text("DELETE FROM trust_links"))
    await session.execute(text("DELETE FROM org_memberships"))
    await session.execute(text("DELETE FROM organizations"))
    await session.commit()
    print("  Reset complete.")


async def seed(reset: bool = False) -> None:
    engine = create_async_engine(settings.database_url, echo=False)
    async_session = sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)

    async with async_session() as session:
        if reset:
            await reset_demo_data(session)

        print("Seeding default organization...")
        session.add(OrganizationRecord(
            org_id="default",
            name="Default Workspace",
            slug="default",
            description="Default organization for local development.",
            created_at=ago(days=30),
            updated_at=ago(days=30),
        ))
        await session.commit()

        print("Seeding org memberships...")
        session.add(OrgMembershipRecord(
            membership_id="membership-demo-001",
            org_id="default",
            operator_id="demo",
            role="owner",
            created_at=ago(days=30),
            updated_at=ago(days=30),
        ))
        session.add(OrgMembershipRecord(
            membership_id="membership-alice-001",
            org_id="default",
            operator_id="alice",
            role="admin",
            created_at=ago(days=15),
            updated_at=ago(days=15),
        ))
        session.add(OrgMembershipRecord(
            membership_id="membership-bob-001",
            org_id="default",
            operator_id="bob",
            role="operator",
            created_at=ago(days=7),
            updated_at=ago(days=7),
        ))
        await session.commit()
        print("  1 organization, 3 memberships seeded.")

        print("Seeding nodes...")
        for node_data in NODES:
            record = NodeRecord(**node_data)
            session.add(record)
        await session.commit()
        print(f"  {len(NODES)} nodes seeded.")

        print("Seeding agents...")
        for agent_data in AGENTS:
            record = AgentRecord(**agent_data)
            session.add(record)
        await session.commit()
        print(f"  {len(AGENTS)} agents seeded.")

        print("Seeding tasks...")
        tasks = _tasks()
        for task_data in tasks:
            task_data = {k: v for k, v in task_data.items()}
            record = TaskRecord(**task_data)
            session.add(record)
        await session.commit()
        print(f"  {len(tasks)} tasks seeded.")

        print("Seeding artifacts...")
        for artifact_data in ARTIFACTS:
            record = ArtifactRecord(**artifact_data)
            session.add(record)
        await session.commit()
        print(f"  {len(ARTIFACTS)} artifacts seeded.")

        print("Seeding audit events...")
        audit_events = _audit_events()
        for event_data in audit_events:
            record = AuditEventRecord(**event_data)
            session.add(record)
        await session.commit()
        print(f"  {len(audit_events)} audit events seeded.")

    await engine.dispose()

    print()
    print("Demo data seeded successfully.")
    print()
    print("Operator login credentials:")
    print("  operator_id : demo")
    print("  api_key     : dev-operator-key-change-in-production")
    print()
    print("Open the UI at: http://localhost:3000")


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    reset_flag = "--reset" in sys.argv
    if reset_flag:
        print("Running with --reset: all existing data will be cleared first.")
    asyncio.run(seed(reset=reset_flag))
