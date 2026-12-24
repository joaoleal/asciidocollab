"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AgentActivityEntryDto, AgentActivityPageDto } from "@asciidocollab/shared";
import { agentActivityWords } from "@/components/agents/agent-activity-words";
import { agentFailureMessage } from "@/components/agents/agent-failure-message";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select } from "@/components/ui/select";
import { agentsApi, type OwnAgentGrant } from "@/lib/api/agents";
import { formatAuditAction } from "@/lib/audit-log-format";

/** What a read looked at, in words; the operation itself is the server's name for it. */
const READS: ReadonlyMap<string, string> = new Map([
  ["file", "Read file"],
  ["conflict", "Read what others wrote meanwhile"],
  ["changes", "Read what changed in file"],
  ["outline", "Read file outline"],
  ["files", "Listed files"],
  ["project", "Read project details"],
  ["projects", "Listed projects"],
  ["presence", "Looked who works on file"],
  ["review-items", "Read comments and suggestions"],
  ["suggestion-decisions", "Read what was decided"],
  ["search", "Searched"],
  ["git.status", "Read git status"],
  ["git.log", "Read git history"],
  ["git.diff", "Compared git versions"],
]);

/** What was done, without "Agent", which every row of one agent's list would repeat. */
function wordsOf({ action, operation }: AgentActivityEntryDto): string {
  const read = action === "agent.read" && operation !== null ? READS.get(operation) : undefined;
  if (read !== undefined) return read;
  const words = formatAuditAction(action).replace(/^Agent /, "");
  return words.charAt(0) + words.slice(1).toLowerCase();
}

/** Why it happened: a code such as `QUOTA` in lower case, a person's own words as they wrote them. */
function reasonOf(reason: string): string {
  return /^[A-Z_]+$/.test(reason) ? reason.toLowerCase().replaceAll("_", " ") : reason;
}

/** The day and minute, with the year only where it is not this one; the full time is in the tooltip. */
function shortTime(at: Date): string {
  const year = at.getFullYear() === new Date().getFullYear() ? undefined : "numeric";
  return at.toLocaleString([], { year, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

const ACTORS: Readonly<Record<AgentActivityEntryDto["by"], string>> = { agent: "Agent", user: "You", system: "Automatic" };

const COLUMNS = ["When", "What", "File", "Project", "By"];

type Shown = "changes" | "all";

const SHOWN_OPTIONS: { value: Shown; label: string }[] = [
  { value: "changes", label: "Changes and decisions" },
  { value: "all", label: "Everything, also reads and sign-ins" },
];

/** One recorded action as a table row. File names and reasons are shown as plain text. */
function ActivityRow({ entry }: { entry: AgentActivityEntryDto }) {
  const at = new Date(entry.at);
  return (
    <tr className="border-b align-top last:border-0">
      <td className="whitespace-nowrap px-2 py-1 text-muted-foreground">
        <time dateTime={entry.at} title={at.toLocaleString()}>
          {shortTime(at)}
        </time>
      </td>
      <td className="px-2 py-1">
        {wordsOf(entry)}
        {entry.reason !== null && <span className="block break-words text-muted-foreground">{reasonOf(entry.reason)}</span>}
      </td>
      <td className="break-words px-2 py-1">{entry.path ?? "—"}</td>
      <td className="break-words px-2 py-1">{entry.projectName ?? "—"}</td>
      <td className="whitespace-nowrap px-2 py-1 text-muted-foreground">{ACTORS[entry.by]}</td>
    </tr>
  );
}

/** Props of the activity panel. */
interface AgentActivityPanelProperties {
  /** The agent whose activity is shown. */
  grant: OwnAgentGrant;
}

/**
 * What one agent is doing now, how much of each limit it uses, and a table of what it did and was done
 * to it, newest first and a page at a time. The table scrolls in its own frame, so a long history never
 * lengthens the page, and starts without the reads and sign-ins that would bury what changed.
 */
export function AgentActivityPanel({ grant }: AgentActivityPanelProperties) {
  const [first, setFirst] = useState<AgentActivityPageDto | null>(null);
  const [entries, setEntries] = useState<AgentActivityEntryDto[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [show, setShow] = useState<Shown>("changes");
  const [total, setTotal] = useState(0);
  const latest = useRef(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (cursor: string | null) => {
      const request = ++latest.current;
      setLoading(true);
      setError(null);
      try {
        const page = await agentsApi.activity(grant.id, show, cursor);
        if (request !== latest.current) return;
        if (cursor === null) setFirst(page);
        setEntries((shown) => (cursor === null ? page.data : [...shown, ...page.data]));
        setNextCursor(page.nextCursor);
        setTotal(page.total);
      } catch (error_) {
        if (request === latest.current) setError(agentFailureMessage(error_, "load its activity"));
      } finally {
        if (request === latest.current) setLoading(false);
      }
    },
    [grant.id, show],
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
          <div className="overflow-hidden rounded-md border">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/40 px-3 py-1">
              <span role="status" className="text-muted-foreground">
                {entries.length < total ? `Newest ${entries.length.toLocaleString()} of ${total.toLocaleString()}` : `${total.toLocaleString()} recorded`}
              </span>
              <div className="w-72 max-w-full">
                <Select size="toolbar" aria-label="What to show" value={show} options={SHOWN_OPTIONS} onChange={(value) => setShow(value === "all" ? "all" : "changes")} />
              </div>
            </div>
            {entries.length === 0 ? (
              <p className="px-3 py-2 text-muted-foreground">{show === "all" ? "Nothing recorded yet." : "It has changed nothing yet."}</p>
            ) : (
              <ScrollArea className="max-h-80 overflow-x-auto" tabIndex={0} role="region" aria-label="What it did, scrollable">
                <table className="w-full min-w-[32rem] text-left text-xs" aria-label="What it did">
                  <thead className="sticky top-0 z-10 bg-muted">
                    <tr>
                      {COLUMNS.map((column) => (
                        <th key={column} scope="col" className="px-2 py-1 font-medium">
                          {column}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {entries.map((entry) => (
                      <ActivityRow key={entry.id} entry={entry} />
                    ))}
                  </tbody>
                </table>
              </ScrollArea>
            )}
          </div>
        </>
      )}
      {loading && first === null && <p className="text-muted-foreground">Loading its activity…</p>}
      {nextCursor !== null && (
        <Button size="compact" variant="outline" busy={loading} onClick={() => void load(nextCursor)}>
          Show older activity
        </Button>
      )}
    </div>
  );
}
