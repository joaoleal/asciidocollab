"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ClipboardCheck } from "lucide-react";
import type { ReviewQueueEntryDto } from "@asciidocollab/shared";
import { DeclineAllDialog } from "@/components/agents/decline-all-dialog";
import { HostedSuggestionNotice, PendingActionCard, SuggestionBulkBar, SuggestionCard, type PendingActionNotice } from "@/components/review";
import { useSuggestionDecisions } from "@/components/review/suggestion-decisions";
import { AppDialog } from "@/components/ui/app-dialog";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { useFileTreeEvents } from "@/hooks/use-file-tree-events";
import { reviewQueueApi } from "@/lib/api/review-queue";

/** The filter choice that keeps everything. */
const ANY = "";

/** What has been read of the queue under the current filter. */
type QueueState =
  | { kind: "loading" }
  | { kind: "error" }
  | { kind: "ready"; entries: ReviewQueueEntryDto[]; total: number; next: string | null };

/** The names of the agents and files met so far, so a filter keeps offering what it filters out. */
type FilterChoices = Readonly<Record<"agents" | "files", ReadonlyMap<string, string>>>;

const NO_CHOICES: FilterChoices = { agents: new Map(), files: new Map() };

function withChoices(known: FilterChoices, entries: readonly ReviewQueueEntryDto[]): FilterChoices {
  const agents = new Map(known.agents);
  const files = new Map(known.files);
  for (const entry of entries) {
    if (entry.kind === "pending-action") {
      const { grantId, agent, actsFor } = entry.pendingAction;
      agents.set(grantId, `${agent.displayName} for ${actsFor}`);
      continue;
    }
    const { grantId, author, actsFor, fileId, filePath } = entry.suggestion;
    if (grantId !== null) agents.set(grantId, actsFor === null ? author.displayName : `${author.displayName} for ${actsFor}`);
    if (fileId !== null && filePath !== null) files.set(fileId, filePath);
  }
  return { agents, files };
}

function toOptions(everything: string, choices: ReadonlyMap<string, string>) {
  const named = [...choices].map(([value, label]) => ({ value, label })).toSorted((a, b) => a.label.localeCompare(b.label));
  return [{ value: ANY, label: everything }, ...named];
}

/** Properties of one row of the list. */
interface QueueRowProperties {
  /** What waits for a decision. */
  entry: ReviewQueueEntryDto;
  /**
   * Learns what came of a decision about an agent's request.
   *
   * @param notice - The outcome, in words to show.
   */
  onDecided: (notice: PendingActionNotice) => void;
}

/**
 * One item waiting for a decision, as its card.
 *
 * @param props - The queue entry and who learns of its decision.
 * @returns The list row.
 */
function QueueRow({ entry, onDecided }: QueueRowProperties) {
  return entry.kind === "suggestion" ? (
    <li>
      <SuggestionCard suggestion={entry.suggestion} showFile />
    </li>
  ) : (
    <li aria-label={entry.pendingAction.summary}>
      <PendingActionCard action={entry.pendingAction} onDecided={onDecided} />
    </li>
  );
}

/** Props of the project's review list. */
interface ReviewQueueDialogProperties {
  /** The project whose waiting items are listed. */
  projectId: string;
  /** Closes the list. */
  onClose: () => void;
}

/**
 * Lists everything in a project that waits for a person's decision, across its files, filtered by agent
 * and file. Suggestions are accepted and rejected here with no file open,
 * and under one agent's filter everything it proposed is declined together. The list follows what others
 * decide meanwhile and keeps the pages already shown.
 *
 * @param props - The project and what closes the list.
 * @returns The open dialog.
 */
