"""
AgentLink API — /operator router

Handles operator authentication and session lifecycle.

Endpoints:
  POST /operator/login    — validate api_key, issue operator session JWT
  POST /operator/refresh  — exchange a valid token for a new one with fresh expiry (M21)
  POST /operator/logout   — revoke a token via in-memory JTI denylist (M21)

Auth model (M7, M21):
  - A shared OPERATOR_API_KEY env var authenticates all operators.
  - Each login call requires the caller to supply an operator_id (free-form
    string identifying the human — e.g. "alice", "bob").
  - The returned JWT embeds operator_id as the sub claim and a unique jti
    (UUID4 hex) used for revocation.
  - Token expiry: OPERATOR_TOKEN_EXPIRE_HOURS (default: 8h).

Session lifecycle (M21):
  Login  → issues a new token (jti A)
  Refresh → issues a new token (jti B); jti A remains valid until its natural expiry
            (clients replace immediately; old token window is max 8h overlap)
  Logout  → adds jti of the presented token to the in-process denylist;
            subsequent requests with that jti return 401

Denylist:
  - In-process dict on app.state.token_denylist: dict[str, datetime]
  - Entries pruned lazily on each require_operator_auth call
  - Cleared on API restart (acceptable: tokens expire in ≤8h anyway)
  - Replaceable with Redis for multi-instance production deployments

TODO (post-MVP):
  - Per-operator stored credentials (operator_id → hashed key or TOTP).
  - RBAC roles embedded in JWT claims.
  - Persist denylist to Redis for multi-instance support.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import (
    OperatorContext,
    create_operator_token,
    extract_operator_token_claims,
    require_operator_auth,
)
from app.database import get_db
from app.db.repository import OrgRepository
from app.settings import settings

router = APIRouter()

_bearer_scheme = HTTPBearer(auto_error=True)


# ── Request / response models ─────────────────────────────────────────────────


class OperatorLoginRequest(BaseModel):
    """Credentials presented to obtain a session token."""

    operator_id: str
    """Free-form identifier for the human operator (e.g. "alice", "ops-team")."""

    api_key: str
    """Shared operator API key — must match OPERATOR_API_KEY env var."""


class OperatorLoginResponse(BaseModel):
    """Session token returned on successful authentication or refresh."""

    operator_id: str
    token: str
    expires_at: datetime
    org_id: str = "default"
    role: str = "owner"


# ── Endpoints ─────────────────────────────────────────────────────────────────


@router.post("/login", response_model=OperatorLoginResponse, status_code=200)
async def operator_login(
    body: OperatorLoginRequest,
    session: Annotated[AsyncSession, Depends(get_db)],
) -> OperatorLoginResponse:
    """
    Exchange operator credentials for a short-lived JWT session token.

    The `api_key` must match the `OPERATOR_API_KEY` environment variable.
    The `operator_id` is embedded in the token so that subsequent actions
    (approve, reject, cancel, audit queries) are attributed to a named identity.

    Phase 4: The token includes org_id and role from the operator's membership.
    If no membership exists, the operator is auto-enrolled in the default org as owner.

    Token lifetime: controlled by `OPERATOR_TOKEN_EXPIRE_HOURS` (default: 8h).

    Returns 401 if the api_key does not match.
    """
    if body.api_key != settings.operator_api_key:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid operator credentials.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    # Look up org membership for this operator
    org_repo = OrgRepository(session)
    membership = await org_repo.get_first_membership(body.operator_id)

    if membership:
        org_id = membership.org_id
        role = membership.role
    else:
        # Auto-enroll in default org as owner (backward compat for existing operators)
        org_id = "default"
        role = "owner"
        await org_repo.ensure_default_org()
        await org_repo.add_member(org_id, body.operator_id, "owner")

    token, expires_at = create_operator_token(body.operator_id, org_id=org_id, role=role)
    return OperatorLoginResponse(
        operator_id=body.operator_id,
        token=token,
        expires_at=expires_at,
        org_id=org_id,
        role=role,
    )


@router.post("/refresh", response_model=OperatorLoginResponse, status_code=200)
async def operator_refresh(
    auth: Annotated[OperatorContext, Depends(require_operator_auth)],
) -> OperatorLoginResponse:
    """
    Exchange a valid session token for a new one with a fresh expiry.

    Requires a valid (non-expired, non-revoked) operator Bearer token.
    The old token remains valid until its original expiry — clients should
    immediately replace it with the returned token.

    Returns 401 if the presented token is invalid, expired, or revoked.
    """
    token, expires_at = create_operator_token(auth.operator_id, org_id=auth.org_id, role=auth.role)
    return OperatorLoginResponse(
        operator_id=auth.operator_id,
        token=token,
        expires_at=expires_at,
        org_id=auth.org_id,
        role=auth.role,
    )


@router.post("/logout", status_code=204, response_model=None)
async def operator_logout(
    request: Request,
    credentials: Annotated[HTTPAuthorizationCredentials, Depends(_bearer_scheme)],
) -> None:
    """
    Invalidate the current session token.

    Adds the token's jti claim to the in-process denylist so that any
    subsequent request presenting the same token receives a 401.

    Accepts expired tokens gracefully (the token is already invalid, but
    denylisting it prevents any theoretical reuse within the expiry window).
    Returns 204 on success regardless of whether the token carried a jti
    (pre-M21 tokens without jti are accepted but silently not denylisted —
    they expire naturally within the token lifetime).

    Returns 401 only if the token is structurally invalid (not a valid JWT
    or wrong token type).
    """
    payload = extract_operator_token_claims(credentials.credentials)
    if payload is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid operator token.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    jti: str | None = payload.get("jti")
    if jti:
        denylist: dict[str, datetime] = getattr(
            request.app.state, "token_denylist", {}
        )
        exp_ts = payload.get("exp")
        if exp_ts:
            exp_dt = datetime.fromtimestamp(exp_ts, tz=timezone.utc)
            now = datetime.now(timezone.utc)
            # Only denylist tokens that haven't naturally expired yet.
            # Expired tokens are already invalid; no need to track them.
            if exp_dt > now:
                denylist[jti] = exp_dt

    # 204 No Content — always, even for tokens without jti or already expired
