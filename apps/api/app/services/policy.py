"""
AgentLink API — policy evaluation service

Evaluates whether a task should be allowed, denied, or held for human
approval based on the routing target agent's properties and org-level rules.

M9 policy model (deny-capable, fail-closed):
  Rule 1 — task.privacy_class == restricted               → deny (PRIVACY_CLASS_RESTRICTED)
  Rule 2 — task.task_type in settings.blocked_task_types  → deny (TASK_TYPE_BLOCKED)
  Rule 3 — requester_user_id == "anonymous" and priority > 7 → deny (ANONYMOUS_HIGH_PRIORITY)
  Rule 4 — agent.requires_approval is True                → require_approval
  Default                                                 → allow

Design notes:
  - evaluate_policy() is a pure function with no side effects.
  - It returns a PolicyDecision that the caller stores on the task record.
  - The TaskStatus (denied / pending_approval / pending) is set by the caller
    based on the PolicyDecision.effect.
  - Deny rules are evaluated before agent-level rules so they can short-circuit
    without a routed agent (pre-route checks).
"""

from __future__ import annotations

from app.models.agent import Agent
from app.models.enums import PolicyEffect, PrivacyClass
from app.models.task import CreateTaskRequest, PolicyDecision
from app.settings import settings


def evaluate_policy(request: CreateTaskRequest, agent: Agent) -> PolicyDecision:
    """
    Evaluate policy rules for a (task, agent) pair.

    Returns a PolicyDecision. The caller is responsible for:
      - Setting task status to denied if effect == deny
      - Setting task status to pending_approval if effect == require_approval
      - Proceeding to pending if effect == allow

    This function never mutates state and never raises exceptions.
    """
    # ── Rule 1: restricted privacy class ─────────────────────────────────────
    if request.privacy_class == PrivacyClass.restricted:
        return PolicyDecision(
            policy_id="org.privacy_class",
            rule_id="PRIVACY_CLASS_RESTRICTED",
            effect=PolicyEffect.deny,
            reason=(
                "Tasks with privacy_class=restricted cannot be dispatched to "
                "remote agents. Restricted data must remain on the originating node."
            ),
            deny_code="PRIVACY_CLASS_RESTRICTED",
        )

    # ── Rule 2: blocked task types ────────────────────────────────────────────
    if settings.blocked_task_types and request.task_type in settings.blocked_task_types:
        return PolicyDecision(
            policy_id="org.blocked_task_types",
            rule_id="TASK_TYPE_BLOCKED",
            effect=PolicyEffect.deny,
            reason=(
                f"Task type '{request.task_type}' is blocked by org policy "
                "(BLOCKED_TASK_TYPES configuration)."
            ),
            deny_code="TASK_TYPE_BLOCKED",
        )

    # ── Rule 3: anonymous submitter with high priority ────────────────────────
    if request.requester_user_id == "anonymous" and request.priority > 7:
        return PolicyDecision(
            policy_id="org.anonymous_priority",
            rule_id="ANONYMOUS_HIGH_PRIORITY",
            effect=PolicyEffect.deny,
            reason=(
                f"Anonymous requesters may not submit tasks with priority > 7 "
                f"(submitted priority: {request.priority}). "
                "Authenticate as a named user to submit high-priority tasks."
            ),
            deny_code="ANONYMOUS_HIGH_PRIORITY",
        )

    # ── Rule 4: agent requires human approval ─────────────────────────────────
    if agent.requires_approval:
        return PolicyDecision(
            policy_id="agent.requires_approval",
            rule_id="requires_approval_flag",
            effect=PolicyEffect.require_approval,
            reason=(
                f"Agent '{agent.display_name}' (id: {agent.agent_id}) requires "
                "human approval before executing tasks. "
                "Approve via POST /tasks/{{task_id}}/approve."
            ),
        )

    # ── Default: allow ────────────────────────────────────────────────────────
    return PolicyDecision(
        policy_id="default.allow",
        rule_id=None,
        effect=PolicyEffect.allow,
        reason="Default allow — no restrictive policy rules matched.",
    )
