/**
 * @agentlink/config — unit tests (M90)
 *
 * Covers env-var parsing, defaults, and log-level validation.
 * Each test clears the relevant env vars in beforeEach and restores
 * them in afterEach so tests are fully isolated and order-independent.
 */

import * as os from "os";
import * as path from "path";
import { loadNodeConfig, DEFAULT_AGENTLINK_DIR } from "../index";

const MANAGED = [
  "NODE_CONTROL_PLANE_URL",
  "NODE_CONFIG_DIR",
  "LOG_LEVEL",
  "HEARTBEAT_INTERVAL_MS",
] as const;

let saved: Partial<Record<string, string>>;

beforeEach(() => {
  saved = Object.fromEntries(MANAGED.map((k) => [k, process.env[k]]));
  MANAGED.forEach((k) => delete process.env[k]);
});

afterEach(() => {
  MANAGED.forEach((k) => {
    if (saved[k] === undefined) {
      delete process.env[k];
    } else {
      process.env[k] = saved[k];
    }
  });
});

// ── DEFAULT_AGENTLINK_DIR ────────────────────────────────────────────────────

describe("DEFAULT_AGENTLINK_DIR", () => {
  it("equals ~/.agentlink", () => {
    expect(DEFAULT_AGENTLINK_DIR).toBe(path.join(os.homedir(), ".agentlink"));
  });
});

// ── loadNodeConfig — defaults ─────────────────────────────────────────────────

describe("loadNodeConfig — defaults", () => {
  it("controlPlaneUrl defaults to http://localhost:8000", () => {
    expect(loadNodeConfig().controlPlaneUrl).toBe("http://localhost:8000");
  });

  it("configDir defaults to DEFAULT_AGENTLINK_DIR", () => {
    expect(loadNodeConfig().configDir).toBe(DEFAULT_AGENTLINK_DIR);
  });

  it("logLevel defaults to 'info'", () => {
    expect(loadNodeConfig().logLevel).toBe("info");
  });

  it("heartbeatIntervalMs defaults to 30000", () => {
    expect(loadNodeConfig().heartbeatIntervalMs).toBe(30000);
  });

  it("returns an object with all required keys", () => {
    const cfg = loadNodeConfig();
    expect(cfg).toHaveProperty("controlPlaneUrl");
    expect(cfg).toHaveProperty("configDir");
    expect(cfg).toHaveProperty("logLevel");
    expect(cfg).toHaveProperty("heartbeatIntervalMs");
  });
});

// ── loadNodeConfig — env var overrides ───────────────────────────────────────

describe("loadNodeConfig — env var overrides", () => {
  it("reads NODE_CONTROL_PLANE_URL", () => {
    process.env["NODE_CONTROL_PLANE_URL"] = "https://api.example.com";
    expect(loadNodeConfig().controlPlaneUrl).toBe("https://api.example.com");
  });

  it("reads NODE_CONFIG_DIR", () => {
    process.env["NODE_CONFIG_DIR"] = "/custom/config/dir";
    expect(loadNodeConfig().configDir).toBe("/custom/config/dir");
  });

  it("accepts 'debug' as a valid LOG_LEVEL", () => {
    process.env["LOG_LEVEL"] = "debug";
    expect(loadNodeConfig().logLevel).toBe("debug");
  });

  it("accepts 'warn' as a valid LOG_LEVEL", () => {
    process.env["LOG_LEVEL"] = "warn";
    expect(loadNodeConfig().logLevel).toBe("warn");
  });

  it("accepts 'error' as a valid LOG_LEVEL", () => {
    process.env["LOG_LEVEL"] = "error";
    expect(loadNodeConfig().logLevel).toBe("error");
  });

  it("falls back to 'info' for an unrecognised LOG_LEVEL value", () => {
    process.env["LOG_LEVEL"] = "verbose";
    expect(loadNodeConfig().logLevel).toBe("info");
  });

  it("falls back to 'info' when LOG_LEVEL is an empty string", () => {
    process.env["LOG_LEVEL"] = "";
    expect(loadNodeConfig().logLevel).toBe("info");
  });

  it("reads HEARTBEAT_INTERVAL_MS as an integer", () => {
    process.env["HEARTBEAT_INTERVAL_MS"] = "60000";
    expect(loadNodeConfig().heartbeatIntervalMs).toBe(60000);
  });

  it("reads a custom HEARTBEAT_INTERVAL_MS value", () => {
    process.env["HEARTBEAT_INTERVAL_MS"] = "5000";
    expect(loadNodeConfig().heartbeatIntervalMs).toBe(5000);
  });
});
