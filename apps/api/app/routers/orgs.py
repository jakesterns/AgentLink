"""
AgentLink API — /orgs router (Phase 4)

Handles organization management, membership RBAC, invitations, and trust links.

Endpoint summary:
  GET  /orgs                         → list organizations for the authenticated operator
  POST /orgs                         → create a new organization (any operator)
  GET  /orgs/{org_id}                → get organization details (members only)
  GET  /orgs/{org_id}/members        → list org members (members only)
  POST /orgs/{org_id}/members        → add a member (admin+)
  PATCH /orgs/{org_id}/members/{op}  → update member role (admin+)
  DELETE /orgs/{org_id}/members/{op} → remove a member (admin+)
  POST /orgs/{org_id}/invites        → create an invite token (admin+)
  GET  /orgs/{org_id}/invites        → list invites (admin+)
  POST /orgs/{org_id}/invites/{id}/revoke → revoke an invite (admin+)
  POST /invites/accept               → accept an invite (any authenticated operator)
  POST /orgs/{org_id}/trust-links    → create a trust link (admin+)
  GET  /orgs/{org_id}/trust-links    → list trust links (operator+)
  POST /orgs/{org_id}/trust-links/{id}/revoke → revoke a trust link (admin+)

Auth:
  All endpoints require operator session JWT.
  Membership checks enforce org-scoped access.
  Role checks enforce minimum privilege level.
"""

from __future__ import annotations

import secrets
import uuid
from datetime import datetime, timedelta, timezone
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import OperatorContext, require_operator_auth
from app.database import get_db
from app.db.repository import AuditRepository, OrgRepository
from app.models.enums import AuditAction
from app.models.org import (
    AcceptInviteRequest,
    AddMemberRequest,
    CreateInviteRequest,
    CreateOrganizationRequest,
    CreateTrustLinkRequest,
    InviteResponse,
    Organization,
    OrgInvite,
    OrgMembership,
    TrustLink,
    UpdateMemberRoleRequest,
)
from app.services import audit as audit_svc

router = APIRouter()


# ── Dependency helpers ───────────────────────────────────────────────────────


def get_org_repo(session: Annotated[AsyncSession, Depends(get_db)]) -> OrgRepository:
    return OrgRepository(session)


def get_audit_repo(session: Annotated[AsyncSession, Depends(get_db)]) -> AuditRepository:
    return AuditRepository(session)


async def _require_membership(
    org_id: str,
    auth: OperatorContext,
    org_repo: OrgRepository,
    min_role: str = "viewer",
) -> OrgMembership:
    """Check that the authenticated operator is a member of the org with sufficient role."""
    membership = await org_repo.get_membership(org_id, auth.operator_id)
    if not membership:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You are not a member of this organization.",
        )
    from app.auth import ROLE_HIERARCHY
    if ROLE_HIERARCHY.get(membership.role, 99) > ROLE_HIERARCHY.get(min_role, 99):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Requires at least '{min_role}' role. Your role: '{membership.role}'.",
        )
    return membership


# ── Organizations ────────────────────────────────────────────────────────────


@router.get("", response_model=list[Organization])
async def list_orgs(
    auth: Annotated[OperatorContext, Depends(require_operator_auth)],
    org_repo: Annotated[OrgRepository, Depends(get_org_repo)],
) -> list[Organization]:
    """List all organizations. Returns only orgs the operator belongs to."""
    all_orgs = await org_repo.list_orgs()
    # Filter to orgs where operator has membership
    result = []
    for org in all_orgs:
        m = await org_repo.get_membership(org.org_id, auth.operator_id)
        if m:
            result.append(org)
    return result


@router.post("", response_model=Organization, status_code=201)
async def create_org(
    body: CreateOrganizationRequest,
    auth: Annotated[OperatorContext, Depends(require_operator_auth)],
    org_repo: Annotated[OrgRepository, Depends(get_org_repo)],
    audit_repo: Annotated[AuditRepository, Depends(get_audit_repo)],
) -> Organization:
    """Create a new organization. The creating operator becomes the owner."""
    org_id = uuid.uuid4().hex[:16]
    try:
        org = await org_repo.create_org(org_id, body.name, body.slug, body.description)
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Organization with slug '{body.slug}' already exists.",
        )
    await org_repo.add_member(org_id, auth.operator_id, "owner")
    await audit_svc.emit(
        audit_repo=audit_repo,
        action=AuditAction.org_created,
        actor_id=auth.operator_id,
        actor_type="operator",
        resource_id=org_id,
        resource_type="org",
        description=f"Organization '{body.name}' created",
    )
    return org


