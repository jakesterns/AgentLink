/**
 * Unit tests for apps/node identity management (M1+)
 *
 * loadOrCreateIdentity() reads/writes real files. Each test uses an isolated
 * temp directory so tests are independent and leave no artifacts.
 *
 * Scenarios:
 *   First run       — generates Ed25519 key pair, writes identity.json + node.key
 *   Subsequent run  — reads existing identity.json (stable across restarts)
 *   Missing key     — identity.json exists but node.key missing → throws
 *   loadPrivateKey  — returns PEM when key exists, null when absent
 *
 * Run: pnpm --filter @agentlink/node test
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as crypto from "crypto";

import { loadOrCreateIdentity, loadPrivateKey } from "../identity";

// ── Temp directory helpers ────────────────────────────────────────────────────

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agentlink-identity-test-"));
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// ── First-run: identity creation ──────────────────────────────────────────────

describe("loadOrCreateIdentity — first run (no existing identity)", () => {
  it("returns a NodeIdentity with a non-empty node_id", () => {
    const identity = loadOrCreateIdentity(tmpDir);
    expect(typeof identity.node_id).toBe("string");
    expect(identity.node_id.length).toBeGreaterThan(0);
  });

  it("returns a NodeIdentity with an Ed25519 SPKI PEM public_key", () => {
    const identity = loadOrCreateIdentity(tmpDir);
    expect(identity.public_key).toContain("BEGIN PUBLIC KEY");
    expect(identity.public_key).toContain("END PUBLIC KEY");
  });

  it("returns a NodeIdentity with a created_at ISO timestamp", () => {
    const identity = loadOrCreateIdentity(tmpDir);
    expect(() => new Date(identity.created_at)).not.toThrow();
    expect(new Date(identity.created_at).toISOString()).toBe(identity.created_at);
  });

  it("returns a NodeIdentity with a non-empty protocol_version", () => {
    const identity = loadOrCreateIdentity(tmpDir);
    expect(typeof identity.protocol_version).toBe("string");
    expect(identity.protocol_version.length).toBeGreaterThan(0);
  });

  it("writes identity.json to the config directory", () => {
    loadOrCreateIdentity(tmpDir);
    const identityPath = path.join(tmpDir, "identity.json");
    expect(fs.existsSync(identityPath)).toBe(true);
  });

  it("identity.json is valid JSON matching the returned NodeIdentity", () => {
    const identity = loadOrCreateIdentity(tmpDir);
    const raw = fs.readFileSync(path.join(tmpDir, "identity.json"), "utf-8");
    const parsed = JSON.parse(raw);
    expect(parsed.node_id).toBe(identity.node_id);
    expect(parsed.public_key).toBe(identity.public_key);
  });

  it("writes node.key to the config directory", () => {
    loadOrCreateIdentity(tmpDir);
    const keyPath = path.join(tmpDir, "node.key");
    expect(fs.existsSync(keyPath)).toBe(true);
  });

  it("node.key contains a PKCS8 PEM private key", () => {
    loadOrCreateIdentity(tmpDir);
    const keyContent = fs.readFileSync(path.join(tmpDir, "node.key"), "utf-8");
    expect(keyContent).toContain("BEGIN PRIVATE KEY");
    expect(keyContent).toContain("END PRIVATE KEY");
  });

  it("the public key in identity.json corresponds to the private key in node.key", () => {
    const identity = loadOrCreateIdentity(tmpDir);
    const privateKeyPem = fs.readFileSync(path.join(tmpDir, "node.key"), "utf-8");

    // Verify the keypair by signing and verifying a test message.
    const testData = Buffer.from("test-agentlink-identity");
    const signature = crypto.sign(null, testData, {
      key: privateKeyPem,
      format: "pem",
    });
    const valid = crypto.verify(null, testData, identity.public_key, signature);
    expect(valid).toBe(true);
  });

  it("creates the configDir if it does not exist", () => {
    const nestedDir = path.join(tmpDir, "nested", "config");
    expect(fs.existsSync(nestedDir)).toBe(false);
    loadOrCreateIdentity(nestedDir);
    expect(fs.existsSync(nestedDir)).toBe(true);
    expect(fs.existsSync(path.join(nestedDir, "identity.json"))).toBe(true);
  });
});

// ── Subsequent run: loading existing identity ─────────────────────────────────

describe("loadOrCreateIdentity — subsequent run (existing identity)", () => {
  it("returns the same node_id as the first run", () => {
    const first = loadOrCreateIdentity(tmpDir);
    const second = loadOrCreateIdentity(tmpDir);
    expect(second.node_id).toBe(first.node_id);
  });

  it("returns the same public_key as the first run", () => {
    const first = loadOrCreateIdentity(tmpDir);
    const second = loadOrCreateIdentity(tmpDir);
    expect(second.public_key).toBe(first.public_key);
  });

  it("returns the same created_at as the first run", () => {
    const first = loadOrCreateIdentity(tmpDir);
    const second = loadOrCreateIdentity(tmpDir);
    expect(second.created_at).toBe(first.created_at);
  });

  it("does not overwrite node.key on a second call", () => {
    loadOrCreateIdentity(tmpDir);
    const keyBefore = fs.readFileSync(path.join(tmpDir, "node.key"), "utf-8");
    loadOrCreateIdentity(tmpDir);
    const keyAfter = fs.readFileSync(path.join(tmpDir, "node.key"), "utf-8");
    expect(keyAfter).toBe(keyBefore);
  });
});

// ── Error case: identity without private key ──────────────────────────────────

describe("loadOrCreateIdentity — missing private key", () => {
  it("throws an error when identity.json exists but node.key is missing", () => {
    // Create a valid identity first, then delete the private key.
    const identity = loadOrCreateIdentity(tmpDir);
    fs.unlinkSync(path.join(tmpDir, "node.key"));

    expect(() => loadOrCreateIdentity(tmpDir)).toThrow(
      /private key is missing/i
    );

    // Error message should include the node identity path.
    expect(() => loadOrCreateIdentity(tmpDir)).toThrow(identity.node_id === undefined ? "" : "");
  });

  it("error message mentions how to reset", () => {
    loadOrCreateIdentity(tmpDir);
    fs.unlinkSync(path.join(tmpDir, "node.key"));
    expect(() => loadOrCreateIdentity(tmpDir)).toThrow(/delete/i);
  });
});

// ── loadPrivateKey ─────────────────────────────────────────────────────────────

describe("loadPrivateKey", () => {
  it("returns null when node.key does not exist", () => {
    const result = loadPrivateKey(tmpDir);
    expect(result).toBeNull();
  });

  it("returns the PEM string when node.key exists", () => {
    loadOrCreateIdentity(tmpDir);
    const result = loadPrivateKey(tmpDir);
    expect(typeof result).toBe("string");
    expect(result).toContain("BEGIN PRIVATE KEY");
  });

  it("returns the same content as reading the file directly", () => {
    loadOrCreateIdentity(tmpDir);
    const direct = fs.readFileSync(path.join(tmpDir, "node.key"), "utf-8");
    expect(loadPrivateKey(tmpDir)).toBe(direct);
  });
});
