// @vitest-environment jsdom

/**
 * Integration tests for apps/web/src/app/audit/page.tsx (M82/M83)
 *
 * Renders the AuditPage component in jsdom and verifies:
 *  - URL initialization: filter state derived from window.location.search on mount
 *  - History writes: pushState called on operator-initiated filter changes
 *  - popstate restoration: filter + pagination reset on browser Back/Forward
 *  - Cursor pagination: Next/Prev use next_cursor and maintain no-duplicate invariant
 *  - Freshness behavior: indicator, refresh-to-latest, filter preservation
 *  - Runtime safety: no duplicate history entries, no spurious re-renders
 *
 * Mocks:
 *  - useOperatorSession → always returns a logged-in session
 *  - fetchAuditEvents   → returns controlled AuditEventPage responses
 *
 * Run: pnpm --filter @agentlink/web test
 */

import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach,
  type Mock,
} from "vitest";
import { render, screen, fireEvent, waitFor, act, cleanup } from "@testing-library/react";
import type { AuditEventPage } from "@agentlink/protocol";

// ── Module mocks (hoisted before imports by vitest) ───────────────────────────

vi.mock("../../../hooks/useOperatorSession", () => ({
  useOperatorSession: () => ({
    token: "tok-test-abc",
    operatorId: "op-admin",
    expiresAt: "2099-01-01T00:00:00Z",
    isLoggedIn: true,
    loginLoading: false,
    loginError: null,
    login: vi.fn(),
    logout: vi.fn(),
    handleUnauthorized: vi.fn(),
  }),
}));

vi.mock("../../../lib/api", async (importOriginal) => {
  // Keep any other named exports intact; only stub fetchAuditEvents
  const actual = await importOriginal<typeof import("../../../lib/api")>();
  return { ...actual, fetchAuditEvents: vi.fn() };
});

// ── Imports that must follow mocks ────────────────────────────────────────────

// Default import for the component under test
// eslint-disable-next-line import/first
import AuditPage from "../page";
import { fetchAuditEvents } from "../../../lib/api";
import { FRESHNESS_POLL_INTERVAL_MS } from "../../../lib/auditFreshness";

// ── Test helpers ──────────────────────────────────────────────────────────────

const mockFetch = fetchAuditEvents as Mock;

/** Build a minimal AuditEventPage for a given list of event IDs. */
function makePage(
  eventIds: string[],
  nextCursor: string | null = null,
  total?: number,
): AuditEventPage {
  return {
    events: eventIds.map((id, i) => ({
      event_id: id,
      action: "task_created",
      actor_id: "node-src",
      actor_type: "node",
      resource_id: `task-${i}`,
      resource_type: "task",
      outcome: "success",
      occurred_at: `2024-01-${String(i + 1).padStart(2, "0")}T10:00:00Z`,
      description: `Desc ${id}`,
      metadata: {},
    })),
    total: total ?? eventIds.length,
    next_cursor: nextCursor,
  };
}

/** Navigate the jsdom URL without triggering popstate. */
function setUrl(search: string) {
  window.history.pushState(null, "", `/audit${search ? `?${search}` : ""}`);
}

/** Dispatch a popstate event to simulate browser Back/Forward. */
function firePopstate() {
  window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
}

// ── Per-test teardown ─────────────────────────────────────────────────────────

afterEach(async () => {
  // Unmount all rendered components before resetting timers/mocks so that any
  // in-flight async state updates (interval callbacks, fetch resolutions) are
  // flushed within the component tree rather than firing into a torn-down state
  // and producing spurious "act()" console warnings in the next test.
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
  // Reset URL to clean state so tests don't bleed location into each other
  window.history.pushState(null, "", "/audit");
});

// ── Suite 1: URL initialization ───────────────────────────────────────────────

