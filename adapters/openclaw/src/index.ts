/**
 * @agentlink/adapter-openclaw
 *
 * AgentLink adapter for the OpenClaw agent runtime.
 *
 * Usage in node adapter loader:
 *
 *   import { OpenClawAdapter } from "@agentlink/adapter-openclaw";
 *
 *   const adapter = new OpenClawAdapter();
 *   await adapter.initialize({
 *     baseUrl: process.env.OPENCLAW_BASE_URL ?? "http://localhost:8080",
 *   });
 *
 * See docs/adapters/adapter-guide.md for the full adapter lifecycle.
 */

export { OpenClawAdapter } from "./adapter";
export type { OpenClawAdapterConfig } from "./adapter";
