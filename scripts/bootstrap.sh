#!/usr/bin/env bash
# AgentLink — bootstrap.sh
#
# First-time developer environment setup.
# Run once after cloning the repository.
#
# Usage: bash scripts/bootstrap.sh

set -euo pipefail

echo ""
echo "╔══════════════════════════════════════╗"
echo "║  AgentLink — Developer Bootstrap     ║"
echo "╚══════════════════════════════════════╝"
echo ""

# ─────────────────────────────────────────────
# Check prerequisites
# ─────────────────────────────────────────────
check_command() {
  if ! command -v "$1" &>/dev/null; then
    echo "❌  $1 is required but not installed."
    echo "    Please install $1 and re-run this script."
    exit 1
  fi
  echo "✅  $1 found: $(command -v "$1")"
}

echo "Checking prerequisites..."
check_command node
check_command pnpm
check_command python3
check_command docker
check_command git

echo ""

# ─────────────────────────────────────────────
# Check versions
# ─────────────────────────────────────────────
NODE_VERSION=$(node --version | sed 's/v//')
NODE_MAJOR=$(echo "$NODE_VERSION" | cut -d. -f1)
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "❌  Node.js >= 20 required (found v${NODE_VERSION})"
  exit 1
fi

echo ""

# ─────────────────────────────────────────────
# .env file
# ─────────────────────────────────────────────
if [ ! -f ".env" ]; then
  echo "Creating .env from .env.example..."
  cp .env.example .env
  echo "✅  .env created — please review and update values before starting."
else
  echo "ℹ️   .env already exists — skipping."
fi

echo ""

# ─────────────────────────────────────────────
# JS/TS dependencies
# ─────────────────────────────────────────────
echo "Installing JS/TS dependencies (pnpm)..."
pnpm install
echo "✅  pnpm install complete."

echo ""

# ─────────────────────────────────────────────
# Python API dependencies
# ─────────────────────────────────────────────
echo "Installing Python dependencies (apps/api)..."
python3 -m pip install -r apps/api/requirements.txt
echo "✅  Python dependencies installed."

echo ""

# ─────────────────────────────────────────────
# AgentLink local state directory
# ─────────────────────────────────────────────
AGENTLINK_DIR="${HOME}/.agentlink"
if [ ! -d "${AGENTLINK_DIR}" ]; then
  echo "Creating ~/.agentlink directory..."
  mkdir -p "${AGENTLINK_DIR}/config"
  mkdir -p "${AGENTLINK_DIR}/secrets"
  mkdir -p "${AGENTLINK_DIR}/logs"
  mkdir -p "${AGENTLINK_DIR}/cache"
  mkdir -p "${AGENTLINK_DIR}/artifacts"
  mkdir -p "${AGENTLINK_DIR}/runtime"
  echo "✅  ~/.agentlink created."
else
  echo "ℹ️   ~/.agentlink already exists — skipping."
fi

echo ""
echo "╔══════════════════════════════════════════════════════╗"
echo "║  Bootstrap complete!                                 ║"
echo "║                                                      ║"
echo "║  Next steps:                                         ║"
echo "║    1. Review and update .env                         ║"
echo "║    2. Run: make docker-up   (start Postgres + Redis) ║"
echo "║    3. Run: make dev         (start all TS apps)      ║"
echo "║    4. Run: make api-dev     (start FastAPI)          ║"
echo "╚══════════════════════════════════════════════════════╝"
echo ""
