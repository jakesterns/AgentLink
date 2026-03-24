/**
 * apps/node — adapter loader
 *
 * Dynamically loads and initializes configured adapters at node startup.
 *
 * Design:
 *  - Adapters are identified by short type strings ("openclaw", "generic_rest")
 *    matching the RuntimeType enum values in @agentlink/protocol.
 *  - The loader maps each type to its package name, then dynamically imports it.
 *  - If a package is not installed or fails to initialize, the failure is logged
 *    as a warning and that adapter is skipped — the node continues with the
 *    remaining adapters.
 *
 * Registry:
 *  Known adapters are explicitly listed here. To add a new adapter:
 *  1. Add a case to tryImportAdapter() below.
 *  2. Add the adapter package as a dependency in apps/node/package.json.
 *  3. List the adapter's type string in the node's installed_adapters config.
 *
 * TODO (Phase 4):
 *  - Load adapter-specific config from ~/.agentlink/adapters/<type>.json
 *  - Support hot-reload of adapters without restarting the node daemon
 *  - Add adapter health monitoring loop (currently done only at startup)
 */

import type { AdapterBase } from "@agentlink/protocol";
import { createLogger } from "@agentlink/utils";

const logger = createLogger("node:adapters");

/**
 * Load and initialize all adapters whose types are listed in installedAdapters.
 *
 * Returns only the adapters that loaded and initialized successfully.
 * Failures are logged as warnings — a missing adapter does not crash the node.
 *
 * @param installedAdapters - List of adapter type strings from node config/enrollment
 * @param adapterConfig     - Optional config object passed to adapter.initialize()
 */
export async function loadAdapters(
  installedAdapters: string[],
  adapterConfig: Record<string, unknown> = {}
): Promise<AdapterBase[]> {
  if (installedAdapters.length === 0) {
    logger.info("No adapters configured — skipping adapter initialization");
    return [];
  }

  logger.info("Loading configured adapters", {
    adapters: installedAdapters,
  });

  const loaded: AdapterBase[] = [];

  for (const name of installedAdapters) {
    const adapter = await tryLoadAdapter(name, adapterConfig);
    if (adapter !== null) {
      loaded.push(adapter);
    }
  }

  logger.info("Adapter initialization complete", {
    requested: installedAdapters.length,
    loaded: loaded.length,
    types: loaded.map((a) => a.type),
  });

  return loaded;
}

/**
 * Try to import and initialize a single adapter by type name.
 *
 * Returns the initialized adapter, or null if loading/init failed.
 * All errors are caught and logged — never thrown.
 */
async function tryLoadAdapter(
  name: string,
  config: Record<string, unknown>
): Promise<AdapterBase | null> {
  try {
    const adapter = await tryImportAdapter(name);

    if (adapter === null) {
      logger.warn("Unknown adapter type — not in registry, skipping", {
        adapter: name,
      });
      return null;
    }

    await adapter.initialize(config[name] ?? {});

    logger.info("Adapter loaded and initialized", {
      adapter: name,
      type: adapter.type,
      version: adapter.version,
    });

    return adapter;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.warn("Failed to load adapter — skipping (package may not be installed)", {
      adapter: name,
      error: msg,
    });
    return null;
  }
}

/**
 * Import a known adapter by type name.
 *
 * Uses dynamic imports inside a switch so TypeScript can type-check the imports.
 * Each case imports the specific adapter package by name.
 *
 * Returns null for unknown adapter types (not in registry).
 *
 * Extend this function when adding new adapters to the workspace.
 */
async function tryImportAdapter(name: string): Promise<AdapterBase | null> {
  switch (name) {
    case "openclaw": {
      const { OpenClawAdapter } = await import("@agentlink/adapter-openclaw");
      return new OpenClawAdapter();
    }
    case "generic_rest": {
      const { GenericRestAdapter } = await import("@agentlink/adapter-generic-rest");
      return new GenericRestAdapter();
    }
    // TODO: add cases here as new adapter packages are added to the workspace
    default:
      return null;
  }
}
