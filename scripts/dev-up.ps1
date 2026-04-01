# AgentLink — local dev stack startup (Windows PowerShell)
#
# Starts Postgres, applies database migrations, and prints startup
# instructions for running the API and web UI in separate terminals.
#
# Usage:
#   .\scripts\dev-up.ps1
#   .\scripts\dev-up.ps1 -Seed          # also run demo seed data
#   .\scripts\dev-up.ps1 -SeedReset     # seed, clearing existing data first
#
# Prerequisites:
#   - Docker Desktop running
#   - Python >= 3.11 with apps/api/requirements.txt installed
#   - pnpm >= 9

param(
    [switch]$Seed,
    [switch]$SeedReset
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot

Write-Host ""
Write-Host "========================================"
Write-Host "  AgentLink — local dev stack"
Write-Host "========================================"
Write-Host ""

# ---------------------------------------------------------------------------
# Step 1: Start Postgres
# ---------------------------------------------------------------------------
Write-Host "[1/4] Starting Postgres..."
docker compose -f "$repoRoot\docker-compose.dev.yml" up -d postgres
if ($LASTEXITCODE -ne 0) {
    Write-Error "Failed to start Postgres. Is Docker Desktop running?"
    exit 1
}

# ---------------------------------------------------------------------------
# Step 2: Wait for Postgres to be ready
# ---------------------------------------------------------------------------
Write-Host "[2/4] Waiting for Postgres to be ready..."
$maxAttempts = 20
$attempt = 0
$ready = $false

while ($attempt -lt $maxAttempts) {
    $attempt++
    $result = docker exec agentlink-postgres pg_isready -U agentlink 2>&1
    if ($LASTEXITCODE -eq 0) {
        $ready = $true
        break
    }
    Write-Host "  Postgres not ready yet (attempt $attempt/$maxAttempts)..."
    Start-Sleep -Seconds 2
}

if (-not $ready) {
    Write-Error "Postgres did not become ready in time. Check: docker logs agentlink-postgres"
    exit 1
}
Write-Host "  Postgres is ready."

# ---------------------------------------------------------------------------
# Step 3: Apply migrations
# ---------------------------------------------------------------------------
Write-Host "[3/4] Applying database migrations..."
Push-Location "$repoRoot\apps\api"
try {
    alembic upgrade head
    if ($LASTEXITCODE -ne 0) {
        Write-Error "alembic upgrade head failed."
        exit 1
    }
} finally {
    Pop-Location
}
Write-Host "  Migrations applied."

# ---------------------------------------------------------------------------
# Step 4: Seed demo data (optional)
# ---------------------------------------------------------------------------
if ($Seed -or $SeedReset) {
    $resetFlag = if ($SeedReset) { "--reset" } else { "" }
    Write-Host "[4/4] Seeding demo data..."
    Push-Location "$repoRoot\apps\api"
    try {
        if ($SeedReset) {
            python scripts/seed_demo.py --reset
        } else {
            python scripts/seed_demo.py
        }
        if ($LASTEXITCODE -ne 0) {
            Write-Error "Demo seed failed."
            exit 1
        }
    } finally {
        Pop-Location
    }
} else {
    Write-Host "[4/4] Skipping seed (pass -Seed or -SeedReset to seed demo data)."
}

# ---------------------------------------------------------------------------
# Ready — print next steps
# ---------------------------------------------------------------------------
Write-Host ""
Write-Host "========================================"
Write-Host "  Database is ready."
Write-Host "========================================"
Write-Host ""
Write-Host "Start the remaining services in separate PowerShell terminals:"
Write-Host ""
Write-Host "  Terminal 1 — API:"
Write-Host "    cd apps\api"
Write-Host "    uvicorn main:app --reload --host 0.0.0.0 --port 8000"
Write-Host ""
Write-Host "  Terminal 2 — Web UI:"
Write-Host "    cd apps\web"
Write-Host "    pnpm dev"
Write-Host ""
Write-Host "  Terminal 3 (optional) — Node daemon:"
Write-Host "    cd apps\node"
Write-Host "    pnpm dev"
Write-Host ""
Write-Host "Then open: http://localhost:3000"
Write-Host ""
Write-Host "Operator login:"
Write-Host "  operator_id : demo"
Write-Host "  api_key     : dev-operator-key-change-in-production"
Write-Host ""