describe("URL initialization", () => {
  beforeEach(() => {
    mockFetch.mockResolvedValue(makePage(["evt-001", "evt-002"]));
  });

  it("renders logged-in view with no query params → no filters applied", async () => {
    setUrl("");
    render(<AuditPage />);
    // The summary line appears after loading
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());
    // Action select defaults to "All actions"
    const actionSelect = screen.getByDisplayValue("All actions");
    expect(actionSelect).toBeInTheDocument();
  });

  it("restores action filter from ?action=task_failed on mount", async () => {
    setUrl("action=task_failed");
    render(<AuditPage />);
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());
    expect(screen.getByDisplayValue("task_failed")).toBeInTheDocument();
  });

  it("restores actor_type filter from URL on mount", async () => {
    setUrl("actor_type=operator");
    render(<AuditPage />);
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());
    expect(screen.getByDisplayValue("operator")).toBeInTheDocument();
  });

  it("restores resource_type filter from URL on mount", async () => {
    setUrl("resource_type=task");
    render(<AuditPage />);
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());
    expect(screen.getByDisplayValue("task")).toBeInTheDocument();
  });

  it("ignores invalid from_dt in URL — date input stays empty", async () => {
    setUrl("action=task_failed&from_dt=not-a-date");
    render(<AuditPage />);
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());
    // action is restored
    expect(screen.getByDisplayValue("task_failed")).toBeInTheDocument();
    // from_dt input has no value (empty string) because 'not-a-date' is invalid
    const inputs = screen.getAllByDisplayValue("");
    // Both datetime-local inputs should be empty
    expect(inputs.some((el) => (el as HTMLInputElement).type === "datetime-local")).toBe(true);
  });

  it("ignores invalid to_dt in URL — date input stays empty", async () => {
    setUrl("to_dt=2024-99-99T00:00");
    render(<AuditPage />);
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());
    const inputs = screen.getAllByDisplayValue("");
    expect(inputs.some((el) => (el as HTMLInputElement).type === "datetime-local")).toBe(true);
  });

  it("passes the restored action filter to fetchAuditEvents on mount", async () => {
    setUrl("action=node_linked");
    render(<AuditPage />);
    await waitFor(() =>
      expect(mockFetch).toHaveBeenCalledWith(
        expect.objectContaining({ action: "node_linked" }),
      ),
    );
  });

  it("does not call fetchAuditEvents with invalid date string", async () => {
    setUrl("from_dt=not-a-date");
    render(<AuditPage />);
    await waitFor(() => expect(mockFetch).toHaveBeenCalled());
    const [opts] = mockFetch.mock.calls[0];
    // Invalid date is dropped; fromDt should be absent or undefined
    expect(opts?.fromDt).toBeUndefined();
  });
});

// ── Suite 2: Filter changes write to browser history ─────────────────────────

describe("filter changes and browser history writes", () => {
  beforeEach(() => {
    setUrl("");
    mockFetch.mockResolvedValue(makePage(["evt-001"]));
  });

  it("changing action filter calls pushState with action param", async () => {
    const spy = vi.spyOn(window.history, "pushState");
    render(<AuditPage />);
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());

    const select = screen.getByDisplayValue("All actions");
    fireEvent.change(select, { target: { value: "task_failed" } });

    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith(
        null,
        "",
        expect.stringContaining("action=task_failed"),
      ),
    );
  });

  it("changing actor_type writes actor_type to URL", async () => {
    const spy = vi.spyOn(window.history, "pushState");
    render(<AuditPage />);
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());

    fireEvent.change(screen.getByDisplayValue("All actor types"), {
      target: { value: "operator" },
    });

    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith(
        null,
        "",
        expect.stringContaining("actor_type=operator"),
      ),
    );
  });

  it("clearing filters pushes a clean URL with no query params", async () => {
    setUrl("action=task_failed");
    mockFetch.mockResolvedValue(makePage(["evt-001"]));
    const spy = vi.spyOn(window.history, "pushState");
    render(<AuditPage />);
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());

    const clearBtn = screen.getByRole("button", { name: "Clear" });
    fireEvent.click(clearBtn);

    await waitFor(() => {
      const calls = spy.mock.calls;
      // The last pushState call should be to the bare pathname
      const last = calls[calls.length - 1];
      expect(last[2]).toBe("/audit");
    });
  });

  it("does not push a duplicate history entry when URL already matches filter state", async () => {
    // Mount with action=task_failed already in URL
    setUrl("action=task_failed");
    const spy = vi.spyOn(window.history, "pushState");
    render(<AuditPage />);
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());

    // The mount restore sets filters from URL — should NOT push (URL already correct)
    const callsToSamePath = spy.mock.calls.filter((c) =>
      String(c[2]).includes("action=task_failed"),
    );
    expect(callsToSamePath).toHaveLength(0);
  });
});

// ── Suite 3: popstate restores filter and pagination state ────────────────────

