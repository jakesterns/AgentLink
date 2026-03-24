# AgentLink — Adapter Development Guide

This guide explains how to create a new adapter for the AgentLink platform.

Adapters are how AgentLink connects to external agent runtimes — OpenClaw,
LangGraph, REST agents, WebSocket agents, and any other system.

---

## What is an adapter?

An adapter is a TypeScript package that:
1. Implements the `AdapterBase` interface from `@agentlink/protocol`
2. Discovers agents in an external runtime
3. Translates task requests into runtime-specific calls
4. Returns normalized `Artifact` objects as results

Adapters live in `adapters/<runtime-name>/` and are loaded by the node daemon.

---

## The AdapterBase interface

Every adapter must implement this interface (from `packages/protocol/src/adapter.ts`):

```ts
interface AdapterBase {
  readonly type: RuntimeType;       // Which runtime this adapter supports
  readonly version: string;          // Adapter semantic version

  initialize(config: unknown): Promise<void>;
  discoverAgents(): Promise<Agent[]>;
  executeTask(task: Task): Promise<Artifact[]>;
  getHealth(): Promise<AdapterHealth>;
  shutdown(): Promise<void>;
}
```

---

## Creating a new adapter

### Step 1: Create the package

```
adapters/
└─ my-runtime/
   ├─ package.json         name: "@agentlink/adapter-my-runtime"
   ├─ tsconfig.json        extends ../../tsconfig.base.json
   ├─ README.md
   └─ src/
      ├─ adapter.ts        implements AdapterBase
      └─ index.ts          exports the adapter class
```

### Step 2: Implement `initialize(config)`

Accept a typed config object. Validate it. Establish connectivity to the runtime.

```ts
async initialize(config: unknown): Promise<void> {
  this.config = config as MyRuntimeConfig;
  // Verify connectivity to runtime here
}
```

### Step 3: Implement `discoverAgents()`

Return a list of normalized `Agent` objects discovered in the runtime.

Map every runtime-specific concept into AgentLink primitives:
- Runtime agent ID → `agent_id` (prefix with adapter type for uniqueness)
- Runtime capabilities → `Capability[]` with `CapabilityCategory` values
- Runtime status → `AgentStatus`

```ts
async discoverAgents(): Promise<Agent[]> {
  const runtimeAgents = await fetchFromRuntime("/agents");
  return runtimeAgents.map(a => mapToAgentLinkAgent(a, this.config.nodeId));
}
```

### Step 4: Implement `executeTask(task)`

Translate the `Task` into a runtime call and return `Artifact[]`.

```ts
async executeTask(task: Task): Promise<Artifact[]> {
  const result = await callRuntime(task.payload.instruction);
  return [{
    artifact_id: generateId(),
    task_id: task.task_id,
    produced_by_node_id: task.target_node_id!,
    artifact_type: ArtifactType.Text,
    payload: result.output,
    privacy_class: task.privacy_class,
    created_at: nowIso(),
  }];
}
```

### Step 5: Implement `getHealth()`

Return the adapter's current health status.

```ts
async getHealth(): Promise<AdapterHealth> {
  try {
    await pingRuntime();
    return { status: AgentStatus.Available, checked_at: nowIso() };
  } catch {
    return { status: AgentStatus.Error, detail: "Runtime unreachable", checked_at: nowIso() };
  }
}
```

### Step 6: Implement `shutdown()`

Clean up connections, timers, and any resources the adapter holds.

---

## Rules for adapters

| Rule | Reason |
|---|---|
| Never import from other adapters | Adapters must be isolated |
| Never throw uncaught errors | Wrap all errors in `AdapterError` |
| Never leak runtime-specific types into protocol code | Adapters translate; protocol stays generic |
| Always declare your RuntimeType | Required by the node's adapter loader |
| Log with `createLogger("adapter:your-name")` | Structured, consistent logs |
| Load config from constructor, not from env directly | Makes the adapter testable |

---

## Using AdapterError

All adapter errors must use `AdapterError` from `@agentlink/protocol`:

```ts
import { AdapterError, RuntimeType } from "@agentlink/protocol";

throw new AdapterError(
  "DISCOVERY_FAILED",          // code — machine-readable
  "Could not reach runtime",   // message — human-readable
  RuntimeType.MyRuntime,       // adapterType
  { url: this.config.baseUrl } // detail — optional context
);
```

The node daemon catches `AdapterError` and handles adapter failures gracefully.
A failing adapter must not crash the node or affect other adapters.

---

## Registering your adapter with the node

TODO (Phase 2): The node will have an adapter loader that scans for
installed adapters and calls `initialize()` on startup.
Until then, adapters are registered manually in `apps/node/src/index.ts`.

---

## Existing adapters

| Package | Runtime | Status |
|---|---|---|
| `@agentlink/adapter-openclaw` | OpenClaw | Phase 1 stub |
| `@agentlink/adapter-generic-rest` | Any REST API | Phase 1 stub |

---

## Resources

- `packages/protocol/src/adapter.ts` — `AdapterBase` interface and `AdapterError`
- `packages/protocol/src/enums.ts` — `RuntimeType`, `AgentStatus`, `CapabilityCategory`
- `packages/protocol/src/agent.ts` — `Agent` and `AgentCard` types
- `packages/protocol/src/artifact.ts` — `Artifact` type
- `adapters/openclaw/src/adapter.ts` — Reference stub implementation
