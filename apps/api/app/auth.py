"""
AgentLink API — authentication and RBAC

Provides three independent auth mechanisms:

1. Node auth (JWT)
   - JWT signed with HS256, sub=node_id, type="node_session"
   - Issued at enrollment; used for heartbeat, claim, and result endpoints.
   - Dependency: require_node_auth → returns verified node_id

2. Operator auth (JWT session)  [M7, M21, Phase 4]
   - Operator calls POST /operator/login with their operator_id + api_key.
   - API validates api_key, then issues a short-lived JWT with:
     sub=operator_id, type="operator_session", jti=<uuid>,
     org_id=<default_org>, role=<membership_role>
   - Dependency: require_operator_auth → decodes JWT, checks denylist, returns OperatorContext
   - Token expiry controlled by OPERATOR_TOKEN_EXPIRE_HOURS (default: 8h).

3. RBAC permission checking (Phase 4)
   - require_role(min_role) → dependency that checks the operator's role
   - Roles: owner > admin > operator > viewer
   - Scoped per organization via org_id claim in JWT

Conceptual separation:
  - Node auth identifies a specific machine enrolled in the network.
  - Operator auth identifies a human taking control-plane actions.
  - RBAC checks ensure the operator has sufficient privileges for the action.

TODO (post-MVP hardening):
  - Switch node auth to RS256 (RSA) or EdDSA once node key signing lands.
  - Add node token revocation (store revoked jti claims in Redis).
  - Move operator denylist to Redis for multi-instance support.
"""

import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Annotated

import jwt
from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from .settings import settings


# ── RBAC ─────────────────────────────────────────────────────────────────────

ROLE_HIERARCHY = {"owner": 0, "admin": 1, "operator": 2, "viewer": 3}


@dataclass(frozen=True)
class OperatorContext:
    """Authenticated operator identity with org/role context."""
    operator_id: str
    org_id: str
    role: str

    def has_role(self, min_role: str) -> bool:
        """True if this operator's role is at least as privileged as min_role."""
        return ROLE_HIERARCHY.get(self.role, 99) <= ROLE_HIERARCHY.get(min_role, 99)

_ALGORITHM = "HS256"
_NODE_TOKEN_TYPE = "node_session"
_OPERATOR_TOKEN_TYPE = "operator_session"

_bearer_scheme = HTTPBearer(auto_error=True)
_bearer_scheme_optional = HTTPBearer(auto_error=False)


# ── Node auth ─────────────────────────────────────────────────────────────────


def create_node_token(node_id: str) -> tuple[str, datetime]:
    """
    Issue a signed JWT for a node session.

    Returns:
        (token_string, expires_at_utc)
    """
    now = datetime.now(timezone.utc)
    expires_at = now + timedelta(days=settings.node_token_expire_days)

    payload = {
        "sub": node_id,
        "type": _NODE_TOKEN_TYPE,
        "iat": now,
        "exp": expires_at,
    }

    token = jwt.encode(payload, settings.api_secret_key, algorithm=_ALGORITHM)
    return token, expires_at


def decode_node_token(token: str) -> str:
    """
    Decode and validate a node JWT.

    Returns the node_id (sub claim) on success.
    Raises HTTPException 401 on any validation failure.

    Public so the WS router can validate tokens passed as query params
    (WebSocket handshake cannot set Authorization headers).
    """
    try:
        payload = jwt.decode(
            token,
            settings.api_secret_key,
            algorithms=[_ALGORITHM],
        )
    except jwt.ExpiredSignatureError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token has expired",
            headers={"WWW-Authenticate": "Bearer"},
        )
    except jwt.InvalidTokenError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=f"Invalid token: {exc}",
            headers={"WWW-Authenticate": "Bearer"},
        )

    if payload.get("type") != _NODE_TOKEN_TYPE:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid token type",
            headers={"WWW-Authenticate": "Bearer"},
        )

    node_id: str | None = payload.get("sub")
    if not node_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token missing required claims",
            headers={"WWW-Authenticate": "Bearer"},
        )

    return node_id


def require_node_auth(
    credentials: Annotated[HTTPAuthorizationCredentials, Depends(_bearer_scheme)],
) -> str:
    """
    FastAPI dependency: extract and validate the node Bearer JWT.

    Returns the authenticated node_id.
    Raises 401 if the token is absent, malformed, or expired.

    Usage:
        @router.post("/{node_id}/heartbeat")
        async def heartbeat(
            node_id: str,
            auth_node_id: str = Depends(require_node_auth),
        ):
            ...
    """
    return decode_node_token(credentials.credentials)


# ── Operator auth ─────────────────────────────────────────────────────────────


def create_operator_token(
    operator_id: str,
    org_id: str = "default",
    role: str = "owner",
) -> tuple[str, datetime]:
    """
    Issue a signed JWT for an operator session.

    Called by POST /operator/login and POST /operator/refresh.
    Each token gets a unique jti claim (UUID4 hex) used for denylist revocation (M21).
    Phase 4: includes org_id and role claims for RBAC.

    Returns:
        (token_string, expires_at_utc)
    """
    now = datetime.now(timezone.utc)
    expires_at = now + timedelta(hours=settings.operator_token_expire_hours)

    payload = {
        "sub": operator_id,
        "type": _OPERATOR_TOKEN_TYPE,
        "iat": now,
        "exp": expires_at,
        "jti": uuid.uuid4().hex,
        "org_id": org_id,
        "role": role,
    }

    token = jwt.encode(payload, settings.api_secret_key, algorithm=_ALGORITHM)
    return token, expires_at


