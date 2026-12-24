"use client";

import { useCallback, useState, type ReactNode } from "react";
import Link from "next/link";
import { Bot, ChevronDown, ChevronRight, Plug, ShieldOff } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select } from "@/components/ui/select";
import { ConfirmationDialog } from "@/components/confirmation-dialog";
import { AgentActivityPanel } from "@/components/agents/agent-activity-panel";
import { agentFailureMessage } from "@/components/agents/agent-failure-message";
import { PermissionOverview, accessLevel } from "@/components/agents/agent-permissions";
import { DeclineAllDialog } from "@/components/agents/decline-all-dialog";
import { NarrowAgentDialog } from "@/components/agents/narrow-agent-dialog";
import { agentsApi } from "@/lib/api/agents";
import { usePagedList } from "@/hooks/use-paged-list";
import type { GrantProjectCoverage, OwnAgentGrant, OwnAgentGrantFilters, OwnGrantProject } from "@/lib/api/agents";

/** The filters a fresh section starts with: none, so the whole list can be shown. */
const NO_FILTERS: OwnAgentGrantFilters = { query: "", state: "", policy: "" };

const STATE_OPTIONS = [
  { value: "", label: "Any state" },
  { value: "ACTIVE", label: "Active" },
  { value: "PAUSED", label: "Paused" },
  { value: "REVOKED", label: "Revoked" },
] as const;

const POLICY_OPTIONS = [
  { value: "", label: "Any project policy" },
  { value: "ALLOWED", label: "Projects allowing agents" },
  { value: "SUGGEST_ONLY", label: "Projects allowing suggestions only" },
  { value: "DISABLED", label: "Projects with agents off" },
] as const;

const COVERAGE_OPTIONS = [
  { value: "all", label: "All projects" },
  { value: "covered", label: "Still covered" },
  { value: "removed", label: "Removed" },
] as const;

const STATE_WORDS: Readonly<Record<OwnAgentGrant["state"], string>> = {
  ACTIVE: "Active",
  PAUSED: "Paused",
  REVOKED: "Revoked",
};

/**
 * Formats an ISO instant for a person in their own locale.
 *
 * @param iso - The instant.
 * @returns Date and time, to the minute.
 */
function when(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** One short fact about a grant: its name small above its value. */
function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{name}</dt>
      <dd>{children}</dd>
    </div>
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
function GrantProjects({ grantId }: { grantId: string }) {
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

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-48 flex-1">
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
        <span className="text-sm text-muted-foreground">{total} projects</span>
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
      {hasMore && (
        <Button size="compact" variant="outline" busy={loading} onClick={showMore}>
          Show more of its projects
        </Button>
      )}
    </div>
  );
}

/** Props of one grant's card. */
interface GrantCardProperties {
  /** The grant shown. */
  grant: OwnAgentGrant;
  /**
   * Called with the grant as changed, so the list shows its new state.
   *
   * @param changed - The grant after the change.
   */
  onChanged: (changed: OwnAgentGrant) => void;
}

/**
 * One grant: its agent, state, how far its access goes, each permission it has or lacks, and the facts about it, with its
 * projects, activity and what its owner can change. A revoked one keeps only what still matters: its projects, its activity
 * and declining everything it proposed, since that outlives its access.
 */