describe("popstate browser navigation restoration", () => {
  beforeEach(() => {
    mockFetch.mockResolvedValue(makePage(["evt-001", "evt-002"]));
  });

  it("popstate with action in URL restores action filter", async () => {
    setUrl("");
    render(<AuditPage />);
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());

    // Simulate browser navigating to a URL with a filter
    window.history.pushState(null, "", "/audit?action=node_linked");
    await act(async () => { firePopstate(); });

    await waitFor(() =>
      expect(screen.getByDisplayValue("node_linked")).toBeInTheDocument(),
    );
  });

  it("popstate with empty URL clears filters", async () => {
    setUrl("action=task_failed");
    render(<AuditPage />);
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());

    // Navigate back to bare URL
    window.history.pushState(null, "", "/audit");
    await act(async () => { firePopstate(); });

    await waitFor(() =>
      expect(screen.getByDisplayValue("All actions")).toBeInTheDocument(),
    );
  });

  it("popstate resets pagination to first page (clears Next button's cursor)", async () => {
    // First, set up a page with a next cursor so Next is available
    mockFetch.mockResolvedValue(makePage(["evt-001"], "cursor-p2"));
    setUrl("");
    render(<AuditPage />);
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());

    // Advance to page 2
    const nextBtn = screen.getByRole("button", { name: /Next/i });
    mockFetch.mockResolvedValue(makePage(["evt-003"], null));
    fireEvent.click(nextBtn);
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());

    // Navigate back via browser
    window.history.pushState(null, "", "/audit");
    mockFetch.mockResolvedValue(makePage(["evt-001"], "cursor-p2"));
    await act(async () => { firePopstate(); });
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());

    // Should be back on first page — Prev should be disabled again
    const prevBtn = screen.getByRole("button", { name: /Prev/i });
    expect(prevBtn).toBeDisabled();
  });

  it("popstate clears freshness stale indicator", async () => {
    vi.useFakeTimers();
    // Return different IDs on first vs poll call to trigger stale
    mockFetch
      .mockResolvedValueOnce(makePage(["evt-001"]))   // initial load
      .mockResolvedValueOnce(makePage(["evt-002"]));  // freshness poll

    setUrl("");
    render(<AuditPage />);
    // Let initial load settle (act flushes microtasks so fetch resolves)
    await act(async () => { vi.advanceTimersByTime(50); });
    // Advance to trigger the freshness poll; flush async IIFE microtasks
    act(() => { vi.advanceTimersByTime(FRESHNESS_POLL_INTERVAL_MS + 100); });
    await act(async () => {}); // flush Promise continuation
    await act(async () => {}); // flush setFreshnessStale React update
    expect(screen.queryByText(/New events available/i)).not.toBeNull();

    // Fire popstate → stale indicator should clear
    window.history.pushState(null, "", "/audit");
    await act(async () => { firePopstate(); });
    expect(screen.queryByText(/New events available/i)).toBeNull();
    vi.useRealTimers();
  });

  it("popstate does not call pushState (URL is already correct)", async () => {
    setUrl("");
    render(<AuditPage />);
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());

    const spy = vi.spyOn(window.history, "pushState");
    window.history.pushState(null, "", "/audit?action=task_failed");
    // The above pushState is ours — reset the spy count after it
    spy.mockClear();

    await act(async () => { firePopstate(); });
    await waitFor(() => expect(screen.getByDisplayValue("task_failed")).toBeInTheDocument());

    // No additional pushState should have been called by the component
    expect(spy).not.toHaveBeenCalled();
  });
});

// ── Suite 4: Cursor pagination ────────────────────────────────────────────────

