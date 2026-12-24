"use client";

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { ChevronDown, ChevronRight, Plug, ShieldOff } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Pressable } from "@/components/ui/pressable";
import { ScrollArea } from "@/components/ui/scroll-area";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import { ConfirmationDialog } from "@/components/confirmation-dialog";
import { AgentActivityPanel } from "@/components/agents/agent-activity-panel";
import { agentFailureMessage } from "@/components/agents/agent-failure-message";
import { SCOPE_WORDS, accessLevel, permissionSentence } from "@/components/agents/agent-permissions";
import { DeclineAllDialog } from "@/components/agents/decline-all-dialog";
import { NarrowAgentDialog } from "@/components/agents/narrow-agent-dialog";
import { agentsApi } from "@/lib/api/agents";
import { usePagedList } from "@/hooks/use-paged-list";
import { formatRelativeTime } from "@/lib/format-relative-time";
import type { GrantProjectCoverage, OwnAgentGrant, OwnAgentGrantFilters, OwnAgentGrantPage, OwnGrantProject } from "@/lib/api/agents";

/** The filters a fresh section starts with: every agent that still has access. */
const NO_FILTERS: OwnAgentGrantFilters = { query: "", state: "CONNECTED", policy: "" };

/** How long before its access ends a row starts to say so, in ms: seven days. */
const ENDS_SOON_MS = 7 * 86_400_000;

const POLICY_OPTIONS = [
  { value: "", label: "Any policy" },
  { value: "ALLOWED", label: "Agents allowed" },
  { value: "SUGGEST_ONLY", label: "Suggestions only" },
  { value: "DISABLED", label: "Agents off" },
] as const;

const COVERAGE_OPTIONS = [
  { value: "all", label: "All projects" },
  { value: "covered", label: "Still covered" },
  { value: "removed", label: "Removed" },
] as const;

/**
 * Formats an ISO instant for a person in their own locale.
 *
 * @param iso - The instant.
 * @returns Date and time, to the minute.
 */
function when(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/**
 * Counts projects in words.
 *
 * @param count - Zero or more.
 * @returns "1 project", "2 projects".
 */
function projectWords(count: number): string {
  return count === 1 ? "1 project" : `${count} projects`;
}

/**
 * Says what is out of the ordinary about a connected agent; most rows have nothing to say.
 *
 * @param grant - One that may be paused, or near its end.
 * @returns A few words, or null.
 */
function exceptionWords(grant: OwnAgentGrant): string | null {
  if (grant.state === "PAUSED") return grant.pauseReason === "QUOTA" ? "Paused (limit reached)" : "Paused";
  if (grant.state === "REVOKED") return null;
  const left = new Date(grant.expiresAt).getTime() - Date.now();
  if (left <= 0) return "Access ended";
  if (left > ENDS_SOON_MS) return null;
  const days = Math.ceil(left / 86_400_000);
  return days === 1 ? "Ends within a day" : `Ends in ${days} days`;
}

/** One fact about a grant: its name beside its value. */
function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{name}</dt>
      <dd className="min-w-0">{children}</dd>
    </>
  );
}

/**
 * Says a grant's project list failed to load.
 *
 * @param error - What the request threw.
 * @returns The sentence shown above the list.
 */
function describeProjectsFailure(error: unknown): string {
  return agentFailureMessage(error, "load its projects");
}

/**
 * Says the list of connected agents failed to load.
 *
 * @param error - What the request threw.
 * @returns The sentence shown above the list.
 */
function describeGrantsFailure(error: unknown): string {
  return agentFailureMessage(error, "load your connected agents");
}

/**
 * One grant's projects: searchable, filterable by whether the grant still covers them, and paged.
 */
