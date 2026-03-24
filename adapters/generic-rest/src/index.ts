/**
 * @agentlink/adapter-generic-rest
 *
 * AgentLink adapter for any agent-like service reachable over REST.
 *
 * Usage:
 *
 *   import { GenericRestAdapter } from "@agentlink/adapter-generic-rest";
 *
 *   const adapter = new GenericRestAdapter();
 *   await adapter.initialize({
 *     baseUrl: "https://my-agent.example.com/api",
 *     agentMetadata: {
 *       display_name: "My Research Agent",
 *       supported_task_categories: ["research"],
 *     },
 *   });
 *
 * See docs/adapters/adapter-guide.md for the full adapter lifecycle.
 */

export { GenericRestAdapter } from "./adapter";
export type { GenericRestAdapterConfig } from "./adapter";
