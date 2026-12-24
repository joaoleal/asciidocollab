"use client";

import { Fragment, useCallback, useEffect, useId, useRef, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { AgentActivityEntryDto, AgentActivityPageDto } from "@asciidocollab/shared";
import { agentActivityWords } from "@/components/agents/agent-activity-words";
import { agentFailureMessage } from "@/components/agents/agent-failure-message";
import { Button } from "@/components/ui/button";
import { Pressable } from "@/components/ui/pressable";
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
function reasonOf({ reason }: AgentActivityEntryDto): string | null {
  if (reason === null || reason === "USER") return null;
  return /^[A-Z_]+$/.test(reason) ? reason.toLowerCase().replaceAll("_", " ") : reason;
}

/** The day a row is listed under: today, yesterday, or the date, with the year only where it is not this one. */
function dayOf(at: Date): string {
  const today = new Date();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (at.toDateString() === today.toDateString()) return "Today";
  if (at.toDateString() === yesterday.toDateString()) return "Yesterday";
  const year = at.getFullYear() === today.getFullYear() ? undefined : "numeric";
  return at.toLocaleDateString([], { year, weekday: "long", month: "long", day: "numeric" });
}

/** Groups entries, already newest first, by the day they happened. */
function byDay(entries: readonly AgentActivityEntryDto[]): { day: string; entries: AgentActivityEntryDto[] }[] {
  const days: { day: string; entries: AgentActivityEntryDto[] }[] = [];
  for (const entry of entries) {
    const day = dayOf(new Date(entry.at));
    const last = days.at(-1);
    if (last?.day === day) last.entries.push(entry);
    else days.push({ day, entries: [entry] });
  }
  return days;
}

/** The file's name and where it is. The name comes first, so a long folder path never pushes it out of sight. */
function placeOf({ path, request, projectName }: AgentActivityEntryDto): { name: string; where: string | null } {
  if (path === null) return request === null ? { name: projectName ?? "—", where: null } : { name: request, where: projectName };
  const slash = path.lastIndexOf("/");
  const where = [projectName, slash > 0 ? path.slice(0, slash) : null].filter((part) => part !== null);
  return { name: path.slice(slash + 1), where: where.length === 0 ? null : where.join(" · ") };
}

const ACTORS: Readonly<Record<AgentActivityEntryDto["by"], string>> = { agent: "The agent", user: "You", system: "Automatic" };

/** Who did it, said in a row only when it was not the agent. */
const BY: Readonly<Record<AgentActivityEntryDto["by"], string | null>> = { agent: null, user: "by you", system: "automatically" };

type Shown = "changes" | "all";

const SHOWN_OPTIONS: { value: Shown; label: string }[] = [
  { value: "changes", label: "Changes and decisions" },
  { value: "all", label: "Everything, also reads and sign-ins" },
];

/** Everything recorded about one action, wrapped and never cut off. */
function ActivityDetails({ entry }: { entry: AgentActivityEntryDto }) {
  const facts: [string, string | null][] = [
    ["When", new Date(entry.at).toLocaleString()],
    ["Who", ACTORS[entry.by]],
    ["Project", entry.projectName],
    ["File", entry.path],
    ["Request", entry.request],
    ["Reason", reasonOf(entry)],
  ];
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5">
      {facts.map(([name, value]) =>
        value === null ? null : (
          <Fragment key={name}>
            <dt className="text-muted-foreground">{name}</dt>
            <dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">{value}</dd>
          </Fragment>
        ),
      )}
    </dl>
  );
}

/**
 * One recorded action: a row that cuts long names and reasons off and opens to show them whole. File names
 * and reasons are shown as plain text.
 */
function ActivityRow({ entry }: { entry: AgentActivityEntryDto }) {
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const { name, where } = placeOf(entry);
  const note = [BY[entry.by], reasonOf(entry)].filter((part) => part !== null).join(": ");
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <>
      <tr className="relative border-t align-top hover:bg-muted/40">
        <td className="whitespace-nowrap py-2.5 pl-3 text-muted-foreground">
          <time dateTime={entry.at}>{new Date(entry.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</time>
        </td>
        <td className="px-3 py-2.5">
          <Pressable
            className="grid w-full gap-x-3 gap-y-1 after:absolute after:inset-0 sm:grid-cols-2"
            aria-expanded={open}
            aria-controls={open ? detailsId : undefined}
            onClick={() => setOpen(!open)}
          >
            <span className="min-w-0">
              <span className="block truncate">{wordsOf(entry)}</span>
              {note !== "" && <span className="block truncate text-xs text-muted-foreground">{note}</span>}
            </span>
            <span className="min-w-0">
              <span className="block truncate">{name}</span>
              {where !== null && <span className="block truncate text-xs text-muted-foreground">{where}</span>}
            </span>
          </Pressable>
        </td>
        <td className="py-3 pr-3 text-muted-foreground">
          <Chevron className="ml-auto h-4 w-4" aria-hidden="true" />
        </td>
      </tr>
      {open && (
        <tr id={detailsId}>
          <td colSpan={3} className="px-3 pb-3 pt-1">
            <div className="rounded-md bg-muted/40 p-3">
              <ActivityDetails entry={entry} />
            </div>
          </td>
        </tr>
      )}
    </>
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
            <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/40 px-3 py-2">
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
              <ScrollArea className="max-h-[28rem]" tabIndex={0} role="region" aria-label="What it did, scrollable">
                <table className="w-full table-fixed text-left text-sm" aria-label="What it did">
                  <colgroup>
                    <col className="w-20" />
                    <col />
                    <col className="w-9" />
                  </colgroup>
                  <thead className="sr-only">
                    <tr>
                      <th scope="col">Time</th>
                      <th scope="col">What and where</th>
                      <th scope="col">Details</th>
                    </tr>
                  </thead>
                  {byDay(entries).map(({ day, entries: ofDay }) => (
                    <tbody key={day}>
                      <tr>
                        <th scope="rowgroup" colSpan={3} className="sticky top-0 z-10 bg-muted px-3 py-1.5 text-xs font-medium text-muted-foreground">
                          {day}
                        </th>
                      </tr>
                      {ofDay.map((entry) => (
                        <ActivityRow key={entry.id} entry={entry} />
                      ))}
                    </tbody>
                  ))}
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
