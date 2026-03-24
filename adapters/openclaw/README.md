# @agentlink/adapter-openclaw

AgentLink adapter for the [OpenClaw](https://openclaw.example) agent runtime.

This adapter allows AgentLink nodes to discover and interact with
locally-running OpenClaw agents.

## Status

**Phase 1 stub.** The adapter compiles and satisfies the `AdapterBase` interface.
Full runtime integration is planned for Phase 3 (Milestone 3).

## Configuration

| Variable | Description | Default |
|---|---|---|
| `OPENCLAW_BASE_URL` | Base URL of the local OpenClaw instance | `http://localhost:8080` |

## Usage

```ts
import { OpenClawAdapter } from "@agentlink/adapter-openclaw";

const adapter = new OpenClawAdapter();
await adapter.initialize({
  baseUrl: process.env.OPENCLAW_BASE_URL ?? "http://localhost:8080",
});

const agents = await adapter.discoverAgents();
```

## What needs to be implemented (Phase 3)

- [ ] `discoverAgents()` — Requires knowing OpenClaw's agent discovery API
- [ ] `executeTask()` — Requires knowing OpenClaw's task submission API
- [ ] Health check — Ping OpenClaw runtime on init and `getHealth()`
- [ ] Authentication — API key or local socket auth

## Adapter contract

This adapter implements `AdapterBase` from `@agentlink/protocol`.
See [docs/adapters/adapter-guide.md](../../docs/adapters/adapter-guide.md) for the full guide.
