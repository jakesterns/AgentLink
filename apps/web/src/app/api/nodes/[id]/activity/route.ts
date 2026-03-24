/**
 * AgentLink Dashboard — Next.js proxy route for node activity (M52)
 *
 * GET /api/nodes/{id}/activity
 *
 * Proxies the request to the FastAPI backend so that the NodeActivitySection
 * client component can fetch live activity data without requiring the
 * server-only API_URL environment variable to be exposed to the browser.
 *
 * The snapshot_limit query param is forwarded to the backend as-is.
 * All other query params are ignored (not forwarded) for safety.
 */

import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

const API_URL = process.env.API_URL ?? "http://localhost:8000";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;

  const backendUrl = new URL(`${API_URL}/nodes/${id}/activity`);

  // Forward snapshot_limit if provided
  const snapshotLimit = request.nextUrl.searchParams.get("snapshot_limit");
  if (snapshotLimit) {
    backendUrl.searchParams.set("snapshot_limit", snapshotLimit);
  }

  let res: Response;
  try {
    res = await fetch(backendUrl.toString(), { cache: "no-store" });
  } catch {
    return NextResponse.json(
      { detail: "Could not reach backend" },
      { status: 502 },
    );
  }

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    return NextResponse.json(
      { detail: body || `Backend returned ${res.status}` },
      { status: res.status },
    );
  }

  const data = await res.json();
  return NextResponse.json(data);
}
