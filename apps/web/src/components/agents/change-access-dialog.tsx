"use client";

import { useCallback, useEffect, useId, useState } from "react";
import { KeyRound, UserCog } from "lucide-react";
import { AGENT_SCOPES } from "@asciidocollab/primitives";
import type { ChangeAgentAccessInput } from "@asciidocollab/shared";
import { agentFailureMessage } from "@/components/agents/agent-failure-message";
import { PermissionChoices, SCOPE_WORDS } from "@/components/agents/agent-permissions";
import { AgentProjectPicker, type ChosenProjects } from "@/components/agents/agent-project-picker";
import { expiryInstant, localDay } from "@/components/agents/consent-form";
import { needsPassword, ReauthenticateDialog } from "@/components/agents/reauthenticate-dialog";
import { AppDialog } from "@/components/ui/app-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SCROLL_AREA_CLASS } from "@/components/ui/scroll-area";
import { agentsApi, type ChangedGrant, type OwnAgentGrant } from "@/lib/api/agents";
import { cn } from "@/lib/utilities";

/** Reads every project the grant covers, page after page. */
async function coveredProjects(grantId: string): Promise<ChosenProjects> {
  const projects = new Map<string, { id: string; name: string }>();
  let cursor: string | null = null;
  do {
    const page: Awaited<ReturnType<typeof agentsApi.grantProjects>> = await agentsApi.grantProjects(grantId, "", "covered", cursor);
    for (const { id, name } of page.data) projects.set(id, { id, name });
    cursor = page.nextCursor;
  } while (cursor !== null);
  return projects;
}

/** The path patterns typed, one per line, each once. */
function patternsIn(text: string): string[] {
  return [...new Set(text.split("\n").map((line) => line.trim()).filter((line) => line !== ""))];
}

/** Whether two lists hold the same items, in any order. */
function sameItems(one: readonly string[], other: readonly string[]): boolean {
  return one.length === other.length && one.every((item) => other.includes(item));
}

/** Whether a pattern plainly lies within one the agent has: the same one, or below a folder given whole. */
function isWithin(pattern: string, had: readonly string[]): boolean {
  return had.some((wider) => wider === pattern || (wider.endsWith("/**") && pattern.startsWith(wider.slice(0, -2))));
}

/**
 * Says what paths a change adds.
 *
 * @param before - The patterns the agent has; none for whole projects.
 * @param after - The patterns it will have.
 * @returns The words for what is added, or null when nothing is.
 */
function addedPaths(before: readonly string[], after: readonly string[]): string | null {
  if (before.length === 0) return null;
  if (after.length === 0) return `Whole projects, not only ${before.join(", ")}`;
  const added = after.filter((pattern) => !isWithin(pattern, before));
  return added.length === 0 ? null : `Paths: ${added.join(", ")}`;
}

/** Props of the dialog. */
interface ChangeAccessDialogProperties {
  /** The agent whose access changes. */
  grant: OwnAgentGrant;
  /** Closes the dialog with nothing changed. */
  onClose: () => void;
  /**
   * The access was changed.
   *
   * @param changed - The grant as now stored.
   * @param projectCount - How many projects it covers now.
   */
  onChanged: (changed: ChangedGrant, projectCount: number) => void;
}

/**
 * Changes what a connected agent may do, both ways: every permission and project is offered, with what it has
 * ticked. What is being added is listed before it is saved, and needs the password. Only what the person
 * changed is sent, so nothing taken away elsewhere meanwhile comes back.
 */