describe("cursor pagination", () => {
  beforeEach(() => {
    setUrl("");
  });

  it("renders events from the first mocked page", async () => {
    mockFetch.mockResolvedValue(makePage(["evt-100", "evt-101"]));
    render(<AuditPage />);
    await waitFor(() => {
      expect(screen.getByText("Desc evt-100")).toBeInTheDocument();
      expect(screen.getByText("Desc evt-101")).toBeInTheDocument();
    });
  });

  it("Next button is enabled when next_cursor is non-null", async () => {
    mockFetch.mockResolvedValue(makePage(["evt-001"], "cursor-abc"));
    render(<AuditPage />);
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());
    expect(screen.getByRole("button", { name: /Next/i })).not.toBeDisabled();
  });

  it("Next button is disabled when next_cursor is null", async () => {
    mockFetch.mockResolvedValue(makePage(["evt-001"], null));
    render(<AuditPage />);
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());
    expect(screen.getByRole("button", { name: /Next/i })).toBeDisabled();
  });

  it("clicking Next passes next_cursor to fetchAuditEvents", async () => {
    mockFetch
      .mockResolvedValueOnce(makePage(["evt-001"], "cursor-p2"))
      .mockResolvedValueOnce(makePage(["evt-002"], null));

    render(<AuditPage />);
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: /Next/i }));
    await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(2));

    const [opts] = mockFetch.mock.calls[1];
    expect(opts?.cursor).toBe("cursor-p2");
  });

  it("clicking Next renders the next page of events", async () => {
    mockFetch
      .mockResolvedValueOnce(makePage(["evt-001"], "cursor-p2"))
      .mockResolvedValueOnce(makePage(["evt-p2-a"], null));

    render(<AuditPage />);
    await waitFor(() => expect(screen.getByText("Desc evt-001")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: /Next/i }));
    await waitFor(() =>
      expect(screen.getByText("Desc evt-p2-a")).toBeInTheDocument(),
    );
    expect(screen.queryByText("Desc evt-001")).toBeNull();
  });

  it("Prev button is disabled on the first page", async () => {
    mockFetch.mockResolvedValue(makePage(["evt-001"], "cursor-p2"));
    render(<AuditPage />);
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());
    expect(screen.getByRole("button", { name: /Prev/i })).toBeDisabled();
  });

  it("Prev button is enabled after advancing to page 2", async () => {
    mockFetch
      .mockResolvedValueOnce(makePage(["evt-001"], "cursor-p2"))
      .mockResolvedValueOnce(makePage(["evt-p2-a"], null));

    render(<AuditPage />);
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: /Next/i }));
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());

    expect(screen.getByRole("button", { name: /Prev/i })).not.toBeDisabled();
  });

  it("clicking Prev fetches without cursor (returns to first page)", async () => {
    mockFetch
      .mockResolvedValueOnce(makePage(["evt-001"], "cursor-p2")) // page 1
      .mockResolvedValueOnce(makePage(["evt-p2"], null))          // page 2
      .mockResolvedValueOnce(makePage(["evt-001"], "cursor-p2")); // page 1 again

    render(<AuditPage />);
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /Next/i }));
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /Prev/i }));
    await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(3));

    const [opts] = mockFetch.mock.calls[2];
    // Back to first page: cursor should be absent (null activeCursor → undefined in opts)
    expect(opts?.cursor).toBeUndefined();
  });

  it("no duplicate events across forward/backward traversal", async () => {
    const PAGE_1 = ["evt-001", "evt-002"];
    const PAGE_2 = ["evt-003", "evt-004"];
    mockFetch
      .mockResolvedValueOnce(makePage(PAGE_1, "cursor-p2"))
      .mockResolvedValueOnce(makePage(PAGE_2, null))
      .mockResolvedValueOnce(makePage(PAGE_1, "cursor-p2"));

    render(<AuditPage />);
    await waitFor(() => expect(screen.getByText("Desc evt-001")).toBeInTheDocument());

    // Forward to page 2
    fireEvent.click(screen.getByRole("button", { name: /Next/i }));
    await waitFor(() => expect(screen.getByText("Desc evt-003")).toBeInTheDocument());
    // Page 1 events gone
    expect(screen.queryByText("Desc evt-001")).toBeNull();

    // Back to page 1
    fireEvent.click(screen.getByRole("button", { name: /Prev/i }));
    await waitFor(() => expect(screen.getByText("Desc evt-001")).toBeInTheDocument());
    // Page 2 events gone — no overlap
    expect(screen.queryByText("Desc evt-003")).toBeNull();
  });

  it("filter change resets cursor and Prev is disabled again", async () => {
    mockFetch
      .mockResolvedValueOnce(makePage(["evt-001"], "cursor-p2"))
      .mockResolvedValueOnce(makePage(["evt-p2"], null))
      .mockResolvedValue(makePage(["evt-filtered"], null));

    render(<AuditPage />);
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /Next/i }));
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());

    // Change filter → resets pagination
    fireEvent.change(screen.getByDisplayValue("All actions"), {
      target: { value: "task_failed" },
    });
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());

    // Prev should be disabled again (back to first page of filtered results)
    expect(screen.getByRole("button", { name: /Prev/i })).toBeDisabled();
  });
});

// ── Suite 5: Freshness behavior ───────────────────────────────────────────────

