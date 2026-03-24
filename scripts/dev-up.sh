#!/usr/bin/env bash
# AgentLink — dev-up.sh
#
# Start the local development stack.
#
# This script starts:
#   1. Postgres and Redis via docker-compose
#   2. The FastAPI control plane
#   3. The Next.js web dashboard
#   4. The node daemon
#
# For most development, you'll want to run each service in a separate terminal.
# This script is a convenience wrapper for starting everything at once.
#
# Usage: bash scripts/dev-up.sh
# Or:    make dev-up (if Makefile target exists)

set -euo pipefail

echo ""
echo "AgentLink — starting local dev stack..."
echo ""

# ─────────────────────────────────────────────
# 1. Start infrastructure (Postgres + Redis)
# ─────────────────────────────────────────────
echo "Starting Postgres and Redis..."
docker compose -f docker-compose.dev.yml up -d postgres redis
echo "✅  Postgres and Redis started."
echo ""

# ─────────────────────────────────────────────
# 2. Wait for Postgres to be ready
# ─────────────────────────────────────────────
echo "Waiting for Postgres to be ready..."
for i in {1..20}; do
  if docker compose -f docker-compose.dev.yml exec -T postgres \
      pg_isready -U agentlink &>/dev/null; then
    echo "✅  Postgres ready."
    break
  fi
  if [ "$i" -eq 20 ]; then
    echo "❌  Postgres did not become ready in time."
    exit 1
  fi
  sleep 1
done
echo ""

echo "Dev infrastructure is up."
echo ""
echo "To start the application services, open separate terminals and run:"
echo ""
echo "  Terminal 1 (API):   make api-dev"
echo "  Terminal 2 (Web):   cd apps/web && pnpm dev"
echo "  Terminal 3 (Node):  cd apps/node && pnpm dev"
echo ""
