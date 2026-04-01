"""
AgentLink API — async database repository

Provides NodeRepository and AgentRepository — the only layer that
touches the database directly. Routers must not use SQLAlchemy sessions
directly; they must go through these repositories.

Design notes:
  - All methods are async and accept an AsyncSession injected by FastAPI.
  - Pydantic models are used at the boundary: repositories accept and
    return Pydantic models, never raw ORM records (except internally).
  - The method signatures deliberately mirror the old NodeStore interface
    from app/store.py to keep router diffs minimal.

TODO (Phase 4):
  - Add org-scoped queries to NodeRepository.list_all()
  - Add visibility-policy filtering to AgentRepository.list_all()
  - Add pagination (limit/offset) to all list methods
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any  # noqa: F401 — used in TaskRepository.submit_result signature

import base64
import json

from sqlalchemy import and_, case, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.enums import NodeStatus, AgentStatus, PrivacyClass, RuntimeType, ArtifactType, AuditAction, TaskStatus, InviteStatus
from app.models.node import AdapterStatusSummary, Capability, CapabilitySummary, Node, NodeActivityRecentTask
from app.models.agent import Agent, AgentCard
from app.models.audit import AuditEvent, AuditEventPage
from app.models.task import Artifact, ArtifactRef, PolicyDecision, Task, TaskError, TaskPage, TaskPayload
from app.models.org import Organization, OrgMembership, OrgInvite, TrustLink
from app.db.models import (
    AgentRecord, ArtifactRecord, AuditEventRecord, NodeRecord, TaskRecord,
    OrganizationRecord, OrgMembershipRecord, OrgInviteRecord, TrustLinkRecord,
)
from app.services.artifact_store import ArtifactStore, INLINE, FILE, EXPIRED
from app.settings import settings


# ── Conversion helpers ────────────────────────────────────────────────────────


def _record_to_node(r: NodeRecord) -> Node:
    """Convert an ORM NodeRecord into a Pydantic Node model."""
    caps_raw: dict[str, Any] = r.capabilities or {}
    capabilities = CapabilitySummary(
        capabilities=[
            Capability(**c) for c in caps_raw.get("capabilities", [])
        ],
        last_updated=datetime.fromisoformat(
            caps_raw.get("last_updated", datetime.now(timezone.utc).isoformat())
        ),
    )
    adapter_statuses = None
    if r.adapter_statuses:
        adapter_statuses = [AdapterStatusSummary(**s) for s in r.adapter_statuses]

    return Node(
        node_id=r.node_id,
        owner_id=r.owner_id,
        org_id=r.org_id,
        device_name=r.device_name,
        platform=r.platform,
        hardware_profile=r.hardware_profile,
        status=NodeStatus(r.status),
        privacy_mode=PrivacyClass(r.privacy_mode),
        installed_adapters=r.installed_adapters or [],
        capabilities=capabilities,
        last_heartbeat=r.last_heartbeat,
        version=r.version,
        created_at=r.created_at,
        updated_at=r.updated_at,
        adapter_statuses=adapter_statuses,
    )


def _record_to_agent(r: AgentRecord) -> Agent:
    """Convert an ORM AgentRecord into a Pydantic Agent model."""
    return Agent(
        agent_id=r.agent_id,
        node_id=r.node_id,
        display_name=r.display_name,
        role=r.role,
        description=r.description,
        runtime_type=RuntimeType(r.runtime_type),
        capabilities=[Capability(**c) for c in (r.capabilities or [])],
        input_modes=r.input_modes or [],
        output_modes=r.output_modes or [],
        supported_task_categories=r.supported_task_categories or [],
        privacy_class=PrivacyClass(r.privacy_class),
        requires_approval=r.requires_approval,
        status=AgentStatus(r.status),
        created_at=r.created_at,
        updated_at=r.updated_at,
    )


def _record_to_agent_card(r: AgentRecord) -> "AgentCard":
    """Convert an ORM AgentRecord into a public-facing AgentCard, including freshness. (M11)"""
    return AgentCard(
        agent_id=r.agent_id,
        node_id=r.node_id,
        display_name=r.display_name,
        role=r.role,
        description=r.description,
        runtime_type=RuntimeType(r.runtime_type),
        capabilities=[Capability(**c) for c in (r.capabilities or [])],
        input_modes=r.input_modes or [],
        output_modes=r.output_modes or [],
        supported_task_categories=r.supported_task_categories or [],
        requires_approval=r.requires_approval,
        status=AgentStatus(r.status),
        last_discovered_at=r.last_discovered_at,
    )


# ── NodeRepository ────────────────────────────────────────────────────────────


class NodeRepository:
    """
    Async repository for node registry operations.

    All writes commit immediately. Reads use the session's current
    transaction (no explicit flush needed for reads after writes in
    the same request).
    """

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def upsert(self, node: Node, public_key: str = "") -> None:
        """
        Insert or fully replace a node record.

        Preserves public_key if one is already stored and no new key is given.
        Used for enrollment (initial + re-enrollment).
        """
        existing = await self._session.get(NodeRecord, node.node_id)

        caps_dict = {
            "capabilities": [c.model_dump() for c in node.capabilities.capabilities],
            "last_updated": node.capabilities.last_updated.isoformat()
            if hasattr(node.capabilities.last_updated, "isoformat")
            else node.capabilities.last_updated,
        }

        if existing is not None:
            existing.owner_id = node.owner_id
            existing.device_name = node.device_name
            existing.platform = node.platform
            existing.hardware_profile = node.hardware_profile
            existing.status = node.status.value if hasattr(node.status, "value") else str(node.status)
            existing.privacy_mode = (
                node.privacy_mode.value
                if hasattr(node.privacy_mode, "value")
                else str(node.privacy_mode)
            )
            existing.installed_adapters = node.installed_adapters
            existing.capabilities = caps_dict
            existing.version = node.version
            if public_key:
                existing.public_key = public_key
            existing.updated_at = node.updated_at
        else:
            record = NodeRecord(
                node_id=node.node_id,
                owner_id=node.owner_id,
                org_id=node.org_id,
                device_name=node.device_name,
                platform=node.platform,
                hardware_profile=node.hardware_profile,
                status=node.status.value if hasattr(node.status, "value") else str(node.status),
                privacy_mode=(
                    node.privacy_mode.value
                    if hasattr(node.privacy_mode, "value")
                    else str(node.privacy_mode)
                ),
                installed_adapters=node.installed_adapters,
                capabilities=caps_dict,
                version=node.version,
                public_key=public_key,
                created_at=node.created_at,
                updated_at=node.updated_at,
            )
            self._session.add(record)

        await self._session.commit()

    async def update_heartbeat(
        self,
        node_id: str,
        timestamp: datetime,
        adapter_statuses: list[dict] | None = None,
    ) -> Node | None:
        """
        Record a heartbeat for a node: update last_heartbeat, set status=online.

        If adapter_statuses is provided, stores the per-adapter health context
        so it can be returned via GET /nodes/{id} (M17).

        Returns the updated Node, or None if not found.
        """
        record = await self._session.get(NodeRecord, node_id)
        if record is None:
            return None

        record.last_heartbeat = timestamp
        record.status = NodeStatus.online.value
        record.updated_at = datetime.now(timezone.utc)
        if adapter_statuses is not None:
            record.adapter_statuses = adapter_statuses
        await self._session.commit()
        await self._session.refresh(record)
        return _record_to_node(record)

    async def update_capabilities(
        self,
        node_id: str,
        capabilities: CapabilitySummary,
    ) -> Node | None:
        """
        Replace a node's capability summary.
        Called when the node publishes its discovered capabilities.
        Returns updated Node or None if not found.
        """
        record = await self._session.get(NodeRecord, node_id)
        if record is None:
            return None

        record.capabilities = {
            "capabilities": [c.model_dump() for c in capabilities.capabilities],
            "last_updated": capabilities.last_updated.isoformat()
            if hasattr(capabilities.last_updated, "isoformat")
            else capabilities.last_updated,
        }
        record.updated_at = datetime.now(timezone.utc)
        await self._session.commit()
        await self._session.refresh(record)
        return _record_to_node(record)

    async def get(self, node_id: str) -> Node | None:
        """Return a node by ID, or None if not found."""
        record = await self._session.get(NodeRecord, node_id)
        return _record_to_node(record) if record else None

    async def exists(self, node_id: str) -> bool:
        """Return True if a node with this ID is enrolled."""
        record = await self._session.get(NodeRecord, node_id)
        return record is not None

    async def list_all(self, org_id: str | None = None) -> list[Node]:
        """Return enrolled nodes ordered by creation time. Optionally filter by org."""
        stmt = select(NodeRecord).order_by(NodeRecord.created_at)
        if org_id is not None:
            stmt = stmt.where(
                or_(NodeRecord.org_id == org_id, NodeRecord.org_id.is_(None))
            )
        result = await self._session.execute(stmt)
        return [_record_to_node(r) for r in result.scalars().all()]

    async def mark_stale_offline(self, cutoff: datetime) -> int:
        """
        Mark as offline all nodes whose last_heartbeat is older than cutoff
        and whose current status is not already offline.

        Returns the number of records updated.
        """
        result = await self._session.execute(
            update(NodeRecord)
            .where(
                NodeRecord.last_heartbeat < cutoff,
                NodeRecord.status != NodeStatus.offline.value,
            )
            .values(
                status=NodeStatus.offline.value,
                updated_at=datetime.now(timezone.utc),
            )
        )
        await self._session.commit()
        return result.rowcount  # type: ignore[return-value]


# ── AgentRepository ───────────────────────────────────────────────────────────


class AgentRepository:
    """
    Async repository for agent registry operations.

    Agents are always scoped to a parent node. The node must exist
    before agents can be upserted.
    """

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def upsert(
        self,
        card: AgentCard,
        node_id: str,
        last_discovered_at: datetime | None = None,
    ) -> None:
        """
        Insert or update an agent record from a published AgentCard.

        node_id is passed explicitly because AgentCard.node_id may differ
        in future multi-hop scenarios — the receiving node's ID is authoritative.

        last_discovered_at (M11): ISO timestamp of when this agent was confirmed
        present during the most recent discovery cycle. Pass published_at from
        the CapabilityPublishRequest so freshness is tied to discovery time.
        """
        now = datetime.now(timezone.utc)
        discovered_at = last_discovered_at or now
        existing = await self._session.get(AgentRecord, card.agent_id)

        status_val = card.status.value if hasattr(card.status, "value") else str(card.status)
        rt_val = card.runtime_type.value if hasattr(card.runtime_type, "value") else str(card.runtime_type)
        caps = [c.model_dump() for c in card.capabilities]

        if existing is not None:
            existing.node_id = node_id
            existing.display_name = card.display_name
            existing.role = card.role
            existing.description = card.description
            existing.runtime_type = rt_val
            existing.capabilities = caps
            existing.input_modes = card.input_modes
            existing.output_modes = card.output_modes
            existing.supported_task_categories = card.supported_task_categories
            existing.requires_approval = card.requires_approval
            existing.status = status_val
            existing.last_discovered_at = discovered_at
            existing.updated_at = now
        else:
            record = AgentRecord(
                agent_id=card.agent_id,
                node_id=node_id,
                display_name=card.display_name,
                role=card.role,
                description=card.description,
                runtime_type=rt_val,
                capabilities=caps,
                input_modes=card.input_modes,
                output_modes=card.output_modes,
                supported_task_categories=card.supported_task_categories,
                privacy_class="internal",  # default; TODO (Phase 4): respect card.privacy_class
                requires_approval=card.requires_approval,
                status=status_val,
                last_discovered_at=discovered_at,
                created_at=now,
                updated_at=now,
            )
            self._session.add(record)

        await self._session.commit()

    async def list_for_node(self, node_id: str) -> list[AgentCard]:
        """Return all agents registered on a specific node as AgentCards (includes freshness)."""
        result = await self._session.execute(
            select(AgentRecord)
            .where(AgentRecord.node_id == node_id)
            .order_by(AgentRecord.created_at)
        )
        return [_record_to_agent_card(r) for r in result.scalars().all()]

    async def list_all(
        self,
        node_id: str | None = None,
        task_category: str | None = None,
    ) -> list[Agent]:
        """
        Return all agents with optional filtering.

        TODO (Phase 4): Add visibility policy filtering (privacy_class check
        against the requesting node's trust relationships).
        """
        stmt = select(AgentRecord).order_by(AgentRecord.created_at)
        if node_id:
            stmt = stmt.where(AgentRecord.node_id == node_id)
        if task_category:
            # JSON array contains check — works on Postgres and SQLite
            stmt = stmt.where(
                AgentRecord.supported_task_categories.contains([task_category])  # type: ignore[arg-type]
            )
        result = await self._session.execute(stmt)
        return [_record_to_agent(r) for r in result.scalars().all()]

    async def get(self, agent_id: str) -> Agent | None:
        """Return an agent by ID, or None if not found."""
        record = await self._session.get(AgentRecord, agent_id)
        return _record_to_agent(record) if record else None

    async def delete_for_node(self, node_id: str) -> int:
        """
        Remove all agent records for a given node.
        Used when a node re-publishes capabilities (full replacement).
        """
        result = await self._session.execute(
            select(AgentRecord).where(AgentRecord.node_id == node_id)
        )
        records = result.scalars().all()
        for r in records:
            await self._session.delete(r)
        await self._session.commit()
        return len(records)


# ── TaskRepository ─────────────────────────────────────────────────────────────


def _artifact_record_to_artifact(r: ArtifactRecord) -> Artifact:
    """
    Convert an ORM ArtifactRecord to a Pydantic Artifact model.

    For inline artifacts:    payload is populated from inline_payload.
    For file-backed artifacts: payload is null and uri points to the
                               payload retrieval endpoint.
    For expired artifacts (M22): both payload and uri are null; storage_mode
                                 signals that the payload has been cleaned up.
    """
    if r.storage_mode == FILE:
        payload = None
        uri = f"/artifacts/{r.artifact_id}/payload"
    elif r.storage_mode == EXPIRED:
        payload = None
        uri = None
    else:
        payload = r.inline_payload
        uri = None

    return Artifact(
        artifact_id=r.artifact_id,
        task_id=r.task_id,
        produced_by_node_id=r.produced_by_node_id,
        artifact_type=ArtifactType(r.artifact_type),
        label=r.label,
        payload=payload,
        uri=uri,
        mime_type=r.mime_type,
        size_bytes=r.size_bytes,
        privacy_class=PrivacyClass(r.privacy_class),
        checksum=r.checksum,
        created_at=r.created_at,
        expires_at=r.expires_at,
        storage_mode=r.storage_mode,
    )


def _record_to_task(r: TaskRecord) -> Task:
    """Convert an ORM TaskRecord into a Pydantic Task model."""
    artifact_refs: list[ArtifactRef] = []
    for a in (r.artifacts or []):
        payload_str: str | None = a.get("payload")
        size = a.get("size_bytes") or (len(payload_str.encode()) if payload_str else None)
        created_raw = a.get("created_at")
        if isinstance(created_raw, str):
            created_dt = datetime.fromisoformat(created_raw)
        elif isinstance(created_raw, datetime):
            created_dt = created_raw
        else:
            created_dt = datetime.now(timezone.utc)
        artifact_refs.append(ArtifactRef(
            artifact_id=a["artifact_id"],
            task_id=r.task_id,
            artifact_type=ArtifactType(a.get("artifact_type", "text")),
            label=a.get("label"),
            size_bytes=size,
            privacy_class=PrivacyClass(a.get("privacy_class", "internal")),
            created_at=created_dt,
        ))

    return Task(
        task_id=r.task_id,
        org_id=r.org_id,
        task_type=r.task_type,
        requester_node_id=r.requester_node_id,
        requester_user_id=r.requester_user_id,
        target_node_id=r.target_node_id,
        target_agent_id=r.target_agent_id,
        payload=TaskPayload(**r.payload),
        privacy_class=PrivacyClass(r.privacy_class),
        priority=r.priority,
        budget_hints=r.budget_hints,
        status=TaskStatus(r.status),
        policy_decision=PolicyDecision(**r.policy_decision) if r.policy_decision else None,
        artifacts=artifact_refs,
        error=TaskError(**r.error) if r.error else None,
        created_at=r.created_at,
        updated_at=r.updated_at,
        deadline=r.deadline,
        # M18 retry metadata — fall back to defaults for records created pre-M18
        attempt_count=r.attempt_count or 0,
        max_attempts=r.max_attempts or 1,
        last_failure_class=r.last_failure_class,
        # M19 — scheduled retry window
        retry_after=r.retry_after,
        # M24 — operator action note (most recent manual retry or cancel note)
        operator_note=getattr(r, "operator_note", None),
        # M25 — requeue provenance (safe fallback for pre-M25 records)
        retry_origin=getattr(r, "retry_origin", None),
    )


class TaskRepository:
    """
    Async repository for task lifecycle operations.

    All writes commit immediately.

    TODO (Phase 6):
      - Add pagination (limit/offset/cursor) to list_all
      - Add org-scoped access control
      - Add deadline-based cancellation sweep
    """

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def create(self, task: Task) -> None:
        """Persist a new task record."""
        record = TaskRecord(
            task_id=task.task_id,
            task_type=task.task_type,
            requester_node_id=task.requester_node_id,
            requester_user_id=task.requester_user_id,
            target_node_id=task.target_node_id,
            target_agent_id=task.target_agent_id,
            payload=task.payload.model_dump(),
            privacy_class=task.privacy_class.value if hasattr(task.privacy_class, "value") else str(task.privacy_class),
            priority=task.priority,
            budget_hints=task.budget_hints,
            status=task.status.value if hasattr(task.status, "value") else str(task.status),
            policy_decision=task.policy_decision.model_dump() if task.policy_decision else None,
            artifacts=[],
            error=None,
            deadline=task.deadline,
            created_at=task.created_at,
            updated_at=task.updated_at,
            # M18 — store caller-specified max_attempts; attempt_count starts at 0
            attempt_count=0,
            max_attempts=task.max_attempts,
        )
        self._session.add(record)
        await self._session.commit()

    async def get(self, task_id: str) -> Task | None:
        """Return a task by ID, or None if not found."""
        record = await self._session.get(TaskRecord, task_id)
        return _record_to_task(record) if record else None

    async def get_artifacts(self, task_id: str) -> list[Artifact]:
        """
        Return full Artifact objects for a task.

        M13: reads from the dedicated artifacts table. For inline artifacts the
        payload is returned directly; for file-backed artifacts the payload is
        null and the uri field points to GET /artifacts/{id}/payload.

        Legacy behavior (pre-M13 records stored in tasks.artifacts JSON) is
        preserved as a fallback: if no rows exist in the artifacts table for
        this task, the old JSON column is read instead.
        """
        result = await self._session.execute(
            select(ArtifactRecord)
            .where(ArtifactRecord.task_id == task_id)
            .order_by(ArtifactRecord.created_at)
        )
        records = result.scalars().all()

        if records:
            return [_artifact_record_to_artifact(r) for r in records]

        # ── Legacy fallback: pre-M13 artifacts stored in tasks.artifacts JSON ──
        task_record = await self._session.get(TaskRecord, task_id)
        if task_record is None:
            return []
        artifacts: list[Artifact] = []
        for a in (task_record.artifacts or []):
            created_raw = a.get("created_at")
            if isinstance(created_raw, str):
                created_dt = datetime.fromisoformat(created_raw)
            else:
                created_dt = created_raw or datetime.now(timezone.utc)
            artifacts.append(Artifact(
                artifact_id=a["artifact_id"],
                task_id=task_record.task_id,
                produced_by_node_id=a.get("produced_by_node_id", "unknown"),
                artifact_type=ArtifactType(a.get("artifact_type", "text")),
                label=a.get("label"),
                payload=a.get("payload"),
                uri=a.get("uri"),
                mime_type=a.get("mime_type"),
                size_bytes=a.get("size_bytes"),
                privacy_class=PrivacyClass(a.get("privacy_class", "internal")),
                checksum=a.get("checksum"),
                created_at=created_dt,
                expires_at=datetime.fromisoformat(a["expires_at"]) if a.get("expires_at") else None,
            ))
        return artifacts

    async def list_all(
        self,
        node_id: str | None = None,
        status: TaskStatus | None = None,
        limit: int = 50,
    ) -> list[Task]:
        """Return tasks with optional filters, newest first."""
        stmt = select(TaskRecord).order_by(TaskRecord.created_at.desc()).limit(limit)
        if node_id:
            stmt = stmt.where(TaskRecord.target_node_id == node_id)
        if status:
            stmt = stmt.where(TaskRecord.status == status.value)
        result = await self._session.execute(stmt)
        return [_record_to_task(r) for r in result.scalars().all()]

    def _apply_task_filters(
        self,
        stmt,
        node_id: str | None,
        status: TaskStatus | None,
        task_type: str | None,
        retry_origin: str | None,
        failure_class: str | None,
        requester_user_id: str | None,
        requester_node_id: str | None = None,
        org_id: str | None = None,
    ):
        """
        Apply shared WHERE predicates to a task SELECT or COUNT statement (M31/M44).

        All active filters are exact-match equality conditions AND-composed.
        None-valued parameters are skipped — omitting a filter returns all rows
        for that dimension without changing the meaning of the other filters.

        Phase 4: org_id filter scopes tasks to the authenticated operator's org.
        Tasks with null org_id are included for backward compatibility.
        """
        if org_id:
            stmt = stmt.where(
                or_(TaskRecord.org_id == org_id, TaskRecord.org_id.is_(None))
            )
        if node_id:
            stmt = stmt.where(TaskRecord.target_node_id == node_id)
        if status:
            stmt = stmt.where(TaskRecord.status == status.value)
        if task_type:
            stmt = stmt.where(TaskRecord.task_type == task_type)
        if retry_origin:
            stmt = stmt.where(TaskRecord.retry_origin == retry_origin)
        if failure_class:
            stmt = stmt.where(TaskRecord.last_failure_class == failure_class)
        if requester_user_id:
            stmt = stmt.where(TaskRecord.requester_user_id == requester_user_id)
        if requester_node_id:
            stmt = stmt.where(TaskRecord.requester_node_id == requester_node_id)
        return stmt

    async def count_tasks(
        self,
        node_id: str | None = None,
        status: TaskStatus | None = None,
        task_type: str | None = None,
        retry_origin: str | None = None,
        failure_class: str | None = None,
        requester_user_id: str | None = None,
        requester_node_id: str | None = None,
        org_id: str | None = None,
    ) -> int:
        """
        Return the total number of tasks matching the given filters (M31/M44).
        Phase 4: org_id scopes to the operator's organization.
        """
        stmt = select(func.count()).select_from(TaskRecord)
        stmt = self._apply_task_filters(
            stmt, node_id, status, task_type, retry_origin, failure_class,
            requester_user_id, requester_node_id, org_id=org_id,
        )
        result = await self._session.execute(stmt)
        return result.scalar() or 0

    async def list_tasks_page(
        self,
        node_id: str | None = None,
        status: TaskStatus | None = None,
        task_type: str | None = None,
        retry_origin: str | None = None,
        failure_class: str | None = None,
        requester_user_id: str | None = None,
        requester_node_id: str | None = None,
        limit: int = 50,
        offset: int = 0,
        org_id: str | None = None,
    ) -> TaskPage:
        """
        Return a TaskPage: one page of tasks plus the total filtered count (M31/M44).

        Runs two queries in the same session with identical filter predicates:
          1. COUNT(*)  — cheap scalar; populates TaskPage.total for pagination
          2. SELECT *  — ORDER BY created_at DESC, LIMIT/OFFSET; populates TaskPage.tasks

        Ordering: newest-first (created_at DESC).  There is no secondary sort
        key here because the task list is paginated — offset is stable when the
        caller uses consistent filter + ordering across page requests.

        Full TaskRecord rows are returned (no column projection) because the
        /tasks page needs all task fields for the detail drawer and row display.

        TaskPage envelope fields:
          tasks   — the current page of full Task objects
          total   — filtered row count (before limit/offset); drives page nav
          limit   — the requested page size (after router cap at 200)
          offset  — the starting row index for this page

        See docs/api/data-access.md for recommended supporting indexes.
        """
        total = await self.count_tasks(
            node_id=node_id,
            status=status,
            task_type=task_type,
            retry_origin=retry_origin,
            failure_class=failure_class,
            requester_user_id=requester_user_id,
            requester_node_id=requester_node_id,
            org_id=org_id,
        )
        stmt = (
            select(TaskRecord)
            .order_by(TaskRecord.created_at.desc())
            .limit(limit)
            .offset(offset)
        )
        stmt = self._apply_task_filters(
            stmt, node_id, status, task_type, retry_origin, failure_class,
            requester_user_id, requester_node_id, org_id=org_id,
        )
        result = await self._session.execute(stmt)
        tasks = [_record_to_task(r) for r in result.scalars().all()]
        return TaskPage(tasks=tasks, total=total, limit=limit, offset=offset)

    # ── Node queue-health aggregation (M48) ───────────────────────────────────

    async def _raw_bucket_counts(
        self,
        target_node_id: str | None = None,
        requester_node_id: str | None = None,
    ) -> "NodeQueueBuckets":
        """
        Compute queue-health bucket counts in a single SQL pass (M48).

        Uses CASE expressions to count each bucket component without separate
        per-status scalar subqueries.  The active bucket is derived by
        subtraction: active = total − awaiting_retry − (failed+denied) −
        completed − cancelled.
        """
        from app.models.node import NodeQueueBuckets

        def cond_count(cond):
            """COUNT(CASE WHEN <cond> THEN 1 END) — counts non-null (True) rows."""
            return func.count(case((cond, 1), else_=None))

        stmt = select(
            func.count().label("total"),
            cond_count(
                (TaskRecord.status == "pending") & (TaskRecord.retry_origin == "automatic")
            ).label("ar_auto"),
            cond_count(
                (TaskRecord.status == "pending") & (TaskRecord.retry_origin == "manual")
            ).label("ar_manual"),
            cond_count(TaskRecord.status == "failed").label("failed"),
            cond_count(TaskRecord.status == "denied").label("denied"),
            cond_count(TaskRecord.status == "completed").label("completed"),
            cond_count(TaskRecord.status == "cancelled").label("cancelled"),
        ).select_from(TaskRecord)

        if target_node_id:
            stmt = stmt.where(TaskRecord.target_node_id == target_node_id)
        if requester_node_id:
            stmt = stmt.where(TaskRecord.requester_node_id == requester_node_id)

        row = (await self._session.execute(stmt)).one()
        awaiting_retry = row.ar_auto + row.ar_manual
        failed_total   = row.failed + row.denied
        active = max(0, row.total - awaiting_retry - failed_total - row.completed - row.cancelled)

        return NodeQueueBuckets(
            total=row.total,
            active=active,
            awaiting_retry=awaiting_retry,
            failed=failed_total,
            completed=row.completed,
            cancelled=row.cancelled,
        )

    async def get_node_queue_health(self, node_id: str) -> "NodeQueueHealth":
        """
        Return aggregated queue-health bucket counts for a node (M48).

        Runs two single-pass SQL queries (targeted and requested perspectives)
        instead of the M47 12-call HTTP fan-out from the browser.
        """
        from app.models.node import NodeQueueHealth

        targeted  = await self._raw_bucket_counts(target_node_id=node_id)
        requested = await self._raw_bucket_counts(requester_node_id=node_id)
        return NodeQueueHealth(node_id=node_id, targeted=targeted, requested=requested)

    # ── Node activity aggregation (M49) ───────────────────────────────────────

    async def _recent_tasks(
        self,
        target_node_id: str | None = None,
        requester_node_id: str | None = None,
        limit: int = 5,
    ) -> list[NodeActivityRecentTask]:
        """
        Return the most recent tasks for a node direction as compact snapshot items.

        Called twice per GET /nodes/{id}/activity request — once for the targeted
        direction (tasks where target_node_id == node_id) and once for the
        requested direction (tasks where requester_node_id == node_id).

        ── Column projection (M69/M70) ───────────────────────────────────────────
        Selects only the 6 columns needed by NodeActivityRecentTask instead of
        loading the full TaskRecord row.  Avoided columns include payload,
        artifacts, error, policy_decision, and budget_hints — all JSON blobs
        that can be several KB per task row.

        Projected columns:
            task_id, task_type, status, requester_user_id, target_node_id,
            created_at

        ── Ordering semantics (M68) — load-bearing for client diff ──────────────
        ORDER BY created_at DESC, task_id DESC

          Primary (created_at DESC): newest tasks first, matching display order
          on /nodes/[id] and the order expected by the snapshot diff layer.

          Secondary (task_id DESC): deterministic tie-break for tasks that share
          the same created_at timestamp.  Without this tie-break the DB may
          return a different LIMIT-bounded subset on repeated queries, causing
          areSnapshotRowsEquivalent() (nodeActivityDiff.ts) to return false on
          unchanged data and triggering spurious diff highlights on the client.

        ⚠️  Changing or removing either sort key will break client diff stability
        (M59–M67).  The tie-break is not cosmetic — it is required for the
        equality guards to correctly suppress no-change refresh cycles.

        ── Recommended indexes (deployment concern) ──────────────────────────────
        At moderate task volume these queries benefit from composite indexes
        that cover filter + sort columns and include the projected data:

            CREATE INDEX ix_tasks_target_activity
                ON tasks (target_node_id, created_at DESC, task_id DESC)
                INCLUDE (task_type, status, requester_user_id);

            CREATE INDEX ix_tasks_requester_activity
                ON tasks (requester_node_id, created_at DESC, task_id DESC)
                INCLUDE (task_type, status, target_node_id);

        See docs/api/data-access.md for full indexing rationale.
        """
        stmt = (
            select(
                TaskRecord.task_id,
                TaskRecord.task_type,
                TaskRecord.status,
                TaskRecord.requester_user_id,
                TaskRecord.target_node_id,
                TaskRecord.created_at,
            )
            .order_by(TaskRecord.created_at.desc(), TaskRecord.task_id.desc())
            .limit(limit)
        )
        if target_node_id:
            stmt = stmt.where(TaskRecord.target_node_id == target_node_id)
        if requester_node_id:
            stmt = stmt.where(TaskRecord.requester_node_id == requester_node_id)
        result = await self._session.execute(stmt)
        return [
            NodeActivityRecentTask(
                task_id=row.task_id,
                task_type=row.task_type,
                status=row.status,
                requester_user_id=row.requester_user_id,
                target_node_id=row.target_node_id,
                created_at=row.created_at,
            )
            for row in result.all()
        ]

    async def get_node_activity(
        self, node_id: str, snapshot_limit: int = 5
    ) -> "NodeActivity":
        """
        Return combined queue-health + recent-task snapshot for a node (M49).

        Runs four sequential queries in the same session:
          1. _raw_bucket_counts(target_node_id=node_id)    — targeted health
          2. _raw_bucket_counts(requester_node_id=node_id) — requested health
          3. _recent_tasks(target_node_id=node_id)         — targeted snapshot
          4. _recent_tasks(requester_node_id=node_id)      — requested snapshot

        Replaces the M48 health fetch + two separate snapshot fetchTasks calls
        from the browser — all four queries now run server-side per request.
        """
        from app.models.node import NodeActivity, NodeActivityHealth, NodeActivityRecent

        targeted_health  = await self._raw_bucket_counts(target_node_id=node_id)
        requested_health = await self._raw_bucket_counts(requester_node_id=node_id)
        recent_targeted  = await self._recent_tasks(target_node_id=node_id,    limit=snapshot_limit)
        recent_requested = await self._recent_tasks(requester_node_id=node_id, limit=snapshot_limit)

        return NodeActivity(
            node_id=node_id,
            health=NodeActivityHealth(targeted=targeted_health, requested=requested_health),
            recent=NodeActivityRecent(targeted=recent_targeted, requested=recent_requested),
        )

    async def list_pending_for_node(self, node_id: str) -> list[Task]:
        """
        Return pending tasks assigned to this node that are eligible for execution.

        M19: tasks with retry_after > now are excluded — they are pending but
        not yet due for retry. They will appear in subsequent polls once
        their backoff window has elapsed.
        """
        now = datetime.now(timezone.utc).replace(tzinfo=None)
        result = await self._session.execute(
            select(TaskRecord)
            .where(
                TaskRecord.target_node_id == node_id,
                TaskRecord.status == TaskStatus.pending.value,
                # Include tasks with no retry_after (first attempt or non-retried)
                # and tasks whose retry window has elapsed.
                (TaskRecord.retry_after.is_(None)) | (TaskRecord.retry_after <= now),
            )
            .order_by(TaskRecord.priority.desc(), TaskRecord.created_at)
        )
        return [_record_to_task(r) for r in result.scalars().all()]

    async def claim(self, task_id: str, node_id: str) -> Task | None:
        """
        Atomically claim a pending task for a node.

        Only succeeds if the task is in `pending` status and belongs to node_id.
        Returns the updated task, or None if the claim was rejected (already
        claimed, wrong node, or task not found).
        """
        record = await self._session.get(TaskRecord, task_id)
        if record is None:
            return None
        if record.status != TaskStatus.pending.value:
            return None
        if record.target_node_id != node_id:
            return None
        # M19 — enforce retry backoff window: reject early claims
        if record.retry_after is not None:
            now = datetime.now(timezone.utc).replace(tzinfo=None)
            if record.retry_after > now:
                return None
        record.status = TaskStatus.executing.value
        record.attempt_count = (record.attempt_count or 0) + 1  # M18 — track attempt number
        record.retry_after = None  # clear window once claimed
        record.updated_at = datetime.now(timezone.utc)
        await self._session.commit()
        await self._session.refresh(record)
        return _record_to_task(record)

    async def list_pending_approval(self, org_id: str | None = None) -> list[Task]:
        """
        Return all tasks in pending_approval status, ordered by priority then age.
        Phase 4: optionally scoped by org_id.
        """
        stmt = (
            select(TaskRecord)
            .where(TaskRecord.status == TaskStatus.pending_approval.value)
            .order_by(TaskRecord.priority.desc(), TaskRecord.created_at)
        )
        if org_id:
            stmt = stmt.where(
                or_(TaskRecord.org_id == org_id, TaskRecord.org_id.is_(None))
            )
        result = await self._session.execute(stmt)
        return [_record_to_task(r) for r in result.scalars().all()]

    async def approve(self, task_id: str) -> Task | None:
        """
        Approve a pending_approval task → transitions it to pending.

        Returns the updated task, or None if the task was not found or
        was not in pending_approval status (caller should 409 on None).
        """
        record = await self._session.get(TaskRecord, task_id)
        if record is None:
            return None
        if record.status != TaskStatus.pending_approval.value:
            return None
        record.status = TaskStatus.pending.value
        record.updated_at = datetime.now(timezone.utc)
        await self._session.commit()
        await self._session.refresh(record)
        return _record_to_task(record)

    async def reject(self, task_id: str, reason: str) -> Task | None:
        """
        Reject a pending_approval task → transitions it to failed.

        Returns the updated task, or None if the task was not found or
        was not in pending_approval status (caller should 409 on None).
        """
        record = await self._session.get(TaskRecord, task_id)
        if record is None:
            return None
        if record.status != TaskStatus.pending_approval.value:
            return None
        record.status = TaskStatus.failed.value
        record.error = {"code": "APPROVAL_REJECTED", "message": reason}
        record.updated_at = datetime.now(timezone.utc)
        await self._session.commit()
        await self._session.refresh(record)
        return _record_to_task(record)

    async def cancel(self, task_id: str, reason: str, note: str | None = None) -> Task | None:
        """
        Cancel a pending or pending_approval task → transitions it to cancelled.

        Only valid for queued tasks (pending / pending_approval).
        For executing tasks, use request_cancel() instead.

        M24: note is stored in operator_note for display on the task detail page.

        Returns the updated task, or None if not found or not in a cancellable
        status (caller should 409 on None for transition failures vs 404 for
        not-found — callers must check task existence first).
        """
        record = await self._session.get(TaskRecord, task_id)
        if record is None:
            return None
        if record.status not in (
            TaskStatus.pending.value,
            TaskStatus.pending_approval.value,
        ):
            return None
        record.status = TaskStatus.cancelled.value
        record.error = {"code": "CANCELLED", "message": reason}
        record.operator_note = note  # M24 — store operator note
        record.retry_origin = None  # M25 — clear provenance on cancellation
        record.updated_at = datetime.now(timezone.utc)
        await self._session.commit()
        await self._session.refresh(record)
        return _record_to_task(record)

    async def manual_retry(self, task_id: str, note: str | None = None) -> Task | None:
        """
        Operator-driven manual requeue of a failed task (M23/M24).

        Transitions failed → pending, incrementing max_attempts by 1 to
        authorise the extra attempt. attempt_count and last_failure_class
        are preserved so the audit trail shows the complete failure history.

        Only valid when status == "failed" (terminal state).  Cancelled and
        denied tasks are deliberately excluded: cancelled represents operator
        intent; denied requires policy changes, not a retry.

        M24: note is stored in operator_note for display on the task detail page.

        Returns the updated task, or None if the task was not found or was
        not in failed status (caller should 409 on None after a 404 check).
        """
        record = await self._session.get(TaskRecord, task_id)
        if record is None:
            return None
        if record.status != TaskStatus.failed.value:
            return None
        record.status = TaskStatus.pending.value
        record.max_attempts = (record.max_attempts or 1) + 1
        record.retry_after = None  # immediately eligible
        record.operator_note = note  # M24 — store operator note
        record.retry_origin = "manual"  # M25 — mark provenance as operator-initiated
        record.updated_at = datetime.now(timezone.utc)
        await self._session.commit()
        await self._session.refresh(record)
        return _record_to_task(record)

    async def request_cancel(self, task_id: str, reason: str, note: str | None = None) -> Task | None:
        """
        Signal cancellation of an executing task → transitions it to cancel_requested.

        The node will observe this status change on its next poll or via WS
        notification and submit a final result with status=cancelled.
        Completed/failed results are still accepted as valid race-condition outcomes.

        M24: note is stored in operator_note for display on the task detail page.

        Returns the updated task, or None if not found or not in executing status.
        """
        record = await self._session.get(TaskRecord, task_id)
        if record is None:
            return None
        if record.status != TaskStatus.executing.value:
            return None
        record.status = TaskStatus.cancel_requested.value
        record.error = {"code": "CANCEL_REQUESTED", "message": reason}
        record.operator_note = note  # M24 — store operator note
        record.retry_origin = None  # M25 — clear provenance when cancellation is requested
        record.updated_at = datetime.now(timezone.utc)
        await self._session.commit()
        await self._session.refresh(record)
        return _record_to_task(record)

    async def submit_result(
        self,
        task_id: str,
        node_id: str,
        status: TaskStatus,
        artifacts: list[dict[str, Any]],
        error: dict[str, Any] | None,
        failure_class: str | None = None,
    ) -> Task | None:
        """
        Store the result submitted by the executing node.

        Accepts results from executing OR cancel_requested tasks (the latter
        allows race-condition completions and cancellation acknowledgements).
        Returns the updated task, or None on rejection.

        M18 — retry requeue logic:
          When status=failed AND failure_class="transient" AND
          attempt_count < max_attempts, the task is transitioned back to
          pending (requeue) rather than to failed. The caller (router) must
          inspect updated.status to determine whether to emit task_retried
          or task_retry_exhausted audit events.

          When attempt_count has reached max_attempts, or failure_class is
          "terminal" (or omitted), the task transitions to failed as normal.
        """
        record = await self._session.get(TaskRecord, task_id)
        if record is None:
            return None
        if record.target_node_id != node_id:
            return None
        if record.status not in (
            TaskStatus.executing.value,
            TaskStatus.cancel_requested.value,
        ):
            return None

        # ── M18 retry decision ────────────────────────────────────────────────
        attempt_count = record.attempt_count or 0
        max_attempts = record.max_attempts or 1
        should_retry = (
            status == TaskStatus.failed
            and failure_class == "transient"
            and attempt_count < max_attempts
        )

        if should_retry:
            # Requeue: reset to pending so the node can claim again.
            # Preserve the error for observability but do not finalize.
            record.status = TaskStatus.pending.value
            record.last_failure_class = "transient"
            record.error = error
            # M25 — mark provenance as automatic (system-initiated requeue)
            record.retry_origin = "automatic"
            # Do NOT write artifacts — a retried attempt may produce different output.
            # M19 — schedule retry with exponential backoff.
            # Delay = min(base * 2^(attempt_count - 1), max)
            # attempt_count was already incremented in claim(), so it reflects the
            # attempt that just failed (1-based).
            base = settings.retry_base_delay_seconds
            cap = settings.retry_max_delay_seconds
            delay_s = min(base * (2 ** (attempt_count - 1)), cap)
            record.retry_after = datetime.now(timezone.utc).replace(tzinfo=None) + timedelta(seconds=delay_s)
        else:
            record.status = status.value
            record.artifacts = artifacts
            record.error = error
            record.retry_after = None  # clear any residual retry window on terminal outcome
            record.retry_origin = None  # M25 — clear provenance on terminal outcome
            if status == TaskStatus.failed:
                # Record the final failure class for dashboard visibility.
                # If failure_class is transient but we're exhausted, keep "transient"
                # so the dashboard can distinguish "exhausted transient" from "terminal".
                record.last_failure_class = failure_class or "terminal"
            else:
                record.last_failure_class = None

        record.updated_at = datetime.now(timezone.utc)
        await self._session.commit()
        await self._session.refresh(record)
        return _record_to_task(record)


# ── AuditRepository ────────────────────────────────────────────────────────────


def _encode_audit_cursor(occurred_at: datetime, event_id: str) -> str:
    """
    Encode the sort position of an audit event into an opaque URL-safe cursor string.

    The cursor encodes (occurred_at, event_id) as base64-JSON so that a caller
    can resume reading from exactly this position in the (occurred_at DESC,
    event_id DESC) ordering without drifting on new inserts.
    """
    payload = {"occurred_at": occurred_at.isoformat(), "event_id": event_id}
    return base64.urlsafe_b64encode(
        json.dumps(payload, separators=(",", ":")).encode()
    ).decode()


def _decode_audit_cursor(cursor: str) -> tuple[datetime, str]:
    """
    Decode an opaque audit cursor back into (occurred_at, event_id).

    Raises ValueError if the cursor is malformed, missing required fields, or
    contains an unparseable timestamp — allowing the router to return HTTP 400.
    """
    try:
        # Repair missing base64 padding (URL transmission may strip trailing `=`).
        padded = cursor + "=" * ((-len(cursor)) % 4)
        raw = base64.urlsafe_b64decode(padded.encode())
        payload = json.loads(raw)
        occurred_at = datetime.fromisoformat(payload["occurred_at"])
        event_id = str(payload["event_id"])
        return occurred_at, event_id
    except Exception as exc:
        raise ValueError(f"Invalid audit cursor: cannot be decoded ({exc})") from exc


def _record_to_audit_event(r: AuditEventRecord) -> AuditEvent:
    """Convert an ORM AuditEventRecord into a Pydantic AuditEvent model."""
    return AuditEvent(
        event_id=r.event_id,
        action=AuditAction(r.action),
        node_id=r.node_id,
        actor_id=r.actor_id,
        actor_type=r.actor_type,
        resource_id=r.resource_id,
        resource_type=r.resource_type,
        outcome=r.outcome,
        description=r.description,
        metadata=r.metadata_,
        occurred_at=r.occurred_at,
        correlation_id=r.correlation_id,
    )


class AuditRepository:
    """
    Async repository for audit event persistence and querying.

    Audit events are write-once: create() is the only mutation method.
    All rows must be treated as immutable after insertion.
    """

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def create(self, event: AuditEvent) -> None:
        """Persist a new audit event. Commits immediately."""
        record = AuditEventRecord(
            event_id=event.event_id,
            action=event.action.value,
            node_id=event.node_id,
            actor_id=event.actor_id,
            actor_type=event.actor_type,
            resource_id=event.resource_id,
            resource_type=event.resource_type,
            outcome=event.outcome,
            description=event.description,
            metadata_=event.metadata,
            occurred_at=event.occurred_at,
            correlation_id=event.correlation_id,
        )
        self._session.add(record)
        await self._session.commit()

    async def list_events(
        self,
        resource_id: str | None = None,
        actor_id: str | None = None,
        action: AuditAction | None = None,
        actor_type: str | None = None,
        resource_type: str | None = None,
        from_dt: datetime | None = None,
        to_dt: datetime | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> list[AuditEvent]:
        """
        Return audit events newest-first with optional filtering.

        Filters:
          resource_id   — e.g. a task_id, node_id, agent_id
          actor_id      — the actor who triggered the event
          action        — specific AuditAction enum value
          actor_type    — "node" | "operator" | "user" | "system"
          resource_type — "task" | "node" | "agent"
          from_dt       — inclusive lower bound on occurred_at (UTC)
          to_dt         — inclusive upper bound on occurred_at (UTC)

        Pagination:
          limit   — max rows to return (caller must enforce a sensible cap)
          offset  — number of rows to skip (for page-based navigation)
        """
        stmt = (
            select(AuditEventRecord)
            # Primary: newest-first.  Secondary: event_id DESC — deterministic
            # tie-break when multiple events share the same occurred_at timestamp.
            # The tie-break is load-bearing for stable pagination under equal
            # timestamps (M73): without it the DB may return different row orderings
            # on repeated reads at a page boundary, causing events to be skipped
            # or duplicated across pages.
            .order_by(AuditEventRecord.occurred_at.desc(), AuditEventRecord.event_id.desc())
            .limit(limit)
            .offset(offset)
        )
        if resource_id:
            stmt = stmt.where(AuditEventRecord.resource_id == resource_id)
        if actor_id:
            stmt = stmt.where(AuditEventRecord.actor_id == actor_id)
        if action:
            stmt = stmt.where(AuditEventRecord.action == action.value)
        if actor_type:
            stmt = stmt.where(AuditEventRecord.actor_type == actor_type)
        if resource_type:
            stmt = stmt.where(AuditEventRecord.resource_type == resource_type)
        if from_dt:
            stmt = stmt.where(AuditEventRecord.occurred_at >= from_dt)
        if to_dt:
            stmt = stmt.where(AuditEventRecord.occurred_at <= to_dt)
        result = await self._session.execute(stmt)
        return [_record_to_audit_event(r) for r in result.scalars().all()]

    # ── M30 helpers ───────────────────────────────────────────────────────────

    def _apply_audit_filters(
        self,
        stmt,
        resource_id: str | None,
        actor_id: str | None,
        action: AuditAction | None,
        actor_type: str | None,
        resource_type: str | None,
        from_dt: datetime | None,
        to_dt: datetime | None,
        org_id: str | None = None,
    ):
        """
        Apply shared WHERE predicates to an audit SELECT or COUNT statement (M30).
        Phase 4: org_id scopes events to the operator's org (null org_id included for compat).
        """
        if org_id:
            stmt = stmt.where(
                or_(AuditEventRecord.org_id == org_id, AuditEventRecord.org_id.is_(None))
            )
        if resource_id:
            stmt = stmt.where(AuditEventRecord.resource_id == resource_id)
        if actor_id:
            stmt = stmt.where(AuditEventRecord.actor_id == actor_id)
        if action:
            stmt = stmt.where(AuditEventRecord.action == action.value)
        if actor_type:
            stmt = stmt.where(AuditEventRecord.actor_type == actor_type)
        if resource_type:
            stmt = stmt.where(AuditEventRecord.resource_type == resource_type)
        if from_dt:
            stmt = stmt.where(AuditEventRecord.occurred_at >= from_dt)
        if to_dt:
            stmt = stmt.where(AuditEventRecord.occurred_at <= to_dt)
        return stmt

    async def count_events(
        self,
        resource_id: str | None = None,
        actor_id: str | None = None,
        action: AuditAction | None = None,
        actor_type: str | None = None,
        resource_type: str | None = None,
        from_dt: datetime | None = None,
        to_dt: datetime | None = None,
        org_id: str | None = None,
    ) -> int:
        """
        Return the total number of audit events matching the given filters.

        Issues a single COUNT(*) with the same predicate set used by
        list_events_page() — called first within list_events_page() to populate
        AuditEventPage.total before the SELECT page query runs.
        """
        stmt = select(func.count()).select_from(AuditEventRecord)
        stmt = self._apply_audit_filters(
            stmt, resource_id, actor_id, action, actor_type, resource_type, from_dt, to_dt, org_id=org_id
        )
        result = await self._session.execute(stmt)
        return result.scalar_one()

    async def list_events_page(
        self,
        resource_id: str | None = None,
        actor_id: str | None = None,
        action: AuditAction | None = None,
        actor_type: str | None = None,
        resource_type: str | None = None,
        from_dt: datetime | None = None,
        to_dt: datetime | None = None,
        limit: int = 50,
        offset: int = 0,
        cursor: str | None = None,
        org_id: str | None = None,
    ) -> AuditEventPage:
        """
        Return an AuditEventPage: one page of events plus the total filtered count (M30/M78).

        Supports two pagination modes selected by the presence of `cursor`:

        Offset mode (cursor=None, default):
          Runs two queries per request with identical filter predicates:
            1. COUNT(*)  — AuditEventPage.total for "N of M" display
            2. SELECT *  — ORDER BY occurred_at DESC, event_id DESC, LIMIT/OFFSET
          `offset` is honoured; `next_cursor` is always None.

        Keyset mode (cursor=<opaque string>, M78):
          Decodes the cursor into (last_occurred_at, last_event_id) and applies a
          compound WHERE predicate that selects only rows strictly before that
          position in the (occurred_at DESC, event_id DESC) ordering:
            WHERE occurred_at < :last_occurred_at
               OR (occurred_at = :last_occurred_at AND event_id < :last_event_id)
          Fetches limit+1 rows to detect whether more pages exist; trims to limit
          before returning.  `next_cursor` encodes the last included row's sort
          position when more rows remain, otherwise None.
          `offset` is ignored in keyset mode.  COUNT runs against the plain filters
          (no cursor) so `total` continues to reflect all matching events.

        Ordering (M73):
          Both modes use ORDER BY occurred_at DESC, event_id DESC.
          event_id is an immutable UUID — stable secondary key for equal timestamps.

        Insertion-drift note (M74/M78):
          Keyset mode eliminates offset-pagination insertion drift entirely: the
          WHERE predicate anchors to a specific sort position rather than a row
          count, so new events inserted between page reads do not shift later pages.
          Offset mode retains the drift risk documented in M74.

        Cursor errors:
          Raises ValueError if `cursor` cannot be decoded — the router converts
          this to HTTP 400 so the caller receives a clear error message.

        The response envelope (events, total, limit, offset, next_cursor) mirrors
        TaskPage for UI consistency.  In keyset mode offset=0 (not meaningful).

        See docs/api/data-access.md for recommended indexes and full contract.
        """
        # Total count always uses only the regular filters, never the cursor
        # predicate — `total` means "all events matching your filters", whether
        # or not a cursor is in play.
        total = await self.count_events(
            resource_id=resource_id,
            actor_id=actor_id,
            action=action,
            actor_type=actor_type,
            resource_type=resource_type,
            from_dt=from_dt,
            to_dt=to_dt,
            org_id=org_id,
        )

        if cursor is not None:
            # ── Keyset mode ──────────────────────────────────────────────────────
            # _decode_audit_cursor raises ValueError for malformed cursors.
            last_occurred_at, last_event_id = _decode_audit_cursor(cursor)

            # Compound keyset predicate on the (occurred_at DESC, event_id DESC)
            # ordering: "all rows that come after this position in newest-first order."
            keyset_predicate = or_(
                AuditEventRecord.occurred_at < last_occurred_at,
                and_(
                    AuditEventRecord.occurred_at == last_occurred_at,
                    AuditEventRecord.event_id < last_event_id,
                ),
            )

            # Fetch limit+1 rows to determine if another page exists without
            # a second COUNT query.  offset is intentionally omitted — the cursor
            # replaces it.
            stmt = (
                select(AuditEventRecord)
                .where(keyset_predicate)
                .order_by(AuditEventRecord.occurred_at.desc(), AuditEventRecord.event_id.desc())
                .limit(limit + 1)
            )
            stmt = self._apply_audit_filters(
                stmt, resource_id, actor_id, action, actor_type, resource_type, from_dt, to_dt, org_id=org_id
            )
            result = await self._session.execute(stmt)
            rows = result.scalars().all()

            has_more = len(rows) > limit
            page_rows = rows[:limit]
            events = [_record_to_audit_event(r) for r in page_rows]

            # Generate next_cursor from the last included row when more rows exist.
            next_cursor_out: str | None = None
            if has_more and page_rows:
                last = page_rows[-1]
                next_cursor_out = _encode_audit_cursor(last.occurred_at, last.event_id)

            # offset=0 in keyset mode: not meaningful, but kept for envelope shape.
            return AuditEventPage(
                events=events,
                total=total,
                limit=limit,
                offset=0,
                next_cursor=next_cursor_out,
            )

        # ── Offset mode (default) ────────────────────────────────────────────────
        # Fetch limit+1 rows so we can detect whether a next page exists without
        # a second COUNT query, and generate a next_cursor for callers who want
        # to switch to keyset mode after the first page (M78 cursor generation).
        stmt = (
            select(AuditEventRecord)
            # Primary: newest-first.  Secondary: event_id DESC — deterministic
            # tie-break for equal occurred_at timestamps (M73).
            .order_by(AuditEventRecord.occurred_at.desc(), AuditEventRecord.event_id.desc())
            .limit(limit + 1)
            .offset(offset)
        )
        stmt = self._apply_audit_filters(
            stmt, resource_id, actor_id, action, actor_type, resource_type, from_dt, to_dt
        )
        result = await self._session.execute(stmt)
        rows = result.scalars().all()

        has_more = len(rows) > limit
        page_rows = rows[:limit]
        events = [_record_to_audit_event(r) for r in page_rows]

        # Generate next_cursor from the last included row when more rows exist (M78).
        next_cursor_out: str | None = None
        if has_more and page_rows:
            last = page_rows[-1]
            next_cursor_out = _encode_audit_cursor(last.occurred_at, last.event_id)

        return AuditEventPage(events=events, total=total, limit=limit, offset=offset, next_cursor=next_cursor_out)


# ── ArtifactRepository ─────────────────────────────────────────────────────────


class ArtifactRepository:
    """
    Async repository for artifact persistence and retrieval (M13).

    Artifacts are written once (at result submission) and are read-only
    thereafter. The ArtifactStore determines whether a payload is stored
    inline (in the database) or on the filesystem.
    """

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def store_from_result(
        self,
        task_id: str,
        node_id: str,
        artifacts: list[Artifact],
        store: ArtifactStore,
    ) -> list[ArtifactRef]:
        """
        Persist a list of artifacts submitted by a node.

        For each artifact:
          - Determines storage_mode by checking payload size against threshold.
          - Inline artifacts: payload stored in inline_payload column.
          - File artifacts: payload written to filesystem via store.write();
            only the path is stored in the DB.

        Returns a list of ArtifactRef dicts suitable for storage in the
        tasks.artifacts JSON column (metadata only, no payload).
        """
        refs: list[ArtifactRef] = []
        for a in artifacts:
            mode = store.storage_mode(a.payload)
            inline: str | None = None
            path: str | None = None

            if mode == INLINE:
                inline = a.payload
            elif a.payload is not None:
                path = await store.write(a.artifact_id, a.payload)

            # Compute byte size if not provided
            size = a.size_bytes
            if size is None and a.payload is not None:
                size = len(a.payload.encode("utf-8"))

            # M22: apply default retention when node did not supply expires_at
            expires_at = a.expires_at
            if expires_at is None and settings.artifact_default_retention_days > 0:
                expires_at = datetime.now(timezone.utc) + timedelta(
                    days=settings.artifact_default_retention_days
                )

            record = ArtifactRecord(
                artifact_id=a.artifact_id,
                task_id=task_id,
                produced_by_node_id=node_id,
                artifact_type=a.artifact_type.value if hasattr(a.artifact_type, "value") else str(a.artifact_type),
                label=a.label,
                mime_type=a.mime_type,
                size_bytes=size,
                privacy_class=a.privacy_class.value if hasattr(a.privacy_class, "value") else str(a.privacy_class),
                checksum=a.checksum,
                storage_mode=mode,
                inline_payload=inline,
                storage_path=path,
                created_at=a.created_at,
                expires_at=expires_at,
            )
            self._session.add(record)

            refs.append(ArtifactRef(
                artifact_id=a.artifact_id,
                task_id=task_id,
                artifact_type=a.artifact_type,
                label=a.label,
                size_bytes=size,
                privacy_class=a.privacy_class,
                created_at=a.created_at,
            ))

        if artifacts:
            await self._session.commit()

        return refs

    async def get(self, artifact_id: str) -> ArtifactRecord | None:
        """Return an ArtifactRecord by ID, or None if not found."""
        return await self._session.get(ArtifactRecord, artifact_id)

    async def get_artifact_model(self, artifact_id: str) -> Artifact | None:
        """
        Return a Pydantic Artifact model for the given artifact_id, or None.

        Converts the ORM record via _artifact_record_to_artifact() so callers
        (e.g. the /artifacts/{id} metadata endpoint) receive a fully-typed
        Artifact with payload/uri routing and storage_mode set correctly.
        """
        record = await self.get(artifact_id)
        if record is None:
            return None
        return _artifact_record_to_artifact(record)

    async def list_for_task(self, task_id: str) -> list[ArtifactRecord]:
        """Return all ArtifactRecords for a task, ordered by creation time."""
        result = await self._session.execute(
            select(ArtifactRecord)
            .where(ArtifactRecord.task_id == task_id)
            .order_by(ArtifactRecord.created_at)
        )
        return list(result.scalars().all())

    async def expire_artifacts(
        self,
        cutoff: datetime,
        store: ArtifactStore,
    ) -> int:
        """
        Expire all artifacts whose expires_at ≤ cutoff and are not already expired (M22).

        For file-backed artifacts, deletes the payload file from the filesystem
        before marking the record. ArtifactStore.delete() is idempotent and
        silently ignores already-missing files.

        Sets storage_mode = "expired", clears inline_payload and storage_path
        on each affected record. Task metadata (artifact_id, task_id, label,
        size_bytes, mime_type, etc.) is always preserved.

        Returns the number of artifacts expired in this pass.
        """
        result = await self._session.execute(
            select(ArtifactRecord)
            .where(ArtifactRecord.expires_at <= cutoff)
            .where(ArtifactRecord.storage_mode != EXPIRED)
        )
        records = list(result.scalars().all())

        for record in records:
            if record.storage_mode == FILE and record.storage_path:
                await store.delete(record.storage_path)
            record.inline_payload = None
            record.storage_path = None
            record.storage_mode = EXPIRED

        if records:
            await self._session.commit()

        return len(records)


# ── Organization repository ─────────────────────────────────────────────────


class OrgRepository:
    """Database operations for organizations, memberships, invites, and trust links."""

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    # ── Organizations ────────────────────────────────────────────────────────

    async def ensure_default_org(self) -> Organization:
        """Create the default organization if it doesn't exist. Returns it."""
        result = await self._session.execute(
            select(OrganizationRecord).where(OrganizationRecord.org_id == "default")
        )
        record = result.scalar_one_or_none()
        if record:
            return self._record_to_org(record)

        now = datetime.now(timezone.utc)
        record = OrganizationRecord(
            org_id="default",
            name="Default Workspace",
            slug="default",
            description="Default organization created on first login.",
            created_at=now,
            updated_at=now,
        )
        self._session.add(record)
        await self._session.commit()
        await self._session.refresh(record)
        return self._record_to_org(record)

    async def create_org(self, org_id: str, name: str, slug: str, description: str | None = None) -> Organization:
        now = datetime.now(timezone.utc)
        record = OrganizationRecord(
            org_id=org_id,
            name=name,
            slug=slug,
            description=description,
            created_at=now,
            updated_at=now,
        )
        self._session.add(record)
        await self._session.commit()
        await self._session.refresh(record)
        return self._record_to_org(record)

    async def get_org(self, org_id: str) -> Organization | None:
        result = await self._session.execute(
            select(OrganizationRecord).where(OrganizationRecord.org_id == org_id)
        )
        record = result.scalar_one_or_none()
        return self._record_to_org(record) if record else None

    async def list_orgs(self) -> list[Organization]:
        result = await self._session.execute(
            select(OrganizationRecord).order_by(OrganizationRecord.created_at)
        )
        return [self._record_to_org(r) for r in result.scalars().all()]

    # ── Memberships ──────────────────────────────────────────────────────────

    async def add_member(self, org_id: str, operator_id: str, role: str = "operator") -> OrgMembership:
        import uuid
        now = datetime.now(timezone.utc)
        record = OrgMembershipRecord(
            membership_id=uuid.uuid4().hex[:16],
            org_id=org_id,
            operator_id=operator_id,
            role=role,
            created_at=now,
            updated_at=now,
        )
        self._session.add(record)
        await self._session.commit()
        await self._session.refresh(record)
        return self._record_to_membership(record)

    async def get_membership(self, org_id: str, operator_id: str) -> OrgMembership | None:
        result = await self._session.execute(
            select(OrgMembershipRecord).where(
                OrgMembershipRecord.org_id == org_id,
                OrgMembershipRecord.operator_id == operator_id,
            )
        )
        record = result.scalar_one_or_none()
        return self._record_to_membership(record) if record else None

    async def get_first_membership(self, operator_id: str) -> OrgMembership | None:
        """Get the first org membership for an operator (for login default org)."""
        result = await self._session.execute(
            select(OrgMembershipRecord)
            .where(OrgMembershipRecord.operator_id == operator_id)
            .order_by(OrgMembershipRecord.created_at)
            .limit(1)
        )
        record = result.scalar_one_or_none()
        return self._record_to_membership(record) if record else None

    async def list_members(self, org_id: str) -> list[OrgMembership]:
        result = await self._session.execute(
            select(OrgMembershipRecord)
            .where(OrgMembershipRecord.org_id == org_id)
            .order_by(OrgMembershipRecord.created_at)
        )
        return [self._record_to_membership(r) for r in result.scalars().all()]

    async def update_member_role(self, org_id: str, operator_id: str, new_role: str) -> OrgMembership | None:
        result = await self._session.execute(
            select(OrgMembershipRecord).where(
                OrgMembershipRecord.org_id == org_id,
                OrgMembershipRecord.operator_id == operator_id,
            )
        )
        record = result.scalar_one_or_none()
        if not record:
            return None
        record.role = new_role
        record.updated_at = datetime.now(timezone.utc)
        await self._session.commit()
        await self._session.refresh(record)
        return self._record_to_membership(record)

    async def remove_member(self, org_id: str, operator_id: str) -> bool:
        result = await self._session.execute(
            select(OrgMembershipRecord).where(
                OrgMembershipRecord.org_id == org_id,
                OrgMembershipRecord.operator_id == operator_id,
            )
        )
        record = result.scalar_one_or_none()
        if not record:
            return False
        await self._session.delete(record)
        await self._session.commit()
        return True

    # ── Invites ──────────────────────────────────────────────────────────────

    async def create_invite(
        self, invite_id: str, org_id: str, invited_by: str, invite_token: str,
        role: str, expires_at: datetime,
    ) -> OrgInvite:
        now = datetime.now(timezone.utc)
        record = OrgInviteRecord(
            invite_id=invite_id,
            org_id=org_id,
            invited_by=invited_by,
            invite_token=invite_token,
            role=role,
            status=InviteStatus.pending.value,
            expires_at=expires_at,
            created_at=now,
            updated_at=now,
        )
        self._session.add(record)
        await self._session.commit()
        await self._session.refresh(record)
        return self._record_to_invite(record)

    async def get_invite_by_token(self, invite_token: str) -> OrgInvite | None:
        result = await self._session.execute(
            select(OrgInviteRecord).where(OrgInviteRecord.invite_token == invite_token)
        )
        record = result.scalar_one_or_none()
        return self._record_to_invite(record) if record else None

    async def accept_invite(self, invite_token: str, operator_id: str) -> OrgInvite | None:
        result = await self._session.execute(
            select(OrgInviteRecord).where(OrgInviteRecord.invite_token == invite_token)
        )
        record = result.scalar_one_or_none()
        if not record:
            return None
        record.status = InviteStatus.accepted.value
        record.accepted_by = operator_id
        record.updated_at = datetime.now(timezone.utc)
        await self._session.commit()
        await self._session.refresh(record)
        return self._record_to_invite(record)

    async def revoke_invite(self, invite_id: str) -> OrgInvite | None:
        result = await self._session.execute(
            select(OrgInviteRecord).where(OrgInviteRecord.invite_id == invite_id)
        )
        record = result.scalar_one_or_none()
        if not record:
            return None
        record.status = InviteStatus.revoked.value
        record.updated_at = datetime.now(timezone.utc)
        await self._session.commit()
        await self._session.refresh(record)
        return self._record_to_invite(record)

    async def list_invites(self, org_id: str) -> list[OrgInvite]:
        result = await self._session.execute(
            select(OrgInviteRecord)
            .where(OrgInviteRecord.org_id == org_id)
            .order_by(OrgInviteRecord.created_at.desc())
        )
        return [self._record_to_invite(r) for r in result.scalars().all()]

    # ── Trust Links ──────────────────────────────────────────────────────────

    async def has_active_trust_link(self, org_id: str, node_a_id: str, node_b_id: str) -> bool:
        """Check if an active trust link already exists between the two nodes in this org."""
        result = await self._session.execute(
            select(TrustLinkRecord).where(
                TrustLinkRecord.org_id == org_id,
                TrustLinkRecord.node_a_id == node_a_id,
                TrustLinkRecord.node_b_id == node_b_id,
                TrustLinkRecord.status == "active",
            )
        )
        return result.scalar_one_or_none() is not None

    async def create_trust_link(
        self, link_id: str, org_id: str, node_a_id: str, node_b_id: str, created_by: str,
    ) -> TrustLink:
        now = datetime.now(timezone.utc)
        record = TrustLinkRecord(
            link_id=link_id,
            org_id=org_id,
            node_a_id=node_a_id,
            node_b_id=node_b_id,
            status="active",
            created_by=created_by,
            created_at=now,
            updated_at=now,
        )
        self._session.add(record)
        await self._session.commit()
        await self._session.refresh(record)
        return self._record_to_trust_link(record)

    async def list_trust_links(self, org_id: str) -> list[TrustLink]:
        result = await self._session.execute(
            select(TrustLinkRecord)
            .where(TrustLinkRecord.org_id == org_id)
            .order_by(TrustLinkRecord.created_at.desc())
        )
        return [self._record_to_trust_link(r) for r in result.scalars().all()]

    async def revoke_trust_link(self, link_id: str) -> TrustLink | None:
        result = await self._session.execute(
            select(TrustLinkRecord).where(TrustLinkRecord.link_id == link_id)
        )
        record = result.scalar_one_or_none()
        if not record:
            return None
        record.status = "revoked"
        record.updated_at = datetime.now(timezone.utc)
        await self._session.commit()
        await self._session.refresh(record)
        return self._record_to_trust_link(record)

    # ── Conversion helpers ───────────────────────────────────────────────────

    @staticmethod
    def _record_to_org(r: OrganizationRecord) -> Organization:
        return Organization(
            org_id=r.org_id,
            name=r.name,
            slug=r.slug,
            description=r.description,
            created_at=r.created_at,
            updated_at=r.updated_at,
        )

    @staticmethod
    def _record_to_membership(r: OrgMembershipRecord) -> OrgMembership:
        return OrgMembership(
            membership_id=r.membership_id,
            org_id=r.org_id,
            operator_id=r.operator_id,
            role=r.role,
            created_at=r.created_at,
            updated_at=r.updated_at,
        )

    @staticmethod
    def _record_to_invite(r: OrgInviteRecord) -> OrgInvite:
        return OrgInvite(
            invite_id=r.invite_id,
            org_id=r.org_id,
            invited_by=r.invited_by,
            role=r.role,
            status=r.status,
            expires_at=r.expires_at,
            accepted_by=r.accepted_by,
            created_at=r.created_at,
            updated_at=r.updated_at,
        )

    @staticmethod
    def _record_to_trust_link(r: TrustLinkRecord) -> TrustLink:
        return TrustLink(
            link_id=r.link_id,
            org_id=r.org_id,
            node_a_id=r.node_a_id,
            node_b_id=r.node_b_id,
            status=r.status,
            created_by=r.created_by,
            created_at=r.created_at,
            updated_at=r.updated_at,
        )