@router.get("/{org_id}", response_model=Organization)
async def get_org(
    org_id: str,
    auth: Annotated[OperatorContext, Depends(require_operator_auth)],
    org_repo: Annotated[OrgRepository, Depends(get_org_repo)],
) -> Organization:
    """Get organization details. Requires membership."""
    await _require_membership(org_id, auth, org_repo)
    org = await org_repo.get_org(org_id)
    if not org:
        raise HTTPException(status_code=404, detail="Organization not found.")
    return org


# ── Members ──────────────────────────────────────────────────────────────────


@router.get("/{org_id}/members", response_model=list[OrgMembership])
async def list_members(
    org_id: str,
    auth: Annotated[OperatorContext, Depends(require_operator_auth)],
    org_repo: Annotated[OrgRepository, Depends(get_org_repo)],
) -> list[OrgMembership]:
    """List all members of an organization. Requires membership."""
    await _require_membership(org_id, auth, org_repo)
    return await org_repo.list_members(org_id)


@router.post("/{org_id}/members", response_model=OrgMembership, status_code=201)
async def add_member(
    org_id: str,
    body: AddMemberRequest,
    auth: Annotated[OperatorContext, Depends(require_operator_auth)],
    org_repo: Annotated[OrgRepository, Depends(get_org_repo)],
    audit_repo: Annotated[AuditRepository, Depends(get_audit_repo)],
) -> OrgMembership:
    """Add a member to an organization. Requires admin+ role."""
    await _require_membership(org_id, auth, org_repo, min_role="admin")
    existing = await org_repo.get_membership(org_id, body.operator_id)
    if existing:
        raise HTTPException(status_code=409, detail="Operator is already a member.")
    membership = await org_repo.add_member(org_id, body.operator_id, body.role)
    await audit_svc.emit(
        audit_repo=audit_repo,
        action=AuditAction.member_added,
        actor_id=auth.operator_id,
        actor_type="operator",
        resource_id=body.operator_id,
        resource_type="membership",
        description=f"Added {body.operator_id} as {body.role} to org {org_id}",
    )
    return membership


@router.patch("/{org_id}/members/{operator_id}", response_model=OrgMembership)
async def update_member_role(
    org_id: str,
    operator_id: str,
    body: UpdateMemberRoleRequest,
    auth: Annotated[OperatorContext, Depends(require_operator_auth)],
    org_repo: Annotated[OrgRepository, Depends(get_org_repo)],
    audit_repo: Annotated[AuditRepository, Depends(get_audit_repo)],
) -> OrgMembership:
    """Update a member's role. Requires admin+ role."""
    await _require_membership(org_id, auth, org_repo, min_role="admin")
    updated = await org_repo.update_member_role(org_id, operator_id, body.role)
    if not updated:
        raise HTTPException(status_code=404, detail="Member not found.")
    await audit_svc.emit(
        audit_repo=audit_repo,
        action=AuditAction.member_role_changed,
        actor_id=auth.operator_id,
        actor_type="operator",
        resource_id=operator_id,
        resource_type="membership",
        description=f"Changed {operator_id} role to {body.role} in org {org_id}",
    )
    return updated


@router.delete("/{org_id}/members/{operator_id}", status_code=204, response_model=None)
async def remove_member(
    org_id: str,
    operator_id: str,
    auth: Annotated[OperatorContext, Depends(require_operator_auth)],
    org_repo: Annotated[OrgRepository, Depends(get_org_repo)],
    audit_repo: Annotated[AuditRepository, Depends(get_audit_repo)],
) -> None:
    """Remove a member from an organization. Requires admin+ role."""
    await _require_membership(org_id, auth, org_repo, min_role="admin")
    if operator_id == auth.operator_id:
        raise HTTPException(status_code=400, detail="Cannot remove yourself.")
    removed = await org_repo.remove_member(org_id, operator_id)
    if not removed:
        raise HTTPException(status_code=404, detail="Member not found.")
    await audit_svc.emit(
        audit_repo=audit_repo,
        action=AuditAction.member_removed,
        actor_id=auth.operator_id,
        actor_type="operator",
        resource_id=operator_id,
        resource_type="membership",
        description=f"Removed {operator_id} from org {org_id}",
    )


