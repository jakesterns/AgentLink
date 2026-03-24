# AgentLink — Security and Trust Model

> Status: Phase 1 (Milestone 1)
> This document reflects the intended model. Full implementation arrives in Phase 2.

---

## Core Security Principles

### Zero-trust by default

Nothing is shared until explicitly granted. There is no implicit trust between
any two nodes, even if they belong to the same user or organization.

Every capability, every agent, and every tool must be explicitly exposed through
policy before a remote node can access it.

### Outbound-only connectivity by default

Nodes communicate outbound to the control plane and to peers.
No inbound port exposure is required for ordinary usage.
This makes installation feasible on consumer devices without networking expertise.

### Least privilege

Access is granted at the narrowest meaningful boundary.
A user can share one research agent without exposing any other agents or tools.
An agent can be granted read-only execution without shell or file access.

### Explicit approvals

High-risk actions require explicit human approval before execution.
Examples:
- Remote execution on a new node for the first time
- Access to restricted-class artifacts
- Tool execution beyond the approved scope

### Revocable access

All links, grants, and policies must be revocable at any time.
Revocation takes effect immediately — no waiting for token expiry.

### Full auditability

Every meaningful system action produces an AuditEvent.
AuditEvents are immutable records — they are never deleted or modified.
Users can always see what happened, when, by whom, and with what outcome.

---

## Trust Assumptions

The system assumes:
- Devices may be misconfigured
- Nodes may go offline unpredictably
- Connected users may make mistakes
- Adapters may be imperfect or partially broken
- Sensitive data may exist on some nodes
- Execution permissions must be tightly scoped

The system does NOT assume:
- Nodes on the same network are trusted
- Nodes owned by the same user are trusted
- Nodes in the same organization are trusted without explicit grants

---

## Identity Model

### Node identity
Each node has:
- A stable `node_id` (UUID)
- A cryptographic key pair (Ed25519 in Phase 2)
- An enrollment state (enrolling → enrolled → active)
- Trust relationship metadata (which nodes it has accepted connections from)

Private key material is stored in OS keychain or secure local storage.
Private keys never leave the device and never enter source control.

### User identity
Each user has:
- An account identity managed by the control plane
- An optional org/team membership
- Enrollment authority over their own devices

### Agent identity
Each agent has:
- A stable `agent_id` derived from adapter type + runtime identifier
- A public AgentCard (the safe-to-share summary)
- A privacy classification controlling its visibility

---

## Permissions Model

Permissions are separable across eight dimensions:

| Dimension | Description |
|---|---|
| Node visibility | Whether a node is discoverable by a remote node |
| Agent visibility | Whether an agent's card is shared with a remote node |
| Tool usage | Which capability categories can be invoked |
| Execution mode | Read-only inference vs. action-capable execution |
| Artifact egress | What artifacts can leave the producing node |
| Quotas | Per-node, per-user rate limits |
| Approval gates | Actions requiring explicit human approval |
| Time bounds | Time-limited or session-scoped grants |

### Example permission combinations

```
"Share my research agent only, no shell access":
  Policy { allow_discovery: true, rules: [
    { resource_type: "agent", resource_ids: ["agent-abc"], effect: "allow" },
    { resource_type: "tool", capability_categories: ["shell_tooling"], effect: "deny" }
  ]}

"Allow read-only inference, no action execution":
  Policy { allow_action_execution: false, ... }

"Allow access for the next 24 hours only":
  PolicyRule { effect: "allow", expires_at: "2026-03-13T12:00:00Z" }

"Require approval for any remote execution":
  PolicyRule { effect: "require_approval" }
```

---

## Privacy Classification

Four privacy classes control data sharing behavior:

| Class | Description |
|---|---|
| `public` | Freely shareable with any linked node |
| `internal` | Shareable within an org or trusted circle |
| `confidential` | Requires explicit per-peer approval before sharing |
| `restricted` | Never leaves the originating node |

Privacy classes apply to: nodes, agents, tasks, and artifacts.

The policy engine enforces that no resource exceeds the `max_privacy_class`
set in the active policy for a given relationship.

---

## Data Handling

Sensitive artifacts must not be unnecessarily routed through central infrastructure.

Preferred routing order:
1. Local execution — data never leaves the device
2. Direct peer transfer — data goes node-to-node without touching the control plane
3. Controlled relay fallback — only when direct connectivity is unavailable
4. Central storage — only where strictly required and explicitly authorized

---

## Audit Trail

Every AuditEvent captures:
- `event_id` — unique, immutable
- `action` — what happened (from the AuditAction enum)
- `actor_id` and `actor_type` — who did it
- `resource_id` and `resource_type` — what was affected
- `outcome` — success | denied | error
- `occurred_at` — ISO 8601 timestamp
- `correlation_id` — links related events in a chain

AuditEvents are:
- Written immediately when actions occur
- Never deleted or modified
- Available locally on the node and queryable via the control plane
- Exportable for compliance or review

---

## Phase 2 Security TODO

The following security mechanisms are deferred to Phase 2 (Milestone 2):

- [ ] Ed25519 key pair generation at enrollment
- [ ] Private key storage in OS keychain (macOS Keychain, Windows DPAPI, Linux libsecret)
- [ ] JWT-based node authentication with the control plane
- [ ] Short-lived token rotation
- [ ] TLS for all inter-node communication
- [ ] Enrollment token flow with expiry
- [ ] Full policy engine implementation
