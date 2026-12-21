"use client";

import { useCallback, useEffect, useState } from "react";
import type { AgentActivityEntryDto, AgentActivityPageDto } from "@asciidocollab/shared";
import { agentActivityWords } from "@/components/agents/agent-activity-words";
import { agentFailureMessage } from "@/components/agents/agent-failure-message";
import { Button } from "@/components/ui/button";
import { agentsApi, type OwnAgentGrant } from "@/lib/api/agents";
import { formatAuditAction } from "@/lib/audit-log-format";

/** What an entry was about, in the order a person reads it. */
function subjectOf({ operation, path, projectName, reason }: AgentActivityEntryDto): string {
  const words = [operation, path, projectName === null ? null : `in ${projectName}`, reason === null ? null : `(${reason.toLowerCase().replaceAll("_", " ")})`];
  return words.filter((word) => word !== null).join(" ");
}

/** Props of the activity panel. */
interface AgentActivityPanelProperties {
  /** The agent whose activity is shown. */
  grant: OwnAgentGrant;
}

/**
 * What one agent is doing now, how much of each limit it uses, and what it did and was done to it,
 * newest first and a page at a time. File names and projects are shown as plain text.
 */
export function AgentActivityPanel({ grant }: AgentActivityPanelProperties) {
  const [first, setFirst] = useState<AgentActivityPageDto | null>(null);
  const [entries, setEntries] = useState<AgentActivityEntryDto[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (cursor: string | null) => {
      setLoading(true);
      setError(null);
      try {
        const page = await agentsApi.activity(grant.id, cursor);
        if (cursor === null) setFirst(page);
        setEntries((shown) => (cursor === null ? page.data : [...shown, ...page.data]));
        setNextCursor(page.nextCursor);
      } catch (error_) {
        setError(agentFailureMessage(error_, "load its activity"));
      } finally {
        setLoading(false);
      }
    },
    [grant.id],
  );

  useEffect(() => {
    void load(null);
  }, [load]);

  const { openSuggestionsPerProject, suggestionsPerProposal } = grant.quotas;
  const most = first?.mostOpenSuggestions ?? null;
  return (
    <div className="space-y-3 text-sm">
      {error !== null && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {first !== null && (
        <>
          {first.now.length === 0 && <p>Not working right now.</p>}
          {first.now.map(({ projectName, agent }) => (
            <p key={projectName}>{`Now ${agentActivityWords(agent)} in ${projectName}`}</p>
          ))}
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
            <dt className="text-muted-foreground">Suggestions waiting in one project</dt>
            <dd>{most === null ? `0 of ${openSuggestionsPerProject}` : `${most.count} of ${openSuggestionsPerProject} (${most.projectName})`}</dd>
            <dt className="text-muted-foreground">Suggestions sent together</dt>
            <dd>{`at most ${suggestionsPerProposal}`}</dd>
          </dl>
          {entries.length === 0 && <p className="text-muted-foreground">Nothing recorded yet.</p>}
          <ul className="space-y-1" aria-label="What it did">
            {entries.map((entry) => (
              <li key={entry.id} className="flex flex-wrap items-baseline gap-x-2">
                <time dateTime={entry.at} className="text-xs text-muted-foreground">
                  {new Date(entry.at).toLocaleString()}
                </time>
                <span>{formatAuditAction(entry.action)}</span>
                <span className="min-w-0 break-words text-muted-foreground">{subjectOf(entry)}</span>
                {entry.by !== "agent" && <span className="text-xs text-muted-foreground">{entry.by === "user" ? "by you" : "automatically"}</span>}
              </li>
            ))}
          </ul>
        </>
      )}
      {loading && <p className="text-muted-foreground">Loading its activity…</p>}
      {nextCursor !== null && (
        <Button size="compact" variant="outline" busy={loading} onClick={() => void load(nextCursor)}>
          Show more of its activity
        </Button>
      )}
    </div>
  );
}