# ── Invites ──────────────────────────────────────────────────────────────────


@router.post("/{org_id}/invites", response_model=InviteResponse, status_code=201)
async def create_invite(
    org_id: str,
    body: CreateInviteRequest,
    auth: Annotated[OperatorContext, Depends(require_operator_auth)],
    org_repo: Annotated[OrgRepository, Depends(get_org_repo)],
    audit_repo: Annotated[AuditRepository, Depends(get_audit_repo)],
) -> InviteResponse:
    """Create an organization invite token. Requires admin+ role. Token shown once."""
    await _require_membership(org_id, auth, org_repo, min_role="admin")
    invite_id = uuid.uuid4().hex[:16]
    invite_token = secrets.token_urlsafe(32)
    expires_at = datetime.now(timezone.utc) + timedelta(hours=body.expires_hours)

    invite = await org_repo.create_invite(
        invite_id=invite_id,
        org_id=org_id,
        invited_by=auth.operator_id,
        invite_token=invite_token,
        role=body.role,
        expires_at=expires_at,
    )
    await audit_svc.emit(
        audit_repo=audit_repo,
        action=AuditAction.invite_sent,
        actor_id=auth.operator_id,
        actor_type="operator",
        resource_id=invite_id,
        resource_type="invite",
        description=f"Invite created for org {org_id} with role {body.role}",
    )
    return InviteResponse(
        invite_id=invite.invite_id,
        org_id=invite.org_id,
        invite_token=invite_token,
        role=invite.role,
        expires_at=invite.expires_at,
    )


@router.get("/{org_id}/invites", response_model=list[OrgInvite])
async def list_invites(
    org_id: str,
    auth: Annotated[OperatorContext, Depends(require_operator_auth)],
    org_repo: Annotated[OrgRepository, Depends(get_org_repo)],
) -> list[OrgInvite]:
    """List invites for an organization. Requires admin+ role."""
    await _require_membership(org_id, auth, org_repo, min_role="admin")
    return await org_repo.list_invites(org_id)


@router.post("/{org_id}/invites/{invite_id}/revoke", response_model=OrgInvite)
async def revoke_invite(
    org_id: str,
    invite_id: str,
    auth: Annotated[OperatorContext, Depends(require_operator_auth)],
    org_repo: Annotated[OrgRepository, Depends(get_org_repo)],
    audit_repo: Annotated[AuditRepository, Depends(get_audit_repo)],
) -> OrgInvite:
    """Revoke a pending invite. Requires admin+ role."""
    await _require_membership(org_id, auth, org_repo, min_role="admin")
    invite = await org_repo.revoke_invite(invite_id)
    if not invite:
        raise HTTPException(status_code=404, detail="Invite not found.")
    await audit_svc.emit(
        audit_repo=audit_repo,
        action=AuditAction.invite_revoked,
        actor_id=auth.operator_id,
        actor_type="operator",
        resource_id=invite_id,
        resource_type="invite",
        description=f"Invite {invite_id} revoked in org {org_id}",
    )
    return invite


# ── Accept invite (not org-scoped — uses token) ─────────────────────────────


