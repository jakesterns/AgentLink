"""
AgentLink API — /health router

Provides a minimal health check endpoint used by load balancers,
Docker health checks, and monitoring systems.
"""

from fastapi import APIRouter
from pydantic import BaseModel

router = APIRouter()


class HealthResponse(BaseModel):
    status: str
    version: str


@router.get("/health", response_model=HealthResponse)
async def health_check() -> HealthResponse:
    """
    Returns the current health of the control plane API.
    A 200 response indicates the service is up and accepting requests.
    """
    return HealthResponse(status="ok", version="0.1.0")
