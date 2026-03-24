# @agentlink/adapter-generic-rest

AgentLink adapter for any agent-like service reachable over HTTP/REST.

This adapter allows any service that can accept a JSON task payload and
return a JSON result to participate in the AgentLink network, without
requiring a dedicated adapter package.

## Status

**Phase 1 stub.** Full implementation planned for Phase 7 (Milestone 7).

## Configuration

| Field | Description | Required |
|---|---|---|
| `baseUrl` | Base URL of the remote agent | Yes |
| `bearerToken` | Optional bearer token for auth | No |
| `agentMetadata` | Manually declared agent info | No |
| `timeoutMs` | Request timeout (default: 30000ms) | No |

## Usage

```ts
import { GenericRestAdapter } from "@agentlink/adapter-generic-rest";

const adapter = new GenericRestAdapter();
await adapter.initialize({
  baseUrl: "https://my-agent.example.com/api",
  agentMetadata: {
    display_name: "My Research Agent",
    supported_task_categories: ["research"],
  },
});
```

## What needs to be implemented (Phase 7)

- [ ] `discoverAgents()` — GET `/agent-card` or use config metadata
- [ ] `executeTask()` — POST task payload, map response to Artifacts
- [ ] Health check — GET `/health` or HEAD check
- [ ] Streaming support — optional SSE for long-running tasks

## Adapter contract

Implements `AdapterBase` from `@agentlink/protocol`.
See [docs/adapters/adapter-guide.md](../../docs/adapters/adapter-guide.md).
