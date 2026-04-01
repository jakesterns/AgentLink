/**
 * @agentlink/protocol
 *
 * The canonical shared protocol package for AgentLink.
 *
 * This package defines all shared types, enums, interfaces, and
 * domain models used across the AgentLink system. It is a zero-
 * dependency pure TypeScript package.
 *
 * All AgentLink apps, adapters, and SDKs must import domain types
 * from this package — never redefine them locally.
 *
 * Protocol version: 0.1.0
 */

// Enumerations — import these for all status, type, and category values
export * from "./enums";

// Domain models
export * from "./capability";
export * from "./node";
export * from "./agent";
export * from "./artifact";
export * from "./policy";
export * from "./task";
export * from "./message";
export * from "./audit";
export * from "./heartbeat";

// Adapter contract — implement this to add a new runtime
export * from "./adapter";

// Organization / membership / invite / trust-link types (Phase 4)
export * from "./org";

// Real-time WebSocket message types (M8)
export * from "./ws";

/** The current version of the AgentLink protocol. */
export const PROTOCOL_VERSION = "0.1.0" as const;