describe("freshness behavior", () => {
  beforeEach(() => {
    setUrl("");
  });

  it("freshness banner is hidden on initial load", async () => {
    mockFetch.mockResolvedValue(makePage(["evt-001"]));
    render(<AuditPage />);
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());
    expect(screen.queryByText(/New events available/i)).toBeNull();
  });

  it("freshness poll shows banner when polled event_id differs from anchor", async () => {
    vi.useFakeTimers();
    mockFetch
      .mockResolvedValueOnce(makePage(["evt-001"])) // page load: anchor = evt-001
      .mockResolvedValueOnce(makePage(["evt-999"])); // poll returns newer event

    render(<AuditPage />);
    // act flushes microtasks so the initial fetch resolves and loading clears
    await act(async () => { vi.advanceTimersByTime(50); });

    // Advance to trigger the freshness poll; then flush the async IIFE microtasks
    act(() => { vi.advanceTimersByTime(FRESHNESS_POLL_INTERVAL_MS + 50); });
    await act(async () => {}); // flush Promise continuation from interval callback
    await act(async () => {}); // flush React state update (setFreshnessStale)
    expect(screen.queryByText(/New events available/i)).not.toBeNull();
    vi.useRealTimers();
  });

  it("freshness banner stays hidden when polled id matches anchor", async () => {
    vi.useFakeTimers();
    // Both load and poll return the same top event
    mockFetch.mockResolvedValue(makePage(["evt-001"]));

    render(<AuditPage />);
    await act(async () => { vi.advanceTimersByTime(50); });

    await act(async () => {
      vi.advanceTimersByTime(FRESHNESS_POLL_INTERVAL_MS + 50);
    });

    expect(screen.queryByText(/New events available/i)).toBeNull();
    vi.useRealTimers();
  });

  it("clicking Refresh to latest resets to first page", async () => {
    vi.useFakeTimers();
    mockFetch
      .mockResolvedValueOnce(makePage(["evt-001"], "cursor-p2")) // page 1
      .mockResolvedValueOnce(makePage(["evt-p2"], null))          // page 2
      .mockResolvedValueOnce(makePage(["evt-999"]))               // poll (stale)
      .mockResolvedValue(makePage(["evt-999"]));                  // refresh load

    render(<AuditPage />);
    // act flushes microtasks so the initial fetch resolves
    await act(async () => { vi.advanceTimersByTime(50); });

    // Go to page 2 — click fires synchronously; resolve the next fetch via fake timers
    fireEvent.click(screen.getByRole("button", { name: /Next/i }));
    await act(async () => { vi.advanceTimersByTime(50); });

    // Trigger freshness poll; flush async IIFE microtasks and React updates
    act(() => { vi.advanceTimersByTime(FRESHNESS_POLL_INTERVAL_MS + 50); });
    await act(async () => {}); // flush Promise continuation
    await act(async () => {}); // flush setFreshnessStale React update
    expect(screen.queryByText(/New events available/i)).not.toBeNull();

    // Click Refresh to latest — resolve the subsequent fetch via fake timers
    fireEvent.click(screen.getByRole("button", { name: /Refresh to latest/i }));
    await act(async () => { vi.advanceTimersByTime(50); });

    // Prev should be disabled — back on first page
    expect(screen.getByRole("button", { name: /Prev/i })).toBeDisabled();
    vi.useRealTimers();
  });

  it("clicking Refresh to latest clears the freshness banner", async () => {
    vi.useFakeTimers();
    mockFetch
      .mockResolvedValueOnce(makePage(["evt-001"])) // initial load
      .mockResolvedValueOnce(makePage(["evt-999"])) // poll → stale
      .mockResolvedValue(makePage(["evt-999"]));    // post-refresh load

    render(<AuditPage />);
    await act(async () => { vi.advanceTimersByTime(50); });

    act(() => { vi.advanceTimersByTime(FRESHNESS_POLL_INTERVAL_MS + 50); });
    await act(async () => {}); // flush Promise continuation
    await act(async () => {}); // flush setFreshnessStale React update
    expect(screen.queryByText(/New events available/i)).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Refresh to latest/i }));
    await act(async () => { vi.advanceTimersByTime(50); });

    expect(screen.queryByText(/New events available/i)).toBeNull();
    vi.useRealTimers();
  });

  it("Refresh to latest preserves active filters", async () => {
    vi.useFakeTimers();
    // setUrl("action=task_failed") causes 2 mount calls: one before URL-restore
    // sets filters (empty) and one after (with action=task_failed). Provide an
    // extra Once response so both calls resolve without exhausting the poll mock.
    mockFetch
      .mockResolvedValueOnce(makePage(["evt-001"])) // mount call 1 (empty filters)
      .mockResolvedValueOnce(makePage(["evt-001"])) // mount call 2 (action=task_failed)
      .mockResolvedValueOnce(makePage(["evt-999"])) // poll → stale
      .mockResolvedValue(makePage(["evt-999"]));    // post-refresh

    setUrl("action=task_failed");
    render(<AuditPage />);
    // act flushes both mount fetches
    await act(async () => { vi.advanceTimersByTime(50); });

    act(() => { vi.advanceTimersByTime(FRESHNESS_POLL_INTERVAL_MS + 50); });
    await act(async () => {}); // flush Promise continuation
    await act(async () => {}); // flush setFreshnessStale React update
    expect(screen.queryByText(/New events available/i)).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Refresh to latest/i }));
    await act(async () => { vi.advanceTimersByTime(50); });

    // Filter must still be applied
    expect(screen.getByDisplayValue("task_failed")).toBeInTheDocument();
    // The API refresh call should carry the preserved filter
    const lastCall = mockFetch.mock.calls[mockFetch.mock.calls.length - 1][0];
    expect(lastCall?.action).toBe("task_failed");
    vi.useRealTimers();
  });

  it("freshness banner is hidden while loading", async () => {
    vi.useFakeTimers();
    // Slow load — never resolves in this test
    let resolveLoad!: (v: AuditEventPage) => void;
    mockFetch.mockImplementationOnce(
      () => new Promise((res) => { resolveLoad = res; }),
    );

    render(<AuditPage />);
    await act(async () => { vi.advanceTimersByTime(10); });

    // Loading indicator is present; freshness banner must not be
    expect(screen.queryByText(/New events available/i)).toBeNull();

    // Cleanup — resolve the promise so React state settles before teardown
    vi.useRealTimers();
    resolveLoad(makePage(["evt-001"]));
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());
  });
});

