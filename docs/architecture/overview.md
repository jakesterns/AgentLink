# AgentLink — Architecture Overview

> Status: Phase 1 (Milestone 1 — Monorepo Scaffold)
> Protocol version: 0.1.0

---

## System Layers

AgentLink is built as three cooperating layers:

```
┌─────────────────────────────────────────────┐
│               AgentLink Web                 │
│   Dashboard · Approvals · Settings · Logs   │
│           apps/web  (Next.js)               │
└────────────────────┬────────────────────────┘
                     │ HTTP / REST
                     ▼
┌─────────────────────────────────────────────┐
│          AgentLink Control Plane            │
│  Auth · Registry · Policy · Task Metadata   │
│  Presence · Audit · Org/Team Management     │
│           apps/api  (FastAPI)               │
└──────────────┬──────────────────────────────┘
               │ WebSocket + REST
       ┌───────┴────────┐
       ▼                ▼
┌─────────────┐  ┌─────────────┐
│  Node A     │  │  Node B     │
│  apps/node  │  │  apps/node  │
│  (TypeScript│  │  (TypeScript│
│  daemon)    │  │  daemon)    │
└──────┬──────┘  └──────┬──────┘
       │                │
       ▼                ▼
  ┌─────────┐      ┌──────────────┐
  │OpenClaw │      │Generic REST  │
  │Adapter  │      │Adapter       │
  └─────────┘      └──────────────┘
```

### Layer 1: Edge Node (`apps/node`)

The node is the local-first execution runtime installed on each user's device.

**Responsibilities:**
- Local identity management (node_id + key material)
- Secure enrollment with the control plane
- Loading and managing runtime adapters
- Capability discovery and publication
- Local policy enforcement
- Task routing decisions (local vs. remote)
- Task execution via adapters
- Artifact lifecycle management
- Heartbeat emission
- Local audit log

**Key principle:** The node must function even when the control plane is unreachable.
Local execution must not require a live control plane connection.

---

### Layer 2: Control Plane (`apps/api`)

The control plane coordinates identity, trust, and metadata across the network.

**Responsibilities:**
- Account and organization management
- Node registration and enrollment
- Node and agent registry
- Invite and trust link flows
- Policy persistence and template management
- Presence and connectivity state
- Task metadata coordination
- Audit log ingestion and querying
- Relay fallback coordination

**Key principle:** The control plane must never be a mandatory data-path for
all task content. It manages metadata and coordination, not task payloads.

---

### Layer 3: Adapters

Adapters make the system runtime-agnostic.

**Responsibilities:**
- Discover agents in external runtimes
- Map runtime-specific concepts to AgentLink primitives
- Translate task requests and results
- Expose capabilities in a normalized form
- Handle adapter-specific auth and transport
- Fail in isolation — adapter errors must not crash the node

**Adapters (Phase 1 stubs):**
- `adapters/openclaw/` — OpenClaw runtime adapter
- `adapters/generic-rest/` — Generic REST agent adapter

**Adapter contract:** All adapters implement `AdapterBase` from `@agentlink/protocol`.

---

## Package Dependency Graph

```
packages/protocol      ← zero external deps, the shared contract
    ↑
packages/config        ← no protocol dependency
    ↑
packages/utils         ← depends on protocol
    ↑
adapters/openclaw      ← depends on protocol + utils
adapters/generic-rest  ← depends on protocol + utils
apps/node              ← depends on protocol + config + utils
apps/web               ← depends on protocol
apps/api               ← Python, manually mirrors protocol types
```

---

## Domain Model

Eight core primitives normalize the entire system:

| Primitive | Description |
|---|---|
| **Node** | An installed AgentLink runtime on a device |
| **Agent** | A discoverable execution entity exposed by an adapter |
| **Capability** | A structured declaration of what a node/agent can do |
| **Task** | A routable unit of work |
| **Message** | A protocol-level coordination object |
| **Artifact** | A produced output from a task |
| **Policy** | A rule set governing access and execution |
| **AuditEvent** | An immutable record of a meaningful system action |

All types are defined in `packages/protocol/src/`.

---

## Data Flow: Task Lifecycle

```
1. User/Agent creates task
        │
        ▼
2. Task normalized into Task envelope
        │
        ▼
3. Routing decision
   - Match required capabilities
   - Apply trust + privacy policies
   - Select target node
        │
        ▼
4. Approval check (if policy requires)
        │
        ▼
5. Dispatch to target node
        │
        ▼
6. Target node delegates to adapter
        │
        ▼
7. Adapter executes in runtime (OpenClaw, REST, etc.)
        │
        ▼
8. Progress updates streamed back
        │
        ▼
9. Result packaged as Artifact(s)
        │
        ▼
10. AuditEvent recorded
        │
        ▼
11. Task reaches terminal state (completed | failed | cancelled)
```

---

## Security Model

See [docs/security/trust-model.md](../security/trust-model.md) for the full security model.

Key security properties at the architecture level:
- **Zero-trust by default** — nothing shared until explicitly granted
- **Outbound-only node connectivity** — no mandatory inbound port exposure
- **Adapter isolation** — adapter failures cannot affect other adapters
- **Local policy enforcement** — policy is evaluated on the node, not only in the cloud
- **Audit trail** — every meaningful action is recorded

---

## Monorepo Structure

```
agentlink/
├─ apps/
│  ├─ web/        Next.js dashboard
│  ├─ api/        FastAPI control plane (Python)
│  └─ node/       Local node daemon (TypeScript)
├─ packages/
│  ├─ protocol/   Shared types, enums, interfaces — THE SHARED CONTRACT
│  ├─ config/     Config loading utilities
│  └─ utils/      Shared utility functions
├─ adapters/
│  ├─ openclaw/        OpenClaw runtime adapter
│  └─ generic-rest/    Generic REST agent adapter
├─ docs/
│  ├─ architecture/    This file and related architecture docs
│  ├─ security/        Security and trust model
│  └─ adapters/        Adapter development guide
├─ scripts/       Developer scripts
├─ infra/         Docker and infrastructure configs
└─ README.md      Source of truth for product vision and architecture
```

---

## Implementation Milestones

| Milestone | Status | Description |
|---|---|---|
| 1 — Monorepo & Protocol Skeleton | ✅ In Progress | This document |
| 2 — Local Node Enrollment | ⬜ Planned | Identity, API registration, heartbeat |
| 3 — OpenClaw Adapter | ⬜ Planned | Runtime discovery, agent cards, capability mapping |
| 4 — Link Two Nodes | ⬜ Planned | Invite flow, trust approval, linked-node visibility |
| 5 — Remote Task Dispatch | ⬜ Planned | Routing, execution, structured results |
| 6 — Audit and Approvals | ⬜ Planned | Approval requests, policy enforcement, audit surfaces |
| 7 — Generic Adapter Support | ⬜ Planned | Generic REST adapter, interoperability demo |
