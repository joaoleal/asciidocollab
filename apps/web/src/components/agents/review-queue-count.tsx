"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ClipboardCheck } from "lucide-react";
import type { ReviewQueueEntryDto } from "@asciidocollab/shared";
import { AgentBadge } from "@/components/agents/agent-badge";
import { AppDialog } from "@/components/ui/app-dialog";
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

/** What the list of waiting items shows. */
type QueueState = { kind: "loading" } | { kind: "error" } | { kind: "ready"; entries: ReviewQueueEntryDto[]; total: number };

/**
 * One item waiting for a decision: who asks, for whom, and exactly what approving it does.
 *
 * @param props - The queue entry.
 * @param props.entry - What waits for a decision.
 * @returns The list row.
 */
function QueueRow({ entry }: { entry: ReviewQueueEntryDto }) {
  if (entry.kind === "suggestion") return null;
  const { pendingAction } = entry;
  return (
    <li aria-label={pendingAction.summary} className="flex flex-col gap-1 rounded-md border p-3 text-sm">
      <AgentBadge agentName={pendingAction.agent.displayName} userName={pendingAction.actsFor} className="self-start" />
      <ul className="list-disc pl-5">
        {pendingAction.effects.map((effect) => (
          <li key={effect}>{effect}</li>
        ))}
      </ul>
      <span className="text-xs text-muted-foreground">Expires {new Date(pendingAction.expiresAt).toLocaleString()}</span>
    </li>
  );
}

/**
 * Counts the agents' open suggestions and pending actions waiting for a decision, in the project header
 * and the review panel, and opens every one of them in one click. It counts again whenever an agent's
 * work or the project's agent policy changes.
 *
 * @param props - The project and the size of the row it sits in.
 * @returns The count button and the list it opens.
 */
export function ReviewQueueCount({ projectId, size }: ReviewQueueCountProperties) {
  const [total, setTotal] = useState<number | "unknown" | null>(null);
  const [open, setOpen] = useState(false);
  const [queue, setQueue] = useState<QueueState>({ kind: "loading" });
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

  const loadQueue = useCallback(async () => {
    setQueue({ kind: "loading" });
    try {
      const page = await reviewQueueApi.queue(projectId);
      setQueue({ kind: "ready", entries: page.entries, total: page.total });
    } catch {
      setQueue({ kind: "error" });
    }
  }, [projectId]);

  useEffect(() => {
    void count();
  }, [count]);

  useFileTreeEvents(projectId, {
    onAgentWorkChanged: () => {
      void count();
      if (open) void loadQueue();
    },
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
        tooltip="Suggestions and actions from AI agents waiting for a decision"
        data-testid="review-queue-count"
        onClick={() => {
          setOpen(true);
          void loadQueue();
        }}
      >
        {shown}
      </Button>
      <AppDialog
        open={open}
        onOpenChange={setOpen}
        icon={ClipboardCheck}
        title="Waiting for review"
        description="What AI agents ask a person to decide in this project."
        dismissal="escape-or-outside"
        error={queue.kind === "error" ? "Could not read what waits for review. Close and open this list to try again." : null}
        footer={
          <Button size="form" variant="outline" onClick={() => setOpen(false)}>
            Close
          </Button>
        }
        data-testid="review-queue"
      >
        {queue.kind === "loading" && <p className="text-sm text-muted-foreground">Loading…</p>}
        {queue.kind === "ready" && queue.total === 0 && <p className="text-sm text-muted-foreground">Nothing waits for a decision.</p>}
        {queue.kind === "ready" && queue.total > 0 && (
          <ul className="flex flex-col gap-2">
            {queue.entries.map((entry) => (
              <QueueRow key={entry.kind === "suggestion" ? entry.suggestion.id : entry.pendingAction.id} entry={entry} />
            ))}
          </ul>
        )}
      </AppDialog>
    </>
  );
}