@router.post("/invites/accept", response_model=OrgMembership, status_code=201)
async def accept_invite(
    body: AcceptInviteRequest,
    auth: Annotated[OperatorContext, Depends(require_operator_auth)],
    org_repo: Annotated[OrgRepository, Depends(get_org_repo)],
    audit_repo: Annotated[AuditRepository, Depends(get_audit_repo)],
) -> OrgMembership:
    """Accept an invite using a token. Creates membership in the org."""
    invite = await org_repo.get_invite_by_token(body.invite_token)
    if not invite:
        raise HTTPException(status_code=404, detail="Invalid or unknown invite token.")
    if invite.status != "pending":
        raise HTTPException(status_code=400, detail=f"Invite is {invite.status}, not pending.")
    # Compare expiry — handle both timezone-aware and naive datetimes (SQLite returns naive)
    now_utc = datetime.now(timezone.utc)
    invite_expiry = invite.expires_at if invite.expires_at.tzinfo else invite.expires_at.replace(tzinfo=timezone.utc)
    if invite_expiry < now_utc:
        raise HTTPException(status_code=400, detail="Invite has expired.")

    # Check if already a member
    existing = await org_repo.get_membership(invite.org_id, auth.operator_id)
    if existing:
        raise HTTPException(status_code=409, detail="You are already a member of this organization.")

    # Accept the invite
    await org_repo.accept_invite(body.invite_token, auth.operator_id)
    membership = await org_repo.add_member(invite.org_id, auth.operator_id, invite.role)

    await audit_svc.emit(
        audit_repo=audit_repo,
        action=AuditAction.invite_accepted,
        actor_id=auth.operator_id,
        actor_type="operator",
        resource_id=invite.invite_id,
        resource_type="invite",
        description=f"Invite accepted; {auth.operator_id} joined org {invite.org_id} as {invite.role}",
    )
    return membership


# ── Trust Links ──────────────────────────────────────────────────────────────


@router.post("/{org_id}/trust-links", response_model=TrustLink, status_code=201)
async def create_trust_link(
    org_id: str,
    body: CreateTrustLinkRequest,
    auth: Annotated[OperatorContext, Depends(require_operator_auth)],
    org_repo: Annotated[OrgRepository, Depends(get_org_repo)],
    audit_repo: Annotated[AuditRepository, Depends(get_audit_repo)],
) -> TrustLink:
    """Create a directional trust link between two nodes. Requires admin+ role."""
    await _require_membership(org_id, auth, org_repo, min_role="admin")
    if body.node_a_id == body.node_b_id:
        raise HTTPException(status_code=400, detail="Cannot create trust link to self.")
    if await org_repo.has_active_trust_link(org_id, body.node_a_id, body.node_b_id):
        raise HTTPException(status_code=409, detail="An active trust link already exists between these nodes.")
    link_id = uuid.uuid4().hex[:16]
    link = await org_repo.create_trust_link(
        link_id=link_id,
        org_id=org_id,
        node_a_id=body.node_a_id,
        node_b_id=body.node_b_id,
        created_by=auth.operator_id,
    )
    await audit_svc.emit(
        audit_repo=audit_repo,
        action=AuditAction.trust_link_created,
        actor_id=auth.operator_id,
        actor_type="operator",
        resource_id=link_id,
        resource_type="trust_link",
        description=f"Trust link {body.node_a_id}→{body.node_b_id} created in org {org_id}",
    )
    return link


@router.get("/{org_id}/trust-links", response_model=list[TrustLink])
async def list_trust_links(
    org_id: str,
    auth: Annotated[OperatorContext, Depends(require_operator_auth)],
    org_repo: Annotated[OrgRepository, Depends(get_org_repo)],
) -> list[TrustLink]:
    """List trust links in an organization. Requires operator+ role."""
    await _require_membership(org_id, auth, org_repo, min_role="operator")
    return await org_repo.list_trust_links(org_id)


@router.post("/{org_id}/trust-links/{link_id}/revoke", response_model=TrustLink)
async def revoke_trust_link(
    org_id: str,
    link_id: str,
    auth: Annotated[OperatorContext, Depends(require_operator_auth)],
    org_repo: Annotated[OrgRepository, Depends(get_org_repo)],
    audit_repo: Annotated[AuditRepository, Depends(get_audit_repo)],
) -> TrustLink:
    """Revoke a trust link. Requires admin+ role."""
    await _require_membership(org_id, auth, org_repo, min_role="admin")
    link = await org_repo.revoke_trust_link(link_id)
    if not link:
        raise HTTPException(status_code=404, detail="Trust link not found.")
    await audit_svc.emit(
        audit_repo=audit_repo,
        action=AuditAction.trust_link_revoked,
        actor_id=auth.operator_id,
        actor_type="operator",
        resource_id=link_id,
        resource_type="trust_link",
        description=f"Trust link {link_id} revoked in org {org_id}",
    )
    return link