function GrantCard({ grant, onChanged }: GrantCardProperties) {
  const [busy, setBusy] = useState<"pause" | "resume" | "revoke" | "requests" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [showProjects, setShowProjects] = useState(false);
  const [showActivity, setShowActivity] = useState(false);
  const [dialog, setDialog] = useState<"narrow" | "decline-all" | null>(null);
  const revoked = grant.state === "REVOKED";

  async function change(action: "pause" | "resume" | "revoke") {
    setBusy(action);
    setError(null);
    try {
      const { data } = await agentsApi.changeGrant(grant.id, action);
      onChanged({ ...grant, ...data });
      setConfirmRevoke(false);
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

  return (
    <li className="space-y-3 rounded-md border p-4" aria-label={grant.agentName}>
      <div className="flex flex-wrap items-center gap-2">
        <Bot aria-hidden="true" className="h-4 w-4" />
        <span className="font-medium">{grant.agentName}</span>
        <Badge variant={grant.state === "ACTIVE" ? "default" : "secondary"}>
          {STATE_WORDS[grant.state]}
          {grant.pauseReason === "QUOTA" ? " (limit reached)" : ""}
        </Badge>
        {!revoked && <Badge variant="outline">{accessLevel(grant.scopes)}</Badge>}
      </div>
      {!revoked && <PermissionOverview scopes={grant.scopes} />}
      <dl className="grid grid-cols-2 gap-x-6 gap-y-2 border-t pt-3 text-sm sm:grid-cols-3">
        {!revoked && (
          <>
            <Fact name="Projects">{grant.projectCount}</Fact>
            <Fact name="Paths">
              {grant.pathPatterns.length === 0 ? "Whole projects" : <span className="break-all font-mono text-xs">{grant.pathPatterns.join(", ")}</span>}
            </Fact>
            <Fact name="Access ends">{when(grant.expiresAt)}</Fact>
            <Fact name="Edits today">{`${grant.editsToday} of ${grant.quotas.editsPerDay}`}</Fact>
            <Fact name="Requests from other editors">{grant.allowRequestsFromEditors ? "Allowed" : "Only from you"}</Fact>
          </>
        )}
        <Fact name="Last used">{when(grant.lastUsedAt)}</Fact>
      </dl>
      {error !== null && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          size="compact"
          variant="outline"
          icon={showProjects ? <ChevronDown /> : <ChevronRight />}
          tooltip={showProjects ? "Hide the projects it can work in" : "Show the projects it can work in"}
          onClick={() => setShowProjects((shown) => !shown)}
          aria-expanded={showProjects}
        >
          Projects
        </Button>
        <Button
          size="compact"
          variant="outline"
          icon={showActivity ? <ChevronDown /> : <ChevronRight />}
          tooltip={showActivity ? "Hide what it is doing and did lately" : "Show what it is doing and did lately"}
          onClick={() => setShowActivity((shown) => !shown)}
          aria-expanded={showActivity}
        >
          Activity
        </Button>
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
          <Button size="compact" variant="outline" busy={busy === "resume"} onClick={() => void change("resume")}>
            Resume
          </Button>
        )}
        {!revoked && (
          <Button
            size="compact"
            variant="outline"
            opens="dialog"
            tooltip="End its access for good. Using it again needs a new connection."
            onClick={() => setConfirmRevoke(true)}
          >
            Revoke
          </Button>
        )}
        {revoked ? (
          <Button size="compact" variant="outline" opens="dialog" onClick={() => setDialog("decline-all")}>
            Decline all it proposed
          </Button>
        ) : (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="compact" variant="outline" opens="menu" busy={busy === "requests"}>
                More
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-72 max-w-[calc(100vw-2rem)]">
              <DropdownMenuItem onSelect={() => void switchRequests()}>
                <div>
                  <p>{grant.allowRequestsFromEditors ? "Stop requests from others" : "Allow requests from others"}</p>
                  <p className="text-xs text-muted-foreground">
                    {grant.allowRequestsFromEditors
                      ? "Then only you can ask it for work in comments and tasks."
                      : "Then other editors of its projects can ask it for work in comments and tasks. What it may do stays the same."}
                  </p>
                </div>
              </DropdownMenuItem>
              <DropdownMenuItem opens="dialog" onSelect={() => setDialog("decline-all")}>
                Decline all it proposed
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      {showProjects && <GrantProjects key={grant.updatedAt} grantId={grant.id} />}
      {showActivity && <AgentActivityPanel grant={grant} />}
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
        open={confirmRevoke}
        onOpenChange={setConfirmRevoke}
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
 * The account's Connected agents section: the way to connect an assistant, then every grant the user gave,
 * searchable, filterable by state and by project policy, and paged. Revoke all stays disabled until the
 * complete, current list of grants it revokes is on screen, and sends exactly that list so the server
 * refuses if it changed.
 */
export function ConnectedAgentsSection() {
  const [filters, setFilters] = useState<OwnAgentGrantFilters>(NO_FILTERS);
  const [confirmAll, setConfirmAll] = useState(false);
  const [revokingAll, setRevokingAll] = useState(false);
  const [revokeAllError, setRevokeAllError] = useState<string | null>(null);

  const fetchGrants = useCallback((cursor: string | null) => agentsApi.listGrants(filters, cursor), [filters]);
  const {
    items: grants,
    total,
    hasMore,
    loading,
    error,
    showMore,
    reload,
    update,
  } = usePagedList<OwnAgentGrant>(fetchGrants, describeGrantsFailure);

  const live = grants.filter((grant) => grant.state !== "REVOKED");
  const filtered = filters.query !== "" || filters.state !== "" || filters.policy !== "";
  let revokeAllReason: string | null = null;
  if (loading) revokeAllReason = "Wait until the list has loaded";
  else if (error !== null) revokeAllReason = "The list could not be loaded";
  else if (filtered) revokeAllReason = "Clear the search and filters to see every agent it revokes";
  else if (hasMore) revokeAllReason = "Show every agent first";
  else if (live.length === 0) revokeAllReason = "No agent is connected";

  async function revokeAll() {
    setRevokingAll(true);
    setRevokeAllError(null);
    try {
      await agentsApi.revokeAll(live.map((grant) => ({ id: grant.id, updatedAt: grant.updatedAt })));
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
          <div className="min-w-48 flex-1">
            <Input
              className="h-9"
              aria-label="Search agents"
              placeholder="Search agents"
              value={filters.query}
              onChange={(event) => setFilters((current) => ({ ...current, query: event.target.value }))}
            />
          </div>
          <Select<OwnAgentGrantFilters["state"]>
            aria-label="State"
            layout="hug"
            value={filters.state}
            onChange={(state) => setFilters((current) => ({ ...current, state }))}
            options={STATE_OPTIONS}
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
        <p className="text-sm text-muted-foreground">
          {grants.length} of {total} shown
        </p>
        <ul className="space-y-3" aria-label="Connected agents">
          {grants.map((grant) => (
            <GrantCard key={grant.id} grant={grant} onChanged={replace} />
          ))}
        </ul>
        {loading && <p className="text-sm text-muted-foreground">Loading your connected agents…</p>}
        {!loading && grants.length === 0 && error === null && (
          <p className="text-sm text-muted-foreground">{filtered ? "No agent matches." : "No agent is connected."}</p>
        )}
        <div className="flex flex-wrap gap-2">
          {hasMore && (
            <Button size="compact" variant="outline" busy={loading} onClick={showMore}>
              Show more agents
            </Button>
          )}
          <Button variant="destructive" opens="dialog" disabledReason={revokeAllReason} onClick={() => setConfirmAll(true)}>
            Revoke all
          </Button>
        </div>
        <ConfirmationDialog
          open={confirmAll}
          onOpenChange={setConfirmAll}
          icon={ShieldOff}
          title="Revoke every connected agent?"
          description={`Revokes the ${live.length} agents listed: ${live.map((grant) => grant.agentName).join(", ")}.`}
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