export function ReviewQueueDialog({ projectId, onClose }: ReviewQueueDialogProperties) {
  const [queue, setQueue] = useState<QueueState>({ kind: "loading" });
  const [agent, setAgent] = useState(ANY);
  const [file, setFile] = useState(ANY);
  const [choices, setChoices] = useState(NO_CHOICES);
  const [decliningAll, setDecliningAll] = useState(false);
  const [decided, setDecided] = useState<PendingActionNotice | null>(null);
  const { canDecide } = useSuggestionDecisions();
  const [loadingMore, setLoadingMore] = useState(false);
  const latest = useRef(0);
  const shown = useRef(0);

  /** Reads the queue again under the current filter, as many entries as are shown now. */
  const load = useCallback(async () => {
    const request = ++latest.current;
    try {
      const entries: ReviewQueueEntryDto[] = [];
      let cursor: string | null = null;
      let total = 0;
      do {
        const page = await reviewQueueApi.queue(projectId, { agent, file, cursor });
        entries.push(...page.entries);
        cursor = page.nextCursor;
        total = page.total;
      } while (cursor !== null && entries.length < shown.current);
      if (request !== latest.current) return;
      shown.current = entries.length;
      setChoices((known) => withChoices(known, entries));
      setQueue({ kind: "ready", entries, total, next: cursor });
    } catch {
      if (request === latest.current) setQueue({ kind: "error" });
    }
  }, [projectId, agent, file]);

  useEffect(() => {
    shown.current = 0;
    setQueue({ kind: "loading" });
    void load();
  }, [load]);

  useFileTreeEvents(projectId, {
    onAgentWorkChanged: () => void load(),
    onReviewItemsChanged: () => void load(),
    onConnected: () => void load(),
  });

  const loadMore = async () => {
    if (queue.kind !== "ready" || queue.next === null) return;
    const request = ++latest.current;
    setLoadingMore(true);
    try {
      const page = await reviewQueueApi.queue(projectId, { agent, file, cursor: queue.next });
      if (request !== latest.current) return;
      const entries = [...queue.entries, ...page.entries];
      shown.current = entries.length;
      setChoices((known) => withChoices(known, page.entries));
      setQueue({ kind: "ready", entries, total: page.total, next: page.nextCursor });
    } catch {
      if (request === latest.current) setQueue({ kind: "error" });
    } finally {
      setLoadingMore(false);
    }
  };

  const settle = (notice: PendingActionNotice) => {
    setDecided(notice);
    void load();
  };

  const failure = decided?.failed === true ? decided.text : null;
  const filtered = agent !== ANY || file !== ANY;
  // One item leaves nothing to filter; under a filter they stay, or it could not be taken off.
  const filterable = filtered || (queue.kind === "ready" && queue.total > 1);
  const suggestions = queue.kind === "ready" ? queue.entries.flatMap((entry) => (entry.kind === "suggestion" ? [entry.suggestion] : [])) : [];

  return (
    <AppDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      icon={ClipboardCheck}
      size="lg"
      title="Waiting for review"
      description="Changes suggested in this project, and what AI agents ask a person to decide."
      dismissal="escape-or-outside"
      error={queue.kind === "error" ? "Could not read what waits for review. Close and open this list to try again." : failure}
      footer={
        <Button size="form" variant="outline" onClick={onClose}>
          Close
        </Button>
      }
      data-testid="review-queue"
    >
      <HostedSuggestionNotice />
      <p role="status" className="text-sm empty:hidden">
        {decided?.failed === false && decided.text}
      </p>
      {filterable && (choices.agents.size > 0 || choices.files.size > 0) && (
        <div className="grid grid-cols-2 gap-2">
          <Select size="toolbar" aria-label="Filter by agent" value={agent} options={toOptions("All agents and people", choices.agents)} onChange={setAgent} />
          <Select size="toolbar" aria-label="Filter by file" value={file} options={toOptions("All files", choices.files)} onChange={setFile} />
        </div>
      )}
      {queue.kind === "loading" && <p className="text-sm text-muted-foreground">Loading…</p>}
      {queue.kind === "ready" && queue.total === 0 && (
        <p className="text-sm text-muted-foreground">{filtered ? "Nothing matches these filters." : "Nothing waits for a decision."}</p>
      )}
      {canDecide && agent !== ANY && queue.kind === "ready" && queue.total > 0 && (
        <div className="flex">
          <Button
            size="toolbar"
            variant="outline"
            opens="dialog"
            tooltip="Lists everything this agent proposed in the project, whatever the file, and declines it"
            onClick={() => setDecliningAll(true)}
          >
            Decline all of this agent
          </Button>
        </div>
      )}
      <SuggestionBulkBar suggestions={suggestions} />
      {queue.kind === "ready" && queue.total > 0 && (
        <ul className="flex flex-col gap-2">
          {queue.entries.map((entry) => (
            <QueueRow key={entry.kind === "suggestion" ? entry.suggestion.id : entry.pendingAction.id} entry={entry} onDecided={settle} />
          ))}
        </ul>
      )}
      {queue.kind === "ready" && queue.next !== null && (
        <Button size="form" variant="outline" busy={loadingMore} onClick={() => void loadMore()}>
          {`Show more (${queue.entries.length} of ${queue.total})`}
        </Button>
      )}
      {decliningAll && (
        <DeclineAllDialog
          grantId={agent}
          agentName={choices.agents.get(agent) ?? "this agent"}
          projectId={projectId}
          onClose={() => setDecliningAll(false)}
          onDeclined={() => {
            setDecliningAll(false);
            void load();
          }}
        />
      )}
    </AppDialog>
  );
}
