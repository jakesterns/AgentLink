"""
AgentLink API — organization / membership / invite models

Pydantic models for the multi-user authorization layer.
Mirrors the protocol types in packages/protocol/src/org.ts.
"""

from __future__ import annotations

from datetime import datetime
from typing import Optional

from pydantic import BaseModel, Field


# ── Organization ─────────────────────────────────────────────────────────────


class Organization(BaseModel):
    org_id: str
    name: str
    slug: str
    description: Optional[str] = None
    created_at: datetime
    updated_at: datetime


class CreateOrganizationRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=255)
    slug: str = Field(..., min_length=1, max_length=128, pattern=r"^[a-z0-9][a-z0-9\-]*[a-z0-9]$")
    description: Optional[str] = Field(None, max_length=1000)


# ── Membership ───────────────────────────────────────────────────────────────


class OrgMembership(BaseModel):
    membership_id: str
    org_id: str
    operator_id: str
    role: str  # owner | admin | operator | viewer
    created_at: datetime
    updated_at: datetime


class AddMemberRequest(BaseModel):
    operator_id: str = Field(..., min_length=1, max_length=128)
    role: str = Field("operator", pattern=r"^(owner|admin|operator|viewer)$")


class UpdateMemberRoleRequest(BaseModel):
    role: str = Field(..., pattern=r"^(owner|admin|operator|viewer)$")


# ── Invite ───────────────────────────────────────────────────────────────────


class OrgInvite(BaseModel):
    invite_id: str
    org_id: str
    invited_by: str
    role: str
    status: str  # pending | accepted | revoked | expired
    expires_at: datetime
    accepted_by: Optional[str] = None
    created_at: datetime
    updated_at: datetime


class CreateInviteRequest(BaseModel):
    role: str = Field("operator", pattern=r"^(owner|admin|operator|viewer)$")
    expires_hours: int = Field(48, ge=1, le=720)  # 1h to 30d


class AcceptInviteRequest(BaseModel):
    invite_token: str = Field(..., min_length=1, max_length=128)
    operator_id: str = Field(..., min_length=1, max_length=128)


class InviteResponse(BaseModel):
    """Returned when creating an invite — includes the token (shown once)."""
    invite_id: str
    org_id: str
    invite_token: str
    role: str
    expires_at: datetime


# ── Trust Link ───────────────────────────────────────────────────────────────


class TrustLink(BaseModel):
    link_id: str
    org_id: str
    node_a_id: str
    node_b_id: str
    status: str  # active | revoked
    created_by: str
    created_at: datetime
    updated_at: datetime


class CreateTrustLinkRequest(BaseModel):
    node_a_id: str = Field(..., min_length=1, max_length=64)
    node_b_id: str = Field(..., min_length=1, max_length=64)
