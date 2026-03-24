"use client";

/**
 * AgentLink Dashboard — live refresh for active task detail pages (M39)
 *
 * Mounts an interval that calls router.refresh() while the task is in a
 * non-terminal state, prompting Next.js to re-fetch the RSC payload and
 * update the page without a full navigation.  Cleans up automatically when
 * the component unmounts or when the status prop becomes terminal.
 *
 * Rendered by [id]/page.tsx only when isActiveTask(task.status) is true.
 * Renders nothing — pure side-effect component.
 */

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { isActiveTask } from "../../../lib/taskUrl";

interface TaskRefreshProps {
  status: string;
  /** Polling interval in milliseconds.  Defaults to 8 000 ms. */
  intervalMs?: number;
}

export default function TaskRefresh({ status, intervalMs = 8_000 }: TaskRefreshProps) {
  const router = useRouter();

  useEffect(() => {
    if (!isActiveTask(status)) return;

    const id = setInterval(() => {
      router.refresh();
    }, intervalMs);

    return () => clearInterval(id);
  }, [status, intervalMs, router]);

  return null;
}