def extract_operator_token_claims(token: str) -> dict | None:
    """
    Attempt to decode an operator JWT without raising on expiry.

    Returns the raw payload dict if the token is structurally valid and of
    the correct type, or None otherwise.

    Used exclusively by POST /operator/logout to extract the jti claim from
    a token that may already be expired (so we can still denylist it gracefully).
    NOT a general-purpose auth check — use require_operator_auth for that.
    """
    try:
        payload = jwt.decode(
            token,
            settings.api_secret_key,
            algorithms=[_ALGORITHM],
            options={"verify_exp": False},  # lenient: accept expired tokens for logout
        )
    except jwt.InvalidTokenError:
        return None

    if payload.get("type") != _OPERATOR_TOKEN_TYPE:
        return None

    return payload


def _decode_operator_token(
    token: str,
    denylist: dict[str, datetime] | None = None,
) -> OperatorContext:
    """
    Decode and validate an operator session JWT.

    Returns an OperatorContext with operator_id, org_id, and role.
    Raises HTTPException 401 on any validation failure, including if the
    token's jti is present in the denylist (M21 revocation).

    If denylist is provided, also lazily prunes expired entries from it.
    """
    # Lazy denylist pruning (M21): remove entries whose tokens have already expired
    if denylist is not None:
        now_for_prune = datetime.now(timezone.utc)
        expired_jtis = [j for j, exp in denylist.items() if exp <= now_for_prune]
        for j in expired_jtis:
            del denylist[j]

    try:
        payload = jwt.decode(
            token,
            settings.api_secret_key,
            algorithms=[_ALGORITHM],
        )
    except jwt.ExpiredSignatureError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Operator session expired — please log in again.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    except jwt.InvalidTokenError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=f"Invalid operator token: {exc}",
            headers={"WWW-Authenticate": "Bearer"},
        )

    if payload.get("type") != _OPERATOR_TOKEN_TYPE:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid token type — operator session token required.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    operator_id: str | None = payload.get("sub")
    if not operator_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token missing required claims",
            headers={"WWW-Authenticate": "Bearer"},
        )

    # Denylist check (M21): reject tokens that have been explicitly revoked via logout
    jti: str | None = payload.get("jti")
    if denylist is not None and jti and jti in denylist:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Operator session has been revoked — please log in again.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    # Phase 4: extract org/role claims with backward-compatible defaults
    org_id = payload.get("org_id", "default")
    role = payload.get("role", "owner")

    return OperatorContext(operator_id=operator_id, org_id=org_id, role=role)


def require_operator_auth(
    request: Request,
    credentials: Annotated[HTTPAuthorizationCredentials, Depends(_bearer_scheme)],
) -> OperatorContext:
    """
    FastAPI dependency: extract and validate the operator session JWT.

    Returns an OperatorContext with operator_id, org_id, and role.
    Raises 401 if the token is absent, malformed, expired, wrong type, or
    has been revoked via POST /operator/logout (M21 denylist check).

    Obtain a token via POST /operator/login.
    Refresh before expiry via POST /operator/refresh.

    Usage:
        @router.post("/{task_id}/approve")
        async def approve_task(
            task_id: str,
            auth: OperatorContext = Depends(require_operator_auth),
        ):
            ...
    """
    denylist: dict[str, datetime] = getattr(request.app.state, "token_denylist", {})
    return _decode_operator_token(credentials.credentials, denylist)


def optional_operator_auth(
    request: Request,
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer_scheme_optional)] = None,
) -> OperatorContext | None:
    """
    FastAPI dependency: optionally extract operator context from Bearer JWT.
    Returns None if no token is provided (does not 401).
    Returns OperatorContext if a valid token is provided.
    Raises 401 only if a token IS provided but is invalid/expired/revoked.
    """
    if credentials is None:
        return None
    denylist: dict[str, datetime] = getattr(request.app.state, "token_denylist", {})
    return _decode_operator_token(credentials.credentials, denylist)


def require_auth_or_demo(
    request: Request,
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer_scheme_optional)] = None,
) -> OperatorContext | None:
    """
    FastAPI dependency: require auth when REQUIRE_AUTH_FOR_READS=True (default).
    In demo mode (REQUIRE_AUTH_FOR_READS=False), allows unauthenticated access.

    - Production: 401 if no token provided. Returns OperatorContext.
    - Demo mode: returns None if no token. If a token is provided, attempts to
      decode it as an operator token; returns None on failure (node tokens, etc.).
    """
    if credentials is not None:
        denylist: dict[str, datetime] = getattr(request.app.state, "token_denylist", {})
        if settings.require_auth_for_reads:
            # Production: strict — any token must be a valid operator token
            return _decode_operator_token(credentials.credentials, denylist)
        else:
            # Demo mode: best-effort — try operator decode, ignore failures
            try:
                return _decode_operator_token(credentials.credentials, denylist)
            except HTTPException:
                return None

    if settings.require_auth_for_reads:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required. Log in via POST /operator/login.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return None


def require_role(min_role: str):
    """
    Factory for a FastAPI dependency that enforces a minimum RBAC role.

    Usage:
        @router.post("/admin-action")
        async def admin_action(
            auth: OperatorContext = Depends(require_role("admin")),
        ):
            ...
    """
    def _check(
        auth: Annotated[OperatorContext, Depends(require_operator_auth)],
    ) -> OperatorContext:
        if not auth.has_role(min_role):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Requires at least '{min_role}' role. Your role: '{auth.role}'.",
            )
        return auth
    return _check
