"use client";

import { useCallback, useEffect, useState } from "react";
import { Bot, ShieldOff } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { ConfirmationDialog } from "@/components/confirmation-dialog";
import { AgentActivityPanel } from "@/components/agents/agent-activity-panel";
import { agentFailureMessage } from "@/components/agents/agent-failure-message";
import { SCOPE_WORDS } from "@/components/agents/consent-form";
import { DeclineAllDialog } from "@/components/agents/decline-all-dialog";
import { NarrowAgentDialog } from "@/components/agents/narrow-agent-dialog";
import { agentsApi } from "@/lib/api/agents";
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
 * @returns Date and time as the browser writes them.
 */
function when(iso: string): string {
  return new Date(iso).toLocaleString();
}

/**
 * A value the user pastes into an agent, with a button that copies it.
 *
 * @param props - The field's label and value.
 * @param props.label - What the value is.
 * @param props.value - The value copied.
 * @returns The labelled value and its copy button.
 */
function CopyField({ label, value }: { label: string; value: string }) {
  const [outcome, setOutcome] = useState<"idle" | "copied" | "failed">("idle");
  const words = { idle: `Copy ${label.toLowerCase()}`, copied: "Copied", failed: "Copying failed, try again" };

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setOutcome("copied");
    } catch {
      setOutcome("failed");
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span className="font-medium">{label}</span>
      <code className="rounded bg-muted px-2 py-1 font-mono text-xs">{value}</code>
      <Button size="compact" variant="outline" onClick={() => void copy()}>
        {words[outcome]}
      </Button>
    </div>
  );
}

/**
 * One grant's projects: searchable, filterable by whether the grant still covers them, and paged.
 */
