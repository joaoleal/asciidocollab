"use client";

import { useCallback, useEffect, useState } from "react";
import { ListX } from "lucide-react";
import type { AgentWaitingItemDto, AgentWaitingItemsDto } from "@asciidocollab/shared";
import { agentFailureMessage } from "@/components/agents/agent-failure-message";
import { VisibleText } from "@/components/review/suggestion-diff-view";
import { AppDialog } from "@/components/ui/app-dialog";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { agentsApi } from "@/lib/api/agents";

const OPERATION_WORDS: Readonly<Record<Extract<AgentWaitingItemDto, { kind: "suggestion" }>["operation"], string>> = {
  INSERT: "Insert",
  DELETE: "Delete",
  REPLACE: "Replace",
  CREATE_FILE: "New file",
  ADD_BINARY: "New image or file",
  REPLACE_BINARY: "Replace image or file",
};

/** One item as the person about to decline it recognises it; its project only where the list covers several. */
function WaitingItemRow({ item, withProject }: { item: AgentWaitingItemDto; withProject: boolean }) {
  const project = withProject ? `${item.projectName}: ` : "";
  if (item.kind === "pending-action") {
    return (
      <li className="rounded-md border p-2 text-sm [content-visibility:auto]">
        <span className="text-xs text-muted-foreground"><VisibleText text={`${project}asks for approval`} /></span>
        <ul className="list-disc pl-5">
          {item.effects.map((effect, index) => (
            <li key={index} className="whitespace-pre-wrap break-words">
              <VisibleText text={effect} />
            </li>
          ))}
        </ul>
      </li>
    );
  }
  const place = item.filePath === null ? "a deleted file" : `${item.filePath}${item.line === null ? "" : `, line ${item.line}`}`;
  return (
    <li className="rounded-md border p-2 text-sm [content-visibility:auto]">
      <span className="text-xs text-muted-foreground"><VisibleText text={`${project}${place}`} /></span>
      <p className="break-words">
        {`${OPERATION_WORDS[item.operation]} `}
        {item.before !== null && (
          <del className="bg-[hsl(var(--diff-removed)/0.15)]">
            <VisibleText text={item.before} />
          </del>
        )}{" "}
        {item.after !== null && (
          <ins className="bg-[hsl(var(--diff-added)/0.15)] no-underline">
            <VisibleText text={item.after} />
          </ins>
        )}
      </p>
    </li>
  );
}

/** Props of the dialog. */
interface DeclineAllDialogProperties {
  /** The agent. */
  grantId: string;
  /** Its name, for the title: untrusted plain text. */
  agentName: string;
  /** The project whose review list this is opened from, or null for every project of the person's own agent. */
  projectId: string | null;
  /** Closes the dialog with nothing declined. */
  onClose: () => void;
  /** Everything listed was declined. */
  onDeclined: () => void;
}

/**
 * Shows everything one agent has waiting and declines all of it. The button works only on the complete
 * list on screen, which stays as it is while the dialog is open and is what the request carries; when the
 * server says it is no longer the current one, the person reads the current list before deciding again.
 */
export function DeclineAllDialog({ grantId, agentName, projectId, onClose, onDeclined }: DeclineAllDialogProperties) {
  const [list, setList] = useState<AgentWaitingItemsDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [declining, setDeclining] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setList(await agentsApi.waitingItems(grantId, projectId));
    } catch (error_) {
      setList(null);
      setError(agentFailureMessage(error_, "load what it proposed"));
    } finally {
      setLoading(false);
    }
  }, [grantId, projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  const items = list?.data ?? [];
  const total = list?.total ?? 0;
  let reason: string | null = null;
  if (loading) reason = "Wait until the list has loaded";
  else if (error !== null) reason = "Read the current list first";
  else if (total === 0) reason = "Nothing waits for a decision";
  else if (items.length < total) reason = "Too many to decline at once; decline some in the review lists first";

  async function decline() {
    setDeclining(true);
    try {
      const shown = items.map(({ id, kind, updatedAt }) => ({ id, kind, updatedAt }));
      await agentsApi.declineAll(grantId, { items: shown, ...(projectId === null ? {} : { projectId }) });
      onDeclined();
    } catch (error_) {
      setError(agentFailureMessage(error_, "decline them"));
      setDeclining(false);
    }
  }

  return (
    <AppDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      icon={ListX}
      size="lg"
      body="fill"
      title={`Decline everything ${agentName} proposed?`}
      description={projectId === null ? "Covers every project where you may decide. No document changes." : "Covers this project. No document changes."}
      tone="destructive"
      risk="The suggestions and requests listed are gone for good; the agent is told."
      error={error}
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabledReason={declining && "Wait until it is done"}>
            Cancel
          </Button>
          {error !== null && (
            <Button variant="outline" busy={loading} onClick={() => void load()}>
              Show the current list
            </Button>
          )}
          <Button variant="destructive" busy={declining} disabledReason={reason} onClick={() => void decline()}>
            {reason === null || (error !== null && items.length > 0) ? `Decline ${items.length}` : "Decline all"}
          </Button>
        </>
      }
      data-testid="decline-all"
    >
      {loading && <p className="text-sm text-muted-foreground">Loading everything it proposed…</p>}
      {!loading && list !== null && total === 0 && <p className="text-sm text-muted-foreground">Nothing it proposed waits for a decision.</p>}
      {items.length < total && <p className="text-sm">{`${items.length} of ${total} shown.`}</p>}
      {items.length > 0 && (
        <ScrollArea className="min-h-32 flex-1" tabIndex={0} aria-label="Everything it proposed" role="region">
          <ul className="flex flex-col gap-2">
            {items.map((item) => (
              <WaitingItemRow key={item.id} item={item} withProject={projectId === null} />
            ))}
          </ul>
        </ScrollArea>
      )}
    </AppDialog>
  );
}