// ── Suite 6: Runtime safety assertions ────────────────────────────────────────

describe("runtime safety", () => {
  beforeEach(() => {
    mockFetch.mockResolvedValue(makePage(["evt-001"]));
    setUrl("");
  });

  it("mounts without throwing", async () => {
    expect(() => render(<AuditPage />)).not.toThrow();
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());
  });

  it("renders error message when fetchAuditEvents rejects", async () => {
    mockFetch.mockRejectedValueOnce(new Error("Network failure"));
    render(<AuditPage />);
    await waitFor(() =>
      expect(
        screen.getByText(/Could not reach the control plane API/i),
      ).toBeInTheDocument(),
    );
  });

  it("renders 'No audit events yet' when result set is empty", async () => {
    mockFetch.mockResolvedValueOnce(makePage([]));
    render(<AuditPage />);
    await waitFor(() =>
      expect(screen.getByText(/No audit events yet/i)).toBeInTheDocument(),
    );
  });

  it("renders 'No events match' when result is empty with active filters", async () => {
    // setUrl("action=task_failed") causes 2 mount calls; ensure both return empty
    mockFetch.mockResolvedValue(makePage([]));
    setUrl("action=task_failed");
    render(<AuditPage />);
    await waitFor(() =>
      expect(
        screen.getByText(/No events match the current filters/i),
      ).toBeInTheDocument(),
    );
  });

  it("unmounts cleanly without console errors", async () => {
    const consoleSpy = vi.spyOn(console, "error");
    const { unmount } = render(<AuditPage />);
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());
    unmount();
    // Allow a tick for cleanup effects
    await act(async () => {});
    expect(consoleSpy).not.toHaveBeenCalled();
    consoleSpy.mockRestore();
  });

  it("multiple filter changes produce distinct pushState calls, not duplicates", async () => {
    const spy = vi.spyOn(window.history, "pushState");
    render(<AuditPage />);
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());
    spy.mockClear(); // clear any calls from initial render

    fireEvent.change(screen.getByDisplayValue("All actions"), {
      target: { value: "task_failed" },
    });
    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith(null, "", expect.stringContaining("task_failed")),
    );
    const callsAfterFirst = spy.mock.calls.length;

    // Change to a second value — should add exactly one more entry
    fireEvent.change(screen.getByDisplayValue("task_failed"), {
      target: { value: "node_linked" },
    });
    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith(null, "", expect.stringContaining("node_linked")),
    );
    expect(spy.mock.calls.length).toBe(callsAfterFirst + 1);
  });

  it("summary text shows event count after first-page load", async () => {
    mockFetch.mockResolvedValue(makePage(["evt-001", "evt-002"], null, 2));
    render(<AuditPage />);
    await waitFor(() =>
      // "Showing 2 of 2 events — newest first"
      expect(screen.getByText(/Showing 2 of 2/i)).toBeInTheDocument(),
    );
  });
});
