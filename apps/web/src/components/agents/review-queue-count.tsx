"use client";

import { useState } from "react";
import { ClipboardCheck } from "lucide-react";
import { ReviewQueueDialog } from "@/components/agents/review-queue-dialog";
import { Button } from "@/components/ui/button";
import { useReviewQueueTotal, type ReviewQueueTotal } from "@/hooks/use-review-queue-total";

/** Props of the button that opens what waits for review. */
interface ReviewQueueButtonProperties {
  /** How many items wait. */
  total: ReviewQueueTotal;
  /** The row it sits in: the editor header's toolbar, or the review panel's compact header. */
  size: "toolbar" | "compact";
  /** Opens the list. */
  onOpen: () => void;
}

/**
 * Says how many suggestions and agent actions wait for a decision, and opens them. It shows only when there is
 * something to decide, or when the count could not be read and there may be.
 */
export function ReviewQueueButton({ total, size, onOpen }: ReviewQueueButtonProperties) {
  if (total === null || total === 0) return null;
  return (
    <Button
      size={size}
      variant={size === "toolbar" ? "outline" : "ghost"}
      opens="dialog"
      icon={<ClipboardCheck />}
      aria-label={`Waiting for review: ${total}`}
      tooltip="Suggested changes and agent actions waiting for a decision"
      data-testid="review-queue-count"
      onClick={onOpen}
    >
      {total === "unknown" ? "To review" : `${total} to review`}
    </Button>
  );
}

/** Props of the review count. */
interface ReviewQueueCountProperties {
  /** The project whose waiting items are counted. */
  projectId: string;
  /** The row it sits in. */
  size: "toolbar" | "compact";
}

/** The review button with its own count and list, for a view that shows nothing else about agents. */
export function ReviewQueueCount({ projectId, size }: ReviewQueueCountProperties) {
  const total = useReviewQueueTotal(projectId);
  const [open, setOpen] = useState(false);
  return (
    <>
      <ReviewQueueButton total={total} size={size} onOpen={() => setOpen(true)} />
      {open && <ReviewQueueDialog projectId={projectId} onClose={() => setOpen(false)} />}
    </>
  );
}