export function ChangeAccessDialog({ grant, onClose, onChanged }: ChangeAccessDialogProperties) {
  const [scopes, setScopes] = useState<ReadonlySet<string>>(new Set(grant.scopes));
  const [covered, setCovered] = useState<ChosenProjects | null>(null);
  const [chosen, setChosen] = useState<ChosenProjects>(new Map());
  const [paths, setPaths] = useState(grant.pathPatterns.join("\n"));
  const [expiry, setExpiry] = useState(localDay(grant.expiresAt));
  const [latestExpiry, setLatestExpiry] = useState(grant.expiresAt);
  const [saving, setSaving] = useState(false);
  const [askingPassword, setAskingPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();

  useEffect(() => {
    let cancelled = false;
    coveredProjects(grant.id)
      .then((projects) => {
        if (cancelled) return;
        setCovered(projects);
        setChosen(projects);
      })
      .catch((error_: unknown) => {
        if (!cancelled) setError(agentFailureMessage(error_, "load its projects"));
      });
    return () => {
      cancelled = true;
    };
  }, [grant.id]);

  const fetchProjects = useCallback(
    async (query: string, policy: "allowing" | "all", cursor: string | null) => {
      const page = await agentsApi.availableProjects(grant.id, query, policy, cursor);
      // An end beyond today's limit, set when the limit was higher, may stay.
      setLatestExpiry(new Date(Math.max(Date.parse(page.latestExpiry), Date.parse(grant.expiresAt))).toISOString());
      return page;
    },
    [grant.id, grant.expiresAt],
  );

  const before = covered ?? new Map<string, never>();
  const addedScopes = AGENT_SCOPES.filter((scope) => scopes.has(scope) && !grant.scopes.includes(scope));
  const removedScopes = AGENT_SCOPES.filter((scope) => !scopes.has(scope) && grant.scopes.includes(scope));
  const addedProjects = [...chosen.values()].filter((project) => !before.has(project.id));
  const removedProjects = [...before.keys()].filter((projectId) => !chosen.has(projectId));
  const patterns = patternsIn(paths);
  const morePaths = addedPaths(grant.pathPatterns, patterns);
  const expiryChanged = expiry !== localDay(grant.expiresAt);
  const expiresAt = expiryInstant(expiry, latestExpiry);

  const change: ChangeAgentAccessInput = {
    ...(addedScopes.length === 0 ? {} : { addScopes: addedScopes }),
    ...(removedScopes.length === 0 ? {} : { removeScopes: removedScopes }),
    ...(addedProjects.length === 0 ? {} : { addProjects: addedProjects.map((project) => project.id) }),
    ...(removedProjects.length === 0 ? {} : { removeProjects: removedProjects }),
    ...(sameItems(patterns, grant.pathPatterns) ? {} : { paths: patterns }),
    ...(expiryChanged && expiresAt !== null ? { expiresAt } : {}),
  };
  const adding = [
    ...addedScopes.map((scope) => SCOPE_WORDS[scope] ?? scope),
    ...addedProjects.map((project) => `Project ${project.name}`),
    ...(morePaths === null ? [] : [morePaths]),
    ...(expiryChanged && expiresAt !== null && expiresAt > grant.expiresAt ? [`Access until ${new Date(expiresAt).toLocaleDateString()}`] : []),
  ];

  let reason: string | null = null;
  if (scopes.size === 0) reason = "Leave at least one permission, or revoke the agent";
  else if (covered !== null && chosen.size === 0) reason = "Leave at least one project, or revoke the agent";
  else if (expiresAt === null) reason = "Choose when the access ends";
  else if (Object.keys(change).length === 0) reason = "Change something first";

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const { data } = await agentsApi.changeAccess(grant.id, change);
      onChanged(data, grant.projectCount + addedProjects.length - removedProjects.length);
    } catch (error_) {
      setSaving(false);
      if (needsPassword(error_)) setAskingPassword(true);
      else setError(agentFailureMessage(error_, "change its access"));
    }
  }

  return (
    <>
      <AppDialog
        open
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        icon={UserCog}
        size="lg"
        title={`Change access of ${grant.agentName}`}
        description="Tick what it may do and clear what it may not. It takes effect at once, and the agent is told with its next request."
        error={error}
        footer={
          <>
            {/* Beside the buttons, so that nothing is given that the user did not see. */}
            {adding.length > 0 && (
              <section aria-label="What you are adding" className="mb-2 w-full space-y-1 rounded-md border bg-muted/40 px-3 py-2 text-sm">
                <p className="font-medium">You are adding</p>
                <ul className={cn("max-h-24 list-disc overflow-y-auto pl-5", SCROLL_AREA_CLASS)}>
                  {adding.map((words) => (
                    <li key={words} className="break-words">
                      {words}
                    </li>
                  ))}
                </ul>
                <p className="flex items-center gap-1.5 text-muted-foreground">
                  <KeyRound aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                  This needs your password.
                </p>
              </section>
            )}
            <Button variant="outline" onClick={onClose} disabledReason={saving && "Wait until it is done"}>
              Cancel
            </Button>
            <Button busy={saving} disabledReason={reason} onClick={() => void save()}>
              Change access
            </Button>
          </>
        }
      >
        <PermissionChoices
          offered={AGENT_SCOPES}
          chosen={scopes}
          onToggle={(scope, on) => {
            const next = new Set(scopes);
            if (on) next.add(scope);
            else next.delete(scope);
            setScopes(next);
          }}
        />
        {covered === null && error === null && <p className="text-sm text-muted-foreground">Loading its projects…</p>}
        {covered !== null && (
          <AgentProjectPicker fetchPage={fetchProjects} agentWords={grant.agentName} chosen={chosen} onChange={setChosen} />
        )}
        <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor={`${id}-paths`}>Only these paths</Label>
            <textarea
              id={`${id}-paths`}
              aria-describedby={`${id}-paths-help`}
              value={paths}
              onChange={(event) => setPaths(event.target.value)}
              rows={2}
              className="w-full rounded-md border bg-background p-2 font-mono text-sm"
            />
            <p id={`${id}-paths-help`} className="text-xs text-muted-foreground">
              One pattern per line, such as docs/**. Empty means whole projects.
            </p>
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${id}-expiry`}>Access ends on</Label>
            <Input id={`${id}-expiry`} type="date" value={expiry} max={localDay(latestExpiry)} onChange={(event) => setExpiry(event.target.value)} />
          </div>
        </div>
      </AppDialog>
      <ReauthenticateDialog
        open={askingPassword}
        onOpenChange={setAskingPassword}
        reason={`Giving ${grant.agentName} more access needs your password from the last few minutes.`}
        onReauthenticated={() => void save()}
      />
    </>
  );
}
