"use client";

import { useEffect, useId, useState } from "react";
import { ShieldMinus } from "lucide-react";
import { AGENT_SCOPES } from "@asciidocollab/primitives";
import type { NarrowAgentGrantInput } from "@asciidocollab/shared";
import { agentFailureMessage } from "@/components/agents/agent-failure-message";
import { PermissionChoices } from "@/components/agents/agent-permissions";
import { expiryInstant, localDay } from "@/components/agents/consent-form";
import { AppDialog } from "@/components/ui/app-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { agentsApi, type ChangedGrant, type OwnAgentGrant, type OwnGrantProject } from "@/lib/api/agents";

/** Reads every project the grant still covers, page after page. */
async function coveredProjects(grantId: string): Promise<OwnGrantProject[]> {
  const projects: OwnGrantProject[] = [];
  let cursor: string | null = null;
  do {
    const page: Awaited<ReturnType<typeof agentsApi.grantProjects>> = await agentsApi.grantProjects(grantId, "", "covered", cursor);
    projects.push(...page.data);
    cursor = page.nextCursor;
  } while (cursor !== null);
  return projects;
}

/** Props of a list of things that can only be taken away. */
interface KeepListProperties {
  /** What the things are. */
  legend: string;
  /** Everything the agent has. */
  options: readonly { value: string; label: string }[];
  /** What it loses. */
  removed: ReadonlySet<string>;
  /** How many columns they take where there is room. */
  columns: 1 | 2;
  /**
   * Called after a tick changed.
   *
   * @param removed - Everything it now loses.
   */
  onChange: (removed: ReadonlySet<string>) => void;
}

/** A tick per thing the agent has; clearing one takes it away. */
function KeepList({ legend, options, removed, columns, onChange }: KeepListProperties) {
  const prefix = useId();
  return (
    <fieldset>
      <legend className="mb-2 text-sm font-medium">{legend}</legend>
      <div className={columns === 2 ? "grid gap-x-6 gap-y-2 sm:grid-cols-2" : "space-y-2"}>
        {options.map(({ value, label }) => (
          <div key={value} className="flex items-center gap-2">
            <input
              type="checkbox"
              id={`${prefix}-${value}`}
              checked={!removed.has(value)}
              onChange={(event) => {
                const next = new Set(removed);
                if (event.target.checked) next.delete(value);
                else next.add(value);
                onChange(next);
              }}
              className="h-4 w-4 rounded border"
            />
            <Label htmlFor={`${prefix}-${value}`} className="min-w-0 break-words">
              {label}
            </Label>
          </div>
        ))}
      </div>
    </fieldset>
  );
}

const NOTHING: ReadonlySet<string> = new Set();

/** Props of the dialog. */
interface NarrowAgentDialogProperties {
  /** The agent whose access is narrowed. */
  grant: OwnAgentGrant;
  /** Closes the dialog with nothing changed. */
  onClose: () => void;
  /**
   * The access was narrowed.
   *
   * @param changed - The grant as now stored.
   * @param projectCount - How many projects it still covers.
   */
  onNarrowed: (changed: ChangedGrant, projectCount: number) => void;
}

/**
 * Takes permissions, projects, paths or time away from an agent without ending its access. Everything it
 * has is listed; nothing can be added, since that takes a new consent. Only what changed is sent.
 */
export function NarrowAgentDialog({ grant, onClose, onNarrowed }: NarrowAgentDialogProperties) {
  const [projects, setProjects] = useState<OwnGrantProject[] | null>(null);
  const [removedScopes, setRemovedScopes] = useState(NOTHING);
  const [removedProjects, setRemovedProjects] = useState(NOTHING);
  const [removedPaths, setRemovedPaths] = useState(NOTHING);
  const [paths, setPaths] = useState("");
  const [expiry, setExpiry] = useState(localDay(grant.expiresAt));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();

  useEffect(() => {
    let cancelled = false;
    coveredProjects(grant.id)
      .then((all) => {
        if (!cancelled) setProjects(all);
      })
      .catch((error_: unknown) => {
        if (!cancelled) setError(agentFailureMessage(error_, "load its projects"));
      });
    return () => {
      cancelled = true;
    };
  }, [grant.id]);

  const limited = grant.pathPatterns.length > 0;
  const keptPaths = limited
    ? grant.pathPatterns.filter((path) => !removedPaths.has(path))
    : [...new Set(paths.split("\n").map((line) => line.trim()).filter((line) => line !== ""))];
  const keptProjects = (projects ?? []).filter((project) => !removedProjects.has(project.id));
  const change: NarrowAgentGrantInput = {};
  if (removedScopes.size > 0) {
    change.scopes = AGENT_SCOPES.filter((scope) => grant.scopes.includes(scope) && !removedScopes.has(scope));
  }
  if (removedProjects.size > 0) change.projects = keptProjects.map((project) => project.id);
  if (limited ? removedPaths.size > 0 : keptPaths.length > 0) change.paths = keptPaths;
  const expiresAt = expiryInstant(expiry, grant.expiresAt);
  if (expiresAt !== null && expiry !== localDay(grant.expiresAt)) change.expiresAt = expiresAt;

  let reason: string | null = null;
  if (change.scopes?.length === 0) reason = "Keep at least one permission, or revoke the agent";
  else if (change.projects?.length === 0) reason = "Keep at least one project, or revoke the agent";
  else if (limited && keptPaths.length === 0) reason = "Keep at least one path, or revoke the agent";
  else if (expiresAt === null) reason = "Choose when the access ends";
  else if (Object.keys(change).length === 0) reason = "Take something away first";

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const { data } = await agentsApi.narrowGrant(grant.id, change);
      onNarrowed(data, change.projects?.length ?? grant.projectCount);
    } catch (error_) {
      setError(agentFailureMessage(error_, "narrow this agent"));
      setSaving(false);
    }
  }

  return (
    <AppDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      icon={ShieldMinus}
      size="lg"
      title={`Narrow what ${grant.agentName} may do`}
      description="Clear what it should lose. It takes effect at once; giving something back needs a new consent."
      error={error}
      footer={
        <>
          <Button variant="outline" onClick={onClose} disabledReason={saving && "Wait until it is done"}>
            Cancel
          </Button>
          <Button busy={saving} disabledReason={reason} onClick={() => void save()}>
            Narrow
          </Button>
        </>
      }
    >
      <PermissionChoices
        offered={grant.scopes}
        chosen={new Set(grant.scopes.filter((scope) => !removedScopes.has(scope)))}
        onToggle={(scope, on) => {
          const next = new Set(removedScopes);
          if (on) next.delete(scope);
          else next.add(scope);
          setRemovedScopes(next);
        }}
      />
      <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
        {limited ? (
          <KeepList legend="Paths" options={grant.pathPatterns.map((path) => ({ value: path, label: path }))} removed={removedPaths} columns={1} onChange={setRemovedPaths} />
        ) : (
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
        )}
        <div className="space-y-1">
          <Label htmlFor={`${id}-expiry`}>Access ends on</Label>
          <Input id={`${id}-expiry`} type="date" value={expiry} max={localDay(grant.expiresAt)} onChange={(event) => setExpiry(event.target.value)} />
        </div>
      </div>
      {projects === null && error === null && <p className="text-sm text-muted-foreground">Loading its projects…</p>}
      {projects !== null && (
        <KeepList
          legend="Projects"
          options={projects.map((project) => ({ value: project.id, label: project.name }))}
          removed={removedProjects}
          columns={2}
          onChange={setRemovedProjects}
        />
      )}
    </AppDialog>
  );
}