function GrantProjects({ grantId, coveredCount }: { grantId: string; coveredCount: number }) {
  const [query, setQuery] = useState("");
  const [coverage, setCoverage] = useState<GrantProjectCoverage>("all");
  const fetchProjects = useCallback(
    (cursor: string | null) => agentsApi.grantProjects(grantId, query, coverage, cursor),
    [grantId, query, coverage],
  );
  const { items: projects, total, hasMore, loading, error, showMore } = usePagedList<OwnGrantProject>(
    fetchProjects,
    describeProjectsFailure,
  );

  const complete = query === "" && coverage === "all";
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-40 flex-1">
          <Input
            className="h-9"
            aria-label="Search its projects"
            placeholder="Search its projects"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <Select<GrantProjectCoverage>
          aria-label="Which of its projects"
          layout="hug"
          value={coverage}
          onChange={setCoverage}
          options={COVERAGE_OPTIONS}
        />
      </div>
      {error !== null && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {projects.length > 0 && (
        <ScrollArea className="max-h-64 rounded-md border">
          <ul className="divide-y text-sm" aria-label="Its projects">
            {projects.map((project) => (
              <li key={project.id} className="flex items-center justify-between gap-3 px-3 py-2">
                <span className={project.removedAt === null ? "" : "text-muted-foreground line-through"}>{project.name}</span>
                {project.removedAt !== null && (
                  <span className="text-xs text-muted-foreground">removed {when(project.removedAt)}</span>
                )}
              </li>
            ))}
          </ul>
        </ScrollArea>
      )}
      {loading && <p className="text-sm text-muted-foreground">Loading its projects…</p>}
      {!loading && projects.length === 0 && error === null && (
        <p className="text-sm text-muted-foreground">No project matches.</p>
      )}
      {projects.length > 0 && (
        <div className="flex min-h-6 flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted-foreground">
            {complete ? `${coveredCount} covered, ${Math.max(0, total - coveredCount)} removed` : `${projectWords(total)} found`}
          </p>
          {hasMore && (
            <Button size="compact" variant="outline" busy={loading} onClick={showMore}>
              Show more of its projects
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/** What an opened row can show. */
type GrantView = "access" | "projects" | "activity";

/** Props of the facts about a grant. */
interface GrantAccessProperties {
  /** The grant shown. */
  grant: OwnAgentGrant;
  /** Whether the change of who may ask it for work is under way. */
  switching: boolean;
  /** Lets other editors ask it for work, or stops that. */
  onSwitchRequests: () => void;
}

/** What a grant allows, where and until when, and who may ask its agent for work. */
function GrantAccess({ grant, switching, onSwitchRequests }: GrantAccessProperties) {
  const refused = permissionSentence(Object.keys(SCOPE_WORDS).filter((scope) => !grant.scopes.includes(scope)));
  return (
    <dl className="grid grid-cols-[6rem_1fr] gap-x-3 gap-y-1.5">
      <Fact name="May">{permissionSentence(grant.scopes)}</Fact>
      {refused !== null && (
        <Fact name="May not">
          <span className="text-muted-foreground">{refused}</span>
        </Fact>
      )}
      <Fact name="Paths">
        {grant.pathPatterns.length === 0 ? "Whole projects" : <span className="break-all font-mono text-xs">{grant.pathPatterns.join(", ")}</span>}
      </Fact>
      <Fact name="Access ends">{when(grant.expiresAt)}</Fact>
      <Fact name="Last used">{when(grant.lastUsedAt)}</Fact>
      <Fact name="Edits today">{`${grant.editsToday} of ${grant.quotas.editsPerDay}`}</Fact>
      <Fact name="Requests">
        <span className="flex flex-wrap items-center gap-2">
          <span>{grant.allowRequestsFromEditors ? "From every editor of its projects" : "Only from you"}</span>
          <Button
            size="compact"
            variant="outline"
            busy={switching}
            tooltip={
              grant.allowRequestsFromEditors
                ? "Then only you can ask it for work in comments and tasks."
                : "Then other editors of its projects can ask it for work in comments and tasks. What it may do stays the same."
            }
            onClick={onSwitchRequests}
          >
            {grant.allowRequestsFromEditors ? "Allow only me" : "Allow other editors"}
          </Button>
        </span>
      </Fact>
    </dl>
  );
}

/** Props of one grant's row. */
interface GrantRowProperties {
  /** The grant shown. */
  grant: OwnAgentGrant;
  /** Whether its details are shown below it. */
  open: boolean;
  /** Called to show its details, or fold them away. */
  onToggle: () => void;
  /**
   * Called with the grant as changed, so the list shows its new state.
   *
   * @param changed - The grant after the change.
   */
  onChanged: (changed: OwnAgentGrant) => void;
  /** Called once its access is revoked, which takes it out of this list. */
  onRevoked: () => void;
}

/**
 * One agent: a row with how far its access goes and anything out of the ordinary, which opens to its access, projects,
 * activity and what its owner can change. A revoked one keeps only what still matters: its projects, its activity and
 * declining everything it proposed, since that outlives its access.
 */
function GrantRow({ grant, open, onToggle, onChanged, onRevoked }: GrantRowProperties) {
  const detailsId = useId();
  const [busy, setBusy] = useState<"pause" | "resume" | "revoke" | "requests" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<GrantView | null>(null);
  const [dialog, setDialog] = useState<"narrow" | "decline-all" | "revoke" | null>(null);
  const revoked = grant.state === "REVOKED";
  const shownView = view ?? (revoked ? "projects" : "access");
  const exception = exceptionWords(grant);
  const Arrow = open ? ChevronDown : ChevronRight;

  async function change(action: "pause" | "resume" | "revoke") {
    setBusy(action);
    setError(null);
    try {
      const { data } = await agentsApi.changeGrant(grant.id, action);
      if (action === "revoke") {
        setDialog(null);
        onRevoked();
      } else {
        onChanged({ ...grant, ...data });
      }
    } catch (error_) {
      setError(agentFailureMessage(error_, `${action} this agent`));
    } finally {
      setBusy(null);
    }
  }

  async function switchRequests() {
    setBusy("requests");
    setError(null);
    try {
      const { data } = await agentsApi.setEditorRequests(grant.id, !grant.allowRequestsFromEditors);
      onChanged({ ...grant, ...data });
    } catch (error_) {
      setError(agentFailureMessage(error_, "change who may ask it for work"));
    } finally {
      setBusy(null);
    }
  }

  const summary = [revoked ? null : accessLevel(grant.scopes), projectWords(grant.projectCount), `used ${formatRelativeTime(grant.lastUsedAt)}`];
  return (
    <li aria-label={grant.agentName}>
      <div className="flex items-center gap-3 pr-3">
        <Pressable
          className="flex min-w-0 flex-1 items-center gap-3 py-2 pl-3 hover:bg-accent/40"
          aria-expanded={open}
          aria-controls={open ? detailsId : undefined}
          onClick={onToggle}
        >
          <Arrow aria-hidden="true" className="h-4 w-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0">
            <span className="flex flex-wrap items-center gap-x-2">
              <span className="break-words font-medium">{grant.agentName}</span>
              {exception !== null && <Badge variant="secondary">{exception}</Badge>}
            </span>
            <span className="block text-xs text-muted-foreground">{summary.filter((part) => part !== null).join(" · ")}</span>
          </span>
        </Pressable>
        {grant.state === "ACTIVE" && (
          <Button
            size="compact"
            variant="outline"
            tooltip="Stop it for now. It keeps its access, and works again when you resume it."
            busy={busy === "pause"}
            onClick={() => void change("pause")}
          >
            Pause
          </Button>
        )}
        {grant.state === "PAUSED" && (
          <Button size="compact" variant="outline" tooltip="Let it work again, with the access it had." busy={busy === "resume"} onClick={() => void change("resume")}>
            Resume
          </Button>
        )}
      </div>
      {error !== null && dialog !== "revoke" && (
        <p role="alert" className="px-3 pb-2 text-destructive sm:pl-10">
          {error}
        </p>
      )}
      {open && (
        <div id={detailsId} className="space-y-3 pb-3 pl-3 pr-3 sm:pl-10">
          <SegmentedControl<GrantView>
            kind="tabs"
            label={`About ${grant.agentName}`}
            value={shownView}
            onChange={setView}
            options={(["access", "projects", "activity"] as const)
              .filter((option) => !revoked || option !== "access")
              .map((option) => ({
                value: option,
                label: { access: "Access", projects: `Projects (${grant.projectCount})`, activity: "Activity" }[option],
                id: `${detailsId}-${option}`,
                controls: `${detailsId}-panel`,
              }))}
          />
          <div role="tabpanel" id={`${detailsId}-panel`} aria-labelledby={`${detailsId}-${shownView}`}>
            {shownView === "access" && <GrantAccess grant={grant} switching={busy === "requests"} onSwitchRequests={() => void switchRequests()} />}
            {shownView === "projects" && <GrantProjects key={grant.updatedAt} grantId={grant.id} coveredCount={grant.projectCount} />}
            {shownView === "activity" && <AgentActivityPanel grant={grant} />}
          </div>
          <div className="flex flex-wrap gap-2 border-t pt-3">
            {!revoked && (
              <Button
                size="compact"
                variant="outline"
                opens="dialog"
                tooltip="Take away permissions, projects, paths or time. Giving something back needs a new consent."
                onClick={() => setDialog("narrow")}
              >
                Reduce access
              </Button>
            )}
            <Button
              size="compact"
              variant="outline"
              opens="dialog"
              tooltip="Turn down every suggestion and action of it that still waits for a decision."
              onClick={() => setDialog("decline-all")}
            >
              Decline all it proposed
            </Button>
            {!revoked && (
              <Button
                size="compact"
                variant="outline"
                opens="dialog"
                tooltip="End its access for good. Using it again needs a new connection."
                onClick={() => setDialog("revoke")}
              >
                Revoke
              </Button>
            )}
          </div>
        </div>
      )}
      {dialog === "narrow" && (
        <NarrowAgentDialog
          grant={grant}
          onClose={() => setDialog(null)}
          onNarrowed={(changed, projectCount) => {
            setDialog(null);
            onChanged({ ...grant, ...changed, projectCount });
          }}
        />
      )}
      {dialog === "decline-all" && (
        <DeclineAllDialog
          grantId={grant.id}
          agentName={grant.agentName}
          projectId={null}
          onClose={() => setDialog(null)}
          onDeclined={() => setDialog(null)}
        />
      )}
      <ConfirmationDialog
        open={dialog === "revoke"}
        onOpenChange={(shown) => {
          if (!shown) {
            setDialog(null);
            setError(null);
          }
        }}
        icon={ShieldOff}
        title={`Revoke ${grant.agentName}?`}
        description="It loses access to every project of this grant at once; its open streams close."
        tone="destructive"
        risk="Connecting it again needs a new consent."
        confirmLabel="Revoke"
        loading={busy === "revoke"}
        error={error}
        onConfirm={() => change("revoke")}
      />
    </li>
  );
}

/**
 * The account's Connected agents section: the way to connect an assistant, then a row for every grant the user gave,
 * the revoked ones apart, searchable, filterable by project policy, and paged. One row is open at a time. Revoke all stays disabled until the
 * complete, current list of grants it revokes is on screen, and sends exactly that list so the server
 * refuses if it changed.
 */
export function ConnectedAgentsSection() {
  const [filters, setFilters] = useState<OwnAgentGrantFilters>(NO_FILTERS);
  const [openId, setOpenId] = useState<string | null>(null);
  const [revokedName, setRevokedName] = useState<string | null>(null);
  const notice = useRef<HTMLParagraphElement>(null);
  const [confirmAll, setConfirmAll] = useState(false);
  const [revokingAll, setRevokingAll] = useState(false);
  const [revokeAllError, setRevokeAllError] = useState<string | null>(null);

  const fetchGrants = useCallback((cursor: string | null) => agentsApi.listGrants(filters, cursor), [filters]);
  const {
    items: grants,
    total,
    latestPage,
    hasMore,
    loading,
    error,
    showMore,
    reload,
    update,
  } = usePagedList<OwnAgentGrant, OwnAgentGrantPage>(fetchGrants, describeGrantsFailure);

  // The row that held the focus is gone, so the notice takes it.
  useEffect(() => {
    if (revokedName !== null) notice.current?.focus();
  }, [revokedName]);

  const connectedShown = filters.state === "CONNECTED";
  const filtered = filters.query !== "" || filters.policy !== "";
  let revokeAllReason: string | null = null;
  if (loading) revokeAllReason = "Wait until the list has loaded";
  else if (error !== null) revokeAllReason = "The list could not be loaded";
  else if (filtered) revokeAllReason = "Clear the search and filters to see every agent it revokes";
  else if (hasMore) revokeAllReason = "Show every agent first";
  else if (grants.length === 0) revokeAllReason = "No agent is connected";

  let emptyWords = connectedShown ? "No agent is connected." : "No agent was revoked.";
  if (filtered) emptyWords = "No agent matches.";

  async function revokeAll() {
    setRevokingAll(true);
    setRevokeAllError(null);
    try {
      await agentsApi.revokeAll(grants.map((grant) => ({ id: grant.id, updatedAt: grant.updatedAt })));
      setConfirmAll(false);
      await reload();
    } catch (error_) {
      setRevokeAllError(agentFailureMessage(error_, "revoke them; reload the list and check it again"));
    } finally {
      setRevokingAll(false);
    }
  }

  function replace(changed: OwnAgentGrant) {
    update((current) => current.map((grant) => (grant.id === changed.id ? changed : grant)));
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 basis-64 space-y-1.5">
            <CardTitle>Connected agents</CardTitle>
            <CardDescription>Agents you allowed to work in your projects, and what each may do. A project can allow less.</CardDescription>
          </div>
          <Button asChild icon={<Plug />}>
            <Link href="/dashboard/account/agents/connect">Connect an assistant</Link>
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-40 flex-1">
            <Input
              className="h-9"
              aria-label="Search agents"
              placeholder="Search agents"
              value={filters.query}
              onChange={(event) => setFilters((current) => ({ ...current, query: event.target.value }))}
            />
          </div>
          <SegmentedControl<OwnAgentGrantFilters["state"]>
            size="form"
            label="Which agents"
            value={filters.state}
            onChange={(state) => {
              setRevokedName(null);
              setFilters((current) => ({ ...current, state }));
            }}
            options={[
              { value: "CONNECTED", label: latestPage === null ? "Connected" : `Connected (${latestPage.counts.connected})` },
              { value: "REVOKED", label: latestPage === null ? "Revoked" : `Revoked (${latestPage.counts.revoked})` },
            ]}
          />
          <Select<string>
            aria-label="Project policy"
            layout="hug"
            value={filters.policy}
            onChange={(policy) => setFilters((current) => ({ ...current, policy }))}
            options={POLICY_OPTIONS}
          />
        </div>

        {error !== null && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {revokedName !== null && (
          <p ref={notice} tabIndex={-1} role="status" className="text-sm focus:outline-none">
            {`${revokedName} no longer has access. It is under Revoked, where you can decline what it proposed.`}
          </p>
        )}
        <div className="flex min-h-6 items-center justify-between gap-2">
          <p className="text-sm text-muted-foreground">
            {grants.length} of {total} shown
          </p>
          {connectedShown && (
            <Button size="compact" variant="outline" opens="dialog" disabledReason={revokeAllReason} onClick={() => setConfirmAll(true)}>
              Revoke all
            </Button>
          )}
        </div>
        {grants.length > 0 && (
          <ul className="divide-y overflow-hidden rounded-md border text-sm" aria-label="Connected agents">
            {grants.map((grant) => (
              <GrantRow
                key={grant.id}
                grant={grant}
                open={openId === grant.id}
                onToggle={() => setOpenId((current) => (current === grant.id ? null : grant.id))}
                onChanged={replace}
                onRevoked={() => {
                  setRevokedName(grant.agentName);
                  void reload();
                }}
              />
            ))}
          </ul>
        )}
        {loading && <p className="text-sm text-muted-foreground">Loading your connected agents…</p>}
        {!loading && grants.length === 0 && error === null && (
          <p className="text-sm text-muted-foreground">{emptyWords}</p>
        )}
        {hasMore && (
          <Button size="compact" variant="outline" busy={loading} onClick={showMore}>
            Show more agents
          </Button>
        )}
        <ConfirmationDialog
          open={confirmAll}
          onOpenChange={setConfirmAll}
          icon={ShieldOff}
          title="Revoke every connected agent?"
          description={`Revokes the ${grants.length} agents listed: ${grants.map((grant) => grant.agentName).join(", ")}.`}
          tone="destructive"
          risk="Each loses access at once and needs a new consent to connect again."
          confirmLabel="Revoke all"
          loading={revokingAll}
          error={revokeAllError}
          onConfirm={revokeAll}
        />
      </CardContent>
    </Card>
  );
}
