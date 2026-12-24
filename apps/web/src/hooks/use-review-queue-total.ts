"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useFileTreeEvents } from "@/hooks/use-file-tree-events";
import { reviewQueueApi } from "@/lib/api/review-queue";

/** How many items wait for a decision: null until counted, `unknown` when the count could not be read. */
export type ReviewQueueTotal = number | "unknown" | null;

/**
 * Counts the open suggestions and pending actions waiting for a decision. It counts again whenever a
 * suggestion, an agent's work or the project's agent policy changes.
 *
 * @param projectId - The project whose waiting items are counted.
 * @returns The count.
 */
export function useReviewQueueTotal(projectId: string): ReviewQueueTotal {
  const [total, setTotal] = useState<ReviewQueueTotal>(null);
  const latest = useRef(0);

  const count = useCallback(async () => {
    // Only the newest answer counts, so an old read landing late never replaces a newer one.
    const request = ++latest.current;
    try {
      const answer = await reviewQueueApi.count(projectId);
      if (request === latest.current) setTotal(answer.total);
    } catch {
      if (request === latest.current) setTotal("unknown");
    }
  }, [projectId]);

  useEffect(() => {
    void count();
  }, [count]);

  useFileTreeEvents(projectId, {
    onAgentWorkChanged: () => void count(),
    onReviewItemsChanged: () => void count(),
    onAgentPolicyChanged: () => void count(),
    onConnected: () => void count(),
  });

  return total;
}
