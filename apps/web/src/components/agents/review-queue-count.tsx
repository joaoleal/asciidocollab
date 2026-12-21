"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ClipboardCheck } from "lucide-react";
import { ReviewQueueDialog } from "@/components/agents/review-queue-dialog";
import { Button } from "@/components/ui/button";
import { useFileTreeEvents } from "@/hooks/use-file-tree-events";
import { reviewQueueApi } from "@/lib/api/review-queue";

/** Props of the review count. */
interface ReviewQueueCountProperties {
  /** The project whose waiting items are counted. */
  projectId: string;
  /** The row it sits in: the editor header's toolbar, or the review panel's compact header. */
  size: "toolbar" | "compact";
}

/**
 * Counts the open suggestions and pending actions waiting for a decision, in the project header and the
 * review panel, and opens every one of them in one click. It counts again whenever a suggestion, an
 * agent's work or the project's agent policy changes.
 *
 * @param props - The project and the size of the row it sits in.
 * @returns The count button and the list it opens.
 */
export function ReviewQueueCount({ projectId, size }: ReviewQueueCountProperties) {
  const [total, setTotal] = useState<number | "unknown" | null>(null);
  const [open, setOpen] = useState(false);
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

  let shown = "…";
  let spoken = "counting";
  if (total === "unknown") {
    shown = "?";
    spoken = "unknown";
  } else if (total !== null) {
    shown = String(total);
    spoken = shown;
  }

  return (
    <>
      <Button
        size={size}
        variant="ghost"
        opens="dialog"
        icon={<ClipboardCheck />}
        aria-label={`Waiting for review: ${spoken}`}
        tooltip="Suggested changes and agent actions waiting for a decision"
        data-testid="review-queue-count"
        onClick={() => setOpen(true)}
      >
        {shown}
      </Button>
      {open && <ReviewQueueDialog projectId={projectId} onClose={() => setOpen(false)} />}
    </>
  );
}