function GrantProjects({ grantId }: { grantId: string }) {
  const [query, setQuery] = useState("");
  const [coverage, setCoverage] = useState<GrantProjectCoverage>("all");
  const [projects, setProjects] = useState<OwnGrantProject[]>([]);
  const [total, setTotal] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (cursor: string | null) => {
      setLoading(true);
      setError(null);
      try {
        const page = await agentsApi.grantProjects(grantId, query, coverage, cursor);
        setProjects((current) => (cursor === null ? page.data : [...current, ...page.data]));
        setTotal(page.total);
        setNextCursor(page.nextCursor);
      } catch (error_) {
        setError(agentFailureMessage(error_, "load its projects"));
      } finally {
        setLoading(false);
      }
    },
    [grantId, query, coverage],
  );

  useEffect(() => {
    void load(null);
  }, [load]);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          aria-label="Search its projects"
          placeholder="Search its projects"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <Select<GrantProjectCoverage>
          aria-label="Which of its projects"
          size="compact"
          layout="hug"
          value={coverage}
          onChange={setCoverage}
          options={COVERAGE_OPTIONS}
        />
        <span className="text-xs text-muted-foreground">{total} projects</span>
      </div>
      {error !== null && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <ul className="space-y-1 text-sm" aria-label="Its projects">
        {projects.map((project) => (
          <li key={project.id} className="flex items-center gap-2">
            <span className={project.removedAt === null ? "" : "text-muted-foreground line-through"}>{project.name}</span>
            {project.removedAt !== null && (
              <span className="text-xs text-muted-foreground">removed {when(project.removedAt)}</span>
            )}
          </li>
        ))}
      </ul>
      {loading && <p className="text-sm text-muted-foreground">Loading its projects…</p>}
      {!loading && projects.length === 0 && error === null && (
        <p className="text-sm text-muted-foreground">No project matches.</p>
      )}
      {nextCursor !== null && (
        <Button size="compact" variant="outline" busy={loading} onClick={() => void load(nextCursor)}>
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
 * One grant: its agent, state, scopes in words, path patterns, expiry, last use, today's edits against
 * their limit, projects and activity, with narrowing, who may ask it for work, pause, resume, revoke, and declining everything it
 * proposed. That last one stays after a revocation, since what an agent proposed outlives its access.
 */
function GrantCard({ grant, onChanged }: GrantCardProperties) {
  const [busy, setBusy] = useState<"pause" | "resume" | "revoke" | "requests" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const [showProjects, setShowProjects] = useState(false);
  const [showActivity, setShowActivity] = useState(false);
  const [dialog, setDialog] = useState<"narrow" | "decline-all" | null>(null);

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
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted-foreground">May</dt>
        <dd>{grant.scopes.map((scope) => SCOPE_WORDS[scope] ?? scope).join("; ")}</dd>
        <dt className="text-muted-foreground">Paths</dt>
        <dd className="font-mono text-xs">{grant.pathPatterns.length === 0 ? "Whole projects" : grant.pathPatterns.join(", ")}</dd>
        <dt className="text-muted-foreground">Ends</dt>
        <dd>{when(grant.expiresAt)}</dd>
        <dt className="text-muted-foreground">Last used</dt>
        <dd>{when(grant.lastUsedAt)}</dd>
        <dt className="text-muted-foreground">Edits today</dt>
        <dd>{`${grant.editsToday} of ${grant.quotas.editsPerDay}`}</dd>
        <dt className="text-muted-foreground">Projects</dt>
        <dd>{grant.projectCount}</dd>
        <dt className="text-muted-foreground">Requests from other editors</dt>
        <dd>{grant.allowRequestsFromEditors ? "Allowed" : "Only from you"}</dd>
      </dl>
      {error !== null && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="compact" variant="outline" onClick={() => setShowProjects((shown) => !shown)} aria-expanded={showProjects}>
          {showProjects ? "Hide its projects" : "Show its projects"}
        </Button>
        <Button size="compact" variant="outline" onClick={() => setShowActivity((shown) => !shown)} aria-expanded={showActivity}>
          {showActivity ? "Hide its activity" : "Show its activity"}
        </Button>
        {grant.state !== "REVOKED" && (
          <Button size="compact" variant="outline" opens="dialog" onClick={() => setDialog("narrow")}>
            Narrow
          </Button>
        )}
        {grant.state !== "REVOKED" && (
          <Button
            size="compact"
            variant="outline"
            busy={busy === "requests"}
            tooltip={
              grant.allowRequestsFromEditors
                ? "Then only you can ask it for work in comments and tasks"
                : "Then other editors of its projects can ask it for work in comments and tasks; what it may do stays the same"
            }
            onClick={() => void switchRequests()}
          >
            {grant.allowRequestsFromEditors ? "Stop requests from others" : "Allow requests from others"}
          </Button>
        )}
        <Button size="compact" variant="outline" opens="dialog" onClick={() => setDialog("decline-all")}>
          Decline all it proposed
        </Button>
        {grant.state === "ACTIVE" && (
          <Button size="compact" variant="outline" busy={busy === "pause"} onClick={() => void change("pause")}>
            Pause
          </Button>
        )}
        {grant.state === "PAUSED" && (
          <Button size="compact" variant="outline" busy={busy === "resume"} onClick={() => void change("resume")}>
            Resume
          </Button>
        )}
        {grant.state !== "REVOKED" && (
          <Button size="compact" variant="destructive" onClick={() => setConfirmRevoke(true)}>
            Revoke
          </Button>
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

/** Props of the Connected agents section. */
interface ConnectedAgentsSectionProperties {
  /** The address the app is served from, for the MCP server and device-code entry addresses. */
  origin: string;
}

/**
 * The account's Connected agents section: where to point an agent (the MCP server address and the
 * device-code entry, each with a copy button), then every grant the user gave, searchable, filterable
 * by state and by project policy, and paged. Revoke all stays disabled until the complete, current list
 * of grants it revokes is on screen, and sends exactly that list so the server refuses if it changed.
 */
export function ConnectedAgentsSection({ origin }: ConnectedAgentsSectionProperties) {
  const [filters, setFilters] = useState<OwnAgentGrantFilters>(NO_FILTERS);
  const [grants, setGrants] = useState<OwnAgentGrant[]>([]);
  const [total, setTotal] = useState(0);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [confirmAll, setConfirmAll] = useState(false);
  const [revokingAll, setRevokingAll] = useState(false);
  const [revokeAllError, setRevokeAllError] = useState<string | null>(null);

  const load = useCallback(
    async (cursor: string | null) => {
      setLoading(true);
      setError(null);
      try {
        const page = await agentsApi.listGrants(filters, cursor);
        setGrants((current) => (cursor === null ? page.data : [...current, ...page.data]));
        setTotal(page.total);
        setNextCursor(page.nextCursor);
      } catch (error_) {
        setError(agentFailureMessage(error_, "load your connected agents"));
      } finally {
        setLoading(false);
      }
    },
    [filters],
  );

  useEffect(() => {
    void load(null);
  }, [load]);

  const live = grants.filter((grant) => grant.state !== "REVOKED");
  const filtered = filters.query !== "" || filters.state !== "" || filters.policy !== "";
  let revokeAllReason: string | null = null;
  if (loading) revokeAllReason = "Wait until the list has loaded";
  else if (error !== null) revokeAllReason = "The list could not be loaded";
  else if (filtered) revokeAllReason = "Clear the search and filters to see every agent it revokes";
  else if (nextCursor !== null) revokeAllReason = "Show every agent first";
  else if (live.length === 0) revokeAllReason = "No agent is connected";

  async function revokeAll() {
    setRevokingAll(true);
    setRevokeAllError(null);
    try {
      await agentsApi.revokeAll(live.map((grant) => ({ id: grant.id, updatedAt: grant.updatedAt })));
      setConfirmAll(false);
      await load(null);
    } catch (error_) {
      setRevokeAllError(agentFailureMessage(error_, "revoke them; reload the list and check it again"));
    } finally {
      setRevokingAll(false);
    }
  }

  function replace(changed: OwnAgentGrant) {
    setGrants((current) => current.map((grant) => (grant.id === changed.id ? changed : grant)));
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Connected agents</CardTitle>
        <CardDescription>Agents you allowed to work in your projects, and what each may do.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="space-y-2">
          <CopyField label="MCP server address" value={`${origin}/mcp`} />
          <CopyField label="Device code page" value={`${origin}/device`} />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Input
            aria-label="Search agents"
            placeholder="Search agents"
            value={filters.query}
            onChange={(event) => setFilters((current) => ({ ...current, query: event.target.value }))}
          />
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
          {nextCursor !== null && (
            <Button size="compact" variant="outline" busy={loading} onClick={() => void load(nextCursor)}>
              Show more agents
            </Button>
          )}
          <Button variant="destructive" disabledReason={revokeAllReason} onClick={() => setConfirmAll(true)}>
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
